"""Synthetic acquisition ingress regression tests. Run with unittest discovery on this directory."""
import base64
import hashlib
import io
import shutil
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from urllib.error import HTTPError
from openpyxl import Workbook

from intake_records import asana_record, attachment_options, gmail_records
from sync_intake import full_gmail_ids, load, publish, review_options, stage, stage_asana, stage_gmail

DATE = "2026-01-01T12:00:00+00:00"
MAILBOX = "pilot@example.test"
LABEL = "intake-label"


def encoded(value):
    return base64.urlsafe_b64encode(value).decode().rstrip("=")


def message(mid="m1", with_survey=True):
    msg = {"id": mid, "threadId": "thread-a", "internalDate": "1767278400000", "labelIds": [LABEL],
           "payload": {"mimeType": "multipart/mixed", "headers": [{"name": "Subject", "value": "Options"}],
                       "parts": [{"partId": "0", "mimeType": "text/plain", "body": {"data": encoded(b"See attached.")}}]}}
    if with_survey:
        msg["payload"]["parts"].append({"partId": "1", "mimeType": "text/csv", "filename": "survey.csv", "body": {
            "data": encoded(b'Property Name,Site Address,Market,As offered\nWest,50 Testing Road,Sample,Lease\nEast,"53 Sample Lane, Unit 2",Sample,Sale\nNo address,,Sample,Pending')}})
    return msg


def synthetic_pdf():
    # A two-page text PDF with a valid xref table. No generator or network dependency.
    pages = [[b"Address: 81 Sample Avenue", b"Market: Example", b"Rent:"],
             [b"Address: 84 Example Lane", b"Market: Sample", b"Rent: $0"]]
    parts = [b"<< /Type /Catalog /Pages 2 0 R >>", b"<< /Type /Pages /Kids [4 0 R 6 0 R] /Count 2 >>",
             b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"]
    for ix, lines in enumerate(pages):
        stream = b"BT /F1 12 Tf 48 720 Td 20 TL " + b" T* ".join(b"(" + line + b") Tj" for line in lines) + b" ET"
        if ix == 0:
            # A small raster smudge occupies the first quote's value.
            stream += b"\nq 20 0 0 8 82 680 cm BI /W 2 /H 2 /BPC 8 /CS /G /F /AHx ID 50703060> EI Q"
        parts.append(b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents " +
                     str(5 + ix * 2).encode() + b" 0 R >>")
        parts.append(b"<< /Length " + str(len(stream)).encode() + b" >>\nstream\n" + stream + b"\nendstream")
    data = b"%PDF-1.4\n"
    locations = []
    for i, part in enumerate(parts, 1):
        locations.append(len(data))
        data += str(i).encode() + b" 0 obj\n" + part + b"\nendobj\n"
    xref = len(data)
    data += ("xref\n0 %d\n0000000000 65535 f \n" % (len(parts) + 1)).encode()
    data += b"".join(("%010d 00000 n \n" % offset).encode() for offset in locations)
    return data + ("trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(parts) + 1, xref)).encode()


def task():
    return {"gid": "test-task", "name": "50 Test Road, Sample", "created_at": DATE, "modified_at": DATE,
            "permalink_url": "https://example.test/project/task", "custom_fields": [{"name": "Market", "display_value": "Sample"},
            {"name": "Site Type", "display_value": "Pit Stop"}, {"name": "Status", "display_value": None}],
            "notes": "Map suggestion", "comments": [{"gid": "c1", "text": "Sale not established.", "created_at": DATE}],
            "assignee": None, "memberships": [], "completed": False}


class TestPrivateIntake(unittest.TestCase):
    def test_asana_comment_revision_and_example_exclusion(self):
        t = task()
        row = asana_record(t, "project", set(), DATE)
        self.assertEqual(row["recordKind"], "lead")
        self.assertEqual(row["facts"]["Submission date"], DATE)
        self.assertNotIn("Status", row["facts"])
        self.assertIn("Sale not established.", row["sourceText"])
        self.assertEqual(asana_record(t, "project", {t["gid"]}, DATE)["recordKind"], "example")
        self.assertEqual(asana_record(t, "project", set(), "2026-01-05T12:00:00Z")["revision"], row["revision"])
        t["comments"].append({"gid": "c2", "created_at": "2026-01-07T04:00:00Z", "text": "Purchaser pursuing."})
        update = asana_record(t, "project", set(), DATE)
        self.assertEqual(row["sourceKey"], update["sourceKey"])
        self.assertNotEqual(row["revision"], update["revision"])
        self.assertIn("Purchaser pursuing.", update["sourceText"])

    def test_reviewed_claim_is_bound_to_the_exact_human_comment(self):
        t = task()
        c = t["comments"][0]
        c["text"] = "We will pursue this candidate"
        e = {"event": "firstReview", "value": "Pursue", "storyId": c["gid"],
             "textSha256": hashlib.sha256(c["text"].encode()).hexdigest()}
        row = asana_record(t, "project", set(), DATE, [e])
        self.assertEqual(row["facts"]["First review date"], DATE)
        self.assertEqual(row["facts"]["Source review disposition"], "Pursue")
        c["text"] = "Please clarify"
        revised = asana_record(t, "project", set(), DATE, [e])
        self.assertNotIn("First review date", revised["facts"])
        self.assertIn("Comment verification", revised["facts"])

    def test_full_survey_and_mail_context_are_retained(self):
        rows = gmail_records(MAILBOX, message(), DATE)
        self.assertEqual([r["recordKind"] for r in rows], ["lead", "lead", "unresolved", "unresolved"])
        self.assertEqual(rows[1]["address"], "53 Sample Lane, Unit 2")
        self.assertNotIn("address", rows[2])
        self.assertEqual(rows[1]["facts"]["As offered"], "Sale")
        self.assertEqual(len(set(r["sourceKey"] for r in rows)), len(rows))
        self.assertTrue(all(r["facts"]["Submission date"] for r in rows))

    def test_workbook_multitab_including_unrecognized_and_zero(self):
        wb = Workbook()
        wb.active.title = "Offered"
        wb.active.append(["Site Address", "Market", "Free months"])
        wb.active.append(["11 Example Street", "Sample", 0])
        sheet = wb.create_sheet("Floor plan")
        sheet.append(["See site plan"])
        b = io.BytesIO()
        wb.save(b)
        opts, _ = attachment_options(b.getvalue(), "test.xlsx", "sheet")
        self.assertEqual(len(opts), 2)
        self.assertEqual(opts[0]["facts"]["Free months"], "0")
        self.assertTrue(opts[1]["reason"])

    @unittest.skipUnless(shutil.which("pdftotext") or sys.platform == "darwin" and shutil.which("osascript"),
                         "A system PDF text reader is required for the real extraction test")
    def test_real_two_page_text_pdf(self):
        opts, reason = attachment_options(synthetic_pdf(), "sample.pdf", "application/pdf")
        self.assertEqual(reason, "")
        self.assertEqual([r["address"] for r in opts], ["81 Sample Avenue", "84 Example Lane"])
        self.assertIn("page 2", opts[1]["location"])
        self.assertEqual(opts[0]["text"].splitlines()[-1].strip(), "Rent:")
        self.assertEqual(opts[1]["text"].splitlines()[-1].strip(), "Rent: $0")
        self.assertFalse(opts[0]["reason"])

    def test_pdf_without_extractable_options_is_held(self):
        msg = message()
        part = msg["payload"]["parts"][-1]
        part.update({"mimeType": "application/pdf", "filename": "survey.pdf", "body": {"data": encoded(b"synthetic")}})
        rows = gmail_records(MAILBOX, msg, DATE)
        self.assertEqual(rows[0]["recordKind"], "unresolved")
        self.assertEqual(rows[0]["facts"]["Source location"], "survey.pdf")

    def test_cursor_recovers_after_expiry_and_does_not_advance_on_failure(self):
        history = ["h1"]
        fail = []
        def api(path, params):
            if path == "profile":
                return {"emailAddress": MAILBOX, "historyId": history[-1]}
            if path == "labels":
                return {"labels": [{"id": LABEL, "type": "user"}]}
            if path == "history":
                raise HTTPError("https://example.test", 404, "stale cursor", None, None)
            if path == "messages":
                return {"messages": [{"id": "m1"}, {"id": "m2"}]}
            if params.get("format") == "minimal":
                return {"labelIds": [LABEL]}
            if fail and path.endswith("m2"):
                raise HTTPError("https://example.test", 503, "test", None, None)
            return message(path.split("/")[-1])
        with TemporaryDirectory() as temp:
            root = Path(temp)
            a = stage_gmail(root, MAILBOX, LABEL, api)
            self.assertEqual(a["sourceItems"], 2)
            history.append("h2")
            fail.append(True)
            statefile = next((root/"state").glob("*.json"))
            with self.assertRaises(HTTPError):
                stage_gmail(root, MAILBOX, LABEL, api)
            self.assertEqual(load(statefile)["historyId"], "h1")
            fail.clear()
            stage_gmail(root, MAILBOX, LABEL, api)
            self.assertEqual(load(statefile)["historyId"], "h2")
            self.assertEqual(len(list((root/"records").glob("*.json"))), 8)

    def test_paginated_ids_dedupe(self):
        def api(path, q):
            return {"messages": [{"id": "1"}, {"id": "2"}], **({} if q.get("pageToken") else {"nextPageToken": "next"})}
        self.assertEqual(full_gmail_ids(LABEL, api), {"1","2"})

    def test_label_and_mailbox_scoped(self):
        with TemporaryDirectory() as temp:
            with self.assertRaises(ValueError):
                stage_gmail(Path(temp), "different@example.test", LABEL, lambda *_: {"emailAddress": MAILBOX})
            api = lambda p, _: {"emailAddress": MAILBOX} if p == "profile" else {"labels": [{"id": LABEL, "type": "system"}]}
            with self.assertRaises(ValueError):
                stage_gmail(Path(temp), MAILBOX, LABEL, api)

    def test_reviewer_and_api_retry_keep_original_identity(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            msg = message(with_survey=False)
            source = gmail_records(MAILBOX, msg, DATE)[0]
            stage(root, "gmail", "message", msg, [source])
            key = next((root / "records").glob("*")).stem
            opts = [{"optionId":"A","address":"One Test Rd"},{"optionId":"B","address":"Two Test St"}]
            review = {"stagedRecord":key, "options":opts, "primaryOptionId":"B", "reviewedAt":"2026-01-05T12:00:00Z", "reviewedBy":"reviewer"}
            self.assertEqual(review_options(root, review)["reviewedOptions"],2)
            review["options"].reverse()
            review_options(root, review)
            rows = [load(p) for p in (root/"records").glob("*")]
            self.assertEqual(len(rows),3)
            self.assertTrue(any(r["sourceKey"] == source["sourceKey"] and r["siteName"] == "Two Test St" for r in rows))
            calls = []
            def send(url, token, payload, key):
                calls.append(key)
                if len(calls) == 2:
                    raise TimeoutError()
                return {"imported": 1, "unchanged": 0, "sites": [], "replayed": False}
            url = "http://localhost/api/acquisition/import"
            with self.assertRaises(TimeoutError):
                publish(root, url, "test-only", send=send)
            self.assertEqual(publish(root, url, "test-only", send=send), {"acknowledged":2})
            self.assertEqual(calls[1], calls[2])
            self.assertEqual(publish(root, url, "test-only", send=send), {"acknowledged":0})

    def test_interrupted_asana_scan_preserves_previous_manifest(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            stage_asana(root, "project", [task()], set(), DATE)
            state_file = next((root/"state").glob("*"))
            prior = state_file.read_bytes()
            def interrupted():
                yield task()
                raise ConnectionError()
            with self.assertRaises(ConnectionError):
                stage_asana(root, "project", interrupted(), set(), DATE)
            self.assertEqual(state_file.read_bytes(), prior)


if __name__ == "__main__":
    unittest.main()
