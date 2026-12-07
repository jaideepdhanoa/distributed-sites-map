"""Re-read the exact public editions and named workbook grants enrolled by the custodian."""
import hashlib
import hmac
import json
import os
import sys
import time
import re
import urllib.parse

from depot_document_worker import GOOGLE_API, drive_token, public_request, split_target


def inspect(check, *, fetch=public_request, token_for=drive_token):
    try:
        if check["kind"] == "publisher":
            hashes = []
            for edition in check["editions"]:
                url = edition["url"]
                _, host = split_target(url)
                data, _ = fetch(url, {host}, redirect=False)
                if not data:
                    return {"kind": "unavailable"}
                hashes.append(hashlib.sha256(data).hexdigest())
            return {"kind": "publisher", "hashes": hashes}
        if check["kind"] != "owner":
            return {"kind": "unavailable"}
        file_id, permission_id = check["fileId"], check["permissionId"]
        if not all(re.fullmatch(r"[A-Za-z0-9_-]{8,180}", value) for value in (file_id, permission_id)):
            return {"kind": "unavailable"}
        root = "https://" + GOOGLE_API + "/drive/v3/files/" + file_id
        token = token_for()

        def get(path, fields):
            query = urllib.parse.urlencode({"fields": fields, "supportsAllDrives": "true"})
            data, _ = fetch(root + path + "?" + query, {GOOGLE_API}, bearer=token, limit=65536, redirect=False)
            return json.loads(data)

        file = get("", "id,trashed,mimeType,owners(permissionId,emailAddress)")
        if file.get("trashed") is not False or file.get("id") != file_id or file.get("mimeType") != "application/vnd.google-apps.spreadsheet":
            return {"kind": "changed"}
        permission = get("/permissions/" + permission_id, "id,type,role,emailAddress,deleted,expirationTime")
        email = permission.get("emailAddress", "").strip().lower()
        if (not email or permission.get("id") != permission_id or permission.get("type") != "user"
                or permission.get("role") != "owner" or permission.get("deleted") or permission.get("expirationTime")
                or not any(user.get("permissionId") == permission_id and user.get("emailAddress", "").strip().lower() == email
                           for user in file.get("owners", []))):
            return {"kind": "changed"}
        return {"kind": "owner", "fileId": file_id, "permissionId": permission_id,
                "emailSha256": hashlib.sha256(email.encode()).hexdigest()}
    except Exception:
        # OAuth refresh and transport libraries also raise provider-specific exceptions.
        # Record a failed read immediately without writing source or credential details.
        return {"kind": "unavailable"}


def run(execute, limit=6):
    counts = {}
    deadline = time.monotonic() + 240
    for _ in range(limit):
        if time.monotonic() >= deadline:
            break
        jobs = execute({"action": "claimDeskCheck"})
        if not jobs:
            break
        job, = jobs
        result, = execute({"action": "finishDeskCheck", "lease": job["lease"], "observed": inspect(job["check"])})
        if result["recorded"]:
            state = result["state"]
            counts[state] = counts.get(state, 0) + 1
    return counts

if __name__ == "__main__":
    from depot_desk_import import call
    try:
        key = os.environ.pop("CRON_KEY", "")
        token = os.environ.get("DEPOT_DOCUMENT_TOKEN")
        if not token and key:
            token = hmac.new(key.encode(), b"moove:depot-document-worker:v1", hashlib.sha256).hexdigest()
        release = os.environ["RELEASE_SHA"]
        if not token or not re.fullmatch(r"[a-f0-9]{40}", release):
            raise ValueError()
        print(json.dumps({"deskSourceChecks": run(lambda command: call(token, release, command))}, sort_keys=True))
    except Exception:
        sys.exit("Desk source recheck did not finish. Inspect the protected run and current source bindings.")
