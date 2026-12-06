"""Prepare, verify or apply a private, release-pinned acquisition source packet."""
from __future__ import annotations
import argparse
import hashlib
import http.client
import json
import os
import re
import stat
import sys
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, build_opener

from sync_intake import NoRedirect, lock, protected_path, save

ENDPOINT = "https://distributedsites.com/api/acquisition/import"


def encoded(obj):
    return json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()


def checksum(obj):
    return hashlib.sha256(encoded(obj)).hexdigest()


def rows(file):
    return [json.loads(line) for line in file.read_text().splitlines() if line]


def spool(folder):
    return [json.loads(p.read_text()) for p in sorted(folder.glob("*.json"))]


def source_ref(row):
    return row["sourceSystem"], row["sourceKey"]


def build_packet(workspace, *, revised_only=False, grants=None):
    sheet_root = workspace / "sheets"
    generation = (sheet_root / "CURRENT").read_text().strip()
    if not re.fullmatch(r"[a-f0-9]{64}", generation):
        raise ValueError("Invalid selected Sheets generation.")
    stage = sheet_root / "runs" / generation
    sheets = rows(stage / "import-records.jsonl")
    archive = rows(stage / "historical-import.jsonl")
    if revised_only:
        changes = rows(stage / "source-changes.jsonl")
        changed = {c["sourceKey"] for c in changes if c["change"] in {"added", "revised"}}
        sheets = [s for s in sheets if s["sourceKey"] in changed]
        # A previously confirmed archive link can become ambiguous after a sheet
        # edit. Reconcile it in private review, outside automated source capture.
        archive = []
    # Source chronology matters even when both versions have the same provider update time.
    initial = [] if revised_only else spool(workspace/"intake"/"records")
    final = [] if revised_only else spool(workspace/"intake-final"/"records")
    all_sources = [sheets, initial, final]
    current, revisions, unique = {}, {}, []
    for group in all_sources:
        batch = []
        for row in group:
            ref=source_ref(row)
            if row.get("visibility","restricted") != "restricted":
                raise ValueError("A source observation cannot enable summary disclosure in this runner.")
            observed=(*ref, row["revision"])
            if observed not in revisions:
                batch.append(row)
                revisions[observed] = row
            elif checksum(revisions[observed]) != checksum(row):
                # A recapture may have a later observed time for identical evidence.
                def content(x): return {k:v for k,v in x.items() if k not in {"sourceUpdatedAt","observedAt"}}
                if content(revisions[observed])!=content(row): raise ValueError("Conflicting input versions.")
            current[ref]=row["revision"]
        if batch: unique.append(batch)
    grant_rows=rows(grants) if grants else []
    for grant in grant_rows:
        if current.get(source_ref(grant)) != grant["revision"]:
            raise ValueError("A proposed summary is stale or out of scope.")
    if len({source_ref(s) for s in grant_rows})!=len(grant_rows):
        raise ValueError("Duplicate disclosure record.")
    verified=[{"sourceSystem":s,"sourceKey":k,"revision":v,"current":current[(s,k)]==v} for s,k,v in revisions]
    packet={"generations":unique,"archive":archive,"summaries":grant_rows,"verifySources":verified}
    return packet,{"sources":len(current),"observations":len(revisions),"archive":len(archive),"summaries":len(grant_rows),
             "revisedOnly":revised_only,"packetHash":checksum(packet),"sheetsGeneration":generation}


def credential(file):
    attrs=file.lstat()
    if (not stat.S_ISREG(attrs.st_mode) or attrs.st_mode&0o077 or attrs.st_uid!=os.getuid()
        or attrs.st_nlink!=1 or file.resolve()!=file.absolute()):
        raise ValueError("Use a privately owned credential file with mode 0600.")
    value=file.read_text().strip()
    if not re.fullmatch(r"[A-Za-z0-9_-]{48,200}",value):raise ValueError("Unexpected credential format.")
    return value


def call(token, head, payload=None, idem=None):
    headers={"Authorization":"Bearer "+token,"Accept":"application/json","X-Acquisition-Release":head}
    if payload is not None:headers["Content-Type"]="application/json"
    if idem:headers["Idempotency-Key"]=idem
    req=Request(ENDPOINT,headers=headers,data=None if payload is None else encoded(payload))
    for attempt in range(5):
        try:
            with build_opener(NoRedirect).open(req,timeout=60) as resp:
                response=resp.read(256*1024+1)
                if len(response)>256*1024:raise ValueError("Unexpectedly large verification response.")
                return json.loads(response)
        except (HTTPError,URLError,TimeoutError,http.client.RemoteDisconnected) as error:
            code=getattr(error,"code",0)
            if attempt==4 or (code and code not in {408,429,500,502,503,504}):
                raise ValueError(f"Private acquisition endpoint returned HTTP {code or 'transport failure'}.") from None
            time.sleep(2**attempt)
    raise ValueError("Private acquisition endpoint did not complete.")


def batches(data, size):
    for i in range(0,len(data),size):
        yield data[i:i+size]


def execute(mode, workspace, head, packet, manifest, send=call):
    if not re.fullmatch(r"[a-f0-9]{40}",head):raise ValueError("A complete production commit SHA is required.")
    folder=workspace/"production-ingest"
    token=credential(folder/"runner.token")
    pre=send(token,head)
    if pre.get("environment")!="production" or pre.get("release")!=head:
        raise ValueError("The intended production release is not serving this endpoint.")
    if mode=="status":return pre
    receipts=folder/"receipts"/manifest["packetHash"]
    audit={"manifest":manifest,"head":head,"before":pre,"acceptedBatches":{},"verified":{}}
    def run_group(kind, dataset, verify):
        for batch in batches(dataset,25):
            if verify: payload={"action":"verify","kind":kind,"records":batch}
            elif kind=="sources":payload={"records":batch}
            else:payload={"action":kind,"records":batch}
            key="acq-"+checksum(payload)
            result=send(token,head,payload,None if verify else key)
            if verify:
                if result.get("verified")!=len(batch):raise ValueError(f"Production {kind} readback did not match the submitted packet.")
                audit["verified"][kind]=audit["verified"].get(kind,0)+len(batch)
            else:
                # Public output never receives the returned property IDs.
                aggregate={k:v for k,v in result.items() if k in {"imported","unchanged","inserted","verified","processed","replayed"}}
                save(receipts/(key+".json"),{"head":head,"kind":kind,"count":len(batch),"result":aggregate})
                audit["acceptedBatches"][kind]=audit["acceptedBatches"].get(kind,0)+1
    if mode=="apply":
        for generation in packet["generations"]:run_group("sources",generation,False)
        run_group("archive",packet["archive"],False)
        run_group("summaries",packet["summaries"],False)
    run_group("sources",packet["verifySources"],True)
    run_group("archive",packet["archive"],True)
    run_group("summaries",packet["summaries"],True)
    audit["after"]=send(token,head)
    if audit["after"].get("release")!=head:raise ValueError("The release changed during verification.")
    save(folder/"runs"/f'{manifest["packetHash"]}-{head}-{mode}.json',audit)
    return audit


def observe_document_links(workspace, head, *, observe=None, collect=None):
    """Reconcile native document metadata after verifying the current intake capture."""
    if collect is None:
        from depot_document_register import capture_records
        collect = capture_records
    if observe is None:
        from depot_document_worker import api
        observe = api
    token = credential(workspace/"production-ingest"/"runner.token")
    records, counts = collect(workspace)
    # Permission changes use the custodian path. Ordinary recaptures only
    # observe locators and can safely be replayed after an interruption.
    allowed = ("sourceSystem", "sourceKey", "revision", "sourceCell", "locator",
               "sourceValue", "archiveCell", "archiveEvidenceId", "title", "origin", "matchBasis", "sourceDate")
    totals = dict(counts, submitted=0, held=0)
    for group in batches(records, 12):
        rows = [{k:row[k] for k in allowed if k in row} for row in group]
        receipt = observe(token, head, {"action":"observeLinks","records":rows})
        observed = receipt.get("observed")
        held = receipt.get("held")
        if type(observed) is not int or type(held) is not int or min(observed,held)<0 or observed+held!=len(rows):
            raise ValueError("The document locator reconciliation did not match its private capture.")
        totals["submitted"] += observed
        totals["held"] += held
    return totals


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode",choices=["prepare","status","verify","apply"])
    parser.add_argument("--private-root",required=True,type=protected_path)
    parser.add_argument("--release",default="")
    parser.add_argument("--delta",action="store_true")
    parser.add_argument("--grants",type=protected_path)
    args=parser.parse_args()
    root=args.private_root
    if root.stat().st_mode&0o077:raise ValueError("Private root must have mode 0700.")
    os.umask(0o077)
    if args.grants and not args.grants.is_relative_to(root): raise ValueError("Grant file must be under private root.")
    folder=root/"production-ingest"
    with lock(folder):
        if args.mode=="status":
            result=execute("status",root,args.release,{}, {})
        else:
            packet,manifest=build_packet(root,revised_only=args.delta,grants=args.grants)
            result=manifest if args.mode=="prepare" else execute(args.mode,root,args.release,packet,manifest)
            if args.mode=="apply":
                receipt = folder/"runs"/f'{manifest["packetHash"]}-{args.release}-apply.json'
                try:
                    result["documentLinks"] = observe_document_links(root, args.release)
                except Exception:
                    result["documentLinks"] = {"status":"pending-reconciliation"}
                    save(receipt, result)
                    raise ValueError("Source import verified. Document reconciliation is pending. Replay the same pinned apply or register the capture after the document service is ready.") from None
                save(receipt, result)
        print(json.dumps(result,sort_keys=True))


if __name__=="__main__":
    try:main()
    except (ValueError,OSError,KeyError) as error:
        # Only the fixed validation/HTTP messages are safe. Operating-system or
        # parsing failures may include paths or source values.
        print(str(error) if type(error) is ValueError and len(str(error))<=160 else "Private ingestion did not complete.",file=sys.stderr)
        sys.exit(1)
