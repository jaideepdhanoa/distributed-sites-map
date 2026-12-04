"""Admit curated evidence from the configured Gmail connector, with private durable receipts."""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import sys
import time
from urllib.parse import quote

from intake_records import bounded, clean, digest
from sync_intake import load, lock, protected_path, publish, read_or, save, stage

IMPORT_URL = "https://distributedsites.com/api/acquisition/import"
ID = re.compile(r"^[0-9a-zA-Z_-]{1,200}$")


def private_file(path):
    path = Path(path)
    if path.is_symlink() or not path.is_file() or path.stat().st_mode & 0o077 or path.stat().st_uid != os.getuid():
        raise ValueError("A private owner-only file is required.")
    return protected_path(path)


def timestamp(value):
    date = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    if date.tzinfo is None:
        raise ValueError("Timestamp must include a timezone.")
    return date.astimezone(timezone.utc).isoformat()


def checked_id(value):
    if not isinstance(value, str) or not ID.fullmatch(value):
        raise ValueError("Invalid source identifier.")
    return value


def text_field(item, key, limit, required=True):
    value = item.get(key, "")
    if not isinstance(value, str) or len(value)>limit or (required and not value.strip()):
        raise ValueError("Missing or invalid evidence field.")
    return clean(value)


def make_records(cfg, packet):
    if packet.get("profileEmail", "").casefold() != cfg["mailbox"].casefold():
        raise ValueError("Mailbox mismatch.")
    if cfg["acceptedLabelId"] not in packet.get("labelIds",[]) or packet.get("classification") != "confirmed":
        raise ValueError("Only confirmed, admitted messages may enter the acquisition store.")
    mid, thread = checked_id(packet.get("messageId")), checked_id(packet.get("threadId"))
    date = timestamp(packet.get("receivedAt"))
    items = packet.get("items")
    if not isinstance(items, list) or not 1 <= len(items) <= 300:
        raise ValueError("Expected the reviewed source option inventory.")
    rows, seen = [], set()
    for item in items:
        kind = item.get("kind")
        if kind not in ("lead", "unresolved"):
            raise ValueError("Unsupported acquisition item.")
        location = text_field(item, "location", 400)
        if location.casefold() in seen:
            raise ValueError("Each option needs a distinct stable source location.")
        seen.add(location.casefold())
        evidence = text_field(item, "evidence", 6500)
        name = text_field(item, "siteName", 400)
        market = text_field(item, "market", 120, False) or "Unassigned"
        address = text_field(item, "address", 1000, False)
        reference = text_field(item, "propertyReference", 1000, False)
        identifiers = [value for value in (address, reference) if value]
        if kind == "lead" and not identifiers:
            raise ValueError("A lead needs a property address or reference.")
        if any(value.casefold() not in evidence.casefold() for value in identifiers):
            raise ValueError("Property identifiers must be quoted in the source evidence.")
        reason = text_field(item, "reviewReason", 600, kind == "unresolved")
        facts = {"Submission date": date, "Source location": location, "Intake channel": "Forwarded acquisition submission",
                 "Property reference": reference, "Review reason": reason}
        rows.append(bounded({"sourceSystem":"gmail", "sourceKey": digest([cfg["mailbox"].casefold(), mid]) + "/option/" + digest(location.casefold())[:24],
            "sourceUrl":"https://mail.google.com/mail/u/" + quote(cfg["mailbox"],safe="") + "/#all/" + quote(thread,safe=""),
            "sourceUpdatedAt":date, "observedAt":date, "market":market, "siteName":name, "address":address,
            "recordKind":kind, "sourceText":evidence, "facts":facts}, [location, evidence, address, reference, market, name, reason]))
    return rows


def admit(root, cfg, packet):
    rows = make_records(cfg, packet)
    key = digest([cfg["mailbox"].casefold(), packet["messageId"]])
    receipt = root/"admitted"/(key+".json")
    if receipt.exists():
        return {"alreadyStaged":True,"items":len(load(receipt)["keys"])}
    # Keep the first reviewed packet. A crash followed by a differently worded reread replays the
    # original observation. The application can accept subsequent human corrections as evidence.
    pending = root/"packets"/(key+".json")
    if pending.exists():
        rows = load(pending)
    else:
        save(pending, rows)
    stage(root, "gmail", key, {"records":rows}, rows)
    save(receipt, {"keys":[r["sourceKey"] for r in rows], "items":len(rows)})
    return {"alreadyStaged":False,"items":len(rows)}


def checkpoint(root, cfg, epoch):
    if not isinstance(epoch,int) or epoch > time.time() or epoch < cfg["startEpoch"]:
        raise ValueError("Invalid scan checkpoint.")
    path = root/"state"/"forward-scan.json"
    last = read_or(path,{"through":cfg["startEpoch"]})
    save(path,{"through":max(epoch,last["through"])})
    return {"checkpointSaved":True}


def status(root, cfg, ids):
    if not isinstance(ids,list) or len(ids)>500: raise ValueError("Invalid candidate list.")
    through = read_or(root/"state"/"forward-scan.json",{"through":cfg["startEpoch"]})["through"]
    pending = [mid for mid in ids if not (root/"admitted"/(digest([cfg["mailbox"].casefold(),checked_id(mid)])+".json")).exists()]
    return {"afterEpoch":max(cfg["startEpoch"],through-48*3600),"scanStart":int(time.time()),
            "unadmittedIds":pending,"publishEnabled":cfg.get("publishEnabled") is True}


def main():
    os.umask(0o077)
    cli=argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--config",required=True,type=Path)
    cli.add_argument("action",choices=("stage","status","checkpoint","publish"))
    arg=cli.parse_args()
    cfg=load(private_file(arg.config))
    root=protected_path(cfg["spool"])
    root.mkdir(mode=0o700,parents=True,exist_ok=True)
    if root.stat().st_mode & 0o077 or root.stat().st_uid != os.getuid(): raise ValueError("Private spool required.")
    # stdin for status may be empty. A private packet never appears in shell arguments or process lists.
    inp=json.load(sys.stdin) if arg.action in ("stage","checkpoint") else {}
    if arg.action=="status" and not sys.stdin.isatty():
        data=sys.stdin.read().strip()
        inp=json.loads(data) if data else {}
    with lock(root):
        if arg.action=="stage":
            result=admit(root,cfg,inp)
        elif arg.action=="checkpoint":
            result=checkpoint(root,cfg,inp.get("scanStart"))
        elif arg.action=="status":
            result=status(root,cfg,inp.get("ids",[]))
        elif cfg.get("publishEnabled") is not True:
            result={"publishing":"pending release","acknowledged":0}
        else:
            token=private_file(cfg["tokenFile"]).read_text().strip()
            if len(token)<32: raise ValueError("Invalid dedicated import credential.")
            result=publish(root,IMPORT_URL,token)
    print(json.dumps(result))


if __name__=="__main__":
    try: main()
    except Exception as error:
        print("Forwarded intake failed: "+type(error).__name__+". Private source and credentials withheld.",file=sys.stderr)
        sys.exit(1)
