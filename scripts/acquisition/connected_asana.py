"""Plan and commit an incremental, read-only connected-project inventory; stdin carries private packets."""
import argparse
from datetime import datetime, timezone, timedelta
import json
import os
from pathlib import Path
import sys

from intake_records import asana_record, digest
from sync_intake import lock, load, now, protected_path, read_or, save, stage



def stamp(value):
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        raise ValueError("Expected a timestamp with timezone.")
    return parsed


def contract(root):
    cfg = load(root / "continuous" / "config.json")
    project = load(root / "asana" / "runner-config.json")["asana"]
    return cfg["asanaAccount"], project


def index(root, project):
    path = root / "continuous/asana/state/index.json"
    if path.exists():
        return load(path)
    snapshot = load(root / "asana/initial.json")
    if snapshot["project"]["gid"] != project["project"]:
        raise ValueError("Wrong baseline project.")
    versions = {}
    for task in snapshot["tasks"]:
        row = asana_record(task, project["project"], set(project["exampleIds"]), snapshot["capturedAt"],
                           project.get("commentEvents", {}).get(task["gid"], []))
        row_id = digest(["asana",row["sourceKey"],row["revision"]])
        prior = load(root/"intake-final"/"records"/(row_id+".json"))
        if prior["revision"] != row["revision"] or prior["sourceKey"] != task["gid"]:
            raise ValueError("Sealed baseline revision mismatch.")
        versions[task["gid"]] = {"modifiedAt":task["modified_at"],"revision":row["revision"]}
    return {"generation":0,"project":project["project"],"tasks":versions,"lastAudit":None,"missing":[]}


def plan(root, packet, clock=None):
    account, project = contract(root)
    if packet["account"].casefold() != account.casefold() or packet["project"] != project["project"]:
        raise ValueError("Unexpected connected account or project.")
    if not packet.get("complete") or not isinstance(packet["manifest"],list):
        raise ValueError("A full project inventory is required.")
    rows = {entry["gid"]:entry["modified_at"] for entry in packet["manifest"]}
    if len(rows) != len(packet["manifest"]) or not all(key and value for key,value in rows.items()):
        raise ValueError("Invalid task inventory.")
    state = index(root,project)
    clock = clock or datetime.now(timezone.utc)
    audit = not state["lastAudit"] or clock-stamp(state["lastAudit"]) >= timedelta(hours=24)
    needs = sorted(key for key, when in rows.items() if audit or state["tasks"].get(key,{}).get("modifiedAt") != when)
    return state, {"readIds":needs,"generation":state["generation"],"audit":audit}


def commit(root, packet):
    state, work = plan(root,packet)
    if packet.get("generation") != state["generation"]:
        raise ValueError("Inventory advanced; repeat the poll.")
    # A long read may straddle the audit boundary. Always verify the exact requested worklist.
    requested = set(packet["readIds"])
    received = {task["gid"]:task for task in packet["tasks"]}
    if requested != received.keys() or len(received) != len(packet["tasks"]) or not set(work["readIds"]).issubset(requested):
        raise ValueError("Incomplete task hydration; checkpoint was not advanced.")
    manifest = {entry["gid"]:entry["modified_at"] for entry in packet["manifest"]}
    if not requested.issubset(manifest):
        raise ValueError("Task outside connected project.")
    _,project = contract(root)
    records = []
    for key, task in received.items():
        if "comments" not in task or "attachments" not in task or not task.get("modified_at"):
            raise ValueError("Missing task evidence.")
        row = asana_record(task,project["project"],set(project["exampleIds"]),packet["capturedAt"],
                           project.get("commentEvents",{}).get(key,[]))
        if state["tasks"].get(key,{}).get("revision") != row["revision"]:
            records.append((task,row))
    target = root/"continuous/asana"
    for task,row in records:
        stage(target,"asana",task["gid"],task,[row])
    revisions = {row["sourceKey"]:row["revision"] for _,row in records}
    for key,task in received.items():
        state["tasks"][key] = {"modifiedAt":task["modified_at"], "revision":revisions.get(key) or state["tasks"][key]["revision"]}
    # A source leaving the board creates an audit gap only. The existing opportunity is preserved.
    state["missing"] = sorted(state["tasks"].keys()-manifest.keys())
    state["generation"] += 1
    if requested == manifest.keys():
        state["lastAudit"] = packet["capturedAt"]
    state["lastSuccess"] = now()
    save(target/"state/index.json",state)
    health = {"source":"asana","checkedAt":state["lastSuccess"],"listed":len(manifest),"hydrated":len(received),
              "newRevisions":len(records),"unchangedHydrations":len(received)-len(records),"missingOnBoard":len(state["missing"])}
    save(target/"state/health.json",health)
    return health


def main():
    os.umask(0o077)
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--private-root",type=Path,required=True)
    p.add_argument("action",choices=["settings","plan","commit","health","failure"])
    args=p.parse_args()
    root=protected_path(args.private_root)
    spool=root/"continuous/asana"
    with lock(spool):
        if args.action=="settings":
            account,cfg=contract(root)
            result={"account":account,"project":cfg["project"]}
        elif args.action=="health":
            result=read_or(spool/"state/health.json",{})
        elif args.action=="failure":
            save(spool/"state/last-failure.json",{"at":now(),"status":"incomplete","retry":"next poll"})
            result={"source":"asana","status":"incomplete"}
        else:
            print("READY",flush=True)
            packet=json.loads(sys.stdin.readline())
            if args.action=="plan": result=plan(root,packet)[1]
            else: result=commit(root,packet)
        print(json.dumps(result))
if __name__=="__main__":
    try: main()
    except Exception as error:
        print("Private connector poll failed ("+type(error).__name__+").",file=sys.stderr)
        sys.exit(1)
