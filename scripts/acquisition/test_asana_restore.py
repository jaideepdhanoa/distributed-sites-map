import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import asana_handoff as handoff
from test_asana_handoff import Provider


class RestoreProvider(Provider):
    def __init__(self):
        super().__init__()
        self.account = {"platform": "fixture-operator", "asana": "700"}

    def identity(self):
        return self.account.copy()

    def update(self, mapping, changes):
        # Emulate the provider's representation of a cleared enum on GET.
        try:
            super().update(mapping, changes)
        finally:
            if not self.fail_before:
                if "300" in changes and changes["300"] is None:
                    self.task_record["custom_fields"][0]["enum_value"] = None
                self.task_record["modified_at"] = "write-" + str(len(self.writes))


class RestoreTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.p = RestoreProvider()
        self.m = self.p.mapping

    def plan_forward(self):
        return handoff.plan(self.root, self.m, self.p.site(self.m), self.p.task(self.m))[0]

    def deliver(self):
        key = self.plan_forward()
        self.assertEqual(handoff.apply(self.root, self.m, key, self.p), "verified")
        return key

    def preview(self, key):
        return handoff.plan_restore(self.root, self.m, key, self.p)

    def restore(self, key, retry=False):
        return handoff.apply_restore(self.root, self.m, key, self.p, retry_unapplied=retry)

    def test_restore_blank_changes_only_status_and_preserves_forward_next_action(self):
        text_field = self.p.task_record["custom_fields"][1]
        text_field["text_value"] = "Prior action"
        original = self.deliver()
        first_write = {"300": "400", "301": "Inspect access"}
        self.assertEqual(self.p.writes, [first_write])
        key = self.preview(original)
        self.assertNotEqual(key, original)
        self.assertEqual(self.preview(original), key)
        self.assertEqual(self.p.writes, [first_write])
        self.assertEqual(self.restore(key), "restored")
        self.assertIsNone(self.p.task_record["custom_fields"][0]["enum_value"])
        self.assertEqual(text_field["text_value"], "Inspect access")
        self.assertEqual(self.restore(key), "restored")
        with self.assertRaises(handoff.ReconcileError):
            handoff.apply(self.root, self.m, original, self.p)
        self.assertEqual(self.p.writes, [first_write, {"300": None}])
        self.assertEqual(self.p.site_record["decision"], "pursue")

    def test_restore_previous_enum(self):
        self.p.task_record["custom_fields"][0]["enum_value"] = {"gid": "401"}
        key = self.preview(self.deliver())
        self.assertEqual(self.restore(key), "restored")
        self.assertEqual(self.p.writes, [{"300": "400"}, {"300": "401"}])

    def test_preview_refuses_original_without_a_proven_status_change(self):
        original = self.plan_forward()
        with self.assertRaises(handoff.ReconcileError):
            self.preview(original)
        self.p.task_record["custom_fields"][0]["enum_value"] = {"gid": "400"}
        aligned = self.deliver()
        with self.assertRaises(handoff.ReconcileError):
            self.preview(aligned)
        self.assertEqual(self.p.writes, [])
        self.p.task_record["custom_fields"][1]["text_value"] = "Earlier action"
        only_text_changed = self.deliver()
        with self.assertRaises(handoff.ReconcileError):
            self.preview(only_text_changed)
        self.assertEqual(self.p.writes, [{"301": "Inspect access"}])

    def test_task_drift_before_preview_rejects_even_if_values_look_the_same(self):
        original = self.deliver()
        self.p.task_record["modified_at"] = "intervening-change"
        with self.assertRaises(handoff.ReconcileError):
            self.preview(original)
        self.assertEqual(len(self.p.writes), 1)

    def test_restore_checks_both_accounts_and_source_review_again(self):
        key = self.preview(self.deliver())
        for name in ["platform", "asana"]:
            with self.subTest(name=name):
                previous = self.p.account[name]
                self.p.account[name] = "880"
                with self.assertRaises(handoff.ReconcileError):
                    self.restore(key)
                self.p.account[name] = previous
        self.p.site_record["version"] += 1
        with self.assertRaises(handoff.ReconcileError):
            self.restore(key)
        self.assertEqual(len(self.p.writes), 1)

    def test_restore_refuses_changed_membership_fields_and_notifications(self):
        key = self.preview(self.deliver())
        project = self.p.task_record["memberships"][0]["project"]
        enum, text = self.p.task_record["custom_fields"]
        for obj, field, value in [
            (project, "gid", "999"),
            (enum, "has_notifications_enabled", True),
            (enum, "is_value_read_only", True),
            (enum, "enum_value", {"gid": "401"}),
            (text, "text_value", "Another action"),
        ]:
            with self.subTest(field=field):
                had_field = field in obj
                previous = obj.get(field)
                obj[field] = value
                with self.assertRaises(handoff.ReconcileError):
                    self.restore(key)
                if had_field:
                    obj[field] = previous
                else:
                    del obj[field]
        self.assertEqual(len(self.p.writes), 1)

    def test_committed_timeout_closes_on_readback_without_a_second_write(self):
        key = self.preview(self.deliver())
        self.p.fail_after = True
        with self.assertRaises(TimeoutError):
            self.restore(key)
        self.assertEqual(self.restore(key), "restored")
        self.assertEqual(self.restore(key), "restored")
        self.assertEqual(self.p.writes, [{"300": "400"}, {"300": None}])

    def test_unapplied_timeout_requires_explicit_retry_and_blocks_other_intents(self):
        original = self.deliver()
        key = self.preview(original)
        self.p.fail_before = True
        with self.assertRaises(TimeoutError):
            self.restore(key)
        self.p.fail_before = False
        with self.assertRaises(handoff.ReconcileError):
            self.restore(key)
        competing = self.plan_forward()
        self.assertNotEqual(competing, original)
        with self.assertRaises(handoff.ReconcileError):
            handoff.apply(self.root, self.m, competing, self.p)
        self.assertEqual(len(self.p.writes), 2)
        self.assertEqual(self.restore(key, retry=True), "restored")
        self.assertEqual(len(self.p.writes), 3)

    def test_intervening_change_after_uncertain_write_blocks_retry(self):
        key = self.preview(self.deliver())
        self.p.fail_before = True
        with self.assertRaises(TimeoutError):
            self.restore(key)
        self.p.fail_before = False
        self.p.task_record["modified_at"] = "manual-edit"
        with self.assertRaises(handoff.ReconcileError):
            self.restore(key, retry=True)
        self.assertEqual(len(self.p.writes), 2)

    def test_provider_acknowledgment_with_divergent_readback_stays_unresolved(self):
        key = self.preview(self.deliver())
        update = self.p.update

        def conflicting_update(mapping, changes):
            update(mapping, changes)
            self.p.task_record["custom_fields"][0]["enum_value"] = {"gid": "401"}
            self.p.task_record["modified_at"] = "concurrent-edit"

        with patch.object(self.p, "update", side_effect=conflicting_update):
            with self.assertRaises(handoff.ReconcileError):
                self.restore(key)
        with self.assertRaises(handoff.ReconcileError):
            self.restore(key, retry=True)
        self.assertEqual(self.p.task_record["custom_fields"][0]["enum_value"], {"gid": "401"})
        self.assertEqual(self.p.writes, [{"300": "400"}, {"300": None}])

    def test_matched_after_pending_forward_cannot_authorize_restore(self):
        original = self.plan_forward()
        self.p.fail_after = True
        with self.assertRaises(TimeoutError):
            handoff.apply(self.root, self.m, original, self.p)
        self.assertEqual(handoff.apply(self.root, self.m, original, self.p), "verified")
        with self.assertRaises(handoff.ReconcileError):
            self.preview(original)
        self.assertEqual(self.p.writes, [{"300": "400"}])

    def test_retire_pending_restore_requires_same_account_and_fresh_forward_plan(self):
        key = self.preview(self.deliver())
        self.p.fail_before = True
        with self.assertRaises(TimeoutError):
            self.restore(key)
        self.p.fail_before = False
        self.p.task_record["modified_at"] = "operator-edit"
        self.p.task_record["custom_fields"][1]["text_value"] = "Another action"
        replacement = self.plan_forward()
        self.p.account["asana"] = "701"
        with self.assertRaises(handoff.ReconcileError):
            handoff.retire_pending(self.root, self.m, key, replacement, self.p)
        self.p.account["asana"] = "700"
        self.p.task_record["modified_at"] = "later-edit"
        with self.assertRaises(handoff.ReconcileError):
            handoff.retire_pending(self.root, self.m, key, replacement, self.p)
        handoff.retire_pending(self.root, self.m, key, self.plan_forward(), self.p)
        with self.assertRaises(handoff.ReconcileError):
            self.restore(key, retry=True)
        self.assertEqual(self.p.writes, [{"300": "400"}, {"300": None}])
        self.assertEqual(self.p.task_record["custom_fields"][1]["text_value"], "Another action")

    def authenticated_provider(self, grants, registered):
        live = handoff.Provider.__new__(handoff.Provider)
        live.workspace = "https://example.invalid/api/acquisition"
        live.cookie = "fixture-cookie"
        live.read_token, live.write_token = "reader", "writer"

        def whoami(url, headers):
            if url == "https://example.invalid/api/me":
                self.assertEqual(headers, {"Cookie": "fixture-cookie"})
                return {"u": "fixture-operator"}
            if url == "https://example.invalid/api/acquisition?pageSize=1":
                self.assertEqual(headers, {"Cookie": "fixture-cookie"})
                return dict(grants)
            self.assertEqual(url, handoff.ASANA + "users/me?opt_fields=gid")
            return {"data": {"gid": registered[headers["Authorization"]]}}

        live.fetch = whoami
        return live

    def test_reader_writer_and_platform_identities_come_from_authenticated_endpoints(self):
        registered = {"Bearer reader": "700", "Bearer writer": "701"}
        live = self.authenticated_provider({"canReadPrivateSources": True, "canDecide": True}, registered)
        with self.assertRaises(handoff.ReconcileError):
            live.identity()
        registered["Bearer writer"] = "700"
        self.assertEqual(live.identity(), {"platform": "fixture-operator", "asana": "700"})
        live.write_token = None
        self.assertEqual(live.identity(), {"platform": "fixture-operator", "asana": "700"})

    def test_restore_preview_requires_explicit_current_review_and_source_permissions(self):
        grants = {"canReadPrivateSources": True, "canDecide": True}
        live = self.authenticated_provider(grants, {"Bearer reader": "700", "Bearer writer": "700"})
        with patch.object(self.p, "identity", side_effect=live.identity):
            original = self.deliver()
            for key in list(grants):
                for denied in (False, None, 1, "true"):
                    with self.subTest(key=key, value=denied):
                        if denied is None:
                            del grants[key]
                        else:
                            grants[key] = denied
                        with self.assertRaises(handoff.ReconcileError):
                            self.preview(original)
                        grants[key] = True
        self.assertEqual(self.p.writes, [{"300": "400"}])

    def test_revoked_reviewer_cannot_apply_retry_or_retire_an_existing_restore(self):
        grants = {"canReadPrivateSources": True, "canDecide": True}
        live = self.authenticated_provider(grants, {"Bearer reader": "700", "Bearer writer": "700"})
        with patch.object(self.p, "identity", side_effect=live.identity) as identity:
            # Forward handoff keeps its existing reviewed-source authorization.
            grants["canDecide"] = False
            original = self.deliver()
            identity.assert_not_called()
            grants["canDecide"] = True
            key = self.preview(original)
            grants["canDecide"] = False
            with self.assertRaises(handoff.ReconcileError):
                self.restore(key)
            self.assertEqual(self.p.writes, [{"300": "400"}])
            grants["canDecide"] = True
            self.p.fail_before = True
            with self.assertRaises(TimeoutError):
                self.restore(key)
            self.p.fail_before = False
            before = handoff.load(self.root / "receipts.json")
            self.assertEqual(before[key]["state"], "pending")
            grants["canDecide"] = False
            with self.assertRaises(handoff.ReconcileError):
                self.restore(key, retry=True)
            replacement = self.plan_forward()
            with self.assertRaises(handoff.ReconcileError):
                handoff.retire_pending(self.root, self.m, key, replacement, self.p)
            self.assertEqual(handoff.load(self.root / "receipts.json"), before)
        self.assertEqual(self.p.task_record["custom_fields"][0]["enum_value"], {"gid": "400"})
        self.assertEqual(self.p.writes, [{"300": "400"}, {"300": None}])

    def test_provider_sends_a_single_field_as_json_null(self):
        live = handoff.Provider.__new__(handoff.Provider)
        live.write_token = "writer"
        with patch.object(handoff, "build_opener") as opener:
            opener.return_value.open.return_value = io.BytesIO(b'{"data":{}}')
            live.update(self.m, {"300": None})
        request = opener.return_value.open.call_args.args[0]
        self.assertEqual(request.get_method(), "PUT")
        self.assertEqual(request.full_url, handoff.ASANA + "tasks/100")
        self.assertEqual(json.loads(request.data), {"data": {"custom_fields": {"300": None}}})
