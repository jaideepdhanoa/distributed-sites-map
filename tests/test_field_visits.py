"""Synthetic native-sheet regression cases for the field shortlist sync."""
from copy import deepcopy
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

from openpyxl import Workbook

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.field_visits import CASE_COLUMNS, CASE_TAB, FIELD_COLUMNS, FIELD_TAB, SHEET_MIME, fetch_from_pointer, normalize, write_private
from scripts.opportunity_reviews import HEADERS, build
from scripts import sync_workbook as sync

STAMP = "2026-01-01T00:00:00Z"
SITE = "PIPE-TST-9001"
URL = "https://distributedsites.com/?site=" + SITE
FIELD_HEADINGS = {**FIELD_COLUMNS, "Reviewer’s note": "note"}


def cell(value=None, link=None):
    result = {}
    if value is not None:
        key = "numberValue" if isinstance(value, (int, float)) else "stringValue"
        result.update(formattedValue=str(value), effectiveValue={key: value})
    if link:
        result["hyperlink"] = link
    return result


def grid_tab(title, gid, headings, records):
    def row(values):
        return {"values": values}
    data = [row([]), row([cell(h) for h in headings])]
    for record in records:
        data.append(row([v if isinstance(v, dict) else cell(v) for v in (record.get(k) for k in headings.values())]))
    return {"properties": {"title": title, "sheetId": gid}, "data": [{"rowData": data}]}


def fixture():
    visit = dict(name=cell("Synthetic property", URL), decision="To decide", preferredDate=46023,
                 market="Test", priority="Check", siteUrl=URL, stalls=4, base=1, higher=2,
                 bookingStatus="Evidence needed first", bookingCondition="Measure the turn.")
    case = dict(property=cell("Short property label", URL), kind="Primary", area="Rear row", stalls=4, base=1, higher=2,
                retainedCash=0, baseUtility=1, higherUtility=2, price=3, baseCeiling="None", conversionWorks="Unquoted")
    return {"spreadsheetId": "fixture", "sheets": [
        grid_tab(FIELD_TAB, 0, FIELD_HEADINGS, [visit]),
        grid_tab(CASE_TAB, 2, CASE_COLUMNS, [case, {**case, "kind": "Alternative", "area": "Front row"}]),
    ]}


def register(site):
    book = Workbook()
    book.active.title = "Opportunities"
    book.active.append(HEADERS)
    book.active.append([site, "Example", "Primary", "Operating acquisition", "Investigate", None,
                        "Check the plan", "Check the footprint", "2026-01-01", None, None, "https://example.org", None])
    return book


class FieldVisitTest(unittest.TestCase):
    def test_native_rows_keep_private_dates_conditions_and_independent_economic_lines(self):
        grid = fixture()
        result = normalize(grid, STAMP)
        visit = result["sites"][SITE]
        self.assertEqual("2026-01-01", visit["preferredDate"])
        self.assertIsNone(visit["confirmedDate"])
        self.assertEqual("Evidence needed first", visit["bookingStatus"])
        self.assertTrue(visit["sourceUrl"].endswith("#gid=0&range=A3"))
        primary, alternative = visit["cases"]
        self.assertNotEqual(primary["caseKey"], alternative["caseKey"])
        self.assertEqual("None", primary["sourceLabels"]["baseCeiling"])
        self.assertIsNone(primary["baseCeiling"])
        self.assertEqual(0, primary["retainedCash"])
        self.assertIsNone(primary["displacedIncome"])
        self.assertEqual("Unquoted", primary["conversionWorks"])
        self.assertEqual("To decide", visit["decision"])
        grid["sheets"][0]["data"][0]["rowData"][2]["values"][list(FIELD_HEADINGS.values()).index("decision")] = cell("Visit")
        edited = normalize(grid, STAMP)
        self.assertEqual("Visit", edited["sites"][SITE]["decision"])
        self.assertIsNone(edited["sites"][SITE]["confirmedDate"])
        self.assertNotEqual(result["source"]["revision"], edited["source"]["revision"])
        with TemporaryDirectory() as temp:
            path = Path(temp, "private.json")
            write_private(path, edited)
            self.assertEqual(edited, json.loads(path.read_text()))

    def test_same_footprint_sensitivities_have_distinct_row_independent_keys(self):
        grid = fixture()
        rows = grid["sheets"][1]["data"][0]["rowData"]
        alternative = deepcopy(rows[-1])
        alternative["values"][list(CASE_COLUMNS.values()).index("price")] = cell(2)
        rows.append(alternative)
        def keys():
            return {c["price"]: c["caseKey"] for c in normalize(grid, STAMP)["sites"][SITE]["cases"] if c["kind"] == "Alternative"}
        first = keys()
        self.assertEqual(2, len(set(first.values())))
        rows[-2], rows[-1] = rows[-1], rows[-2]
        self.assertEqual(first, keys())

    def test_blank_cells_and_non_unique_site_names_do_not_assign_unknown_cases(self):
        for bad in ("https://example.org/?site=" + SITE, None, "https://distributedsites.com/?site=PIPE-TST-9002"):
            grid = fixture()
            grid["sheets"][1]["data"][0]["rowData"][3]["values"][0] = cell("Synthetic property", bad)
            with self.assertRaisesRegex(ValueError, "economics row 4"):
                normalize(grid, STAMP)

    def test_conflicting_summary_and_duplicate_ids_fail_closed(self):
        grid = fixture()
        cells = grid["sheets"][0]["data"][0]["rowData"][2]["values"]
        cells[list(FIELD_HEADINGS.values()).index("higher")] = cell(3)
        with self.assertRaisesRegex(ValueError, "primary economics"):
            normalize(grid, STAMP)
        grid = fixture()
        field_rows = grid["sheets"][0]["data"][0]["rowData"]
        field_rows.append(deepcopy(field_rows[-1]))
        with self.assertRaisesRegex(ValueError, "field visit row 4"):
            normalize(grid, STAMP)

    def test_incomplete_payload_does_not_erase_the_roster_but_real_removals_are_allowed(self):
        grid = fixture()
        for sheet in grid["sheets"]:
            for row in sheet["data"][0]["rowData"][2:]:
                for entry in row["values"]:
                    entry.pop("effectiveValue", None)
        with self.assertRaisesRegex(ValueError, "missing its native value"):
            normalize(grid, STAMP)
        for sheet in grid["sheets"]:
            del sheet["data"][0]["rowData"][2:]
        self.assertEqual({}, normalize(grid, STAMP)["sites"])

    def test_unpriced_visit_keeps_its_tentative_footprint_without_inventing_cases(self):
        grid = fixture()
        cells = grid["sheets"][0]["data"][0]["rowData"][2]["values"]
        for key in ("base", "higher"):
            cells[list(FIELD_HEADINGS.values()).index(key)] = {}
        del grid["sheets"][1]["data"][0]["rowData"][2:]
        visit = normalize(grid, STAMP)["sites"][SITE]
        self.assertEqual(4, visit["stalls"])
        self.assertEqual([], visit["cases"])
        self.assertIsNone(visit["base"])

    def test_join_preserves_acquisition_decision_and_unbound_visits(self):
        source = normalize(fixture(), STAMP)
        doc = build(register(SITE), field_visits=source)
        self.assertEqual("Investigate", doc["sites"][SITE]["primary"]["disposition"])
        self.assertEqual(source["source"], doc["fieldVisitSource"])
        self.assertEqual(source["sites"][SITE], doc["sites"][SITE]["fieldVisit"])
        unbound = build(register("PIPE-TST-9002"), field_visits=source)
        self.assertEqual(source["sites"], unbound["unmatchedFieldVisits"])
        self.assertNotIn("fieldVisit", unbound["sites"]["PIPE-TST-9002"])
        self.assertNotIn("fieldVisitSource", build(register(SITE)))

    def test_folder_ingests_the_native_pointer_and_does_not_overwrite_with_a_failed_read(self):
        files = [{"id": "fixture-id", "name": name, "mimeType": "application/octet-stream"}
                 for name in [*sync.REQUIRED_SOURCE, "fixture.kmz"]]
        pointer = {"id": "pointer", "name": sync.POINTER, "mimeType": "application/json"}
        metadata = dict(id="fixture", mimeType=SHEET_MIME, version="1", modifiedTime=STAMP)
        data = fixture()
        def get(url, token):
            if "pointer?alt=media" in url:
                return b'{"spreadsheetId":"fixture"}'
            if "fixture?fields=" in url:
                return json.dumps(metadata).encode()
            if "sheets.googleapis.com/" in url:
                return json.dumps(data).encode()
            return b"synthetic"
        with TemporaryDirectory() as temp, patch.dict(sync.os.environ, {"MAP_SYNC_INPUTS_FOLDER_ID": "fixture", "REQUIRE_PRIVATE_BUILD_INPUTS": "0"}), patch.object(sync, "_get", get):
            root = Path(temp)
            with patch.object(sync, "_list_children", return_value=[*files, pointer]):
                sync.fetch_source_folder("fixture", root)
                saved = root / "reviews" / sync.NORMALIZED
                previous = saved.read_bytes()
                self.assertIn(SITE, json.loads(previous)["sites"])
                data["sheets"].pop()
                with self.assertRaises(ValueError):
                    sync.fetch_source_folder("fixture", root)
                self.assertEqual(previous, saved.read_bytes())
            with patch.object(sync, "_list_children", return_value=files), patch.dict(sync.os.environ, {"REQUIRE_PRIVATE_BUILD_INPUTS": "1"}):
                with self.assertRaisesRegex(SystemExit, sync.POINTER):
                    sync.fetch_source_folder("fixture", root)
                self.assertEqual(previous, saved.read_bytes())

    def test_read_consistency_and_validation_of_source_pointer(self):
        meta = dict(id="fixture", mimeType=SHEET_MIME, version="1", modifiedTime=STAMP)
        payloads = [meta, fixture(), meta]
        get = Mock(side_effect=[json.dumps(item).encode() for item in payloads])
        source = fetch_from_pointer(b'{"spreadsheetId":"fixture"}', "token", get)
        self.assertIn(SITE, source["sites"])
        request = get.call_args_list[1].args[0]
        self.assertIn("ranges=", request)
        self.assertIn("rowData", request)
        payloads[-1] = {**meta, "version": "2"}
        with self.assertRaisesRegex(ValueError, "changed during sync"):
            fetch_from_pointer(b'{"spreadsheetId":"fixture"}', "token",
                               Mock(side_effect=[json.dumps(item).encode() for item in payloads]))
        with self.assertRaisesRegex(ValueError, "Invalid private"):
            fetch_from_pointer(b'{"spreadsheetId":"https://example.org"}', "token", Mock())


if __name__ == "__main__":
    unittest.main()
