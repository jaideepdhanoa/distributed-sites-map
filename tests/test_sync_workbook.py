"""Fake Drive responses for the Map sync inputs fetch."""

from __future__ import annotations

import io
import json
import subprocess
import zipfile
import sys
import tempfile
import unittest
from unittest.mock import patch
import urllib.error
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import scripts.sync_workbook as sync

SHEET = "application/vnd.google-apps.spreadsheet"
DOC = "application/vnd.google-apps.document"
FOLDER = "application/vnd.google-apps.folder"
FILE = "application/octet-stream"
FOLDER_ID = "map-sync-inputs"
CHILD_FOLDER = "child-folder-do-not-list"
DECOY = "decoy-seller-notes.pdf"
DECOY_ID = "decoy-file-id"


def _files(extra: list[dict] | None = None, *, include_universe: bool = True, recon_sheet: bool = False) -> list[dict]:
    rows = []
    if include_universe:
        rows.append({"id": "id-universe", "name": "universe_v3.csv", "mimeType": FILE})
    rows.extend(
        [
            {"id": "id-ring", "name": "las_ring100_screen.csv", "mimeType": FILE},
            {"id": "id-listings", "name": "listings_match_v3.csv", "mimeType": FILE},
            {"id": "id-depots", "name": "depots.csv", "mimeType": FILE},
            {"id": "id-kmz", "name": "service-area-PHX.kmz", "mimeType": FILE},
            {"id": CHILD_FOLDER, "name": "Seller files", "mimeType": FOLDER},
            {"id": DECOY_ID, "name": DECOY, "mimeType": FILE},
        ]
    )
    if recon_sheet:
        rows.append({"id": "id-recon-sheet", "name": "reconciliation_final", "mimeType": SHEET})
    else:
        rows.append({"id": "id-recon", "name": "reconciliation_final.xlsx", "mimeType": FILE})
    rows.extend(extra or [])
    return rows


class Listing(list):
    def __init__(self, files: list[dict]):
        super().__init__()
        self.files = files

    def get(self, url: str, token: str, *, limit=None) -> bytes:
        self.append(url)
        if "drive/v3/files?" in url and "q=" in url:
            if CHILD_FOLDER in url:
                raise AssertionError("listed a child folder")
            return json.dumps({"files": self.files}).encode()
        if "spreadsheets/" in url:
            return json.dumps({"sheets": [{"properties": {"title": "Only"}}]}).encode()
        if "/export?" in url:
            return b"exported"
        if "alt=media" in url:
            if DECOY_ID in url:
                raise AssertionError("downloaded a skipped file")
            return b"media"
        raise AssertionError("unexpected request")


class SyncFetchTest(unittest.TestCase):
    def setUp(self) -> None:
        self.addCleanup(setattr, sync, "_get", sync._get)
        self._env = sync.os.environ.get("MAP_SYNC_INPUTS_FOLDER_ID")
        sync.os.environ["MAP_SYNC_INPUTS_FOLDER_ID"] = FOLDER_ID
        self.stdout = io.StringIO()
        self._out = sync.sys.stdout
        sync.sys.stdout = self.stdout

    def tearDown(self) -> None:
        sync.sys.stdout = self._out
        if self._env is None:
            sync.os.environ.pop("MAP_SYNC_INPUTS_FOLDER_ID", None)
        else:
            sync.os.environ["MAP_SYNC_INPUTS_FOLDER_ID"] = self._env

    def test_lists_only_the_top_level(self) -> None:
        listing = Listing(_files())
        sync._get = listing.get
        with tempfile.TemporaryDirectory() as tmp:
            sync.fetch_source_folder("token", Path(tmp))
        lists = [url for url in listing if "q=" in url]
        self.assertEqual(len(lists), 1)
        self.assertIn(FOLDER_ID, lists[0])
        self.assertNotIn(CHILD_FOLDER, "".join(listing))

    def test_skips_files_that_are_not_allowlisted(self) -> None:
        listing = Listing(_files())
        sync._get = listing.get
        with tempfile.TemporaryDirectory() as tmp:
            sync.fetch_source_folder("token", Path(tmp))
        self.assertNotIn(DECOY_ID, "".join(listing))
        self.assertNotIn(DECOY, self.stdout.getvalue())
        self.assertIn("Skipped 2 other files", self.stdout.getvalue())

    def test_legacy_visit_pointer_is_ignored_even_when_present_in_the_source_folder(self) -> None:
        pointer = {"id": "retired-visit-pointer", "name": "visit-shortlist-source.json", "mimeType": "application/json"}
        listing = Listing(_files([pointer]))
        with patch.object(sync, "_get", listing.get), tempfile.TemporaryDirectory() as tmp:
            sync.fetch_source_folder("token", Path(tmp))
            self.assertFalse(Path(tmp, "reviews", "field-visits.json").exists())
        self.assertFalse(any(pointer["id"] in url for url in listing))
        self.assertFalse(any("sheets.googleapis.com" in url for url in listing))

    def test_commercial_register_build_ignores_stale_local_visit_exports(self) -> None:
        from openpyxl import Workbook
        from scripts.opportunity_reviews import HEADERS
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / "data" / "source" / "reviews"
            output = root / "data" / "generated"
            source.mkdir(parents=True)
            output.mkdir(parents=True)
            book = Workbook()
            book.active.title = "Opportunities"
            book.active.append(HEADERS)
            book.active.append(["PIPE-LAS-9001", "Example", "Primary", "Operating acquisition",
                                "Investigate", None, "Check layout", "Check access", "2026-01-01",
                                None, None, "https://example.org/record", None])
            book.save(source / "opportunity-reviews.xlsx")
            (source / "field-visits.json").write_text("not a current input")
            subprocess.run([sys.executable, str(ROOT / "scripts/opportunity_reviews.py")], cwd=root, check=True,
                           env={**sync.os.environ, "REQUIRE_PRIVATE_BUILD_INPUTS": "1"})
            record = json.loads((output / "opportunity-reviews.json").read_text())
            self.assertEqual(set(record), {"version", "register", "sites"})
            self.assertEqual(set(record["sites"]["PIPE-LAS-9001"]), {"name", "primary", "alternatives"})

    def test_exports_a_sheet_named_reconciliation_final(self) -> None:
        listing = Listing(_files(recon_sheet=True))
        sync._get = listing.get
        with tempfile.TemporaryDirectory() as tmp:
            sync.fetch_source_folder("token", Path(tmp))
            saved = Path(tmp) / "reconciliation_final.xlsx"
            self.assertEqual(saved.read_bytes(), b"exported")
        export = [url for url in listing if "id-recon-sheet/export" in url]
        self.assertEqual(len(export), 1)
        self.assertIn("spreadsheetml.sheet", export[0])
        self.assertNotIn("id-recon-sheet?alt=media", "".join(listing))
        self.assertIn("Fetched reconciliation_final.xlsx", self.stdout.getvalue())

    def test_a_google_doc_does_not_satisfy_a_csv(self) -> None:
        listing = Listing(
            _files(
                [{"id": "id-doc", "name": "universe_v3", "mimeType": DOC}],
                include_universe=False,
            )
        )
        sync._get = listing.get
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(SystemExit) as raised:
                sync.fetch_source_folder("token", Path(tmp))
        self.assertIn("universe_v3.csv", str(raised.exception))
        self.assertIn("Map sync inputs folder", str(raised.exception))
        self.assertNotIn("id-doc", "".join(listing))

    def test_duplicate_fails(self) -> None:
        listing = Listing(
            _files([{"id": "id-sheet", "name": "universe_v3", "mimeType": SHEET}])
        )
        sync._get = listing.get
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(SystemExit) as raised:
                sync.fetch_source_folder("token", Path(tmp))
        self.assertIn("universe_v3.csv", str(raised.exception))
        self.assertIn("duplicate in Map sync inputs", str(raised.exception))
        self.assertFalse(any("alt=media" in url or "/export?" in url for url in listing))

    def test_missing_folder_id_makes_no_drive_call(self) -> None:
        sync.os.environ.pop("MAP_SYNC_INPUTS_FOLDER_ID", None)
        calls: list[str] = []

        def fail(url: str, token: str) -> bytes:
            calls.append(url)
            raise AssertionError("Drive was called")

        sync._get = fail
        with self.assertRaises(SystemExit) as raised:
            sync.fetch_source_folder("token")
        self.assertEqual(str(raised.exception), sync.MISSING_FOLDER)
        self.assertEqual(calls, [])

    def test_a_one_tab_csv_sheet_is_exported(self) -> None:
        files = _files(include_universe=False)
        files.append({"id": "id-universe-sheet", "name": "universe_v3", "mimeType": SHEET})
        listing = Listing(files)
        sync._get = listing.get
        with tempfile.TemporaryDirectory() as tmp:
            sync.fetch_source_folder("token", Path(tmp))
            self.assertEqual((Path(tmp) / "universe_v3.csv").read_bytes(), b"exported")
        self.assertTrue(any("spreadsheets/id-universe-sheet" in url for url in listing))
        self.assertTrue(any("id-universe-sheet/export" in url and "text/csv" in url for url in listing))

    def test_note_rewrites_and_extra_kmz_names(self) -> None:
        files = _files(
            [
                {"id": "id-notes", "name": "note_rewrites.json", "mimeType": FILE},
                {"id": "id-las", "name": "service-area-LAS.kmz", "mimeType": FILE},
                {"id": "id-mia", "name": "service-area-MIA.kmz", "mimeType": FILE},
            ]
        )
        listing = Listing(files)
        sync._get = listing.get
        with tempfile.TemporaryDirectory() as tmp:
            sync.fetch_source_folder("token", Path(tmp))
            root = Path(tmp)
            self.assertFalse((root / "note_rewrites.json").exists())
            self.assertEqual((root / "kmz" / "service-area-LAS.kmz").read_bytes(), b"media")
            self.assertEqual((root / "kmz" / "service-area-MIA.kmz").read_bytes(), b"media")
        self.assertNotIn("id-notes", "".join(listing))
        self.assertNotIn("note_rewrites.json", self.stdout.getvalue())

    def test_missing_rewrites_are_empty(self) -> None:
        import scripts.build_data as build

        original = build._rewrite_paths
        build._rewrite_paths = lambda: [Path("/tmp/does-not-exist-note-rewrites.json")]
        try:
            self.assertEqual(build._load_rewrites("notes"), {})
            self.assertEqual(build._load_rewrites("deals"), {})
        finally:
            build._rewrite_paths = original

    def test_pipeline_refresh_preserves_the_separate_opportunity_workbook(self) -> None:
        listing = Listing(_files([{"id": "review-sheet", "name": "opportunity-reviews", "mimeType": SHEET}]))
        def fake_get(url, token, *, limit=None):
            if f"/{sync.FILE_ID}?fields=" in url:
                return b'{"modifiedTime":"2026-01-02"}'
            return listing.get(url, token)
        with tempfile.TemporaryDirectory() as tmp, patch.object(sync, "SRC", Path(tmp)), \
                patch.object(sync, "_get", fake_get), patch.object(sync, "_token", return_value="fake"), \
                patch.dict(sync.os.environ, {"GOOGLE_SERVICE_ACCOUNT_JSON": "{}"}), \
                patch("scripts.site_photos.cache_map_images"):
            stale = Path(tmp, "previous-pipeline.xlsx")
            stale.write_bytes(b"old")
            sync.export_workbook()
            register = Path(tmp, "reviews", "opportunity-reviews.xlsx")
            self.assertEqual(register.read_bytes(), b"exported")
            self.assertIn("review-sheet", register.with_suffix(".url").read_text())
            self.assertFalse(stale.exists())
            self.assertTrue(Path(tmp, "pipeline_sync.xlsx").is_file())

    def test_drive_receipt_reaches_the_pacific_label_without_using_download_time(self) -> None:
        from scripts import build_data as build

        source = "2026-11-29T01:34:56.789Z"
        embedded = "2026-07-02T01:34:56-04:00"
        examples = [
            (source, "", source, "Workbook updated Nov 28, 5:34 PM PT"),
            ("2026-11-29", "", "2026-11-29", "Data as of 2026-11-29 (workbook date)"),
            ("", embedded, embedded, "Workbook updated Jul 1, 10:34 PM PT"),
            ("", "2026-11-29T01:34:56", "2026-11-29", "Data as of 2026-11-29 (workbook date)"),
            ("", "", "", ""),
        ]
        render = (
            "import {workbookUpdateLabel} from './lib/actions/time.ts';"
            "console.log(workbookUpdateLabel(...process.argv.slice(1)));"
        )
        for drive, property_value, expected, label in examples:
            with self.subTest(drive=drive, property_value=property_value), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                receipt = root / "workbook_as_of.txt"
                receipt.write_text("2020-01-02\n")
                xlsx = io.BytesIO()
                with zipfile.ZipFile(xlsx, "w") as archive:
                    if property_value:
                        archive.writestr("docProps/core.xml",
                            '<props xmlns:d="http://purl.org/dc/terms/"><d:modified>'
                            + property_value + '</d:modified></props>')
                with patch.object(sync, "SRC", root), patch.object(build, "SRC", root), \
                        patch.object(sync, "_token", return_value="fixture"), patch.object(sync, "fetch_source_folder"), \
                        patch.object(sync, "_get", return_value=json.dumps({"modifiedTime": drive}).encode()), \
                        patch.object(sync, "_download", return_value=xlsx.getvalue()), \
                        patch.dict(sync.os.environ, {"GOOGLE_SERVICE_ACCOUNT_JSON": "{}"}), \
                        patch("scripts.site_photos.cache_map_images"), \
                        patch.object(build, "source_workbook", return_value=root / "pipeline_sync.xlsx"):
                    sync.export_workbook()
                    self.assertEqual(receipt.read_text().strip() if receipt.exists() else "", drive)
                    self.assertIn("Modified " + (drive or "unknown"), self.stdout.getvalue())
                    stamp = build.workbook_modified_at()
                    self.assertEqual(stamp, expected)
                    rendered = subprocess.check_output(
                        ["node", "--experimental-strip-types", "--input-type=module", "-e", render,
                         build.workbook_as_of(), stamp], cwd=ROOT, text=True)
                    self.assertEqual(rendered.strip(), label)

    def test_visit_decisions_join_by_id_and_reject_duplicate_or_unknown_rows(self) -> None:
        from openpyxl import Workbook
        from scripts.opportunity_reviews import HEADERS, VISIT_COLUMNS, build
        book = Workbook()
        book.active.title = "Opportunities"
        book.active.append(HEADERS)
        for site in ("PIPE-LAS-9001", "PIPE-LAS-9002"):
            book.active.append([site, "Example premises", "Primary", "Operating acquisition",
                                "Shortlist", None, "Test the layout", "Measure the bay",
                                "2026-01-01", None, None, "https://example.org", None])
        self.assertNotIn("visitPlan", build(book)["sites"]["PIPE-LAS-9001"])
        plans = book.create_sheet("Visit decisions")
        plans.append(["Site ID", *VISIT_COLUMNS])
        fields = list(VISIT_COLUMNS)
        plans.append(["PIPE-LAS-9002", *fields])
        self.assertEqual(build(book)["sites"]["PIPE-LAS-9002"]["visitPlan"]["reason"], "Why visit?")
        for invalid in ("PIPE-LAS-9002", "PIPE-LAS-9003"):
            plans.append([invalid, *fields])
            with self.assertRaises(ValueError):
                build(book)
            plans.delete_rows(3)

    def test_logs_do_not_name_skipped_files(self) -> None:
        listing = Listing(_files())
        sync._get = listing.get
        with tempfile.TemporaryDirectory() as tmp:
            sync.fetch_source_folder("token", Path(tmp))
        log = self.stdout.getvalue()
        self.assertNotIn(DECOY, log)
        self.assertNotIn("Seller files", log)
        self.assertIn("Fetched universe_v3.csv", log)
        self.assertIn("Fetched service-area-PHX.kmz", log)

    def test_working_layouts_join_by_site_and_preserve_unverified_upper_utility(self) -> None:
        from openpyxl import Workbook
        from scripts.opportunity_reviews import HEADERS, WORKING_LAYOUT_COLUMNS, build
        book = Workbook()
        book.active.title = "Opportunities"
        book.active.append(HEADERS)
        for site_id in ("PIPE-PHX-9001", "PIPE-PHX-9002"):
            book.active.append([site_id, "Example property", "Primary", "Property only", "Investigate",
                                None, "Review example", "Check access", "2026-01-01", None, None,
                                "https://example.org/source", None])
        self.assertNotIn("workingLayout", build(book)["sites"]["PIPE-PHX-9001"])
        tab = book.create_sheet("Working layouts")
        tab.append(["Site ID", *WORKING_LAYOUT_COLUMNS])
        values = ["mix-abc-def", 4.0, 500, 20, None, -10, 0, 5, "Subject to access",
                  "https://example.org/drawing", "2026-01-15", 1.0]
        tab.append(["PIPE-PHX-9001", *values])
        site = build(book)["sites"]["PIPE-PHX-9001"]
        self.assertEqual(site["workingLayout"], dict(zip(WORKING_LAYOUT_COLUMNS.values(), values)))
        for key in ("stalls", "order"):
            self.assertIs(type(site["workingLayout"][key]), int)
        self.assertEqual(site["primary"]["disposition"], "Investigate")
        self.assertIsNone(site["primary"]["rank"])
        for site_id in ("PIPE-PHX-9001", "PIPE-PHX-9002", "PIPE-PHX-9003"):
            with self.subTest(site=site_id):
                tab.append([site_id, *values])
                with self.assertRaises(ValueError):
                    build(book)
                tab.delete_rows(3)
        for column, invalid in (("B", "unmatched label"), ("C", 1.5), ("C", 0), ("C", True),
                                ("D", False), ("F", 1), ("H", -10), ("K", "http://example.org"),
                                ("L", "yesterday"), ("M", -1.0), ("M", "1"), ("M", float("inf"))):
            with self.subTest(column=column):
                cell = tab[f"{column}2"]
                previous, cell.value = cell.value, invalid
                with self.assertRaises(ValueError):
                    build(book)
                cell.value = previous


class TimelineCommentTest(unittest.TestCase):
    def test_sheet_links_are_not_called_drive_matches(self) -> None:
        lines = sync.timeline_comment_lines(
            14,
            2,
            65,
            {"matched_folders": 2, "sheet_links": 14, "warnings": 1},
        )
        self.assertEqual(lines[0], "Matched folders: 2.")
        self.assertEqual(lines[1], "Sheet folder links: 14.")
        self.assertIn("Records with materials: 2.", lines)
        self.assertIn("Timeline warnings: 1.", lines)


class UniverseGapSyncTextTest(unittest.TestCase):
    def test_pr_body_and_comment_list_every_open_deal_id(self) -> None:
        import scripts.build_data as build

        status = build.universe_gap_status(
            json.loads((ROOT / "data" / "generated" / "deals.geojson").read_text())["features"]
        )
        body = sync.sync_pr_body()
        self.assertIn("Not merged.", body)
        self.assertIn("Nothing was written back to the Sheet.", body)
        if status["located_ids"]:
            self.assertIn("The check fails.", body)
        else:
            self.assertIn("Located LAS, PHX, and MIA deals without a Universe row: 0.", body)
        for deal_id in status["located_ids"]:
            self.assertIn(f"- {deal_id}", body)
        for item in status["outside"]:
            if item["deal_id"]:
                self.assertIn(f"- {item['deal_id']} ({item['city']})", body)
                self.assertNotIn(item["deal_id"], "\n".join(build.universe_gap_problems(
                    json.loads((ROOT / "data" / "generated" / "deals.geojson").read_text())["features"]
                )))
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "comment.md"
            sync.write_sync_comment(path)
            comment = path.read_text()
        for deal_id in status["located_ids"]:
            self.assertIn(f"- {deal_id}", comment)
        self.assertLess(
            comment.index("Located LAS, PHX, and MIA deals without a Universe row:"),
            comment.index("Drift report"),
        )
        if status["located_ids"]:
            self.assertLess(comment.index(status["located_ids"][0]), comment.index("Drift report"))


class DriftReasonTest(unittest.TestCase):
    def test_stall_phrase_becomes_lot_too_small(self) -> None:
        import scripts.build_data as build

        self.assertEqual(build.scrub_drift_reason("Under 4 stalls fit"), "Lot too small")
        self.assertNotIn("stall", build.scrub_drift_reason("only 4 stalls fit").lower())


class ExportLimitTest(unittest.TestCase):
    def download(self, payload, url, name, declared=None):
        response = io.BytesIO(payload)
        response.headers = {} if declared is None else {"Content-Length": str(declared)}
        with patch.object(sync.urllib.request, "urlopen", return_value=response):
            return sync._download(url, "fixture", name)

    def test_raw_snapshot_and_native_export_apply_separate_limits(self) -> None:
        media = "https://example.test/files/sample?alt=media"
        export = "https://example.test/files/sample/export?mimeType=text"
        with patch.object(sync, "EXPORT_LIMIT", 5), patch.object(sync, "SNAPSHOT_FILE_LIMIT", 9):
            for target in sync.SNAPSHOT_JSON:
                self.assertEqual(self.download(b"123456789", media, target), b"123456789")
                with self.assertRaisesRegex(SystemExit, "raw input limit"):
                    self.download(b"1234567890", media, target)
                with self.assertRaisesRegex(SystemExit, "real file"):
                    self.download(b"123456", export, target)
            self.assertEqual(self.download(b"12345", export, "table.csv"), b"12345")
            with self.assertRaisesRegex(SystemExit, "raw input limit"):
                self.download(b"123456", media, "table.csv")

    def test_chunked_and_incomplete_responses(self) -> None:
        media = "https://example.test/files/sample?alt=media"
        payload = b"x" * 300_000
        self.assertEqual(self.download(payload, media, "space-layouts.json"), payload)
        with self.assertRaisesRegex(EOFError, "Incomplete"):
            self.download(payload, media, "space-layouts.json", len(payload) + 1)
        with self.assertRaisesRegex(SystemExit, "raw input limit"):
            self.download(b"", media, "space-layouts.json", sync.SNAPSHOT_FILE_LIMIT + 1)

    def test_oversized_sheet_export_asks_for_a_real_file(self) -> None:
        def boom(url: str, token: str, *, limit=None) -> bytes:
            if "/export?" not in url:
                return b""
            raise urllib.error.HTTPError(
                url,
                403,
                "forbidden",
                hdrs=None,
                fp=io.BytesIO(b'{"error":{"errors":[{"reason":"exportSizeLimitExceeded"}]}}'),
            )

        with patch.object(sync, "_get", boom), self.assertRaises(SystemExit) as raised:
            sync._download("https://www.googleapis.com/drive/v3/files/x/export?mimeType=text", "token", "universe_v3.csv")
        self.assertEqual(str(raised.exception), "Upload universe_v3.csv as a real file.")


if __name__ == "__main__":
    unittest.main()
