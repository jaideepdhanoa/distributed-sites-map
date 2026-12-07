"""Apply independently reviewed publisher pages through the release-pinned private depot API.

Use resolve for a private source-key inventory. Prepare pins the native revision, premises,
original checksum and page sizes without a production write. Supply originalSha256 from
independent review, or originalFile pointing to its independently opened owner-only copy.
Configure DEPOT_DOCUMENT_PUBLISHER_HOSTS for the permitted publishers. Apply and verify use the
prepared file and an owner-only receipt journal. Apply again after the scheduled worker
finishes extraction or a transport interruption. Only aggregate counts reach stdout.
"""
import argparse
from collections import Counter
from contextlib import contextmanager
import fcntl
import hashlib
import json
import math
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile
from uuid import UUID

from depot_document_worker import MAX_BYTES, Receipt, api, download, limits, private_read, private_token, sniff

HASH = re.compile(r"[0-9a-f]{64}\Z")
SOURCES = {"sheets", "asana", "manual", "gmail"}
KINDS = {"identity", "plan", "parking", "service", "power", "access", "charging"}


class Hold(ValueError):
    """Safe category suitable for the aggregate receipt."""


def check(ok, category):
    if not ok:
        raise Hold(category)


def key(record):
    return record["sourceSystem"], record["sourceKey"]


def digest(data):
    return hashlib.sha256(data).hexdigest()


def encoded(obj):
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()


def identifier(value):
    try:
        return str(UUID(value)) == value
    except (TypeError, ValueError, AttributeError):
        return False


def private_bytes(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(fd, "rb") as handle:
        meta = os.fstat(handle.fileno())
        check(stat.S_ISREG(meta.st_mode) and meta.st_uid == os.getuid() and not meta.st_mode & 0o077, "input_permissions")
        data = handle.read(MAX_BYTES + 1)
        check(len(data) <= MAX_BYTES, "original_too_large")
        return data


def atomic_private(path, obj):
    path = Path(path)
    if path.is_symlink():
        raise Hold("output_permissions")
    if path.exists():
        private_read(path, 8_000_000)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as handle:
        staging = Path(handle.name)
        try:
            os.fchmod(handle.fileno(), 0o600)
            handle.write(encoded(obj) + b"\n")
            handle.flush()
            os.fsync(handle.fileno())
            os.replace(staging, path)
            directory = os.open(path.parent, os.O_RDONLY)
            try:
                os.fsync(directory)
            finally:
                os.close(directory)
        finally:
            staging.unlink(missing_ok=True)


@contextmanager
def exclusive(path):
    fd = os.open(str(path) + ".lock", os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "r+") as lock:
        meta = os.fstat(lock.fileno())
        check(stat.S_ISREG(meta.st_mode) and meta.st_uid == os.getuid() and not meta.st_mode & 0o077, "output_permissions")
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def read_manifest(path):
    obj = json.loads(private_read(path, 8_000_000))
    check(obj.get("version") == 1 and isinstance(obj.get("records"), list) and 1 <= len(obj["records"]) <= 200, "manifest")
    for r in obj["records"]:
        check(isinstance(r, dict) and r.get("sourceSystem") in SOURCES and isinstance(r.get("sourceKey"), str) and r["sourceKey"].strip(), "source_key")
    return obj


def resolve(call, records):
    selectors = list(dict.fromkeys(key(r) for r in records))
    response = call({"action": "resolve", "sources": [dict(sourceSystem=s, sourceKey=k) for s, k in selectors]})
    sources = response["sources"]
    found = {key(s): s for s in sources}
    check(len(found) == len(sources) and set(found).issubset(selectors), "source_response")
    return found


def canonical(text):
    return " ".join(str(text or "").casefold().split())


def bind(record, live, require_pin):
    expected = record.get("expectedSource", {})
    check(live and identifier(live.get("siteId")) and live.get("revision"), "source_missing")
    check(expected.get("address") or expected.get("siteName"), "premises_missing")
    for field in ("address", "siteName", "market"):
        if expected.get(field):
            check(canonical(expected[field]) == canonical(live.get(field)), "premises_changed")
    for field in ("revision", "siteId"):
        if require_pin or expected.get(field):
            check(expected.get(field) == live.get(field), "source_changed")


def original_dimensions(data, pages):
    # Parse the independently retrieved PDF in a bounded child without provider credentials.
    script = ("import json,sys,pdfplumber\n"
              "with pdfplumber.open(sys.argv[1]) as pdf:\n"
              " nums=json.loads(sys.argv[2]); print(json.dumps({str(n):[round(pdf.pages[n-1].width),"
              "round(pdf.pages[n-1].height)] for n in nums if 1<=n<=len(pdf.pages)}))")
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "original.pdf"
        path.write_bytes(data)
        command = [sys.executable, "-I", "-c", script, str(path), json.dumps(pages)]
        result = subprocess.run(command, env={"PATH": os.defpath, "HOME": folder, "TMPDIR": folder}, cwd=folder,
                                preexec_fn=limits, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=105)
        check(result.returncode == 0 and len(result.stdout) < 8000, "original_dimensions")
        return json.loads(result.stdout)


def reviewed_pages(rows, sizes):
    check(isinstance(rows, list) and 1 <= len(rows) <= 32, "pages")
    result, seen = [], set()
    for page in rows:
        n = page.get("page")
        check(type(n) is int and 1 <= n <= 5000 and n not in seen, "page_number")
        seen.add(n)
        dims = sizes.get(str(n))
        check(isinstance(dims, list) and len(dims) == 2 and all(type(v) is int and 0 < v <= 50000 for v in dims), "original_dimensions")
        check(all(field not in page or page[field] == size for field, size in zip(("width", "height"), dims)), "page_dimension_changed")
        rationale = page.get("rationale")
        regions = page.get("regions")
        check(isinstance(rationale, str) and 0 < len(rationale.strip()) <= 1200 and isinstance(regions, list) and 1 <= len(regions) <= 50, "page_evidence")
        for region in regions:
            box = region.get("box")
            check(region.get("kind") in KINDS and isinstance(region.get("text"), str) and 0 < len(region["text"].strip()) <= 2200, "region_evidence")
            check(isinstance(box, list) and len(box) == 4 and all(type(v) in (int, float) and math.isfinite(v) and 0 <= v <= 1 for v in box)
                  and box[0] < box[2] and box[1] < box[3], "region_bounds")
        result.append({"page": n, "width": dims[0], "height": dims[1], "rationale": rationale.strip(),
                       "regions": [{"kind": r["kind"], "text": r["text"].strip(), "box": r["box"]} for r in regions]})
    return result


def check_original(r, folder, read_original=download, dimensions=original_dimensions):
    sha = r.get("originalSha256")
    if r.get("originalFile"):
        try:
            independently_opened = private_bytes(folder / r["originalFile"])
        except OSError as err:
            raise Hold("independent_original_unavailable") from err
        signed = digest(independently_opened)
        check(sha is None or sha == signed, "original_checksum_changed")
        sha = signed
    check(isinstance(sha, str) and HASH.fullmatch(sha), "independent_original_required")
    check(isinstance(r.get("rightsBasis"), str) and r["rightsBasis"].strip(), "rights_missing")
    locator = r["locator"]
    try:
        data, declared = read_original({"locator": locator, "locatorHash": digest(locator.encode()), "rightsBasis": r["rightsBasis"], "accessMode": "registered"})
    except Receipt as err:
        raise Hold("publisher_unavailable") from err
    check(digest(data) == sha, "original_checksum_changed")
    try:
        check(sniff(data, declared) == "application/pdf", "original_not_pdf")
    except Receipt as err:
        raise Hold("original_not_pdf") from err
    rows = r.get("pages")
    check(isinstance(rows,list) and 1 <= len(rows) <= 32 and all(isinstance(p,dict) and type(p.get("page")) is int and 1 <= p["page"] <= 5000 for p in rows), "pages")
    try:
        sizes = dimensions(data, [p["page"] for p in rows])
    except (subprocess.TimeoutExpired, OSError) as err:
        raise Hold("original_dimensions") from err
    return sha, reviewed_pages(r["pages"], sizes)


def registration(r):
    fields = ("sourceSystem","sourceKey","sourceCell","locator","title","sourceDate","matchBasis","rightsBasis")
    check(all(isinstance(r.get(k),str) and r[k].strip() for k in fields), "registration")
    check(r["locator"].startswith("https://") and r.get("origin","publisher") == "publisher", "publisher_required")
    for field in ("allowPageImages","allowSharedProperty","allowProject"):
        check(r.get(field,False) is False, "unrequested_grant")
    return {**{k:r[k] for k in fields}, "origin":"publisher","revision":r["expectedSource"]["revision"],
            "allowPageImages":False,"allowSharedProperty":False,"allowProject":False}


def prepared(r, live, folder, original=check_original):
    bind(r, live, False)
    sha, pages = original(r, folder)
    expected = {k: live[k] for k in ("revision","siteId","address","siteName","market") if live.get(k)}
    check(isinstance(r.get("reviewer"), str) and 0 < len(r["reviewer"].strip()) <= 140, "reviewer")
    result = {**r, "expectedSource":expected, "originalSha256":sha, "pages":pages, "reviewer":r["reviewer"].strip()}
    result.pop("originalFile", None)
    registration(result)
    return result


def document(call, job_id, required):
    rows = call({"action":"inspect","jobIds":[job_id]})["documents"]
    check(len(rows) <= 1 and all(d["jobId"] == job_id for d in rows), "inspect_response")
    if not rows or not rows[0].get("sha256") or not rows[0].get("resultId"):
        raise Hold("no_current_extraction")
    d = rows[0]
    check(d["revision"] == required["expectedSource"]["revision"] and d["siteId"] == required["expectedSource"]["siteId"],
          "source_changed")
    check(d.get("origin") == "publisher" and d.get("matchBasis") == required["matchBasis"], "offer_binding")
    check(d["sha256"] == required["originalSha256"] and identifier(d["resultId"]), "extraction_checksum_changed")
    return d


def matches(doc, pages):
    extracted = {p["page"]:p for p in doc.get("pages") or []}
    for page in pages:
        actual = extracted.get(page["page"])
        if not actual or actual.get("match") != "matched" or actual.get("reviewRationale") != page["rationale"]:
            return False
        if [actual.get("width"),actual.get("height")] != [page["width"],page["height"]]:
            return False
        if any(not any(y.get("basis") == "reviewed" and all(y.get(k) == region[k] for k in ("kind","text","box"))
                       for y in actual.get("regions",[])) for region in page["regions"]):
            return False
    return True


def advance(r, live, receipt, save, call, folder, readonly=False, original=check_original):
    bind(r, live, True)
    sha, pages = original(r, folder)
    check(sha == r.get("originalSha256") and pages == r["pages"], "original_changed")
    reg = registration(r)
    if not receipt.get("jobId"):
        check(not readonly, "registration_needed")
        response = call({"action":"register","records":[reg]})
        check(response.get("registered") == 1 and response.get("held") == 0 and len(response["ids"]) == 1
              and identifier(response["ids"][0]), "registration_held")
        receipt.update(jobId=response["ids"][0])
        save()
    doc = document(call, receipt["jobId"], r)
    if receipt.get("resultId"):
        check(matches(doc, pages) and doc["resultId"] == receipt["resultId"], "review_result_changed")
    else:
        check(not readonly, "review_receipt_needed")
        before = receipt.setdefault("expectedResultId", doc["resultId"])
        # When a prior write was interrupted the original command must be replayed.
        # Only the server can confirm that the reviewer and immutable result also agree.
        if before != doc["resultId"]:
            check(matches(doc, pages), "review_result_changed")
        for p in pages:
            stored = next((x for x in doc.get("pages") or [] if x["page"] == p["page"]), None)
            if stored:
                check((stored["width"],stored["height"]) == (p["width"],p["height"]), "page_dimension_changed")
                check(not stored.get("reviewRationale") or stored["reviewRationale"] == p["rationale"],"prior_review_changed")
        save()  # Durable optimistic revision before the potentially interrupted write.
        answer = call({"action":"reviewPages","jobId":receipt["jobId"],"revision":reg["revision"],"expectedResultId":before,
                       "sha256":sha,"reviewer":r["reviewer"],"pages":pages})
        check(identifier(answer.get("resultId")), "review_response")
        doc = document(call, receipt["jobId"], r)
        check(doc["resultId"] == answer["resultId"] and matches(doc,pages), "readback_mismatch")
    receipt.update(resultId=doc["resultId"],verifiedPages=len(pages),verifiedRegions=sum(len(p["regions"]) for p in pages))
    save()
    return receipt["verifiedPages"],receipt["verifiedRegions"]


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("resolve","prepare","apply","verify"))
    parser.add_argument("--manifest", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path, help="Private resolved/prepared file, or receipt journal for apply/verify")
    parser.add_argument("--release", required=True)
    parser.add_argument("--token-file", required=True, type=Path, help="Owner-only baseline operator token")
    args = parser.parse_args()
    check(re.fullmatch(r"[0-9a-f]{40}",args.release), "release")
    check(args.manifest.resolve() != args.output.resolve(), "output_is_input")
    token = private_token(args.token_file)
    check(token and args.token_file.resolve() != args.output.resolve(), "operator_token")
    manifest = read_manifest(args.manifest)
    records = manifest["records"]
    call = lambda body: api(token,args.release,body)
    found = resolve(call,records)
    totals = Counter()
    with exclusive(args.output):
        if args.command in ("prepare","resolve") and args.output.exists():
            previous = json.loads(private_read(args.output,8_000_000))
            check(previous.get("operation")==args.command and previous.get("manifestHash")==digest(encoded(manifest)), "output_in_use")
        if args.command == "resolve":
            atomic_private(args.output, {"version":1,"operation":"resolve","manifestHash":digest(encoded(manifest)),"release":args.release,"sources":list(found.values())})
            totals.update(resolved=len(found),unresolved=len(set(map(key,records))-found.keys()))
        elif args.command == "prepare":
            ready = []
            held = []
            for r in records:
                try:
                    ready.append(prepared(r,found.get(key(r)),args.manifest.parent))
                except Hold as e:
                    held.append({"sourceSystem":key(r)[0],"sourceKey":key(r)[1],"reason":str(e)})
                    totals[str(e)] += 1
            atomic_private(args.output, {"version":1,"operation":"prepare","manifestHash":digest(encoded(manifest)),"records":ready,"held":held})
            totals.update(prepared=len(ready),held=len(held))
        else:
            identities = [(*key(r), r.get("sourceCell"),r.get("locator")) for r in records]
            check(len(set(identities)) == len(records), "duplicate_registration")
            totals["held"] += len(manifest.get("held", []))
            fingerprint = digest(encoded(manifest))
            journal = json.loads(private_read(args.output,8_000_000)) if args.output.exists() else {"version":1,"manifestHash":fingerprint,"entries":{}}
            check(journal.get("version")==1 and journal.get("manifestHash")==fingerprint and isinstance(journal.get("entries"),dict),"receipt_manifest_changed")
            save=lambda: atomic_private(args.output,journal)
            for r in records:
                ref = digest(encoded([*key(r), r["sourceCell"],r["locator"]]))
                receipt = journal["entries"].setdefault(ref,{})
                receipt["release"]=args.release
                try:
                    count, regions = advance(r,found.get(key(r)),receipt,save,call,args.manifest.parent,args.command=="verify")
                    receipt["state"]="verified"
                    totals.update(verified=1,pages=count,regions=regions)
                except Hold as e:
                    receipt["state"]=str(e)
                    totals.update(held=1)
                    totals[str(e)]+=1
                save()
    print(json.dumps(totals,sort_keys=True))
    return 2 if totals.get("held") or totals.get("unresolved") else 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        sys.exit("Private review operation did not complete. Resume with the same manifest and private receipt.")
