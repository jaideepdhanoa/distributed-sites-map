import hashlib
import json
import unittest

from unittest.mock import patch

from depot_desk_recheck import inspect, run
from depot_document_worker import GOOGLE_API, Receipt


class DeskRecheckTest(unittest.TestCase):
    def test_editions_are_fetched_anonymously_without_redirect(self):
        def get(url, hosts, **options):
            self.assertEqual(hosts, {"issuer.example"})
            self.assertEqual(options, {"redirect": False})
            return b"the reviewed content", "text/html"

        source = {"kind": "publisher", "editions": [{"url": "https://issuer.example/public"}]}
        self.assertEqual(inspect(source, fetch=get), {"kind": "publisher", "hashes": [hashlib.sha256(b"the reviewed content").hexdigest()]})
        self.assertEqual(inspect(source, fetch=lambda *a, **k: (b"", "")), {"kind": "unavailable"})

    def test_only_direct_named_workbook_ownership_can_confirm_permission(self):
        file_id, permission_id = "fixture_file", "fixture_user"
        email = "reviewer@example.invalid"
        check = {"kind": "owner", "fileId": file_id, "permissionId": permission_id}
        file = {"id": file_id, "mimeType": "application/vnd.google-apps.spreadsheet", "trashed": False,
                "owners": [{"permissionId": permission_id, "emailAddress": email}]}
        grant = {"id": permission_id, "type": "user", "role": "owner", "emailAddress": email}
        def lookup(url, hosts, **opts):
            self.assertEqual(hosts, {GOOGLE_API})
            self.assertFalse(opts["redirect"])
            self.assertEqual(opts["bearer"], "fixture")
            self.assertTrue(url.startswith("https://www.googleapis.com/drive/v3/files/fixture_file"))
            return json.dumps(grant if "/permissions/" in url else file).encode(), "application/json"
        run = lambda: inspect(check, fetch=lookup, token_for=lambda: "fixture")
        self.assertEqual(run(), {**check, "emailSha256": hashlib.sha256(email.encode()).hexdigest()})
        for key, value in [("role","reader"), ("deleted",True), ("emailAddress","other@example.invalid"),
                           ("type","group"), ("expirationTime","2027-01-01T12:00:00Z")]:
            original = grant.copy()
            grant[key] = value
            self.assertEqual(run(), {"kind": "changed"})
            grant.clear()
            grant.update(original)
        file["trashed"] = True
        self.assertEqual(run(), {"kind": "changed"})
        def denied(*args, **kwargs):
            raise Receipt("unavailable", "access denied")
        self.assertEqual(inspect(check, fetch=denied, token_for=lambda: "fixture"), {"kind": "unavailable"})
        def failed_token():
            raise RuntimeError("provider credential refresh failed")
        self.assertEqual(inspect(check, fetch=lookup, token_for=failed_token), {"kind": "unavailable"})

    def test_lost_lease_and_unavailable_source_do_not_stop_the_next_due_check(self):
        leases = iter(["expired", "missing", "current", None])
        finishes = []
        def execute(command):
            if command["action"] == "claimDeskCheck":
                lease = next(leases)
                return [{"lease": lease, "check": {"kind": "publisher"}}] if lease else []
            finishes.append(command["lease"])
            self.assertEqual(set(command), {"action", "lease", "observed"})
            if command["lease"] == "expired":
                return [{"recorded": 0}]
            return [{"recorded": 1, "state": "unavailable" if command["lease"] == "missing" else "verified"}]
        with patch("depot_desk_recheck.inspect", return_value={"kind": "unavailable"}):
            self.assertEqual(run(execute), {"unavailable": 1, "verified": 1})
        self.assertEqual(finishes, ["expired", "missing", "current"])

    def test_scheduled_desk_check_is_independent_of_original_processing(self):
        from pathlib import Path
        source = (Path(__file__).resolve().parents[2] / ".github/workflows/depot-document-research.yml").read_text()
        documents, desk = source.split("      - name: Recheck enrolled desk sources")
        self.assertRegex(documents, r"desk_checks:\s+description:[^\n]+\s+type: boolean\s+default: false")
        self.assertIn('"scripts/acquisition/depot_document_worker.py", "run"', documents)
        self.assertNotIn("depot_desk_recheck.py", documents)
        self.assertIn("!cancelled() && (github.event_name == 'schedule' || inputs.desk_checks)", desk)
        self.assertIn("run: python scripts/acquisition/depot_desk_recheck.py", desk)
        self.assertNotIn("DEPOT_DOCUMENT_ASANA_TOKEN", desk)
