"""Preview, apply and verify a private, source-bound depot research manifest."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import urllib.request
from depot_document_worker import NoRedirect, private_read, private_token
from depot_review_batch import atomic_private, identifier

ENDPOINT = "https://distributedsites.com/api/acquisition/depot-desk-research"
BINDING = ("siteId", "sourceSystem", "sourceKey", "revision")


def check(condition):
    if not condition:
        raise ValueError("A source, current version or private receipt did not match.")


def read(path):
    return json.loads(private_read(path, 4_000_000))


def call(token, release, cmd):
    body = json.dumps(cmd, ensure_ascii=False, separators=(",", ":")).encode()
    check(len(body) < 3_500_000)
    headers = {"Authorization":"Bearer " + token, "X-Acquisition-Release":release, "Content-Type":"application/json",
               "Idempotency-Key":hashlib.sha256(body).hexdigest()}
    req = urllib.request.Request(ENDPOINT, data=body, headers=headers, method="POST")
    with urllib.request.build_opener(NoRedirect()).open(req, timeout=40) as response:
        wire = response.read(2_000_001)
        check(len(wire) <= 2_000_000)
        return json.loads(wire)["records"]


def batches(items, count):
    for i in range(0, len(items), count):
        yield i, items[i:i+count]


def ordered(response, size):
    check(isinstance(response, list) and len(response) == size and
          sorted(item["idx"] for item in response) == list(range(size)))
    return sorted(response,key=lambda item:item["idx"])


def run(action, manifest, checkpoint, execute, reader=None):
    check(isinstance(manifest,list) and 1 <= len(manifest) <= 5000)
    bindings = [{k:item[k] for k in BINDING} for item in manifest]
    check(len(set(tuple(b.values()) for b in bindings)) == len(bindings))
    check(all(identifier(b["siteId"]) and b["sourceSystem"] in ("sheets","asana") for b in bindings))
    manifest_hash = hashlib.sha256(json.dumps(manifest,sort_keys=True,ensure_ascii=False).encode()).hexdigest()
    if action == "prepare":
        base = []
        for _, group in batches(bindings, 80):
            records=ordered(execute({"action":"resolveDesk","sources":group}),len(group))
            for r in records:
                check(type(r.get("siteVersion")) is int and r["siteVersion"] > 0 and isinstance(r["sourceEpoch"],str))
                base.append({"siteVersion":r["siteVersion"],"sourceEpoch":r["sourceEpoch"],"expectedHash":r["recordHash"]})
        if checkpoint.exists():
            old=read(checkpoint)
            check(old["manifestHash"]==manifest_hash and old["base"]==base)
        else:
            atomic_private(checkpoint,{"manifestHash":manifest_hash,"base":base,"committed":[]})
        return {"resolved":len(base)}
    saved=read(checkpoint)
    check(saved["manifestHash"] == manifest_hash and len(saved["base"]) == len(manifest))
    if action == "apply":
        for i,group in batches(manifest,20):
            if i in saved["committed"]:
                continue
            changes=[dict(item, **saved["base"][i+j]) for j,item in enumerate(group)]
            reply=ordered(execute({"action":"saveDesk","changes":changes}),len(group))
            check(all(re.fullmatch("[a-f0-9]{64}",r["hash"]) for r in reply))
            saved["committed"].append(i)
            atomic_private(checkpoint,saved)
        return {"committed":len(manifest)}
    check(action=="verify" and reader)
    counts={"current":0,"visible":0,"withNotes":0,"withQuestions":0,"held":0}
    if any(any(bool(part.get("layout")) for part in (item.get("assessment") or {}).values()) for item in manifest):
        counts["withLayouts"]=0
    for _,group in batches(bindings,20):
        rows=ordered(execute({"action":"inspectDesk","reader":reader,"sources":group}),len(group))
        for row in rows:
            counts["current"]+=int(row["current"])
            for observed in row.get("checks", []):
                key = observed["kind"] + ":" + observed["state"]
                checks = counts.setdefault("sourceChecks", {})
                checks[key] = checks.get(key, 0) + 1
            views=row.get("views",[])
            counts["visible"]+=bool(views)
            counts["withNotes"]+=any(v["hasNote"] for v in views)
            counts["withQuestions"]+=any(v["hasQuestion"] for v in views)
            counts["held"]+=any(v["withheld"] for v in views)
            if "withLayouts" in counts:
                counts["withLayouts"]+=any(v.get("hasLayout") for v in views)
    return counts


def main():
    os.umask(0o077)
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("action", choices=("prepare","apply","verify","reader"))
    p.add_argument("--token-file", type=Path, required=True)
    p.add_argument("--release", required=True)
    p.add_argument("--manifest", type=Path)
    p.add_argument("--checkpoint", type=Path)
    p.add_argument("--reader", help="Application principal for a private aggregate readback.")
    p.add_argument("--grant-proof", type=Path, help="Custodian-attested native permission read and matching application account.")
    args=p.parse_args()
    check(re.fullmatch("[a-f0-9]{40}",args.release))
    token=private_token(args.token_file)
    execute=lambda cmd:call(token,args.release,cmd)
    if args.action=="reader":
        proof=read(args.grant_proof)
        check(proof.get("action")=="deskReader")
        reply=execute(proof)
        check(reply==[{"recorded":1}])
        print(json.dumps({"recorded":1}))
        return
    check(args.manifest and args.checkpoint and len({p.resolve() for p in (args.token_file,args.manifest,args.checkpoint)})==3)
    result=run(args.action,read(args.manifest),args.checkpoint,execute,args.reader)
    print(json.dumps(result,sort_keys=True))


if __name__=="__main__":
    try:
        main()
    except Exception:
        sys.exit("Desk research operation did not finish. Check the release, private receipt and current source permissions.")
