"""Incrementally stage registered regional trackers using existing connected-account reads."""
import argparse
import json
import os
from pathlib import Path
import re
import sys
import tempfile

from sheets_capture import compact_grid
from sheets_stage import stage as normalize_book
from sync_intake import digest, load, lock, now, protected_path, read_or, save


def feed(path):
    with path.open() as stream:
        for line in stream:
            yield json.loads(line)


def permitted(root):
    register = load(root / "sheets/source-register.json")
    books = {}
    for entry in register["sources"]:
        if entry["availability"] != "in-scope" or entry["role"] != "regional":
            continue
        # The historical corpus is sealed. Only explicitly admitted candidate tabs are live.
        tabs = [t for t in entry["tabs"] if t["kind"] == "regional-current" or
                (t["kind"] == "regional-supplement" and t["title"] == "Car Wash")]
        if tabs:
            books[entry["id"]] = {**entry, "tabs": tabs}
    return register["account"], books


def baseline(root, book):
    sheets = root / "sheets"
    revision = (sheets / "CURRENT").read_text().strip()
    if not re.fullmatch("[0-9a-f]{64}", revision):
        raise ValueError("Invalid sealed baseline")
    run = sheets / "runs" / revision
    selected = {str(t["id"]) for t in book["tabs"]}
    versions = {s["sourceModifiedAt"] for s in load(run / "manifest.json")["snapshots"]
                if s["spreadsheetId"] == book["id"] and str(s["sheetId"]) in selected}
    if len(versions) != 1 or not all(versions):
        raise ValueError("Unverified source version")
    prefix = tuple(book["id"] + ":" + sid + ":" for sid in selected)
    keys = {r["sourceKey"]: r["revision"] for r in feed(run / "import-records.jsonl")
            if r["sourceKey"].startswith(prefix)}
    return {"version": versions.pop(), "known": keys, "present": sorted(keys)}


def position(root, book):
    target = root / "continuous/sheets/state/books" / (digest(book["id"]) + ".json")
    return target, load(target) if target.exists() else baseline(root, book)


def context(root, packet):
    account, books = permitted(root)
    if account.casefold() != packet["account"].casefold():
        raise ValueError("Unexpected source account")
    return books


def plan(root, packet):
    books = context(root, packet)
    if packet["book"] not in books or not packet["version"]:
        raise ValueError("Unregistered source")
    book = books[packet["book"]]
    _, old = position(root, book)
    return {"changed": old["version"] != packet["version"], "before": old["version"],
            "tabs": book["tabs"] if old["version"] != packet["version"] else []}


def commit(root, packet):
    book = context(root, packet)[packet["book"]]
    path, old = position(root, book)
    if old["version"] != packet["before"] or packet["version"] != packet["verifiedVersion"]:
        raise ValueError("Source version changed during capture")
    if packet["version"] == old["version"]:
        return {"newRevisions": 0, "missing": 0}
    tabs = {str(t["id"]): t for t in book["tabs"]}
    received = {str(t["properties"]["sheetId"]): t for t in packet["tabs"]}
    if set(tabs) != set(received) or len(received) != len(packet["tabs"]):
        raise ValueError("Incomplete registered-tab evidence")
    spool = root / "continuous/sheets"
    with tempfile.TemporaryDirectory(prefix=".reading-", dir=spool) as tmp:
        work = Path(tmp)
        selected = {"account": packet["account"], "sources": [book]}
        save(work / "register.json", selected)
        for gid, tab in received.items():
            props = tab["properties"]
            if props["title"] != tabs[gid]["title"]:
                raise ValueError("A registered tab changed title and needs review")
            raw = {"spreadsheetId": book["id"], "title": packet["title"], "sheetId": props["sheetId"],
                   "sheetTitle": props["title"], "sheetUrl": "https://docs.google.com/spreadsheets/d/" +
                   book["id"] + "/edit#gid=" + gid, "sourceModifiedAt": packet["version"],
                   "capturedAt": packet["capturedAt"], "kind": tabs[gid]["kind"],
                   "gridProperties": props["gridProperties"], "locale": packet.get("locale"),
                   "timeZone": packet.get("timeZone"), "ranges": [{"range": tab["range"], **compact_grid(tab["grid"])}]}
            save(work / "raw" / book["id"] / (gid + ".json"), raw)
        normalize_book(work, work / "register.json")
        run = work / "runs" / (work / "CURRENT").read_text().strip()
        records = list(feed(run / "import-records.jsonl"))
        present = {r["sourceKey"]: r["revision"] for r in records}
        changes = [r for r in records if old["known"].get(r["sourceKey"]) != r["revision"]]
        missing = sorted(set(old["present"]) - set(present))
        exceptions = [e for e in feed(run / "exceptions.jsonl") if e["reason"] != "section-or-map-label"]
        if changes or missing or exceptions:
            # Store each changed normalized row and its underlying row evidence exactly once.
            revised = {(r["sourceKey"], r["revision"]) for r in changes}
            for evidence in feed(run / "row-evidence.jsonl"):
                identity = (evidence["sourceKey"], evidence["revision"])
                if identity in revised:
                    save(spool / "evidence" / (digest(identity) + ".json"), evidence)
            for record in changes:
                key = digest(["sheets", record["sourceKey"], record["revision"]])
                save(spool / "records" / (key + ".json"), record)
            if exceptions or missing:
                data = {"book": book["id"], "version": packet["version"], "missing": missing, "unresolved": exceptions}
                save(spool / "review" / (digest(data) + ".json"), data)
        save(path, {"version": packet["version"], "known": {**old["known"], **present},
                    "present": sorted(present), "checkedAt": now()})
    return {"newRevisions": len(changes), "missing": len(missing), "review": len(exceptions)}


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--private-root", type=Path, required=True)
    parser.add_argument("action", choices=["settings", "plan", "commit", "health"])
    args = parser.parse_args()
    root = protected_path(args.private_root)
    with lock(root / "continuous/sheets"):
        if args.action == "settings":
            account, books = permitted(root)
            cfg = load(root / "continuous/config.json")
            result = {"account": account, "link": cfg["googleLink"], "books": sorted(books)}
        else:
            print("READY", flush=True)
            packet = json.loads(sys.stdin.readline())
            if args.action == "plan":
                result = plan(root, packet)
            elif args.action == "commit":
                result = commit(root, packet)
            else:
                fields = ["workbooks", "unchanged", "captured", "newRevisions", "missing", "review", "failed"]
                if any(type(packet[k]) is not int or packet[k] < 0 for k in fields):
                    raise ValueError("Invalid counts")
                result = {k: packet[k] for k in fields}
                result.update(source="sheets", checkedAt=now(), delivery="private_staging_only")
                save(root / "continuous/sheets/state/health.json", result)
        print(json.dumps(result))


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print("Private regional poll failed (" + type(exc).__name__ + ").", file=sys.stderr)
        sys.exit(1)
