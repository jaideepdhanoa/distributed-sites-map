"""Read Asana or a labelled Gmail intake stream into a private, replayable import spool."""
from __future__ import annotations

import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
import fcntl
import json
import os
from pathlib import Path
import sys
from tempfile import NamedTemporaryFile
from urllib.error import HTTPError
from urllib.parse import quote, urlencode, urlparse
from urllib.request import HTTPRedirectHandler, Request, build_opener

from intake_records import MAX_ATTACHMENT, asana_record, bounded, canonical, digest, gmail_records, leaves

ASANA = "https://app.asana.com/api/1.0/"
GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me/"
REPO = Path(__file__).resolve().parents[2]


def now():
    return datetime.now(timezone.utc).isoformat()


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def request(url, token, query=None, payload=None, key=None):
    headers = {"Authorization": "Bearer " + token, "Accept": "application/json"}
    body = None
    if query:
        url += "?" + urlencode(query, doseq=True)
    if payload is not None:
        headers.update({"Content-Type": "application/json", "Idempotency-Key": key})
        body = canonical(payload).encode()
    req = Request(url, data=body, headers=headers)
    with build_opener(NoRedirect).open(req, timeout=45) as res:
        return json.load(res)


def protected_path(path):
    path = Path(path).resolve()
    if path == REPO or REPO in path.parents:
        raise ValueError("Private source staging must be outside the repository.")
    return path


def save(path, value):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as file:
        try:
            json.dump(value, file, ensure_ascii=False, default=str)
            file.flush()
            os.fsync(file.fileno())
        except BaseException:
            os.unlink(file.name)
            raise
    os.replace(file.name, path)
    directory = os.open(path.parent, os.O_RDONLY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)


def load(path):
    return json.loads(path.read_text())


def read_or(path, default):
    return load(path) if path.exists() else default


@contextmanager
def lock(root):
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    with (root / ".sync.lock").open("a") as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        yield


def stage(root, system, source, raw, records):
    source_digest = digest([system, source])
    raw_digest = digest(raw)
    raw_path = root / "raw" / system / source_digest / (raw_digest + ".json")
    if not raw_path.exists():
        save(raw_path, raw)
    for row in records:
        key = digest([row["sourceSystem"], row["sourceKey"], row["revision"]])
        path = root / "records" / (key + ".json")
        if not path.exists():
            save(path, row)


def pages_asana(endpoint, token, query, get=request):
    query = {**query, "limit": 100}
    while True:
        page = get(ASANA + endpoint, token, query)
        yield from page["data"]
        cursor = (page.get("next_page") or {}).get("offset")
        if not cursor:
            break
        query["offset"] = cursor


def asana_project(project, token, get=request):
    fields = "gid,name,completed,completed_at,created_at,modified_at,permalink_url,notes,assignee.name,memberships.project.gid,memberships.section.name,custom_fields.name,custom_fields.display_value"
    for task in pages_asana("projects/" + quote(project, safe="") + "/tasks", token, {"opt_fields": fields, "completed_since": "1970-01-01T00:00:00Z"}, get):
        key = quote(task["gid"], safe="")
        task["comments"] = [c for c in pages_asana("tasks/" + key + "/stories", token,
            {"opt_fields": "gid,resource_subtype,text,created_at,created_by.name"}, get) if c.get("resource_subtype") == "comment_added"]
        task["attachments"] = list(pages_asana("attachments", token, {"parent": key, "opt_fields": "gid,name,permanent_url"}, get))
        yield task


def stage_asana(root, project, tasks, examples, captured, annotations=None):
    count = 0
    kinds = {}
    keys = []
    for task in tasks:
        if not task.get("permalink_url"):
            raise ValueError("Asana task has no source link.")
        row = asana_record(task, project, examples, captured, (annotations or {}).get(task["gid"], []))
        stage(root, "asana", task["gid"], task, [row])
        count += 1
        keys.append(task["gid"])
        kind = row["recordKind"]
        kinds[kind] = kinds.get(kind, 0) + 1
    # This manifest is not a deletion signal. Preserve older snapshots if a task leaves the project.
    save(root / "state" / ("asana-" + digest(project) + ".json"), {"capturedAt": captured, "project": project, "tasks": keys})
    return {"sourceItems": count, **kinds}


def gmail_reader():
    token_path = os.environ.get("ACQUISITION_GMAIL_OAUTH_FILE")
    if token_path:
        from google.auth.transport.requests import Request as RefreshRequest
        from google.oauth2.credentials import Credentials
        path = protected_path(token_path)
        if path.stat().st_mode & 0o077:
            raise ValueError("OAuth file must have private file permissions.")
        scope = "https://www.googleapis.com/auth/gmail.readonly"
        creds = Credentials.from_authorized_user_file(str(path), scopes=[scope])
        def api(endpoint, query):
            if not creds.valid:
                creds.refresh(RefreshRequest())
            return request(GMAIL + endpoint, creds.token, query)
        return api
    token = os.environ["ACQUISITION_GMAIL_READ_TOKEN"]
    return lambda endpoint, query: request(GMAIL + endpoint, token, query)


def full_gmail_ids(label, api):
    ids = set()
    q = {"labelIds": label, "maxResults": 500}
    while True:
        page = api("messages", q)
        ids.update(m["id"] for m in page.get("messages", []))
        if not page.get("nextPageToken"):
            return ids
        q["pageToken"] = page["nextPageToken"]


def gmail_history(label, after, api):
    ids = set()
    q = {"startHistoryId": after, "labelId": label, "maxResults": 500}
    while True:
        page = api("history", q)
        for event in page.get("history", []):
            for field in ("messages", "messagesAdded", "labelsAdded", "labelsRemoved", "messagesDeleted"):
                for change in event.get(field, []):
                    ids.add(change.get("message", change)["id"])
        if not page.get("nextPageToken"):
            return ids, page["historyId"]
        q["pageToken"] = page["nextPageToken"]


def stage_gmail(root, mailbox, label, api, market=None, full=False):
    profile = api("profile", {})
    if profile["emailAddress"].casefold() != mailbox.casefold():
        raise ValueError("Credential belongs to a different mailbox.")
    folders = api("labels", {})["labels"]
    if not any(f["id"] == label and f.get("type") == "user" for f in folders):
        raise ValueError("A configured user-created intake label is required.")
    path = root / "state" / ("gmail-" + digest([mailbox.casefold(), label]) + ".json")
    state = read_or(path, {})
    after = state.get("historyId")
    if after and not full:
        try:
            ids, cursor = gmail_history(label, after, api)
        except HTTPError as err:
            if err.code != 404:
                raise
            after = None
    if not after or full:
        # Capture a high-water mark before listing. New mail during the scan will also be replayed next time.
        cursor = profile["historyId"]
        ids = full_gmail_ids(label, api)
    captured = now()
    counts = {"sourceItems": 0, "lead": 0, "unresolved": 0, "outOfScope": 0}
    for mid in sorted(ids):
        endpoint = "messages/" + quote(mid, safe="")
        try:
            meta = api(endpoint, {"format": "minimal"})
            if label not in meta.get("labelIds", []):
                counts["outOfScope"] += 1
                continue
            msg = api(endpoint, {"format": "full"})
        except HTTPError as err:
            if err.code != 404:
                raise
            counts["outOfScope"] += 1
            continue
        if label not in msg.get("labelIds", []):
            counts["outOfScope"] += 1
            continue
        for part in leaves(msg["payload"]):
            body = part.get("body") or {}
            if body.get("attachmentId") and "data" not in body and body.get("size", 0) <= MAX_ATTACHMENT:
                data = api(endpoint + "/attachments/" + quote(body["attachmentId"], safe=""), {})
                body["data"] = data["data"]
        records = gmail_records(mailbox, msg, captured, market)
        stage(root, "gmail", [mailbox.casefold(), mid], msg, records)
        counts["sourceItems"] += 1
        for row in records:
            counts[row["recordKind"]] += 1
    save(path, {"historyId": cursor, "capturedAt": captured, **counts})
    return counts


def review_options(root, manifest):
    """Replay a reviewer's structured options for an otherwise unreadable source item."""
    key = manifest.get("stagedRecord", "")
    if len(key) != 64 or any(c not in "0123456789abcdef" for c in key):
        raise ValueError("Expected a staged record hash.")
    original = load(root / "records" / (key + ".json"))
    if original.get("recordKind") != "unresolved" or original["sourceSystem"] != "gmail":
        raise ValueError("Only unresolved mail evidence can be expanded.")
    options = manifest["options"]
    if not isinstance(options, list) or not options:
        raise ValueError("No reviewed options supplied.")
    when = manifest["reviewedAt"]
    if datetime.fromisoformat(when.replace("Z", "+00:00")).tzinfo is None:
        raise ValueError("Review timestamp requires a timezone.")
    if not manifest.get("reviewedBy"):
        raise ValueError("Record the reviewer.")
    # Keeping one designated primary key promotes the original held item when the review succeeds.
    primary = manifest.get("primaryOptionId") or (options[0].get("optionId") if len(options) == 1 else None)
    if not primary or primary not in [o.get("optionId") for o in options]:
        raise ValueError("Identify which option replaces the original unresolved item.")
    previous_path = root / "state" / ("review-" + key + ".json")
    previous = read_or(previous_path, {})
    if previous and (primary != previous["primaryOptionId"] or not set(previous["optionIds"]).issubset(o.get("optionId") for o in options)):
        raise ValueError("Keep the original primary option and all previously reviewed option IDs.")
    seen = set()
    rows = []
    for opt in options:
        option_key = opt.get("optionId")
        if not isinstance(option_key, str) or not option_key.strip() or option_key in seen or not opt.get("address"):
            raise ValueError("Reviewed options require distinct stable option IDs and addresses.")
        seen.add(option_key)
        facts = {k:v for k,v in original["facts"].items() if k != "Review reason"}
        facts.update(opt.get("facts", {}))
        facts.update({"Option identifier": option_key, "Reviewed by": manifest["reviewedBy"], "Review source item": original["sourceKey"]})
        row = {**original, "sourceUpdatedAt": when, "observedAt": when, "sourceKey": original["sourceKey"] if option_key == primary else original["sourceKey"] + "/option/" + digest(option_key)[:24],
               "recordKind": "lead", "market": opt.get("market") or original["market"], "siteName": opt.get("siteName") or opt["address"],
               "address": opt["address"], "sourceText": opt.get("sourceText") or original["sourceText"], "facts": facts}
        row.pop("revision")
        rows.append(bounded(row, [key, opt, when]))
    stage(root, "gmail", ["review", key], manifest, rows)
    save(previous_path, {"primaryOptionId": primary, "optionIds": sorted(seen)})
    return {"reviewedOptions": len(rows)}


def publish(root, endpoint, token, send=request):
    url = urlparse(endpoint)
    if url.path != "/api/acquisition/import" or url.username or url.password or url.query or url.fragment or (url.scheme != "https" and not (url.scheme == "http" and url.hostname in ("localhost", "127.0.0.1"))):
        raise ValueError("Expected an HTTPS acquisition import endpoint or local test server.")
    # Older observations first, matching the sink's immutable revision and current-row policy.
    rows = []
    for path in (root / "records").glob("*.json"):
        receipt = root / "receipts" / digest(endpoint) / path.name
        if not receipt.exists():
            value = load(path)
            rows.append((value.get("sourceUpdatedAt", value["observedAt"]), path.stem, value, receipt))
    for _, key, value, receipt in sorted(rows, key=lambda x: (x[0], x[1])):
        payload = {"records": [value]}
        # A fresh spool may re-observe the same revision at a later time. The server validates
        # the complete request for each receipt and independently deduplicates upstream revisions.
        response = send(endpoint, token, payload=payload, key=digest(payload))
        if not isinstance(response, dict) or not (response.get("replayed") is True or response.get("imported", 0) + response.get("unchanged", 0) == 1):
            raise ValueError("Acquisition import did not acknowledge receipt.")
        save(receipt, {"key": key, "at": now()})
    return {"acknowledged": len(rows)}


def run_configured(root, config, do_publish):
    # A provider outage should not interrupt imports from another configured source.
    results, failures = {}, {}
    started = now()
    for channel in ("asana", "gmail"):
        settings = config.get(channel)
        if settings is None:
            continue
        try:
            if channel == "asana":
                project = settings["project"]
                tasks = asana_project(project, os.environ["ACQUISITION_ASANA_READ_TOKEN"])
                results[channel] = stage_asana(root, project, tasks, set(settings["exampleIds"]), started, settings.get("commentEvents"))
            else:
                results[channel] = stage_gmail(root, settings["mailbox"], settings["labelId"], gmail_reader(), settings.get("market"))
        except Exception as exc:
            failures[channel] = type(exc).__name__
    if not results and not failures:
        raise ValueError("No source channels were configured.")
    if do_publish:
        try:
            results["publish"] = publish(root, os.environ["ACQUISITION_IMPORT_URL"], os.environ["ACQUISITION_IMPORT_TOKEN"])
        except Exception as exc:
            failures["publish"] = type(exc).__name__
    save(root / "state" / "last-run.json", {"startedAt": started, "endedAt": now(), "counts": results, "failures": failures})
    if failures:
        raise RuntimeError("One or more private intake streams require attention.")
    return results


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--private-dir", required=True)
    modes = parser.add_subparsers(dest="mode", required=True)
    for mode in ("asana", "asana-export"):
        p = modes.add_parser(mode)
        if mode == "asana-export":
            p.add_argument("--input", required=True, help="Private JSON object with project, tasks (including comments) and capturedAt")
        else:
            p.add_argument("--project", required=True)
        p.add_argument("--example-id", action="append", default=[])
        p.add_argument("--comment-events", help="Private mapping of verified task and story IDs to sourced claims")
    g = modes.add_parser("gmail")
    g.add_argument("--mailbox", required=True)
    g.add_argument("--label-id", required=True)
    g.add_argument("--market")
    g.add_argument("--full", action="store_true")
    ge = modes.add_parser("gmail-export")
    ge.add_argument("--input", required=True, help="Private JSON with mailbox, labelId, capturedAt, messages (Gmail full format)")
    ge.add_argument("--mailbox", required=True)
    ge.add_argument("--label-id", required=True)
    ge.add_argument("--market")
    modes.add_parser("publish")
    run = modes.add_parser("run")
    run.add_argument("--config", required=True)
    run.add_argument("--publish", action="store_true")
    modes.add_parser("review-options").add_argument("--input", required=True)
    args = parser.parse_args()
    root = protected_path(args.private_dir)
    annotations = load(protected_path(args.comment_events)) if getattr(args, "comment_events", None) else None
    with lock(root):
        if args.mode == "asana":
            token = os.environ["ACQUISITION_ASANA_READ_TOKEN"]
            result = stage_asana(root, args.project, asana_project(args.project, token), set(args.example_id), now(), annotations)
        elif args.mode == "asana-export":
            raw = load(protected_path(args.input))
            result = stage_asana(root, raw["project"]["gid"], raw["tasks"], set(args.example_id), raw["capturedAt"], annotations)
        elif args.mode == "gmail":
            result = stage_gmail(root, args.mailbox, args.label_id, gmail_reader(), args.market, args.full)
        elif args.mode == "run":
            result = run_configured(root, load(protected_path(args.config)), args.publish)
        elif args.mode == "gmail-export":
            raw = load(protected_path(args.input))
            if args.mailbox.casefold() != raw["mailbox"].casefold() or raw["labelId"] != args.label_id:
                raise ValueError("Export does not match the designated mailbox and label.")
            if any(args.label_id not in msg.get("labelIds", []) for msg in raw["messages"]):
                raise ValueError("Export contains messages outside the designated label.")
            counts = {"sourceItems": len(raw["messages"]), "lead": 0, "unresolved": 0}
            for msg in raw["messages"]:
                rows = gmail_records(args.mailbox, msg, raw["capturedAt"], args.market)
                stage(root, "gmail", [args.mailbox.casefold(), msg["id"]], msg, rows)
                for row in rows:
                    counts[row["recordKind"]] += 1
            result = counts
        elif args.mode == "review-options":
            result = review_options(root, load(protected_path(args.input)))
        else:
            result = publish(root, os.environ["ACQUISITION_IMPORT_URL"], os.environ["ACQUISITION_IMPORT_TOKEN"])
    print(json.dumps(result, sort_keys=True))


if __name__ == "__main__":
    try:
        main()
    except HTTPError as exc:
        print("Provider or import endpoint returned HTTP " + str(exc.code) + "; rerun after recovery.", file=sys.stderr)
        sys.exit(1)
    except Exception as exc:
        # Provider payloads, URLs, names, filesystem paths and raw identifiers stay out of shared run logs.
        print("Private intake failed (" + type(exc).__name__ + "); inspect the private source and retry.", file=sys.stderr)
        sys.exit(1)
