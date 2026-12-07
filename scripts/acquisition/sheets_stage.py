"""Convert private Google Sheets snapshots into a repeatable acquisition import.

Run with python3 scripts/acquisition/sheets_stage.py --help. The source register
and raw snapshots live outside the checkout. This command never writes to Drive
or posts to an application. Source dates, text and cell evidence remain private.
"""

import argparse
from collections import Counter, defaultdict
import hashlib
import json
import os
from pathlib import Path
from shutil import rmtree
import re
import tempfile
import unicodedata


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False,
                                     separators=(",", ":")).encode()).hexdigest()


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def dump(path, rows, lines=False):
    with path.open("w", encoding="utf-8") as out:
        if lines:
            for row in rows:
                out.write(json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n")
        else:
            json.dump(rows, out, ensure_ascii=False, indent=2)
            out.write("\n")


def label(value):
    return " ".join(str(value or "").split()).rstrip(":")


def normalized(value):
    return unicodedata.normalize("NFKC", label(value)).casefold()


def unpack_columns(raw):
    """Rows always start at A1 in this snapshot format. Keep native cell coordinates."""
    if len(raw["ranges"]) != 1:
        raise ValueError("Expected one complete A1 snapshot per sheet")
    block = raw["ranges"][0]
    if not re.search(r"!\$?A\$?1:", block["range"], re.IGNORECASE):
        raise ValueError("Expected an A1-based sheet capture")
    headers = None
    address_col = None
    result = []
    seen_originals = Counter()
    for i, row in enumerate(block["values"], start=1):
        row = row or []
        if headers is None:
            names = [label(s) for s in row]
            match = next((k for k, s in enumerate(names) if normalized(s) in
                          {"address", "address / site name", "site name / address"}), None)
            if match is None:
                continue
            headers = []
            for idx, name in enumerate(names):
                name = name or f"Column {idx+1}"
                seen_originals[name] += 1
                headers.append(name if seen_originals[name] == 1 else f"{name} [{seen_originals[name]}]")
            address_col = match
            continue
        address = row[address_col] if address_col < len(row) else None
        if not label(address):
            continue
        # Some legacy trackers put section titles such as a map link among the rows.
        fields = {h: str(v).strip() for h, v in zip(headers, row) if v is not None and str(v).strip()}
        result.append((i, address_col, fields, str(address).strip()))
    return headers, result


def column_letter(index):
    index += 1
    out = ""
    while index:
        index, mod = divmod(index-1, 26)
        out = chr(65+mod) + out
    return out


def column_index(key):
    n = 0
    for letter in key:
        n = n * 26 + ord(letter)-64
    return n-1


def row_cell_evidence(block):
    by_row = defaultdict(dict)
    for addr, details in (block.get("cellData") or block.get("cellMetadata") or {}).items():
        m = re.fullmatch(r"([A-Z]+)(\d+)", addr)
        if not m:
            raise ValueError(f"Invalid cell address {addr!r}")
        by_row[int(m[2])][m[1]] = dict(details)
    for r, row in enumerate(block.get("formulas") or [], 1):
        for c, formula in enumerate(row or []):
            if formula:
                by_row[r].setdefault(column_letter(c), {})["formula"] = formula
    return by_row


def is_label_or_placeholder(address, fields):
    """Keep template/index rows and navigation labels out of lead counts."""
    text = normalized(address)
    return (text in {"address", "site name", "site name / address"} or
            (len(fields) <= 3 and
             (text in {"map", "map link", "google maps", "map of sites"} or
              bool(re.fullmatch(r"(?:q[1-4]\s+)?(?:google )?maps?(?:\s+links?)?", text)))))


def key_for(sheet, fields, address):
    native = fields.get("Site ID") or fields.get("Index")
    namespace = f"{sheet['spreadsheetId']}:{sheet['sheetId']}"
    if native:
        return namespace + ":id:" + str(native), True
    return namespace + ":address:" + digest(normalized(address)), False


def limit_text(text, units):
    # The API measures JavaScript UTF-16 units, including two units per astral character.
    return str(text or "").replace("\0", "").encode("utf-16-le")[:units*2].decode("utf-16-le", errors="ignore").strip()


def document_link_facts(headers, cells, facts):
    """Carry links from document fields into the restricted source packet."""
    from depot_document_register import field_urls
    collected = set()
    for index, label in enumerate(headers):
        if not re.search(r"\b(?:flyers?|brochures?|attachments?|(?:site|floor)[ -]?plans?|offering memorandum|property documents?)\b", label, re.I):
            continue
        cell = cells.get(column_letter(index), {})
        # Only URLs retained in the source fact are already visible to document discovery.
        # Display text from a formula is excluded from facts, even when it is the URL itself.
        visible_urls = {url.rstrip(".:)]}") for url in
                        re.findall(r'https://[^\s<>"|,;]+', facts.get(limit_text(label, 100), ""), re.I)}
        links = set(field_urls(cell))
        formula = cell.get("formula")
        if isinstance(formula, str):
            linked = re.match(r'^=\s*HYPERLINK\(\s*"(https://[^"]+)"', formula, re.I)
            if linked:
                links.add(linked[1])
        for url in links:
            # Long or ambiguous entries remain in the exact-cell capture for reconciliation.
            if (url.startswith("https://") and len(url) <= 2000
                    and not re.search(r"[\s\x00-\x1f]", url) and url not in visible_urls):
                collected.add(url)
    return {f"Flyer document link {i}": url for i, url in enumerate(sorted(collected), 1)}


def make_feed(sheet, evidence, headers):
    facts = {}
    calculated = []
    for i, name in enumerate(headers):
        value = evidence["fields"].get(name)
        if value is None:
            continue
        cell = evidence["cells"].get(column_letter(i), {})
        if cell.get("formula") or (cell.get("effectiveValue") or {}).get("errorValue") or cell.get("error"):
            calculated.append(name)
            continue
        facts[limit_text(name, 100)] = limit_text(value, 2000)
    for label, url in document_link_facts(headers, evidence["cells"], facts).items():
        facts.setdefault(label, url)
    # Formula outputs, currency conversions and spreadsheet errors remain in the
    # full evidence archive alongside formulas. Only source-entered facts are served.
    if calculated:
        facts["Derived fields in original sheet"] = limit_text(", ".join(calculated), 2000)
    fields = evidence["fields"]
    notes = [fields[k] for k in ("Site Notes", "Additional Site Details", "Reason for Status", "Reason", "Status")
             if fields.get(k)]
    use = fields.get("Site Type") or fields.get("Intended Use") or ""
    # Archived/drop states in the source are assertions, not new platform decisions.
    return {"sourceSystem": "sheets", "sourceKey": evidence["sourceKey"], "revision": evidence["revision"],
            "sourceUrl": sheet["sheetUrl"], "observedAt": sheet["capturedAt"],
            **({"sourceUpdatedAt": sheet["sourceModifiedAt"]} if sheet.get("sourceModifiedAt") else {}),
            "market": evidence["market"], "siteName": limit_text(evidence["address"], 400),
            "address": limit_text(evidence["address"], 1000), "sourceText": limit_text("\n".join(notes), 8000),
            "uses": [limit_text(use, 120)] if use else [], "facts": facts, "recordKind": "lead"}


def applicable_snapshot(sheet):
    return (sheet["kind"] in {"regional-current", "regional-archive"} or
            (sheet["kind"] == "regional-supplement" and
             normalized(sheet["sheetTitle"]) in {"car wash", "candidates for new platform"}))


def stage(root, register_file):
    register = read_json(register_file)
    entries = {r["id"]: r for r in register["sources"] if r.get("id")}
    raw_pointer = root / "RAW_CURRENT"
    raw_directory = root / "raw"
    if raw_pointer.exists():
        generation = raw_pointer.read_text().strip()
        if not re.fullmatch(r"[0-9a-f]{32}",generation):
            raise ValueError("Invalid raw snapshot pointer")
        raw_directory = root / "captures" / generation / "raw"
    rows, snapshots, exceptions, other_evidence = [], [], [], []
    kinds = Counter()
    stable_keys = Counter()
    for path in sorted(raw_directory.glob("*/*.json")):
        sheet = read_json(path)
        entry = entries.get(sheet["spreadsheetId"])
        if not entry or entry["availability"] != "in-scope":
            raise ValueError("Unregistered or out-of-scope source snapshot")
        if str(sheet["sheetId"]) != path.stem or sheet["spreadsheetId"] != path.parent.name:
            raise ValueError("Snapshot identifier mismatch")
        market = entry.get("market")
        if market == "per-tab":
            market = sheet["sheetTitle"]
        block = sheet["ranges"][0]
        snapshot = {"source":entry["name"], "market":market, "file":str(path.relative_to(root)), "spreadsheetId":sheet["spreadsheetId"],
                    "sheetId":sheet["sheetId"], "sheetTitle":sheet["sheetTitle"], "kind":sheet["kind"],
                    "sourceUrl":sheet["sheetUrl"], "sourceModifiedAt":sheet.get("sourceModifiedAt"),
                    "capturedAt":sheet["capturedAt"], "sha256":hashlib.sha256(path.read_bytes()).hexdigest()}
        snapshots.append(snapshot)
        kinds[sheet["kind"]] += 1
        if not applicable_snapshot(sheet):
            if sheet["kind"] == "rag" and sheet["sheetTitle"] == "Change Log":
                for i, row in enumerate(block["values"][1:],2):
                    if any(row or []):
                        other_evidence.append({"eventType":"reported-field-change",
                            "sourceUrl":sheet["sheetUrl"]+f"&range=A{i}", "revision":digest(row),
                            "fields":dict(zip(block["values"][0],row))})
            continue
        headers, source_rows = unpack_columns(sheet)
        if not headers:
            raise ValueError(f"Unknown regional sheet layout in {path.name}")
        cell_evidence = row_cell_evidence(block)
        for i, address_col, fields, address in source_rows:
            url = sheet["sheetUrl"] + f"&range={column_letter(address_col)}{i}"
            if is_label_or_placeholder(address, fields):
                exceptions.append({"reason":"section-or-map-label","sourceUrl":url})
                continue
            key, native = key_for(sheet, fields, address)
            role = "candidate" if sheet["kind"]=="regional-current" or sheet["sheetTitle"]=="Car Wash" else "historical"
            cells = cell_evidence.get(i, {})
            # Revision is independent of capture timestamp, sheet sort order, and computed age.
            # User-entered formulas and hyperlink/note changes remain observable.
            original = {}
            for j,h in enumerate(headers):
                c=cells.get(column_letter(j), {})
                if c.get("formula"):
                    c={k:v for k,v in c.items() if k not in {"effectiveValue","error"}}
                    original[h]={"formula":c}
                elif h in fields or c:
                    original[h]={"value":fields.get(h),"cell":c}
            ev={"sourceKey":key, "revision":digest(original),"kind":sheet["kind"],"role":role,
                "market":market,"address":address,"row":i,"sourceUrl":url,"snapshot":snapshot["file"],
                "nativeId":native,"fields":fields,"cells":cells,"capturedAt":sheet["capturedAt"]}
            record = make_feed(sheet,ev,headers) if role=="candidate" else None
            if record:
                mapped = {k:v for k,v in record.items() if k not in {"sourceUpdatedAt","observedAt","revision"}}
                ev["revision"] = record["revision"] = digest([original,mapped])
            rows.append((ev,record))
            if role=="candidate":
                stable_keys[key]+=1
    if not snapshots:
        raise ValueError("No source snapshots found")
    # Keep every record with a colliding native key for review; never publish one by accident.
    feed, current = [], defaultdict(list)
    for evidence, record in rows:
        if record is None:
            continue
        if stable_keys[evidence["sourceKey"]]>1:
            exceptions.append({"reason":"duplicate-candidate-key", "sourceUrl":evidence["sourceUrl"],
                               "sourceKey":evidence["sourceKey"]})
            continue
        feed.append(record)
        current[(evidence["snapshot"].split("/")[-2],evidence["market"],normalized(evidence["address"]))].append(record["sourceKey"])
    history = []
    history_import = []
    for ev, record in rows:
        if record is None:
            matches=current[(ev["snapshot"].split("/")[-2],ev["market"],normalized(ev["address"]))]
            history.append({"sourceUrl":ev["sourceUrl"],"sourceKey":ev["sourceKey"],"revision":ev["revision"],
                            "addressMatches":matches, "state":("unique-address-match" if len(matches)==1 else
                                    "multiple-address-matches" if matches else "unmatched")})
            history_import.append({**history[-1],"evidenceId":digest([ev["sourceKey"],ev["revision"],ev["sourceUrl"]]),
                "kind":ev["kind"],"observedAt":ev["capturedAt"],"fields":ev["fields"]})
    observed_ids = {s["spreadsheetId"] for s in snapshots}
    expected_tabs = {(e["id"],int(t["id"])) for e in entries.values() if e["availability"]=="in-scope"
                     for t in e.get("tabs",[])}
    observed_tabs = {(s["spreadsheetId"],s["sheetId"]) for s in snapshots}
    missing = expected_tabs - observed_tabs
    if missing or any(e["id"] not in observed_ids for e in entries.values() if e["availability"]=="in-scope"):
        raise ValueError("Incomplete capture. The previous staging generation is retained.")
    for workbook_id, tab_id in sorted(observed_tabs-expected_tabs):
        exceptions.append({"reason":"unregistered-tab","sourceUrl":entries[workbook_id]["url"],"sheetId":tab_id})
    for entry in entries.values():
        if entry["availability"] == "access-unavailable" or (
                entry["availability"] == "in-scope" and entry["id"] not in observed_ids):
            exceptions.append({"reason":"access-unavailable" if entry["availability"]=="access-unavailable" else
                                    "missing-snapshot","sourceUrl":entry["url"]})
    counts={"sourceWorkbooks":len(observed_ids),"tabs":len(snapshots),"tabKinds":dict(kinds),
            "currentRows":sum(ev["kind"]=="regional-current" for ev,_ in rows),
            "archiveRows":sum(ev["kind"]=="regional-archive" for ev,_ in rows),
            "supplementRows":sum(ev["kind"]=="regional-supplement" for ev,_ in rows),
            "importCandidates":len(feed),"historyReconciliation":dict(Counter(z["state"] for z in history)),
            "regionalCurrentByMarket":dict(sorted(Counter(ev["market"] for ev,_ in rows if ev["kind"]=="regional-current").items())),
            "ragChangeEvents":len(other_evidence),"exceptions":dict(Counter(e["reason"] for e in exceptions))}
    # Immutable staging generations: atomically switch CURRENT only after every output succeeds.
    run_id=digest({"adapter":2,"register":register,"snapshots":snapshots,"counts":counts,
                   "adapterCode":hashlib.sha256(Path(__file__).read_bytes()).hexdigest()})
    runs=root/"runs"
    runs.mkdir(exist_ok=True)
    final=runs/run_id
    if not final.exists():
        temp=Path(tempfile.mkdtemp(prefix=".stage-",dir=runs))
        try:
            previous = {}
            pointer = root / "CURRENT"
            if pointer.exists():
                previous_run = pointer.read_text().strip()
                if not re.fullmatch(r"[0-9a-f]{64}",previous_run):
                    raise ValueError("Invalid previous import pointer")
                previous_feed = runs / previous_run / "import-records.jsonl"
                with previous_feed.open(encoding="utf-8") as previous_rows:
                    for line in previous_rows:
                        record = json.loads(line)
                        previous[record["sourceKey"]] = record["revision"]
            new = {r["sourceKey"]:r["revision"] for r in feed}
            changes = [{"sourceKey":k, "oldRevision":previous.get(k), "newRevision":new.get(k),
                        "change":"added" if k not in previous else "missing-from-source" if k not in new else "revised"}
                       for k in sorted(previous.keys() | new.keys()) if previous.get(k)!=new.get(k)]
            dump(temp/"source-changes.jsonl",changes,True)
            dump(temp/"import-records.jsonl",feed,True)
            spool = temp / "records"
            spool.mkdir()
            for record in feed:
                key=digest([record["sourceSystem"],record["sourceKey"],record["revision"]])
                dump(spool/(key+".json"),record)
            dump(temp/"row-evidence.jsonl",(ev for ev,_ in rows),True)
            dump(temp/"historical-matches.jsonl",history,True)
            dump(temp/"historical-import.jsonl",history_import,True)
            dump(temp/"change-events.jsonl",other_evidence,True)
            dump(temp/"exceptions.jsonl",exceptions,True)
            dump(temp/"manifest.json",{"runId":run_id,"counts":counts,"snapshots":snapshots})
            try: temp.rename(final)
            except OSError:
                if not final.is_dir(): raise
        finally:
            if temp.exists(): rmtree(temp)
    with tempfile.NamedTemporaryFile(mode="w",dir=root,delete=False) as t:
        t.write(run_id+"\n")
    os.replace(t.name,root/"CURRENT")
    return counts


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--private-dir", type=Path, required=True, help="Private directory containing raw/<spreadsheetId>/<sheetId>.json and source-register.json")
    args=parser.parse_args()
    root=args.private_dir.resolve()
    if root.is_relative_to(Path(__file__).resolve().parents[2]):
        parser.error("The import directory must be outside the repository.")
    os.umask(0o077)
    from sync_intake import lock
    with lock(root):
        print(json.dumps(stage(root, root/"source-register.json"), sort_keys=True))


if __name__=="__main__":
    main()
