import copy
import tempfile
import unittest
from pathlib import Path

import asana_handoff as handoff


class Provider:
    def __init__(self):
        self.mapping = {"siteId": "synthetic", "taskId": "100", "projectId": "200", "projectName": "Synthetic project",
                        "fields": {"disposition": {"id": "300", "name": "Review outcome", "options": {
                            "pursue": {"id": "400", "name": "Pursue"}, "hold": {"id": "401", "name": "Hold"}}},
                                   "nextStep": {"id": "301", "name": "Next action", "approvedValues": ["Inspect access"]}}}
        self.site_record = {"id": "synthetic", "recordKind": "lead", "version": 7, "decision": "pursue", "nextStep": "Inspect access",
                            "sources": [{"sourceSystem": "asana", "sourceKey": "100", "isCurrent": True,
                                         "recordKind": "lead", "revision": "observed"}],
                            "history": [{"actor": "reviewer", "at": "2026-01-20T00:00:00Z", "decision": "pursue",
                                         "nextStep": "Inspect access", "version": 7}]}
        self.task_record = {"gid": "100", "completed": False, "modified_at": "t0",
                            "memberships": [{"project": {"gid": "200", "name": "Synthetic project"}}],
                            "custom_fields": [{"gid": "300", "name": "Review outcome", "resource_subtype": "enum", "enabled": True,
                                               "has_notifications_enabled": False, "enum_value": None, "enum_options": [
                                                    {"gid": "400", "name": "Pursue", "enabled": True},
                                                    {"gid": "401", "name": "Hold", "enabled": True}]},
                                              {"gid": "301", "name": "Next action", "resource_subtype": "text", "enabled": True,
                                               "text_value": "Inspect access"}]}
        self.writes = []
        self.fail_before = False
        self.fail_after = False

    def site(self, _):
        return copy.deepcopy(self.site_record)

    def task(self, _):
        return copy.deepcopy(self.task_record)

    def update(self, _, changes):
        self.writes.append(copy.deepcopy(changes))
        if self.fail_before:
            raise TimeoutError
        for f in self.task_record["custom_fields"]:
            if f["gid"] in changes:
                if f["resource_subtype"] == "enum":
                    f["enum_value"] = {"gid": changes[f["gid"]]}
                else:
                    f["text_value"] = changes[f["gid"]]
        self.task_record["modified_at"] = "t1"
        if self.fail_after:
            raise TimeoutError


class HandoffTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.p = Provider()
        self.mapping = self.p.mapping

    def plan(self):
        return handoff.plan(self.root, self.mapping, self.p.site(None), self.p.task(None))[0]

    def apply(self, key, retry=False):
        return handoff.apply(self.root, self.mapping, key, self.p, retry)

    def test_read_only_plan_and_idempotent_minimal_delivery(self):
        key = self.plan()
        self.assertEqual(self.plan(), key)
        self.assertEqual(self.p.writes, [])
        self.assertEqual(self.apply(key), "verified")
        self.assertEqual(self.apply(key), "verified")
        self.assertEqual(self.p.writes, [{"300": "400"}])
        receipt = handoff.load(self.root / "receipts.json")[key]
        self.assertEqual(receipt["remoteVersion"], "t1")
        self.assertEqual(receipt["delivery"], "write-read-back")
        self.assertEqual(len(receipt["readbackHash"]), 64)

    def test_source_version_and_remote_concurrency_conflicts(self):
        key = self.plan()
        self.p.site_record["version"] += 1
        with self.assertRaises(handoff.ReconcileError):
            self.apply(key)
        self.p.site_record["version"] -= 1
        self.p.task_record["modified_at"] = "other"
        with self.assertRaises(handoff.ReconcileError):
            self.apply(key)
        self.p.task_record["modified_at"] = "t0"
        self.p.task_record["custom_fields"][1]["text_value"] = "New human edit"
        with self.assertRaises(handoff.ReconcileError):
            self.apply(key)
        self.assertEqual(self.p.writes, [])

    def test_unverified_or_notifying_dropdown_is_dry_run_only(self):
        for flag in (None, True):
            self.p.task_record["custom_fields"][0]["has_notifications_enabled"] = flag
            with self.assertRaises(handoff.ReconcileError):
                self.apply(self.plan())
        self.assertEqual(self.p.writes, [])

    def test_out_of_scope_tasks_and_field_drift_stop(self):
        for change in ("example", "completed", "other-project", "wrong-name", "disabled", "wrong-source", "no-review"):
            self.p = Provider()
            if change == "example":
                self.p.site_record["recordKind"] = "example"
            if change == "completed":
                self.p.task_record["completed"] = True
            if change == "other-project":
                self.p.task_record["memberships"].append({"project": {"gid": "900", "name": "Other"}})
            if change == "wrong-name":
                self.p.task_record["custom_fields"][0]["enum_options"][0]["name"] = "Different"
            if change == "disabled":
                self.p.task_record["custom_fields"][0]["enabled"] = False
            if change == "wrong-source":
                self.p.site_record["sources"][0]["isCurrent"] = False
            if change == "no-review":
                self.p.site_record["history"] = []
            with self.subTest(change=change), self.assertRaises(handoff.ReconcileError):
                self.plan()
            self.assertFalse(self.p.writes)

    def test_timeout_after_provider_applied_recovers_by_readback(self):
        key = self.plan()
        self.p.fail_after = True
        with self.assertRaises(TimeoutError):
            self.apply(key)
        self.assertEqual(self.apply(key), "verified")
        self.assertEqual(len(self.p.writes), 1)
        receipt = handoff.load(self.root / "receipts.json")[key]
        self.assertEqual(receipt["delivery"], "matched-after-pending")
        self.assertEqual(receipt["attempts"], 1)

    def test_timeout_before_provider_apply_requires_explicit_retry(self):
        key = self.plan()
        self.p.fail_before = True
        with self.assertRaises(TimeoutError):
            self.apply(key)
        self.p.fail_before = False
        with self.assertRaises(handoff.ReconcileError):
            self.apply(key)
        self.assertEqual(len(self.p.writes), 1)
        self.assertEqual(self.apply(key, True), "verified")

    def test_unsettled_drift_requires_reviewed_replacement_and_no_automatic_overwrite(self):
        key = self.plan()
        self.p.fail_before = True
        with self.assertRaises(TimeoutError):
            self.apply(key)
        self.p.fail_before = False
        self.p.task_record["modified_at"] = "operator-edit"
        self.p.task_record["custom_fields"][1]["text_value"] = "New note"
        newer = self.plan()
        with self.assertRaises(handoff.ReconcileError):
            self.apply(newer)
        handoff.retire_pending(self.root, self.mapping, key, newer, self.p)
        self.assertEqual(len(self.p.writes), 1)
        with self.assertRaises(handoff.ReconcileError):
            self.apply(key)
        self.assertEqual(self.apply(newer), "verified")

    def test_no_clearing_an_unreviewed_next_action_and_no_write_on_noop(self):
        self.p.site_record["history"][0]["nextStep"] = None
        self.p.site_record["nextStep"] = None
        self.p.task_record["custom_fields"][0]["enum_value"] = {"gid": "400"}
        key = self.plan()
        self.assertEqual(self.apply(key), "verified")
        self.assertEqual(self.p.task_record["custom_fields"][1]["text_value"], "Inspect access")
        self.assertFalse(self.p.writes)

    def test_unapproved_free_text_never_leaves_the_workspace(self):
        self.p.site_record["history"][0]["nextStep"] = "Send details to someone@example.invalid"
        self.p.site_record["nextStep"] = self.p.site_record["history"][0]["nextStep"]
        key = self.plan()
        manifest = handoff.load(self.root / "manifests" / (key + ".json"))
        self.assertTrue(manifest["review"]["withheldNextStep"])
        self.assertNotIn("301", manifest["review"]["desired"])
        self.apply(key)
        self.assertEqual(self.p.writes, [{"300": "400"}])

    def test_live_reader_pages_to_mapped_site_and_validates_all_evidence(self):
        from urllib.parse import parse_qs, urlsplit
        real = handoff.Provider.__new__(handoff.Provider)
        real.workspace, real.cookie = "https://example.invalid/api/acquisition", "synthetic"
        original = self.p.site(None)
        def fetch(url, headers):
            path = urlsplit(url)
            fields = parse_qs(path.query)
            if path.path.endswith("/detail"):
                self.assertEqual(fields["siteId"], ["synthetic"])
                if "cursor" not in fields:
                    return {"siteId": "synthetic", "version": 7, "sources": [], "history": original["history"], "nextCursor": 3}
                self.assertEqual(fields["cursor"], ["3"])
                return {"siteId": "synthetic", "version": 7, "sources": original["sources"], "history": [], "nextCursor": None}
            if "cursor" not in fields:
                return {"canReadPrivateSources": True, "sites": [{"id": "other"}], "nextCursor": "other"}
            return {"canReadPrivateSources": True, "sites": [{**original, "sources": [], "history": []}], "nextCursor": None}
        real.fetch = fetch
        got = real.site(self.mapping)
        self.assertEqual(got, original)
        self.assertEqual(handoff.reviewed(self.mapping, got)["sourceRevision"], "observed")
        real.fetch = lambda url, headers: ({**fetch(url, headers), "version": 8} if "/detail?" in url else fetch(url, headers))
        with self.assertRaises(handoff.ReconcileError):
            real.site(self.mapping)

    def test_tampering_stops_before_remote_changes(self):
        key = self.plan()
        path = self.root / "manifests" / (key + ".json")
        value = handoff.load(path)
        value["review"]["desired"]["301"] = "Different action"
        handoff.save(path, value)
        with self.assertRaises(handoff.ReconcileError):
            self.apply(key)
        self.assertFalse(self.p.writes)


if __name__ == "__main__":
    unittest.main()
