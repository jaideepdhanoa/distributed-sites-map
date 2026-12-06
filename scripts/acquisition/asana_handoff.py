"""Reconcile one reviewed acquisition decision with an explicitly mapped Asana task."""
import argparse
import hashlib
import json
import os
import re
import sys
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, build_opener

from sync_intake import ASANA, NoRedirect, load, lock, now, protected_path, read_or, save

STATES = {"pursue", "hold", "pass"}
TASK_FIELDS = ",".join([
    "gid", "completed", "modified_at", "memberships.project.name", "memberships.project.gid",
    "custom_fields.name", "custom_fields.resource_subtype", "custom_fields.enabled",
    "custom_fields.is_value_read_only", "custom_fields.has_notifications_enabled", "custom_fields.enum_value.gid", "custom_fields.text_value",
    "custom_fields.enum_options.name", "custom_fields.enum_options.enabled",
])


class ReconcileError(Exception):
    """Messages must exclude provider responses, names and property information."""


def require(condition, message):
    if not condition:
        raise ReconcileError(message)


def digest(value):
    raw = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()
    return hashlib.sha256(raw).hexdigest()


def mapping_valid(m):
    def gid(value):
        return isinstance(value, str) and re.fullmatch(r"[0-9]+", value)
    require(isinstance(m, dict) and set(m) == {"siteId", "taskId", "projectId", "projectName", "fields"},
            "Supply exactly one site, task, project and field mapping.")
    require(gid(m["taskId"]) and gid(m["projectId"]) and isinstance(m["siteId"], str) and m["siteId"]
            and isinstance(m["projectName"], str) and m["projectName"].strip(), "Invalid site or project mapping.")
    fields = m["fields"]
    require(isinstance(fields, dict) and "disposition" in fields and set(fields) <= {"disposition", "nextStep"},
            "Only a disposition field and optional next-action field may be mapped.")
    field_ids = []
    for key, field in fields.items():
        expected = {"id", "name", "options"} if key == "disposition" else {"id", "name", "approvedValues"}
        require(isinstance(field, dict) and set(field) == expected and gid(field["id"]) and field["name"],
                "Invalid custom-field mapping.")
        if key == "nextStep":
            approved = field["approvedValues"]
            require(isinstance(approved, list) and all(isinstance(v, str) and 0 < len(v) <= 2000 and
                    not re.search(r"@|https?://|www\.|(?:\d[(). +\-]*){7}", v, re.I) for v in approved),
                    "Use reviewed next-action labels without contact information or links.")
        field_ids.append(field["id"])
    require(len(set(field_ids)) == len(field_ids), "Each mapped field must be distinct.")
    options = fields["disposition"]["options"]
    require(isinstance(options, dict) and options and set(options) <= STATES, "Invalid review options.")
    for opt in options.values():
        require(isinstance(opt, dict) and set(opt) == {"id", "name"} and gid(opt["id"]) and opt["name"],
                "Invalid disposition option.")
    require(len({opt["id"] for opt in options.values()}) == len(options), "Options must map unambiguously.")


def reviewed(m, site):
    require(site.get("id") == m["siteId"] and site.get("recordKind") == "lead", "The named lead is unavailable.")
    sources = [s for s in site.get("sources", []) if s.get("sourceSystem") == "asana" and
               s.get("sourceKey") == m["taskId"] and s.get("isCurrent") is True and s.get("recordKind") == "lead"]
    require(len(sources) == 1 and sources[0].get("revision"), "The current Asana source binding is unverified.")
    events = site.get("history") or []
    require(events and all(isinstance(e.get("version"), int) for e in events), "No recorded human review is available.")
    event = max(events, key=lambda e: e["version"])
    decision = event.get("decision")
    require(event.get("actor") and event.get("at") and decision == site.get("decision")
            and decision in m["fields"]["disposition"]["options"] and isinstance(site.get("version"), int)
            and site["version"] >= event["version"], "The latest decision is absent, stale or unmapped.")
    target = {m["fields"]["disposition"]["id"]: m["fields"]["disposition"]["options"][decision]["id"]}
    withheld = False
    if "nextStep" in m["fields"] and event.get("nextStep"):
        require(isinstance(event["nextStep"], str) and event["nextStep"] == site.get("nextStep")
                and len(event["nextStep"]) <= 2000, "The reviewed next action could not be verified.")
        if event["nextStep"] in m["fields"]["nextStep"]["approvedValues"]:
            target[m["fields"]["nextStep"]["id"]] = event["nextStep"]
        else:
            withheld = True
    return {"siteVersion": site["version"], "reviewVersion": event["version"],
            "sourceRevision": sources[0]["revision"], "desired": target, "withheldNextStep": withheld}


def task_state(m, task, desired):
    require(task.get("gid") == m["taskId"] and task.get("completed") is False and task.get("modified_at"),
            "The previously mapped open task is unavailable.")
    projects = [membership.get("project", {}) for membership in task.get("memberships", [])]
    require(len(projects) == 1 and projects[0].get("gid") == m["projectId"] and projects[0].get("name") == m["projectName"],
            "The task does not belong exclusively to the approved project.")
    fields = {field.get("gid"): field for field in task.get("custom_fields", [])}
    observed = {}
    notifications_off = True
    for name, spec in m["fields"].items():
        field = fields.get(spec["id"], {})
        typ = "enum" if name == "disposition" else "text"
        require(field.get("name") == spec["name"] and field.get("enabled") is True and
                field.get("resource_subtype") == typ and field.get("is_value_read_only") is not True,
                "The task field no longer matches the approved mapping.")
        if name == "disposition":
            notifications_off = field.get("has_notifications_enabled") is False
            choices = {c["gid"]: c for c in field.get("enum_options", [])}
            for opt in spec["options"].values():
                actual = choices.get(opt["id"], {})
                require(actual.get("name") == opt["name"] and actual.get("enabled") is True,
                        "A mapped disposition option has changed.")
        if spec["id"] in desired:
            key = "enum_value" if name == "disposition" else "text_value"
            require(key in field, "The provider did not expose the current field value.")
            current = field[key]
            if name == "disposition" and current is not None:
                require(isinstance(current, dict) and current.get("gid"), "The current option cannot be verified.")
                current = current["gid"]
            observed[spec["id"]] = current
    return {"version": task["modified_at"], "values": observed, "notificationsOff": notifications_off}


def plan(root, mapping, site, task):
    mapping_valid(mapping)
    result = reviewed(mapping, site)
    before = task_state(mapping, task, result["desired"])
    manifest = {"schema": 1, "mapping": mapping, "review": result, "observed": before}
    key = digest(manifest)
    with lock(root):
        path = root / "manifests" / (key + ".json")
        if not path.exists():
            save(path, manifest)
    return key, before["values"] == result["desired"]


def apply(root, mapping, key, provider, retry_unapplied=False):
    mapping_valid(mapping)
    require(re.fullmatch(r"[0-9a-f]{64}", key), "Invalid approval digest.")
    journal_path = root / "receipts.json"
    with lock(root):
        manifest = load(root / "manifests" / (key + ".json"))
        require(digest(manifest) == key and manifest.get("mapping") == mapping and "operation" not in manifest,
                "The approved forward manifest or mapping changed.")
        entries = read_or(journal_path, {})
        target_key = digest([mapping["projectId"], mapping["taskId"]])
        require(not any(k != key and e["target"] == target_key and e["state"] == "pending"
                        for k, e in entries.items()), "Another attempt requires reconciliation.")
        prior = entries.get(key)
        require(not prior or not prior.get("restoredBy"), "This forward handoff was restored. Reconcile again.")
        expected = manifest["review"]
        desired = expected["desired"]
        # Check again on every replay, including a previously acknowledged receipt.
        current = task_state(mapping, provider.task(mapping), desired)
        if prior and prior["state"] == "pending" and current["values"] == desired:
            # A prior request may have committed before its response or our local write was lost.
            # Close that intent even if the upstream reviewer has since edited the next decision.
            prior = {**prior, "state": "verified", "verifiedAt": now(), "remoteVersion": current["version"],
                     "delivery": "matched-after-pending", "readbackHash": digest(current["values"])}
            entries[key] = prior
            save(journal_path, entries)
        require(reviewed(mapping, provider.site(mapping)) == expected,
                "The reviewed platform record changed. Generate a fresh reconciliation.")
        require(not prior or prior["state"] != "retired", "This manifest has been retired.")
        if prior and prior["state"] != "pending":
            require(current["values"] == desired, "The previously acknowledged result has drifted. Reconcile again.")
            return "verified"
        if current["values"] == desired:
            entries[key] = {"target": target_key, "state": "verified", "verifiedAt": now(), "remoteVersion": current["version"],
                            "delivery": "already-aligned", "readbackHash": digest(current["values"])}
            save(journal_path, entries)
            return "verified"
        require(current == manifest["observed"], "The original task version or field values changed. Reconcile again.")
        require(current["notificationsOff"], "Field notifications are enabled or unverified. Retain the dry-run.")
        require(not prior or retry_unapplied, "Prior intent remains unconfirmed. Verify the earlier request before retrying.")
        entries[key] = {"target": target_key, "state": "pending", "attemptedAt": now(), "attempts": (prior or {}).get("attempts", 0) + 1}
        save(journal_path, entries)
        # Once the intent is durable, only update the mapped fields that differ.
        changes = {field: value for field, value in desired.items() if current["values"][field] != value}
        provider.update(mapping, changes)
        readback = task_state(mapping, provider.task(mapping), desired)
        require(readback["values"] == desired, "The provider did not confirm the desired values. Reconciliation required.")
        entries[key].update(state="verified", verifiedAt=now(), remoteVersion=readback["version"],
                            delivery="write-read-back", readbackHash=digest(readback["values"]))
        save(journal_path, entries)
        require(reviewed(mapping, provider.site(mapping)) == expected,
                "The reviewed platform record changed during delivery. Reconcile again.")
        return "verified"


def approved_manifest(root, mapping, key):
    require(isinstance(key, str) and re.fullmatch(r"[0-9a-f]{64}", key), "Invalid handoff digest.")
    path = root / "manifests" / (key + ".json")
    require(path.is_file(), "The reviewed manifest is unavailable.")
    manifest = load(path)
    require(digest(manifest) == key and manifest.get("mapping") == mapping, "The manifest or mapping changed.")
    return manifest


def restore_evidence(root, mapping, original, entries):
    """The before and after values come only from a verified forward write."""
    manifest = approved_manifest(root, mapping, original)
    receipt = entries.get(original, {})
    target = digest([mapping["projectId"], mapping["taskId"]])
    require("operation" not in manifest and receipt.get("target") == target and receipt.get("state") == "verified"
            and receipt.get("delivery") == "write-read-back", "A verified forward write and its readback are required.")
    expected = manifest["review"]
    field = mapping["fields"]["disposition"]
    previous = manifest["observed"]["values"][field["id"]]
    require(previous != expected["desired"][field["id"]] and
            (previous is None or previous in {opt["id"] for opt in field["options"].values()}),
            "There is no changed disposition with a verified, restorable option.")
    require(receipt.get("remoteVersion") and receipt.get("readbackHash") == digest(expected["desired"]),
            "The forward receipt does not verify the expected task values.")
    return receipt, expected, {field["id"]: previous}


def plan_restore(root, mapping, original, provider):
    mapping_valid(mapping)
    with lock(root):
        entries = read_or(root / "receipts.json", {})
        receipt, review, restore = restore_evidence(root, mapping, original, entries)
        pending = any(e["target"] == receipt["target"] and e["state"] == "pending" for e in entries.values())
        require(not receipt.get("restoredBy") and not pending, "This task already has a restore or unsettled handoff.")
        account = provider.identity()
        require(reviewed(mapping, provider.site(mapping)) == review, "The platform source or review changed.")
        current = task_state(mapping, provider.task(mapping), review["desired"])
        require(current["version"] == receipt["remoteVersion"] and current["values"] == review["desired"]
                and current["notificationsOff"], "The task changed or quiet field settings are unverified.")
        preview = {"schema": 1, "operation": "restore-disposition", "original": original, "mapping": mapping,
                   "account": account, "afterForward": current, "restore": restore}
        key = digest(preview)
        save(root / "manifests" / (key + ".json"), preview)
        return key


def apply_restore(root, mapping, key, provider, retry_unapplied=False):
    mapping_valid(mapping)
    with lock(root):
        preview = approved_manifest(root, mapping, key)
        require(preview.get("operation") == "restore-disposition", "Approve a disposition restore manifest.")
        account = provider.identity()
        require(account == preview["account"], "The account used to review the restore changed.")
        journal = root / "receipts.json"
        entries = read_or(journal, {})
        original = preview["original"]
        forward, review, restore = restore_evidence(root, mapping, original, entries)
        after = preview["afterForward"]
        require(restore == preview["restore"] and after["version"] == forward["remoteVersion"]
                and after["values"] == review["desired"] and after["notificationsOff"],
                "The restore no longer matches the verified forward receipt.")
        require(not forward.get("restoredBy") or forward["restoredBy"] == key, "Another restore superseded this operation.")
        prior = entries.get(key)
        require(not prior or prior["state"] in ("pending", "restored"), "The restore intent was retired.")
        require(not forward.get("restoredBy") or (prior and prior["state"] == "restored"),
                "The original handoff and restore receipt disagree.")
        require(not any(k != key and e["target"] == forward["target"] and e["state"] == "pending" for k, e in entries.items()),
                "Another attempt requires reconciliation.")
        require(reviewed(mapping, provider.site(mapping)) == review, "The platform source or review changed.")
        current = task_state(mapping, provider.task(mapping), review["desired"])
        restored = {**after["values"], **restore}
        if prior and prior["state"] == "restored":
            require(current["values"] == restored and current["version"] == prior["remoteVersion"],
                    "The restored task changed. Reconcile again.")
            return "restored"
        require(current["notificationsOff"], "Field notifications are enabled or unverified.")
        if prior and current["values"] == restored:
            delivery = "matched-after-pending"
        else:
            require(current == after, "The task no longer matches the approved after-state. Reconcile again.")
            require(not prior or retry_unapplied, "Confirm the earlier request has settled before retrying.")
            entries[key] = {"target": forward["target"], "operation": "restore-disposition", "state": "pending",
                            "attemptedAt": now(), "attempts": (prior or {}).get("attempts", 0) + 1}
            save(journal, entries)
            provider.update(mapping, restore)
            current = task_state(mapping, provider.task(mapping), review["desired"])
            require(current["values"] == restored, "The restored values were not verified. Retain the pending intent.")
            delivery = "write-read-back"
        entries[key].update(state="restored", delivery=delivery, verifiedAt=now(), remoteVersion=current["version"],
                            readbackHash=digest(restored))
        forward["restoredBy"] = key
        save(journal, entries)
        require(reviewed(mapping, provider.site(mapping)) == review, "The platform review changed during restoration.")
        return "restored"


def retire_pending(root, mapping, old, replacement, provider):
    """Record an operator-reviewed supersession; this path never calls PUT."""
    require(old != replacement and all(re.fullmatch(r"[0-9a-f]{64}", v) for v in [old, replacement]),
            "Provide distinct prior and replacement manifest digests.")
    with lock(root):
        previous = approved_manifest(root, mapping, old)
        updated = approved_manifest(root, mapping, replacement)
        require("operation" not in updated, "Review a fresh forward reconciliation before retiring this intent.")
        if previous.get("operation") == "restore-disposition":
            require(provider.identity() == previous["account"], "The account used to review the restore changed.")
        require(reviewed(mapping, provider.site(mapping)) == updated["review"], "The replacement review has changed.")
        require(task_state(mapping, provider.task(mapping), updated["review"]["desired"]) == updated["observed"],
                "The replacement remote snapshot has changed.")
        path = root / "receipts.json"
        entries = read_or(path, {})
        require(entries.get(old, {}).get("state") == "pending", "Only an unsettled intent can be retired.")
        entries[old].update(state="retired", replacement=replacement, retiredAt=now())
        save(path, entries)


class Provider:
    def __init__(self, apply_enabled):
        origin = os.environ.get("ACQUISITION_REVIEW_ORIGIN", "")
        parts = urlsplit(origin)
        require(parts.scheme == "https" and parts.hostname and not parts.username and not parts.password
                and parts.path in ("", "/") and not parts.query and not parts.fragment, "Configure a trusted HTTPS platform origin.")
        self.workspace = origin.rstrip("/") + "/api/acquisition"
        self.cookie = os.environ.get("ACQUISITION_REVIEW_COOKIE")
        self.read_token = os.environ.get("ACQUISITION_ASANA_READ_TOKEN")
        self.write_token = os.environ.get("ACQUISITION_ASANA_HANDOFF_TOKEN") if apply_enabled else None
        require(self.cookie and self.read_token, "Missing read credentials.")
        require(not apply_enabled or self.write_token, "Missing handoff write credential.")

    @staticmethod
    def fetch(url, headers, payload=None):
        data = None if payload is None else json.dumps(payload).encode()
        req = Request(url, headers={**headers, "Accept": "application/json", "Content-Type": "application/json"},
                      data=data, method="GET" if data is None else "PUT")
        with build_opener(NoRedirect).open(req, timeout=45) as response:
            return json.load(response)

    def identity(self):
        headers = {"Cookie": self.cookie}
        account = self.fetch(self.workspace.rsplit("/", 1)[0] + "/me", headers).get("u")
        require(isinstance(account, str) and account, "The signed-in platform account could not be verified.")
        access = self.fetch(self.workspace + "?pageSize=1", headers)
        require(access.get("canReadPrivateSources") is True and access.get("canDecide") is True,
                "A current full-source acquisition reviewer is required to restore a decision.")

        def asana_account(token):
            result = self.fetch(ASANA + "users/me?opt_fields=gid", {"Authorization": "Bearer " + token})
            gid = result.get("data", {}).get("gid")
            require(isinstance(gid, str) and re.fullmatch(r"[0-9]+", gid), "The Asana identity could not be verified.")
            return gid

        reader = asana_account(self.read_token)
        if self.write_token:
            require(asana_account(self.write_token) == reader, "The Asana reader and writer identify different accounts.")
        return {"platform": account, "asana": reader}

    def site(self, mapping):
        headers = {"Cookie": self.cookie}
        cursor = None
        visited = set()
        while True:
            query = {"pageSize": 50}
            if cursor is not None:
                query["cursor"] = cursor
            result = self.fetch(self.workspace + "?" + urlencode(query), headers)
            require(result.get("canReadPrivateSources") is True, "Platform source-read permission is required.")
            matches = [s for s in result.get("sites", []) if s.get("id") == mapping["siteId"]]
            if matches:
                require(len(matches) == 1, "The site mapping is ambiguous.")
                site = dict(matches[0])
                break
            cursor = result.get("nextCursor")
            require(isinstance(cursor, str) and cursor and cursor not in visited, "The named site could not be verified.")
            visited.add(cursor)

        # The queue contains a bounded preview. The named task binding and review
        # can occur outside it, and every history page must describe the same version.
        sources, decisions, cursor, visited = [], [], None, set()
        while True:
            query = {"siteId": mapping["siteId"], "pageSize": 50}
            if cursor is not None:
                query["cursor"] = cursor
            detail = self.fetch(self.workspace + "/detail?" + urlencode(query), headers)
            require(detail.get("siteId") == site["id"] and detail.get("version") == site.get("version")
                    and isinstance(detail.get("sources"), list) and isinstance(detail.get("history"), list),
                    "The site or its review history changed during reconciliation.")
            sources.extend(detail["sources"])
            decisions.extend(detail["history"])
            cursor = detail.get("nextCursor")
            if cursor is None:
                return {**site, "sources": sources, "history": decisions}
            require(type(cursor) is int and cursor > 0 and cursor not in visited, "The history cursor could not be verified.")
            visited.add(cursor)

    def task(self, mapping):
        url = ASANA + "tasks/" + mapping["taskId"] + "?" + urlencode({"opt_fields": TASK_FIELDS})
        return self.fetch(url, {"Authorization": "Bearer " + self.read_token})["data"]

    def update(self, mapping, changes):
        require(self.write_token, "Missing handoff write credential.")
        return self.fetch(ASANA + "tasks/" + mapping["taskId"], {"Authorization": "Bearer " + self.write_token},
                          {"data": {"custom_fields": changes}})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--private-dir", type=protected_path, required=True)
    parser.add_argument("--mapping", type=protected_path, required=True)
    parser.add_argument("--offline", type=protected_path, help="Private {site,task} snapshot for read-only planning.")
    parser.add_argument("--apply", metavar="APPROVED_MANIFEST_SHA256")
    parser.add_argument("--plan-restore", metavar="VERIFIED_FORWARD_SHA256")
    parser.add_argument("--restore", metavar="APPROVED_RESTORE_SHA256")
    parser.add_argument("--retry-unapplied", action="store_true")
    parser.add_argument("--retire-pending", nargs=2, metavar=("PRIOR_DIGEST", "REPLACEMENT_DIGEST"))
    parser.add_argument("--confirmed-quiet-window", action="store_true",
                        help="Operator verified exclusive field ownership and no downstream notifications or rules.")
    args = parser.parse_args()
    try:
        os.umask(0o077)
        require(sum(bool(x) for x in (args.offline, args.apply, args.retire_pending, args.plan_restore, args.restore)) <= 1 and
                (not args.retry_unapplied or args.apply or args.restore), "Choose one handoff mode.")
        require(not (args.apply or args.restore) or args.confirmed_quiet_window,
                "Apply requires a verified single-writer window without notifying rules or integrations.")
        mapping = load(args.mapping)
        mapping_valid(mapping)
        if args.plan_restore:
            key = plan_restore(args.private_dir, mapping, args.plan_restore, Provider(False))
            print("review restore " + key)
        elif args.restore:
            print(apply_restore(args.private_dir, mapping, args.restore, Provider(True), args.retry_unapplied))
        elif args.retire_pending:
            retire_pending(args.private_dir, mapping, *args.retire_pending, Provider(False))
            print("retired")
        elif args.apply:
            status = apply(args.private_dir, mapping, args.apply, Provider(True), args.retry_unapplied)
            withheld = load(args.private_dir / "manifests" / (args.apply + ".json"))["review"]["withheldNextStep"]
            print(status + ("; unmapped next action withheld" if withheld else ""))
        else:
            if args.offline:
                snapshots = load(args.offline)
                site, task = snapshots["site"], snapshots["task"]
            else:
                provider = Provider(False)
                site, task = provider.site(mapping), provider.task(mapping)
            key, aligned = plan(args.private_dir, mapping, site, task)
            withheld = load(args.private_dir / "manifests" / (key + ".json"))["review"]["withheldNextStep"]
            state = "aligned" if aligned else "review"
            print(state + (" (unmapped next action withheld) " if withheld else " ") + key)
        return 0
    except ReconcileError as error:
        print(str(error), file=sys.stderr)
    except Exception:
        print("Handoff interrupted. Retain private manifests and receipts and reconcile before retrying.", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
