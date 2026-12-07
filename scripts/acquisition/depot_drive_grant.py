"""Process one exact original downloaded with its named reader's permission."""
import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import sys

from depot_document_worker import DRIVE_HOSTS, MAX_BYTES, analyze, api, drive_file_id, private_read, private_token, sniff, split_target
from depot_review_batch import atomic_private, digest, encoded, identifier, private_bytes

PRIVATE_REASON = "A named reader verified the original. Permission to reuse findings within the team is unconfirmed."
RIGHTS_HOLD = "Source restricts use or disclosure without written consent."
SOURCE_FIELDS = {"sourceSystem", "sourceKey", "revision", "sourceCell", "locatorHash"}
CHECK_FIELDS = ("id", "version", "mimeType", "size", "sha256Checksum", "trashed", "capabilities")
HEX = re.compile("[a-f0-9]{64}")


def require(value):
    if not value:
        raise ValueError("Source, provider proof, or current receipt is invalid.")


def timestamp(value):
    require(isinstance(value, str) and value.endswith("Z"))
    return datetime.fromisoformat(value[:-1] + "+00:00").timestamp()


def validate(proof, data, now):
    source = proof["source"]
    require(set(source) == SOURCE_FIELDS and source["sourceSystem"] == "sheets")
    require(all(isinstance(v, str) and v.strip() for v in source.values()))
    target, host = split_target(proof["locator"])
    require(host in DRIVE_HOSTS and digest(proof["locator"].encode()) == source["locatorHash"])
    file_id = drive_file_id(target)
    before, after = proof["before"], proof["after"]
    first, last = timestamp(proof["beforeAt"]), timestamp(proof["afterAt"])
    require(now - 600 <= first <= last <= now + 30)
    for record in (before, after):
        require(all(k in record for k in CHECK_FIELDS) and record["id"] == file_id)
        require(record["trashed"] is False and record["capabilities"].get("canDownload") is True)
        require(record["mimeType"] in ("application/pdf", "image/png", "image/jpeg", "image/webp", "text/plain"))
        require(re.fullmatch(r"[1-9][0-9]{0,20}", record["version"]) and HEX.fullmatch(record["sha256Checksum"]))
    require(all(before[k] == after[k] for k in CHECK_FIELDS if k != "capabilities"))
    require(isinstance(after["size"], str) and after["size"] == str(len(data)) and 0 < len(data) <= MAX_BYTES)
    require(digest(data) == after["sha256Checksum"] and sniff(data, after["mimeType"]) == after["mimeType"])
    user = proof["user"]
    # Native Drive About and the connected account profile use separate ID namespaces.
    if "permissionId" in user:
        email, reader_id, namespace = user["emailAddress"], user["permissionId"], "drive-permission"
    else:
        email, reader_id, namespace = user["email"], user["id"], "google-profile"
    require(isinstance(email, str) and email.lower() == proof["expectedReader"].strip().lower())
    require(re.fullmatch(r"[^@\s]+@[^@\s]+", email) and re.fullmatch(r"[A-Za-z0-9_-]{8,128}", reader_id))
    grant = {"providerFileId":file_id, "providerVersion":after["version"], "size":len(data), "sha256":after["sha256Checksum"],
             "readerHash":digest((namespace + ":" + reader_id).encode()), "checkedAt":proof["afterAt"]}
    if "internalFactsPermission" in proof:
        permission = proof["internalFactsPermission"]
        require(set(permission) == {"reference","basis","sha256"} and permission["sha256"] == grant["sha256"])
        for key, limit in (("reference",1000), ("basis",600)):
            require(isinstance(permission[key],str) and 0 < len(permission[key].strip()) <= limit)
        grant["internalFactsPermission"] = permission
    return grant


def apply(proof, data, call, checkpoint, now, parse=analyze):
    proof_key = digest(encoded(proof))
    if checkpoint.exists():
        saved = json.loads(private_read(checkpoint, 4_300_000))
        require(saved["proofKey"] == proof_key and digest(data) == proof["after"]["sha256Checksum"])
        if saved.get("completed"):
            return "already-completed"
        cmd = saved["command"]
    else:
        grant = validate(proof, data, now)
        source = proof["source"]
        docs = call({"action":"sourceProgress", "sources":[source]})["documents"]
        require(len(docs) == 1 and docs[0].get("hasRightsBasis") is True and docs[0].get("rightsHeld") is False)
        doc = docs[0]
        require(doc.get("eligibleForNamedReader") is True)
        job_id = doc["jobId"]
        require(identifier(job_id) and doc["status"] in ("queued","unavailable","unsupported","needs_review"))
        if doc["status"] != "queued":
            attempt = {k:doc[k] for k in ("jobId","status","attempts")}
            attempt.update({k:source[k] for k in ("revision","locatorHash")})
            require(call({"action":"retrySources", "sources":[attempt]}).get("jobIds") == [job_id])
        jobs = call({"action":"claim", "queuedOnly":True, "jobIds":[job_id], "limit":1})["jobs"]
        require(len(jobs) == 1)
        job = jobs[0]
        require(job["jobId"] == job_id and identifier(job["leaseToken"]) and job["accessMode"] == "registered")
        require(all(job[k] == source[k] for k in SOURCE_FIELDS) and job["locator"] == proof["locator"] and job["rightsBasis"])
        result = parse({**job,"allowPageImages":False}, source_bytes=(data,proof["after"]["mimeType"]))
        if result.get("reason") != RIGHTS_HOLD and "internalFactsPermission" not in grant:
            result = {"status":"needs_review","reason":PRIVATE_REASON,"pages":[]}
        if result.get("sha256"):
            require(result["sha256"] == grant["sha256"])
        cmd = {k:job[k] for k in ("jobId","leaseToken","revision","locatorHash")}
        cmd.update(grant, action="completeDriveGrant", rightsBasisHash=digest(job["rightsBasis"].encode()), result=result)
        atomic_private(checkpoint, {"proofKey":proof_key,"command":cmd})
    receipt = call(cmd)
    require(receipt.get("completed") == 1)
    atomic_private(checkpoint, {"proofKey":proof_key,"jobId":cmd["jobId"],"sha256":cmd["sha256"],"completed":True})
    return "completed"


def main():
    os.umask(0o077)
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--proof", type=Path, required=True)
    p.add_argument("--original", type=Path, required=True)
    p.add_argument("--checkpoint", type=Path, required=True)
    p.add_argument("--release", required=True)
    p.add_argument("--token-file", type=Path, required=True)
    args = p.parse_args()
    require(len({path.resolve() for path in (args.proof,args.original,args.checkpoint,args.token_file)}) == 4)
    require(re.fullmatch("[a-f0-9]{40}",args.release))
    proof = json.loads(private_read(args.proof, 60_000))
    token = private_token(args.token_file)
    status = apply(proof, private_bytes(args.original), lambda cmd:api(token,args.release,cmd), args.checkpoint,
                   datetime.now(timezone.utc).timestamp())
    print(json.dumps({"status":status}))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit("Source was not confirmed. Inspect the protected operator receipt and provider permissions.")
