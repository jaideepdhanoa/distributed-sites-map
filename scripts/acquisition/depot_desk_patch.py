"""Stage, apply and verify additive changes to current native depot assessments."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import sys

from depot_desk_import import BINDING, call, check, ordered, read
from depot_document_worker import private_token
from depot_review_batch import atomic_private, encoded, exclusive, identifier

SHA = re.compile(r"[0-9a-f]{64}\Z")
RELEASE = re.compile(r"[0-9a-f]{40}\Z")
BOUND = (*BINDING, "siteVersion", "sourceEpoch", "expectedHash", "targetHash")


def manifest_digest(changes):
    check(isinstance(changes, list) and 1 <= len(changes) <= 40)
    for item in changes:
        check(isinstance(item, dict) and set(item) <= {*BINDING, "patch"})
        check(identifier(item.get("siteId")) and item.get("sourceSystem") in ("asana", "sheets"))
        for key in ("sourceKey", "revision"):
            check(key not in item or isinstance(item[key], str) and 0 < len(item[key]) <= 500)
        check(isinstance(item.get("patch"), dict) and item["patch"].get("kind") in ("work-order", "layout"))
    return hashlib.sha256(encoded(changes)).hexdigest()


def check_targets(targets, changes):
    check(isinstance(targets, list) and len(targets) == len(changes))
    for target, item in zip(targets, changes):
        check(isinstance(target, dict) and set(target) == set(BOUND))
        check(all(target[k] == item[k] for k in BINDING if k in item))
        check(all(isinstance(target[k], str) and 0 < len(target[k]) <= 500 for k in ("sourceKey", "revision")))
        check(type(target["siteVersion"]) is int and target["siteVersion"] > 0)
        check(isinstance(target["sourceEpoch"], str) and re.fullmatch(r"\d{1,20}", target["sourceEpoch"]))
        check(all(isinstance(target[k], str) and SHA.fullmatch(target[k]) for k in ("expectedHash", "targetHash")))
    check(len({tuple(t[k] for k in BINDING) for t in targets}) == len(targets))


def current(execute, targets, *, allow_staged=False):
    sources = [{k: t[k] for k in BINDING} for t in targets]
    rows = ordered(execute({"action": "resolveDesk", "sources": sources}), len(sources))
    for target, row in zip(targets, rows):
        check(row.get("siteVersion") == target["siteVersion"] and row.get("sourceEpoch") == target["sourceEpoch"])
        allowed = {target["targetHash"]}
        if allow_staged:
            allowed.add(target["expectedHash"])
        check(row.get("recordHash") in allowed)
    return sources


def run(action, release, changes, checkpoint, execute, reader=None):
    check(action in ("stage", "apply", "verify") and RELEASE.fullmatch(release))
    check(reader is None or action == "verify" and re.fullmatch(r"[A-Za-z0-9._@-]{1,100}", reader))
    digest = manifest_digest(changes)
    count = len(changes)
    with exclusive(checkpoint):
        if action == "stage" and not checkpoint.exists():
            preview = ordered(execute({"action": "previewDeskPatch", "changes": changes}), count)
            # Persist only the binding, previous revision and candidate hash. The
            # operator retains the actual evidence and reader proof separately.
            targets = [{k: row[k] for k in BOUND} for row in preview]
            check_targets(targets, changes)
            atomic_private(checkpoint, {"version": 1, "release": release, "manifestHash": digest,
                                       "targets": targets, "applied": False})
            return {"staged": count}

        saved = read(checkpoint)
        check(saved.get("version") == 1 and saved.get("release") == release and saved.get("manifestHash") == digest)
        check(type(saved.get("applied")) is bool)
        targets = saved["targets"]
        check_targets(targets, changes)
        if action == "stage":
            current(execute, targets, allow_staged=not saved["applied"])
            return {"staged": count}
        if action == "apply":
            if saved["applied"]:
                current(execute, targets)
                return {"applied": count, "replayed": count}
            batch = [{**target, "patch": item["patch"]} for target, item in zip(targets, changes)]
            result = ordered(execute({"action": "patchDesk", "changes": batch}), count)
            check(all(row.get("hash") == t["targetHash"] and type(row.get("replayed")) is bool
                      for row, t in zip(result, targets)))
            saved["applied"] = True
            atomic_private(checkpoint, saved)
            return {"applied": count, "replayed": sum(row["replayed"] for row in result)}

        sources = current(execute, targets)
        report = {"verifiedTargets": count}
        if reader:
            rows = ordered(execute({"action": "inspectDesk", "reader": reader, "sources": sources}), count)
            visible = 0
            for item, row in zip(changes, rows):
                check(row.get("current") is True and isinstance(row.get("views"), list))
                layout = item["patch"]["kind"] == "layout"
                visible += any(v.get("provenance") == ("independent" if layout else "work-order")
                               and v.get("withheld") is False and v.get("hasLayout" if layout else "hasNote") is True
                               for v in row["views"])
            current(execute, targets)
            report.update(visibleTargets=visible, heldOrUnavailable=count - visible)
        return report


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("stage", "apply", "verify"))
    parser.add_argument("--token-file", type=Path, required=True)
    parser.add_argument("--release", required=True)
    parser.add_argument("--manifest", type=Path, required=True)
    parser.add_argument("--checkpoint", type=Path, required=True)
    parser.add_argument("--reader", help="Existing application reader to check during verify.")
    args = parser.parse_args()
    paths = (args.token_file, args.manifest, args.checkpoint, Path(str(args.checkpoint) + ".lock"))
    check(len({p.resolve() for p in paths}) == len(paths))
    token = private_token(args.token_file)
    check(token and RELEASE.fullmatch(args.release))
    execute = lambda command: call(token, args.release, command)
    result = run(args.action, args.release, read(args.manifest), args.checkpoint, execute, args.reader)
    print(json.dumps(result, sort_keys=True))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit("Additive desk operation did not finish. Check the private checkpoint, current release, "
                 "source bindings and reader permission before retrying.")
