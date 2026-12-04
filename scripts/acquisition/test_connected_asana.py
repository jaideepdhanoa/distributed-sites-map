import json
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from connected_asana import commit, plan
from intake_records import asana_record, digest
from sync_intake import save


PROJECT = "synthetic-project"
ACCOUNT = "owner@example.test"
BASELINE = "2026-01-04T12:00:00+00:00"
POLL = "2026-01-05T12:00:00+00:00"
CHANGED = "2026-01-05T11:45:00+00:00"


class PollClock(datetime):
    @classmethod
    def now(cls, tz=None):
        return datetime.fromisoformat(POLL).astimezone(tz or timezone.utc)


def task(gid, modified_at=BASELINE, notes="Synthetic offer"):
    return {
        "gid": gid, "name": "4 Example Road", "created_at": BASELINE,
        "modified_at": modified_at, "notes": notes, "comments": [], "attachments": [],
        "permalink_url": "https://example.test/tasks/" + gid,
    }


class ConnectedAsanaTest(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        clock = patch("connected_asana.datetime", PollClock)
        clock.start()
        self.addCleanup(clock.stop)
        save(self.root / "continuous/config.json", {"asanaAccount": ACCOUNT})
        save(self.root / "asana/runner-config.json", {"asana": {"project": PROJECT, "exampleIds": []}})
        self.original = task("existing-site")
        save(self.root / "asana/initial.json", {
            "project": {"gid": PROJECT}, "capturedAt": BASELINE, "tasks": [self.original],
        })
        archived = asana_record(self.original, PROJECT, set(), BASELINE)
        file_id = digest(["asana", archived["sourceKey"], archived["revision"]])
        self.sealed = self.root / "intake-final/records" / (file_id + ".json")
        save(self.sealed, archived)
        self.spool = self.root / "continuous/asana"
        self.index = self.spool / "state/index.json"

    def planned_packet(self, tasks):
        packet = {
            "account": ACCOUNT, "project": PROJECT, "complete": True, "capturedAt": POLL,
            "manifest": [{"gid": entry["gid"], "modified_at": entry["modified_at"]} for entry in tasks],
        }
        _, work = plan(self.root, packet)
        packet.update(work)
        packet["tasks"] = [entry for entry in tasks if entry["gid"] in work["readIds"]]
        return packet

    def delta_records(self):
        return [json.loads(path.read_bytes()) for path in (self.spool / "records").glob("*.json")]

    def test_sealed_baseline_and_replayed_poll_do_not_duplicate_evidence(self):
        sealed_bytes = self.sealed.read_bytes()
        first = self.planned_packet([self.original])
        self.assertTrue(first["audit"])
        self.assertEqual(first["readIds"], ["existing-site"])
        self.assertEqual(commit(self.root, first)["newRevisions"], 0)
        checkpoint = self.index.read_bytes()
        with self.assertRaisesRegex(ValueError, "advanced"):
            commit(self.root, first)
        self.assertEqual(self.index.read_bytes(), checkpoint)
        retry = self.planned_packet([self.original])
        self.assertEqual(retry["readIds"], [])
        self.assertEqual(commit(self.root, retry)["newRevisions"], 0)
        self.assertEqual(self.delta_records(), [])
        self.assertEqual(self.sealed.read_bytes(), sealed_bytes)

    def test_future_created_and_modified_tasks_append_only_changed_revisions(self):
        commit(self.root, self.planned_packet([self.original]))
        added = task("new-site", CHANGED)
        changed = task("existing-site", CHANGED, notes="Lease plan changed")
        changed["assignee"] = {"name": "Synthetic reviewer"}
        changed["comments"] = [{"gid": "story-1", "text": "Revised terms", "created_at": CHANGED}]
        packet = self.planned_packet([changed, added])
        self.assertFalse(packet["audit"])
        self.assertEqual(packet["readIds"], ["existing-site", "new-site"])
        self.assertEqual(commit(self.root, packet)["newRevisions"], 2)
        rows = {r["sourceKey"]: r for r in self.delta_records()}
        existing = rows["existing-site"]
        self.assertEqual(existing["facts"]["Asana assignee"], "Synthetic reviewer")
        self.assertIn("Revised terms", existing["sourceText"])
        self.assertNotEqual(existing["revision"], json.loads(self.sealed.read_bytes())["revision"])
        self.assertEqual(set(rows), {"existing-site", "new-site"})
        self.assertEqual(commit(self.root, self.planned_packet([added, changed]))["newRevisions"], 0)
        self.assertEqual(len(self.delta_records()), 2)

    def test_task_removed_from_board_preserves_evidence_and_can_reappear(self):
        new = task("removed-site", CHANGED)
        commit(self.root, self.planned_packet([self.original, new]))
        rows_before = self.delta_records()
        removed = commit(self.root, self.planned_packet([self.original]))
        self.assertEqual(removed["missingOnBoard"], 1)
        state = json.loads(self.index.read_bytes())
        self.assertEqual(state["missing"], ["removed-site"])
        self.assertEqual(state["tasks"]["removed-site"]["revision"], rows_before[0]["revision"])
        self.assertEqual(self.delta_records(), rows_before)
        restored = commit(self.root, self.planned_packet([self.original, new]))
        self.assertEqual(restored["missingOnBoard"], 0)
        self.assertEqual(restored["newRevisions"], 0)
        self.assertEqual(self.delta_records(), rows_before)

    def test_incomplete_listing_or_hydration_keeps_checkpoint_and_retries_all_work(self):
        commit(self.root, self.planned_packet([self.original]))
        changed = task("existing-site", CHANGED, notes="New proposal")
        new = task("new-site", CHANGED)
        full = self.planned_packet([changed, new])
        previous = self.index.read_bytes()
        for invalid in (
            {**full, "complete": False},
            {**full, "tasks": [changed]},
            {**full, "readIds": ["existing-site"], "tasks": [changed]},
            {**full, "tasks": [changed, {k: v for k, v in new.items() if k != "attachments"}]},
        ):
            with self.subTest(packet=invalid), self.assertRaises(ValueError):
                commit(self.root, invalid)
            self.assertEqual(self.index.read_bytes(), previous)
            self.assertEqual(self.delta_records(), [])
        self.assertEqual(commit(self.root, self.planned_packet([changed, new]))["newRevisions"], 2)
