"""Synthetic contract tests for the shared connector packet reader and baseline importer."""
import hashlib
import json
import tempfile
import unittest
from copy import deepcopy
from pathlib import Path

from cloud_queue import cursor_position, drain, packets, records_for, run
from intake_records import asana_record
from sheets_stage import stage


MODIFIED = "2026-01-05T09:30:00.000Z"
OBSERVED = "2026-01-05T10:00:00.000Z"
LATER = "2026-01-05T11:00:00.000Z"
BOOK = "synthetic_book"
TAB = 17
HEADER = ["packetId", "part", "parts", "sourceSystem", "sourceUpdatedAt", "observedAt", "jsonChunk"]
WORKSPACE = "8001"
PROJECT = "9001"
MARKET = "Example City"


def scope():
    return {
        "asana": {"project": PROJECT, "workspace": WORKSPACE, "exampleIds": ["9003"], "commentEvents": {}},
        "sheets": {BOOK: {"market": MARKET, "tabs": {
            str(TAB): {"sheetTitle": "Current", "kind": "regional-current"},
        }}},
    }


def sheet_packet():
    return {
        "v": 1, "sourceSystem": "sheets", "sourceUpdatedAt": MODIFIED, "observedAt": OBSERVED,
        "market": MARKET, "headerRow": 3, "rowNumber": 7,
        "sheet": {"spreadsheetId": BOOK, "sheetId": TAB, "sheetTitle": "Current",
                  "sheetUrl": f"https://docs.google.com/spreadsheets/d/{BOOK}/edit#gid={TAB}",
                  "kind": "regional-current"},
        "headers": ["Site ID","Address", "Site Type", "Estimate", "Site Notes", "Status", "Status"],
        "row": {
            "values": ["S-101", "17 Example Road", "Pit Stop", "4", "Test – café", "Sourced", "Initial"],
            "formulas": [None, None, None, "=2+2"],
            "cellData": {"D7": {"effectiveValue": {"numberValue": 4}},
                         "E7": {"note": "Original note", "hyperlink": "https://example.org/evidence"}},
        },
    }


def asana_packet(task_id="9002"):
    task = {
        "gid": task_id, "name": "17 Example Road", "notes": "Site address:\n17 Example Road",
        "modified_at": MODIFIED, "created_at": MODIFIED, "completed": False,
        "memberships": [{"project":{"gid":PROJECT}, "section":{"name":MARKET}}],
        "permalink_url": f"https://app.asana.com/1/{WORKSPACE}/project/{PROJECT}/task/{task_id}", "comments": [], "attachments": [],
        "custom_fields": [{"name":"Market", "display_value":MARKET},
                          {"name":"Site Type", "display_value":"Pit Stop"}],
    }
    return {"v":1, "sourceSystem":"asana", "sourceUpdatedAt":MODIFIED, "observedAt":OBSERVED,
            "projectId":PROJECT, "task":task}


def parts(payload):
    wire = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    packet_id = hashlib.sha256(wire.encode()).hexdigest()
    halfway = len(wire) // 2
    return [[packet_id, str(i), "2", payload["sourceSystem"], payload["sourceUpdatedAt"], payload["observedAt"], chunk]
            for i, chunk in enumerate((wire[:halfway], wire[halfway:]), 1)]


def baseline_row(payload):
    sheet = payload["sheet"]
    header_row = payload["headerRow"]
    source_row = payload["rowNumber"]
    blank_rows = [[] for _ in range(source_row)]
    blank_rows[header_row - 1] = payload["headers"]
    blank_rows[source_row - 1] = payload["row"]["values"]
    grid = {"range": "'Current'!A1:G20", "values": blank_rows,
            "formulas": [None] * (source_row - 1) + [payload["row"]["formulas"]],
            "cellData": payload["row"]["cellData"]}
    with tempfile.TemporaryDirectory() as tempdir:
        root = Path(tempdir)
        file = root / "raw" / sheet["spreadsheetId"] / (str(sheet["sheetId"]) + ".json")
        file.parent.mkdir(parents=True)
        file.write_text(json.dumps({**sheet, "title":"Synthetic", "sourceModifiedAt":payload["sourceUpdatedAt"],
                                    "capturedAt":payload["observedAt"], "ranges":[grid]}))
        register = root / "source-register.json"
        register.write_text(json.dumps({"sources":[{
            "availability":"in-scope", "id":sheet["spreadsheetId"], "name":"Synthetic",
            "market":payload["market"], "url":sheet["sheetUrl"], "tabs":[{"id":sheet["sheetId"]}],
        }]}))
        stage(root, register)
        output = root / "runs" / (root / "CURRENT").read_text().strip() / "import-records.jsonl"
        return json.loads(output.read_text())


class PacketInventoryTests(unittest.TestCase):
    def test_empty_header_only_and_malformed_inventory(self):
        self.assertEqual(list(packets([HEADER])), [])
        for malformed in ([], [["invalid key"]], [HEADER[:-1]]):
            with self.subTest(malformed=malformed), self.assertRaises(ValueError):
                list(packets(malformed))

    def test_interleaved_out_of_order_and_duplicate_parts(self):
        a, b = parts(asana_packet()), parts(sheet_packet())
        result = dict(packets([HEADER, b[1], a[0], a[0], b[0], a[1], b[1]]))
        self.assertEqual(result, {a[0][0]: asana_packet(), b[0][0]: sheet_packet()})

    def test_incomplete_inventory_is_rejected(self):
        complete = parts(asana_packet())
        partial = parts(sheet_packet())[1:]
        with self.assertRaises(ValueError):
            list(packets([HEADER] + complete + partial))

    def test_bad_hash_mixed_metadata_and_conflicting_duplicates_are_rejected(self):
        original = parts(sheet_packet())
        for col, replacement in ((0, "a"*64), (1, "0"), (1, "3"), (2, "3"),
                                 (3, "asana"), (4, LATER), (5, LATER), (6, "bad content")):
            with self.subTest(col=col, replacement=replacement):
                bad = deepcopy(original)
                bad[0][col] = replacement
                with self.assertRaises(ValueError):
                    list(packets([HEADER] + bad))
        conflicting = deepcopy(original[0])
        conflicting[-1] += " "
        with self.assertRaises(ValueError):
            list(packets([HEADER] + original + [conflicting]))

    def test_metadata_cannot_disagree_with_hashed_contents(self):
        for col, replacement in ((3, "asana"), (4, LATER), (5, LATER)):
            bad = parts(sheet_packet())
            for row in bad:
                row[col] = replacement
            with self.subTest(column=col), self.assertRaises(ValueError):
                list(packets([HEADER] + bad))


class SourceCompatibilityTests(unittest.TestCase):
    def test_document_links_survive_queue_and_baseline_normalization(self):
        packet = sheet_packet()
        packet["headers"].extend(["Attachments", "Property Documents", "Floor-plan", "Brochure"])
        chip_url = "https://example.org/attachment.pdf"
        formula_url = "https://example.org/original.pdf"
        plan_url = "https://example.org/plan"
        packet["row"]["values"].extend(["Attachment", formula_url, plan_url + "-overview", f"Read {chip_url}."])
        packet["row"]["formulas"].extend([None] * 4 + [f'=HYPERLINK("{formula_url}")'])
        packet["row"]["cellData"].update({
            "H7": {"chipRuns": [{"chip": {"richLinkProperties": {"uri": chip_url}}}]},
            "J7": {"hyperlink": plan_url},
            "K7": {"hyperlink": chip_url},
        })
        recurring = records_for(packet, scope())[0]
        self.assertEqual(recurring["facts"], baseline_row(packet)["facts"])
        links = [value for key, value in recurring["facts"].items() if key.startswith("Flyer document link ")]
        self.assertCountEqual(links, [chip_url, formula_url, plan_url])
        self.assertNotIn("Property Documents", recurring["facts"])
        self.assertEqual(recurring.get("visibility", "restricted"), "restricted")

    def test_sheet_row_matches_full_baseline_and_does_not_promote_formulas(self):
        payload = sheet_packet()
        rows = records_for(payload, scope())
        self.assertEqual(len(rows), 1)
        expected = baseline_row(payload)
        self.assertEqual({k:v for k,v in rows[0].items() if k != "visibility"}, expected)
        self.assertEqual(rows[0].get("visibility","restricted"), "restricted")
        self.assertNotIn("Estimate", rows[0]["facts"])
        self.assertEqual(rows[0]["facts"]["Status [2]"], "Initial")

    def test_row_move_formula_recalculation_or_recapture_preserves_revision(self):
        payload = sheet_packet()
        expected = records_for(payload,scope())[0]
        payload["observedAt"] = LATER
        payload["rowNumber"] = 14
        payload["row"]["values"][3] = "5"
        payload["row"]["cellData"] = {
            "D14": {"effectiveValue": {"numberValue": 5}},
            "E14": payload["row"]["cellData"]["E7"],
        }
        actual = records_for(payload,scope())[0]
        self.assertEqual((expected["sourceKey"],expected["revision"]),(actual["sourceKey"],actual["revision"]))
        payload["row"]["cellData"]["E14"]["note"] = "Changed source note"
        self.assertNotEqual(records_for(payload,scope())[0]["revision"],actual["revision"])

    def test_missing_native_id_matches_address_key_in_baseline(self):
        payload = sheet_packet()
        payload["row"]["values"][0] = None
        actual = records_for(payload,scope())[0]
        expected = baseline_row(payload)
        self.assertEqual((actual["sourceKey"],actual["revision"]),(expected["sourceKey"],expected["revision"]))

    def test_sheet_scope_and_source_anchor_are_enforced(self):
        for field, new in (("spreadsheetId","other_book"), ("sheetId",42), ("sheetTitle","Different"),
                           ("kind","regional-archive"), ("sheetUrl","https://example.org/")):
            bad = sheet_packet()
            bad["sheet"][field] = new
            with self.subTest(field=field), self.assertRaises(ValueError):
                records_for(bad,scope())
        bad = sheet_packet()
        bad["market"] = "Unregistered market"
        with self.assertRaises(ValueError):
            records_for(bad,scope())

    def test_asana_matches_prior_adapter_for_example_and_lead(self):
        s = scope()["asana"]
        for task_id in ("9002","9003"):
            payload = asana_packet(task_id)
            expected = asana_record(payload["task"],PROJECT,set(s["exampleIds"]),OBSERVED)
            actual, = records_for(payload,scope())
            self.assertEqual({k:v for k,v in actual.items() if k != "visibility"}, expected)
            self.assertEqual(actual.get("visibility","restricted"), "restricted")
            self.assertEqual(actual["recordKind"], "example" if task_id=="9003" else "lead")
            payload["observedAt"] = LATER
            self.assertEqual(records_for(payload,scope())[0]["revision"], actual["revision"])

    def test_asana_link_matches_the_approved_queue_anchor(self):
        payload = asana_packet()
        original = payload["task"]["permalink_url"]
        for url in (original.replace(WORKSPACE,"8999"), original+"?other=true",
                    f"https://app.asana.com/0/{PROJECT}/9002"):
            payload["task"]["permalink_url"] = url
            with self.subTest(url=url), self.assertRaises(ValueError):
                records_for(payload,scope())

    def test_asana_checks_native_project_and_membership(self):
        for field in ("projectId","memberships"):
            bad = asana_packet()
            if field == "projectId":
                bad[field] = "9000"
            else:
                bad["task"][field] = [{"project":{"gid":"9000"}}]
            with self.subTest(field=field), self.assertRaises(ValueError):
                records_for(bad,scope())


class DeliveryTests(unittest.TestCase):
    def test_inventory_validation_precedes_any_delivery(self):
        bad = asana_packet()
        bad["projectId"] = "9000"
        bad["observedAt"] = LATER

        def unexpected_send(*args, **kwargs):
            self.fail("Delivery started before validating the full inventory.")

        with self.assertRaises(ValueError):
            run(scope(), [HEADER, *parts(sheet_packet()), *parts(bad)], "test", unexpected_send)
        result = run(scope(), [HEADER, *parts(sheet_packet())], send=unexpected_send)
        self.assertEqual(result["mode"], "dry-run")

    def test_delivery_sorts_source_updates_before_batching(self):
        first = asana_packet()
        second = deepcopy(first)
        second["sourceUpdatedAt"] = LATER
        second["observedAt"] = LATER
        second["task"]["modified_at"] = LATER
        second["task"]["notes"] += " Updated note."
        seen = []
        def capture(endpoint, token, payload, key):
            seen.extend(row["sourceUpdatedAt"] for row in payload["records"])
            return {"imported":len(payload["records"]), "unchanged":0, "replayed":False}
        run(scope(), [HEADER, *parts(second), *parts(first)], "test", capture)
        self.assertEqual(seen, [MODIFIED, LATER])

    def test_recurring_sheet_content_reaches_delivery_with_its_later_source_time(self):
        items = []
        for day, status in ((5,"Sourced"),(6,"Dropped"),(7,"Sourced")):
            packet = sheet_packet()
            packet["sourceUpdatedAt"] = packet["observedAt"] = f"2026-01-{day:02d}T12:00:00.000Z"
            packet["row"]["values"][5] = status
            items.append(packet)
        inventory = [HEADER]
        for packet in reversed(items):
            inventory.extend(parts(packet))
        sent = []
        def capture(endpoint, token, payload, key):
            sent.extend(payload["records"])
            return {"imported":len(payload["records"]), "unchanged":0, "replayed":False}
        run(scope(), inventory, "test", capture)
        self.assertEqual([r["sourceUpdatedAt"] for r in sent], [p["sourceUpdatedAt"] for p in items])
        self.assertEqual(sent[0]["revision"], sent[2]["revision"])
        self.assertNotEqual(sent[0]["revision"], sent[1]["revision"])

    def test_lost_final_ack_then_replay_does_not_repeat_committed_writes(self):
        rows = [HEADER]
        for i in range(26):
            rows.extend(parts(asana_packet(str(10000+i))))
        receipts = {}
        committed = set()
        order = []
        def commit_then_disconnect(endpoint, token, payload, key):
            order.append(key)
            if key in receipts:
                return dict(receipts[key], replayed=True)
            records = payload["records"]
            for row in records:
                observation = (row["sourceSystem"], row["sourceKey"], row["revision"])
                self.assertNotIn(observation, committed)
                committed.add(observation)
            receipts[key] = {"imported":len(records), "unchanged":0, "replayed":False}
            if len(receipts)==2:
                raise TimeoutError("Synthetic interruption after durable commit.")
            return receipts[key]
        with self.assertRaises(TimeoutError):
            run(scope(), rows, "test", commit_then_disconnect)
        self.assertEqual(len(committed), 26)
        first_order = order[:]
        order.clear()
        report = run(scope(), rows, "test", commit_then_disconnect)
        self.assertEqual(order, first_order)
        self.assertEqual(len(committed), 26)
        self.assertEqual(report["replayed"], 2)
        self.assertEqual(report["imported"], 0)

    def test_invalid_replayed_receipt_and_task_modified_envelope_are_rejected(self):
        rows = [HEADER, *parts(asana_packet())]
        def invalid_receipt(*args, **kwargs):
            return {"replayed":True, "unchanged":0, "imported":1000}
        with self.assertRaises(ValueError):
            run(scope(), rows, "test", invalid_receipt)
        bad = asana_packet()
        bad["sourceUpdatedAt"] = LATER
        with self.assertRaises(ValueError):
            records_for(bad,scope())


class CursorDeliveryTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.file = Path(self.folder.name) / "cursor.json"
        self.scope = {**scope(), "queueId":"synthetic-queue"}
        self.baseline = "a" * 40
        self.rows = [HEADER]
        self.requests = []

    def read(self, start, end):
        self.requests.append((start,end))
        return self.rows[start-1:end]

    def drain(self, send, **kwargs):
        return drain(self.scope,self.read,"test-only",self.file,self.baseline,send,**kwargs)

    def test_resume_after_commit_without_receipt_and_duplicate_whole_packet(self):
        first, second = parts(asana_packet()), parts(sheet_packet())
        self.rows.extend([*first,*second,*second])
        received = []
        receipts = {}
        def send(endpoint,token,payload,key):
            received.append(key)
            if key in receipts:
                return {**receipts[key],"replayed":True}
            receipts[key] = {"imported":1,"unchanged":0,"replayed":False}
            if len(receipts) == 2:
                raise TimeoutError("Simulated loss of the reply.")
            return receipts[key]
        with self.assertRaises(TimeoutError):
            self.drain(send)
        position = cursor_position(self.file,"test-only",self.scope,self.baseline)
        self.assertEqual(position,(4,first[0][0]))
        self.assertEqual(self.file.stat().st_mode & 0o777,0o600)
        report = self.drain(send)
        self.assertEqual((report["packets"],report["imported"],report["replayed"]), (2,0,2))
        self.assertEqual(received, [received[0],received[1],received[1],received[1]])
        self.assertEqual(self.drain(send)["packets"],0)
        self.assertEqual(len(received),4)

    def test_incomplete_packet_preserves_only_last_verified_cursor(self):
        complete, partial = parts(asana_packet()), parts(sheet_packet())
        self.rows.extend([*complete,partial[0]])
        published = []
        def send(endpoint,token,payload,key):
            published.append(key)
            return {"imported":1,"unchanged":0,"replayed":False}
        with self.assertRaises(ValueError):
            self.drain(send)
        self.assertEqual(len(published),1)
        self.assertEqual(cursor_position(self.file,"test-only",self.scope,self.baseline),(4,complete[0][0]))
        previous = self.file.read_bytes()
        with self.assertRaises(ValueError):
            self.drain(send)
        self.assertEqual(self.file.read_bytes(),previous)
        self.assertEqual(len(published),1)
        self.rows.append(partial[1])
        self.assertEqual(self.drain(send)["imported"],1)

    def test_corrupt_boundary_does_not_write_receipt_or_cursor(self):
        a, b = parts(asana_packet()), parts(sheet_packet())
        for invalid in ([a[1],a[0]], [a[0],b[1]], [a[0],a[0]], [a[0]]):
            self.rows[:] = [HEADER,*invalid]
            with self.subTest(partCount=len(invalid)),self.assertRaises(ValueError):
                self.drain(lambda *args,**kwargs: self.fail("Sent malformed packet."))
            self.assertFalse(self.file.exists())

    def test_crosses_provider_read_window_and_limit_on_complete_packet(self):
        chunks = parts(sheet_packet())
        raw = "".join(c[-1] for c in chunks)
        count = 65
        for i in range(count):
            piece = raw[len(raw)*i//count:len(raw)*(i+1)//count]
            self.rows.append([chunks[0][0],str(i+1),str(count),*chunks[0][3:6],piece])
        self.rows.extend(parts(asana_packet()))
        send = lambda *args,**kwargs: {"imported":1,"unchanged":0,"replayed":False}
        self.assertEqual(self.drain(send,limit=1)["records"],1)
        self.assertIn((66,129),self.requests)
        self.assertEqual(cursor_position(self.file,"test-only",self.scope,self.baseline),(67,chunks[0][0]))
        self.assertEqual(self.drain(send,limit=1)["records"],1)

    def test_erased_shifted_or_replaced_last_packet_fails_closed(self):
        original = parts(asana_packet())
        replacement = parts(sheet_packet())
        self.rows.extend(original)
        self.drain(lambda *args,**kwargs: {"imported":1,"unchanged":0,"replayed":False})
        old_checkpoint = self.file.read_bytes()
        for bad_inventory in ([HEADER], [HEADER,*replacement], [HEADER,original[0],*original]):
            self.rows[:] = bad_inventory
            with self.subTest(length=len(self.rows)), self.assertRaises(ValueError):
                self.drain(lambda *args,**kwargs: self.fail("Published after the anchor changed."))
            self.assertEqual(self.file.read_bytes(),old_checkpoint)

    def test_moved_or_tampered_checkpoint_is_rejected_before_delivery(self):
        self.rows.extend(parts(asana_packet()))
        self.drain(lambda *args,**kwargs: {"imported":1,"unchanged":0,"replayed":False})
        original = self.file.read_bytes()
        for token, queue, baseline in (
            ("other",self.scope["queueId"],self.baseline),
            ("test-only","different-queue",self.baseline),
            ("test-only",self.scope["queueId"],"b"*40),
        ):
            with self.subTest(token=token,queue=queue,baseline=baseline), self.assertRaises(ValueError):
                cursor_position(self.file,token,{**self.scope,"queueId":queue},baseline)
        data = json.loads(original)
        data["checkpoint"]["nextRow"] += 20
        self.file.write_text(json.dumps(data))
        with self.assertRaises(ValueError):
            self.drain(lambda *args,**kwargs: self.fail("Sent with invalid checkpoint."))


if __name__ == "__main__":
    unittest.main()
