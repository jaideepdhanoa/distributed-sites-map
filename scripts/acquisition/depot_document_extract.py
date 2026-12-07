"""Bounded, credential-free page extractor. Inputs and outputs live in a private tempdir."""
from contextlib import closing
from io import BytesIO
import base64
import csv
import importlib.util
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
import unicodedata

from PIL import Image

Image.MAX_IMAGE_PIXELS = 24_000_000
MAX_PAGES = 80
MAX_RETURNED = 24
MAX_REGIONS = 36
MAX_WORDS = 22_000
MAX_PREVIEWS = 1_400_000
RIGHTS_HOLD = "Source restricts use or disclosure without written consent."
STREETS = {
    "road":"rd", "street":"st", "avenue":"ave", "boulevard":"blvd", "lane":"ln", "drive":"dr",
    "highway":"hwy", "parkway":"pkwy", "place":"pl", "court":"ct", "circle":"cir", "terrace":"ter",
    "way":"way", "trail":"trl", "expressway":"expy", "north":"n", "south":"s", "east":"e",
    "west":"w", "northeast":"ne", "northwest":"nw", "southeast":"se", "southwest":"sw"
}
SUFFIX = r"(?:rd|st|ave|blvd|ln|dr|hwy|pkwy|pl|ct|cir|ter|way|trl|expy)"
UNIT = re.compile(r"\b(suite|ste|unit|building|bldg|lot|parcel)\s*[-:#]?\s*([a-z0-9]+(?:-[a-z0-9]+)?)\b", re.I)
PLAN = re.compile(r"\b(?:site|floor|parking|ground|yard|unit|premises|warehouse)\s+(?:plan|layout)\b|\bplan\s+(?:of|view)\b", re.I)
MAP = re.compile(r"\b(?:location|regional|road|area|transit|vicinity|route|accessibility)\s+map\b|\bdrive\s+times?\b", re.I)
KINDS = (
    ("power", r"\b(?:amps?|amperes?|volts?|kilovolts?|kva|switchgear|transformer|electric service|electrical headroom|available headroom|reserved capacity|utility allocation|spare capacity|available capacity|thermal headroom|three[- ]phase|3[- ]phase)\b|\b\d[\d,.]*\s*(?:[av]|kw|mw)\b"),
    ("charging", r"\b(?:charging|chargers?|EVSE|vehicle electrification)\b"),
    ("parking", r"\b(?:parking|stalls?|car spaces?|vehicle spaces?|striped spaces?|total spaces?|handicap(?:ped)?|accessible stalls?|loading zones?|dealer parking|(?:indoor|outdoor) (?:vehicle|fleet|dealer|storage))\b"),
    ("service", r"\b(?:docks?|drive[- ]in|service bays?|truck doors?|loading|clear height|floor drains?|dealer(?:ship)?|body shop|vehicle service|maintenance bay)\b"),
    ("access", r"\b(?:access|curb cuts?|ingress|egress|truck courts?|gates?|turning radius|driveways?)\b"),
    ("identity", r"\b(?:exclud(?:e[sd]?|ing)|not included|separately leased|separate lease|except(?:ing)?)\b.{0,70}\b(?:suite|unit|lot|parcel|building|area|parking)\b|\b(?:suite|unit|lot|parcel|building|area|parking)\b.{0,70}\b(?:excluded|not included|separately leased|separate lease)\b"),
    ("plan", PLAN.pattern),
    ("plan", r"平面図|配置図|敷地図|区画図|車両軌跡図|縮尺|寸法線|寸法矢印|案内図|位置図|周辺地図|周辺図|目次|\b(?:plano (?:de (?:la )?)?(?:planta|emplazamiento|sitio|parcela|nave|conjunto|implantación|situación)|mapa de ubicación|escala|línea de cota)\b|^\s*1\s*:\s*[1-9][\d,]{1,5}\s*$"),
    ("access", r"設計車両|ホイールベース|車両全長|車両全幅|車両動線|進入路幅|出入口幅|回転半径|\b(?:radio de giro|vehículo de diseño|distancia entre ejes|ancho de acceso|ruta vehicular)\b"),
    ("access", r"\b(?:swept[- ]path|design vehicle|wheelbase|vehicle envelope|front overhang|rear overhang|turning circle|vehicle route|fire lane|dock apron)\b"),
    ("plan", r"\b(?:drawing scale|scale bar|dimension (?:line|arrow|callout)s?|line of demise|demised boundary|lease exhibit)\b|\bscale\s*[:=]?\s*\d|\b(?:not to scale|do not scale|regional map|vicinity map|location map|table of contents)\b"),
)
PRIVATE = re.compile(r"[\w.+-]+@[\w.-]+|\b(?:\+1[ .-]?)?(?:\(\d{3}\)|\d{3})[ .-]\d{3}[ .-]\d{4}\b|\b(?:fax|broker|cell phone|contact us)\b", re.I)


class SourceRightsHold(Exception):
    def __init__(self, count):
        self.count = count


RIGHTS_VERB = re.compile(r"\b(?:cop(?:y|ied|ying)|duplicat\w*|disclos\w*|disseminat\w*|reproduc\w*|redistribut\w*|distribut(?:e|ed|ion)|publish(?:ing|ed)?|transmit(?:ted)?|shared?|us(?:e|ed))\b",re.I)
RIGHTS_BAN = re.compile(r"\b(?:may not|must not|shall not|not (?:be|for)|prohibit(?:ed|s)?|forbid(?:den)?|unauthori[sz]ed|no (?:part|portion|use|disclosure|copying|reproduction)|without)\b",re.I)
WRITTEN = re.compile(r"\b(?:written|in writing)\s+(?:(?:express|prior|explicit)\s+)?(?:permission|consent|approval|authori[sz]ation)\b|\b(?:permission|consent|approval|authori[sz]ation)\b.{0,30}\bin writing\b",re.I)
DOCUMENT_NOUN = re.compile(r"\b(?:brochure|memorandum|document|material|information|publication|photographs?|images?|exhibit|presentation)s?\b",re.I)
REPRODUCTION = re.compile(r"\b(?:cop(?:y|ied|ying)|duplicat\w*|disclos\w*|disseminat\w*|reproduc\w*|redistribut\w*)\b",re.I)


def rights_restricted(text):
    # Match the terms as a clause. Copyright, confidentiality, and property
    # operating restrictions on their own do not establish a reproduction hold.
    s=" ".join(text.casefold().replace("-\n","").split())
    for stamp in WRITTEN.finditer(s):
        clause=s[max(0,stamp.start()-360):stamp.end()+180]
        if RIGHTS_VERB.search(clause) and RIGHTS_BAN.search(clause) and (DOCUMENT_NOUN.search(clause) or REPRODUCTION.search(clause)):
            return True
    return False


def enforce_rights(lines,count,job):
    if job.get("allowRestrictedFacts") is not True and rights_restricted(" ".join(t for t,_ in lines)):
        raise SourceRightsHold(count)


def normal(value):
    raw = unicodedata.normalize("NFKD", str(value or "")).encode("ascii", "ignore").decode().casefold()
    words = re.findall(r"[a-z0-9]+", raw)
    return " ".join(STREETS.get(w, w) for w in words)


def phrase(text, value):
    return bool(value and (" " + value + " ") in (" " + text + " "))


def address_key(raw):
    words = normal(re.split(r"[,·\n]|(?:#|\b(?:suite|ste|unit|building|bldg|lot|parcel)\b)", str(raw or ""), maxsplit=1, flags=re.I)[0])
    if not re.match(r"^\d+[a-z]?\s+", words):
        return ""
    end = re.match(r"^(\d+[a-z]?(?:\s+\w+){1,7}?\s+" + SUFFIX + r"(?:\s+(?:ne|nw|se|sw|n|s|e|w)\b)?)(?:\s|$)", words)
    return end[1] if end else words


def unit_tokens(raw):
    keys = {"ste": "suite","bldg":"building"}
    return {(keys.get(tag.lower(),tag.lower()), value.casefold()) for tag,value in UNIT.findall(str(raw or ""))
            if len(value) == 1 or any(c.isdigit() for c in value)}


CONTACT_HEADER = re.compile(r"\b(?:leasing contacts?|broker(?:age)? (?:office|contacts?)|contact (?:the )?(?:agent|broker)|broker information|for (?:further|more) information.{0,20}contact)\b",re.I)
SUBJECT_HEADER = re.compile(r"\b(?:property (?:address|details|overview)|subject property|site address|offered premises|site plan|floor plan)\b",re.I)


def contact_block(lines):
    """Ignore a bounded same-column contact block only when explicitly identified."""
    skipped=set()
    ordered=sorted(enumerate(lines),key=lambda item:(item[1][1][1],item[1][1][0]))
    for k,(i,(text,box)) in enumerate(ordered):
        if not CONTACT_HEADER.search(text):
            continue
        skipped.add(i)
        for j,(other,row) in ordered[k+1:k+81]:
            if row[1]>box[3]+.115:
                break
            if abs(row[0]-box[0])>.09:
                continue
            if SUBJECT_HEADER.search(other):
                break
            skipped.add(j)
    return skipped


def scope(lines, job):
    addr = str(job.get("address") or "")
    target = address_key(addr)
    if not target:
        return None
    contacts=contact_block(lines)
    line_norm = ["" if i in contacts else normal(t) for i,(t,_) in enumerate(lines)]
    joined = " ".join(line_norm)
    identity = next((i for i,v in enumerate(line_norm) if phrase(v,target)),None)
    if identity is None:
        return None
    market = normal(str(job.get("market") or "").split(",")[0])
    post = re.search(r"\b\d{5}(?:-\d{4})?\b",addr)
    parts = addr.split(",")
    city = normal(parts[1]) if len(parts)>2 and not unit_tokens(parts[1]) else ""
    if not (phrase(joined,market) or phrase(joined,city) or post and phrase(joined,post[0][:5])):
        return None
    # Exclude brochures with another numbered street on the same page. Check each
    # text line, not arbitrary substrings across columns or preceding page numbers.
    for line in line_norm:
        for m in re.finditer(r"\b(?:\d+[a-z]?)\s+(?:[a-z][a-z0-9]*\s+){1,6}?" + SUFFIX + r"\b", line):
            if not phrase(target, m[0]):
                return None
    premises = str(job.get("premises") or "")
    offered = unit_tokens(addr + " " + premises)
    printed = unit_tokens(" ".join(t for i,(t,_) in enumerate(lines) if i not in contacts))
    if offered and not offered <= printed:
        return None
    if offered and printed - offered:
        return None
    # Preserve nonstandard unit identifiers, including source-supplied lot names.
    for extra in re.split(r"\s+·\s+", premises)[1:]:
        if extra and not unit_tokens(extra) and not phrase(joined,normal(extra)):
            return None
    if printed and not offered:
        return None
    return identity


def bounded_box(x0, y0, x1, y1, width, height):
    if width <= 0 or height <= 0:
        return None
    b = [round(max(0,min(1,v)), 5) for v in (x0/width,y0/height,x1/width,y1/height)]
    return b if b[2] > b[0] and b[3] > b[1] else None


PARKING_ROW = re.compile(r"^(?:regular|accessible|handicap(?:ped)?|accessible/handicap|loading zone|total(?: parking)? spaces?)\s*[:–-]?\s*(\d{1,5})\s*(?:spaces?|stalls?)?$",re.I)
TABLE_LABEL = re.compile(r"^(?:regular|accessible|handicap(?:ped)?|accessible/handicap|loading zone|total(?: parking)? spaces?)\s*[:–-]?$",re.I)


def lines_from_words(words, w, h):
    if len(words) > MAX_WORDS:
        raise ValueError("Page complexity limit")
    rows = []
    for word in sorted(words, key=lambda v:(v[1],v[0])):
        x0,y0,x1,y1,t = word
        if not t.strip() or y1 <= y0 or x1 <= x0:
            continue
        if not rows or y0 - rows[-1][0] > max(1.5,min(y1-y0, rows[-1][1]) * .43):
            rows.append((y0,y1-y0,[]))
        rows[-1][2].append(word)
    out = []
    def emit(group):
        if not group:
            return
        b = bounded_box(min(v[0] for v in group),min(v[1] for v in group),
                        max(v[2] for v in group),max(v[3] for v in group),w,h)
        if b:
            out.append((" ".join(v[4] for v in group)[:1000], b))
    for _,height,row in rows:
        col = []
        for word in sorted(row, key=lambda v:v[0]):
            if col and word[0] - col[-1][2] > max(w*.06,height*3):
                emit(col)
                col = []
            col.append(word)
        emit(col)
    joined = []
    for text,box in out:
        if joined and TABLE_LABEL.fullmatch(joined[-1][0].strip()) and re.fullmatch(r"\d{1,5}(?:\s+(?:spaces?|stalls?))?",text,re.I):
            prev,pbox=joined[-1]
            same_row=min(box[3],pbox[3])-max(box[1],pbox[1])>0
            if same_row and 0<=box[0]-pbox[2]<=.30:
                joined[-1]=(prev+" "+text,[pbox[0],min(box[1],pbox[1]),box[2],max(box[3],pbox[3])])
                continue
        joined.append((text,box))
    return joined


def ocr(img, tmp):
    if not shutil.which("tesseract"):
        return []
    image_path = tmp / "ocr-input.png"
    img.save(image_path)
    try:
        with (tmp / "ocr.tsv").open("wb") as out:
            done = subprocess.run(["tesseract",str(image_path),"stdout","--psm","11","tsv"],
                                  stdout=out, stderr=subprocess.DEVNULL, timeout=12)
        result = tmp / "ocr.tsv"
        if done.returncode or result.stat().st_size > 4_000_000:
            return []
        words = []
        with result.open(encoding="utf-8",errors="replace") as f:
            for row in csv.DictReader(f,delimiter="\t",quoting=csv.QUOTE_NONE):
                if row.get("level") != "5" or float(row.get("conf","-1")) < 35:
                    continue
                x,y,w,h = (int(row[k]) for k in ("left","top","width","height"))
                words.append((x,y,x+w,y+h,row.get("text","")))
        return lines_from_words(words, *img.size)
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return []


def plan_page(lines):
    labels = [t for t,_ in lines if len(t)<130]
    return any(PLAN.search(t) for t in labels) and not any(MAP.search(t) for t in labels)


def geometry(page, raster):
    # Isolated mode excludes the script directory; load only the adjacent, trusted helper.
    path = Path(__file__).resolve().with_name("depot_plan_geometry.py")
    spec = importlib.util.spec_from_file_location("depot_plan_geometry", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.find_plan_regions(page,raster)


def preview(img):
    view = img.convert("RGB")
    view.thumbnail((900,900))
    for quality in (74,54,38):
        b = BytesIO()
        view.save(b, format="JPEG", quality=quality, optimize=True)
        if b.tell() <= 175_000:
            return {"mimeType":"image/jpeg","data":base64.b64encode(b.getvalue()).decode("ascii")}
    return None


def page_result(num, dims, source, lines, job, *, pdf=None, img=None, image_budget=0):
    i = scope(lines,job)
    unresolved = {"page":num,"width":max(1,min(50000,round(dims[0]))),
                  "height":max(1,min(50000,round(dims[1]))),"source":source,"match":"unresolved","regions":[]}
    if i is None:
        return unresolved
    text, box = lines[i]
    if PRIVATE.search(text):
        return unresolved
    regions = [{"kind":"identity","box":box,"text":text[:250]}]
    if img is not None and plan_page(lines):
        regions.extend(geometry(pdf,img)[:4])
    contacts=contact_block(lines)
    for line_no,(text,box) in enumerate(lines):
        if line_no in contacts or PRIVATE.search(text):
            continue
        if PARKING_ROW.fullmatch(text.strip()):
            regions.append({"kind":"parking","text":text[:250],"box":box})
            continue
        searchable=unicodedata.normalize("NFKC",text)
        for kind, pattern in KINDS:
            if re.search(pattern,searchable,re.I):
                regions.append({"kind":kind,"text":text[:250],"box":box})
                break
        if len(regions)>=MAX_REGIONS:
            break
    out = {"page":num, "width":max(1,min(50000,round(dims[0]))),
           "height":max(1,min(50000,round(dims[1]))),"source":source,
           "match":"matched","regions":regions[:MAX_REGIONS]}
    if img is not None and job.get("allowPageImages") is True and image_budget > 0:
        thumb = preview(img)
        if thumb and len(thumb["data"]) <= image_budget:
            out["image"] = thumb
    return out


def drawing_needs_ocr(page,words,lines):
    """Find blocks dominated by embedded raster data, including tiled drawings."""
    if len(words)<6:
        return True
    if len(words)>1500 or any(MAP.search(t) for t,_ in lines):
        return False
    w,h=page.width,page.height
    images=page.images
    if not images or len(images)>400:
        return False
    def is_raster(x,y):
        return any(im["x0"]<=x<=im["x1"] and im["top"]<=y<=im["bottom"] for im in images)
    # A coordinate grid bounds the work for tiled scans without summing overlaps.
    points=[(w*(.15+i*.1),h*(.15+j*.1)) for i in range(8) for j in range(8)]
    if sum(is_raster(x,y) for x,y in points)<28:
        return False
    centers=[((v["x0"]+v["x1"])/2,(v["top"]+v["bottom"])/2) for v in words]
    return sum(1 for x,y in centers if .12*w<x<.88*w and .12*h<y<.88*h and is_raster(x,y))<=22


def combine_ocr(native,ocr_lines):
    by_text={}
    for text,box in native:
        by_text.setdefault(normal(text),[]).append(box)
    new=[]
    for text,box in ocr_lines:
        candidates=by_text.get(normal(text),())
        if not any(abs(other[1]-box[1])<.025 and min(other[2],box[2])>=max(other[0],box[0]) for other in candidates):
            new.append((text,box))
    return sorted(native+new,key=lambda line:(line[1][1],line[1][0])),bool(new)


def pdf_pages(path, job, tmp):
    import pdfplumber
    import pypdfium2 as pdfium
    returned = []
    budget = MAX_PREVIEWS
    ocr_deadline=time.monotonic()+70
    ocr_count=0
    with pdfplumber.open(path) as pdf, closing(pdfium.PdfDocument(str(path))) as render:
        count = len(pdf.pages)
        if not count or count>MAX_PAGES or len(render)!=count:
            raise ValueError("Page count outside bounds")
        # End sheets commonly carry usage and reproduction terms; inspect the last
        # sheet first so a rasterized notice gets the same OCR budget as the cover.
        for i in dict.fromkeys([count-1,*range(count)]):
            page=pdf.pages[i]
            w,h = page.width,page.height
            if min(w,h)<=0 or max(w,h)>50000 or len(page.chars)>180_000:
                continue
            words = page.extract_words() or []
            lines = lines_from_words([(v["x0"],v["top"],v["x1"],v["bottom"],v["text"]) for v in words],w,h)
            # Native PDF word order and visual reading order may differ.
            if job.get("allowRestrictedFacts") is not True and rights_restricted(" ".join(v["text"] for v in words)):
                raise SourceRightsHold(count)
            enforce_rights(lines,count,job)
            source = "text"
            needs_ocr = (ocr_count<15 and time.monotonic()<ocr_deadline and drawing_needs_ocr(page,words,lines))
            eligible = scope(lines,job) is not None
            img = None
            if needs_ocr or (eligible and (job.get("allowPageImages") or plan_page(lines))):
                obj = render[i]
                try:
                    scale = min(2.5,2000 / max(w,h))
                    bm = obj.render(scale=scale)
                    try:
                        img = bm.to_pil().convert("RGB")
                    finally:
                        bm.close()
                finally:
                    obj.close()
            if needs_ocr and img is not None:
                ocr_count+=1
                scanned=ocr(img,tmp)
                enforce_rights(scanned,count,job)
                lines,added=combine_ocr(lines,scanned)
                enforce_rights(lines,count,job)
                if added:
                    source="ocr"
                elif not words:
                    source="image"
            evidence = page_result(i+1,(w,h),source,lines,job,pdf=page,img=img,image_budget=budget)
            if img:
                img.close()
            page.close()
            if evidence:
                returned.append(evidence)
                budget -= len(evidence.get("image",{}).get("data",""))
    return count,returned


def extract_source(tmp, mime, job):
    original = tmp / "original"
    if mime=="application/pdf":
        count, pages = pdf_pages(original,job,tmp)
    elif mime.startswith("image/"):
        with Image.open(original) as img:
            if img.width*img.height > Image.MAX_IMAGE_PIXELS or getattr(img,"n_frames",1)!=1:
                raise ValueError("Unsupported image dimensions")
            img.load()
            img.thumbnail((2200,2200))
            lines = ocr(img,tmp)
            enforce_rights(lines,1,job)
            pg = page_result(1,img.size,"ocr" if lines else "image",lines,job,img=img,image_budget=MAX_PREVIEWS)
        count,pages = 1,[pg] if pg else []
    else:
        raw = original.read_text(encoding="utf-8-sig").split("\f")
        count,pages = len(raw),[]
        if count>MAX_PAGES:
            raise ValueError("Page count outside bounds")
        if job.get("allowRestrictedFacts") is not True and any(rights_restricted(text) for text in raw):
            raise SourceRightsHold(count)
        for n,page in enumerate(raw):
            rows = page.splitlines()
            if len(rows)>5000:
                continue
            h=max(1,len(rows)*20)
            lines=[(t[:1000],[0,i*20/h,1,(i+1)*20/h]) for i,t in enumerate(rows) if t.strip()]
            pg = page_result(n+1,(1000,h),"text",lines,job)
            if pg:
                pages.append(pg)
    matched = [p for p in pages if p["match"] == "matched"]
    unresolved = [p for p in pages if p["match"] == "unresolved"]
    retained = sorted((matched + unresolved)[:MAX_RETURNED], key=lambda p:p["page"])
    if not matched:
        return {"status":"needs_review","pageCount":count,"pages":retained,"reason":"No page independently confirmed the offered premises."}
    return {"status":"extracted","pageCount":count,"pages":retained}


def extract(tmp,mime,job):
    try:
        return extract_source(tmp,mime,job)
    except SourceRightsHold as held:
        return {"status":"needs_review","reason":RIGHTS_HOLD,"pageCount":held.count,"pages":[]}


if __name__=="__main__":
    folder = Path(sys.argv[1])
    result = extract(folder,sys.argv[2],json.loads((folder/"meta").read_text()))
    (folder/"result").write_text(json.dumps(result,separators=(",",":")))
