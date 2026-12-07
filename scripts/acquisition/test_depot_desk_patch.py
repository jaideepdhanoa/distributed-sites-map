import copy
import json
from pathlib import Path
import tempfile
import unittest
from uuid import uuid4

from depot_desk_patch import BOUND, manifest_digest, run

RELEASE = "4" * 40


class Custodian:
    def __init__(self, changes):
        self.changes = changes
        self.base = []
        for i, item in enumerate(changes):
            self.base.append({"siteId": item["siteId"], "sourceSystem": item["sourceSystem"],
                              "sourceKey": "fixture-source-" + str(i), "revision": "r1", "sourceEpoch": "7",
                              "siteVersion": 3, "expectedHash": "a" * 64, "targetHash": str(i + 1) * 64})
        self.hashes = [record["expectedHash"] for record in self.base]
        self.calls = []
        self.lose_response = False
        self.readback_raced = False
        self.preview_transform = None
        self.corrupt_receipt = False

    def execute(self, command):
        action = command["action"]
        self.calls.append(action)
        if action == "previewDeskPatch":
            self.assert_batch(command)
            result = [dict(idx=i, **target) for i, target in enumerate(self.base)]
            return self.preview_transform(result) if self.preview_transform else result
        if action == "patchDesk":
            for item, target, patch in zip(command["changes"], self.base, self.changes):
                if item != {**target, "patch": patch["patch"]}:
                    raise ValueError("Incorrect patch")
            result = [dict(idx=i, hash=target["targetHash"], replayed=self.hashes[i] == target["targetHash"])
                      for i, target in enumerate(self.base)]
            self.hashes = [target["targetHash"] for target in self.base]
            if self.lose_response:
                self.lose_response = False
                raise OSError("lost response")
            if self.corrupt_receipt:
                result[0]["hash"] = "f" * 64
            return list(reversed(result))
        if action == "resolveDesk":
            return [dict(idx=i, siteVersion=target["siteVersion"], sourceEpoch=target["sourceEpoch"],
                         recordHash=self.hashes[i]) for i, target in enumerate(self.base)]
        if action == "inspectDesk":
            if self.readback_raced:
                self.hashes[0] = "e" * 64
            views = [{"provenance": "independent", "withheld": False, "hasNote": True, "hasLayout": True}]
            return [dict(idx=i, current=True, views=views) for i in range(len(self.base))]
        raise AssertionError(action)

    def assert_batch(self, command):
        if command["changes"] != self.changes:
            raise ValueError("Incorrect preview manifest")


class AdditiveDesk(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.path = Path(temporary.name) / "private-checkpoint.json"
        self.changes = [{"siteId": str(uuid4()), "sourceSystem": "sheets",
                         "patch": {"kind": "work-order", "note": "private observed facts", "reader": "fictional-reader",
                                   "asOf": "2026-01-01", "resourceHash": "9" * 64,
                                   "question": "Which survey?", "citations": []}},
                        {"siteId": str(uuid4()), "sourceSystem": "asana", "patch": {"kind": "layout"}}]
        self.site = Custodian(self.changes)

    def run_cli(self, action, **kwargs):
        return run(action, RELEASE, self.changes, self.path, self.site.execute, **kwargs)

    def test_private_receipt_pins_manifest_release_and_server_resolved_sources(self):
        self.assertEqual(self.run_cli("stage"), {"staged": 2})
        self.assertEqual(self.path.stat().st_mode & 0o777, 0o600)
        raw = self.path.read_text()
        self.assertNotIn("private observed facts", raw)
        self.assertNotIn("fictional-reader", raw)
        self.assertNotIn("9" * 64, raw)
        state = json.loads(raw)
        self.assertEqual(set(state["targets"][0]), set(BOUND))
        self.assertEqual(state["release"], RELEASE)
        self.assertEqual(self.run_cli("stage"), {"staged": 2})
        with self.assertRaises(ValueError):
            run("apply", "5" * 40, self.changes, self.path, self.site.execute)
        self.changes[0]["patch"]["note"] += " edited"
        with self.assertRaises(ValueError):
            self.run_cli("apply")
        self.assertNotIn("patchDesk", self.site.calls)

    def test_exact_replay_after_ambiguous_commit_and_reader_specific_verification(self):
        self.run_cli("stage")
        self.site.lose_response = True
        with self.assertRaises(OSError):
            self.run_cli("apply")
        self.assertFalse(json.loads(self.path.read_text())["applied"])
        self.assertEqual(self.run_cli("verify"), {"verifiedTargets": 2})
        self.assertEqual(self.run_cli("apply"), {"applied": 2, "replayed": 2})
        self.assertEqual(self.run_cli("apply"), {"applied": 2, "replayed": 2})
        self.assertEqual(self.site.calls.count("patchDesk"), 2)
        self.assertEqual(self.run_cli("verify", reader="fixture"),
                         {"verifiedTargets": 2, "visibleTargets": 1, "heldOrUnavailable": 1})
        self.site.readback_raced = True
        with self.assertRaises(ValueError):
            self.run_cli("verify", reader="fixture")

    def test_receipt_and_revision_mismatch_never_complete(self):
        self.run_cli("stage")
        self.site.corrupt_receipt = True
        with self.assertRaises(ValueError):
            self.run_cli("apply")
        self.assertFalse(json.loads(self.path.read_text())["applied"])
        self.site.base[0]["sourceEpoch"] = "8"
        with self.assertRaises(ValueError):
            self.run_cli("verify")

    def test_rejects_wrong_preview_binding_and_duplicate_resolved_rows(self):
        self.site.preview_transform = lambda targets: [dict(t, siteId=str(uuid4())) for t in targets]
        with self.assertRaises(ValueError):
            self.run_cli("stage")
        self.assertFalse(self.path.exists())
        self.site.preview_transform = None
        self.changes[1] = copy.deepcopy(self.changes[0])
        self.site.base[1] = copy.deepcopy(self.site.base[0])
        with self.assertRaises(ValueError):
            self.run_cli("stage")
        self.assertFalse(self.path.exists())
        with self.assertRaises(ValueError):
            manifest_digest(self.changes * 21)
