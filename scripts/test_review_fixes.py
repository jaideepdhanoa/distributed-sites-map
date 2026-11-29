"""Checks for the review fixes: listings, one matcher, stages, and the unscreened layer."""

import csv
import json
import re
import unittest
from pathlib import Path

from build_data import (
    classify_register_row,
    linked_deal_groups,
    loose_street_keys,
    match_workbook_site,
    stage_group,
    suggested_drop_rows,
    universe_gap_lines,
    universe_gap_problems,
    universe_gap_status,
    universe_link_gap,
    universe_match_index,
)


ROOT = Path(__file__).resolve().parents[1]


class StageBuckets(unittest.TestCase):
    def test_workbook_stages(self):
        self.assertEqual(stage_group("1 Desk screen"), "desk")
        self.assertEqual(stage_group("2 Financial screen"), "financial")
        self.assertEqual(stage_group("3 Site checks"), "checks")
        self.assertEqual(stage_group("4 Offer and close"), "close")
        self.assertEqual(stage_group("Dropped"), "dropped")
        self.assertEqual(stage_group("Financial screen"), "financial")
        self.assertEqual(stage_group("Desk screen"), "desk")
        self.assertEqual(stage_group("Site checks"), "checks")
        self.assertEqual(stage_group("Offer and close"), "close")
        self.assertEqual(stage_group("later"), "close")
        self.assertEqual(stage_group("Sourced"), "sourced")
        self.assertEqual(stage_group(""), "sourced")
        self.assertEqual(stage_group("Off market (no lead)"), "sourced")
        self.assertNotEqual(stage_group("2 Financial screen"), "contacted")

    def test_knockout_stays_a_suggestion(self):
        rows = suggested_drop_rows([
            {"lead id": "PIPE-PHX-0085", "map stage": "1 Desk screen", "KO reason": "Lot too small", "workbook Stage": "1 Desk screen"},
            {"lead id": "PIPE-PHX-0014", "map stage": "Dropped", "KO reason": "Lot too small", "workbook Stage": "Dropped"},
            {"lead id": "LAS-U119", "map stage": "not listed", "KO reason": "off-market", "workbook Stage": ""},
        ])
        self.assertEqual(rows, [{"id": "PIPE-PHX-0085", "stage": "1 Desk screen", "reason": "Lot too small"}])
        self.assertEqual(stage_group(rows[0]["stage"]), "desk")
        later = suggested_drop_rows([
            {"lead id": "PIPE-PHX-0084", "map stage": "2 Financial screen", "KO reason": "Land only", "workbook Stage": "2 Financial screen", "rule applied": "R-042"},
            {"lead id": "PIPE-PHX-0014", "map stage": "2 Financial screen", "KO reason": "Lot too small", "workbook Stage": "2 Financial screen", "rule applied": "applies after desk"},
            {"lead id": "LAND-PHX-0003", "map stage": "Financial screen", "KO reason": "Outside the service area", "workbook Stage": "Financial screen", "rule applied": "R-042"},
        ])
        self.assertEqual(later, [{"id": "PIPE-PHX-0014", "stage": "2 Financial screen", "reason": "Lot too small", "afterDesk": True}])
        with (ROOT / "data/drift_report.csv").open(newline="", encoding="utf-8") as handle:
            shipped = suggested_drop_rows(list(csv.DictReader(handle)))
        on_disk = json.loads((ROOT / "data/generated/suggested_drops.json").read_text())
        self.assertEqual(on_disk, shipped)
        deals = json.loads((ROOT / "data/generated/deals.geojson").read_text())["features"]
        by_id = {item["properties"]["deal_id"]: item["properties"] for item in deals}
        for row in shipped:
            deal = by_id[row["id"]]
            self.assertEqual(deal["stage"], row["stage"])
            self.assertNotEqual(deal["stage_group"], "dropped")
            self.assertEqual(stage_group(deal["stage"]), deal["stage_group"])


class LooseStreetKeys(unittest.TestCase):
    def test_a_five_digit_house_number_survives_a_market_prefix_and_a_zip(self):
        self.assertEqual(loose_street_keys("PHX 98761 N 14th St"), ["98761 14"])
        self.assertEqual(loose_street_keys("PHX 98762 N Fixture Grove Rd"), ["98762 fixture"])
        self.assertEqual(loose_street_keys("98761 N 14th St, Phoenix, AZ 85001"), ["98761 14"])
        self.assertEqual(loose_street_keys("#81 901 W Example"), ["81 901"])
        self.assertEqual(loose_street_keys("98763 N 15th St, Phoenix, AZ 85001"), ["98763 15"])

    def test_the_prefixed_street_still_matches_the_universe_row(self):
        sites = [
            {"site_id": "PHX-U9741", "city": "PHX", "origin": "universe", "apn": "", "address": "98761 N 14th St", "name": ""},
            {"site_id": "PHX-U9742", "city": "PHX", "origin": "universe", "apn": "", "address": "98762 N Fixture Grove Rd", "name": ""},
        ]
        by_apn, by_street = universe_match_index(sites)
        self.assertEqual(match_workbook_site("PHX", "", "PHX 98761 N 14th St", by_apn, by_street), "PHX-U9741")
        self.assertEqual(match_workbook_site("PHX", "", "PHX 98762 N Fixture Grove Rd", by_apn, by_street), "PHX-U9742")


class OneMatcher(unittest.TestCase):
    def test_street_wins_when_the_parcel_points_elsewhere(self):
        sites = [
            {"site_id": "MIA-U9701", "city": "MIA", "origin": "universe", "apn": "556970001", "address": "61 FIXTURE", "name": "Example Wash A"},
            {"site_id": "MIA-U9702", "city": "MIA", "origin": "universe", "apn": "556970002", "address": "62 NW Example Ave", "name": "Example Wash B"},
        ]
        by_apn, by_street = universe_match_index(sites)
        found = match_workbook_site("MIA", "556970002", "MIA 61 W Fixture Rd", by_apn, by_street)
        self.assertEqual(found, "MIA-U9701")

    def test_parcel_match_when_the_street_is_missing(self):
        sites = [
            {"site_id": "PHX-U9703", "city": "PHX", "origin": "universe", "apn": "556970003", "address": "63 W Sample Dr", "name": "Fixture Wash C"},
        ]
        by_apn, by_street = universe_match_index(sites)
        found = match_workbook_site("PHX", "556-970-003", "Sample Dr & Example Dr, Tempe", by_apn, by_street)
        self.assertEqual(found, "PHX-U9703")


class RegisterLayer(unittest.TestCase):
    def test_live_in_area_rows_are_kept_and_the_rest_are_not(self):
        self.assertEqual(classify_register_row({"flow": "Listing", "funnel_stage": "Captured", "listing_status": "", "address": "Pembroke Pines (approx 26.0,-80.2; address withheld)"}, False), "pin")
        self.assertEqual(classify_register_row({"flow": "Listing", "funnel_stage": "Captured", "listing_status": "Active", "address": "Phoenix, AZ (address withheld)"}, False), "list")
        self.assertEqual(classify_register_row({"flow": "Off-market", "funnel_stage": "Off-market target", "listing_status": "Off-market", "address": "x"}, False), "skip")
        self.assertEqual(classify_register_row({"flow": "Listing", "funnel_stage": "Knocked out", "ko_reason": "KO — tenure", "listing_status": "Listed", "address": "1 Main"}, False), "skip")
        self.assertEqual(classify_register_row({"flow": "Listing", "funnel_stage": "Routed to category register", "listing_status": "Active", "address": "1 Main"}, False), "skip")
        self.assertEqual(classify_register_row({"flow": "Listing", "funnel_stage": "Captured", "match_status": "duplicate of L-009", "listing_status": "Active", "address": "1 Main"}, False), "skip")
        self.assertEqual(classify_register_row({"flow": "Listing", "funnel_stage": "Captured", "listing_status": "Listed", "next_step": "Example listing GONE — treat as withdrawn", "address": "41 E Fixture Road"}, False), "skip")
        self.assertEqual(classify_register_row({"flow": "Listing", "funnel_stage": "Captured", "listing_status": "Active", "address": "42 W Example Road"}, True), "skip")


class BrokerContactDates(unittest.TestCase):
    def test_internal_rows_count_as_a_date_and_their_text_does_not_ship(self):
        import tempfile

        import openpyxl

        from timeline_activity import broker_contact_dates

        book = openpyxl.Workbook()
        sheet = book.active
        sheet.title = "Activity"
        sheet.append(["Event ID", "Date", "Site ID", "Site label", "Type", "Direction", "Counterparty role", "Outcome", "Summary", "Visibility"])
        sheet.append(["A-1", "2026-11-01", "PIPE-PHX-0001", "label", "email", "internal", "broker", "sent", "secret message 555-0100", "internal"])
        sheet.append(["A-2", "2026-11-04", "PIPE-PHX-0001", "label", "email", "out", "broker", "sent", "later secret", "Map"])
        sheet.append(["A-3", "2026-11-05", "PIPE-PHX-0009", "label", "email", "in", "broker", "received", "inbound stays out", "Map"])
        folder = Path(tempfile.mkdtemp())
        path = folder / "book.xlsx"
        book.save(path)
        dates = broker_contact_dates(path, {"activity": {"sheet": "Activity", "headerRow": 1}})
        self.assertEqual(dates, {"PIPE-PHX-0001": "2026-11-04"})
        blob = json.dumps(dates)
        self.assertNotIn("secret", blob)
        self.assertNotIn("555", blob)


class ShippedCounts(unittest.TestCase):
    def test_listed_flags_links_and_unscreened_layer(self):
        sites = json.loads((ROOT / "data/generated/sites.geojson").read_text())["features"]
        deals = json.loads((ROOT / "data/generated/deals.geojson").read_text())["features"]
        layer = json.loads((ROOT / "data/generated/unscreened.geojson").read_text())["features"]
        by_id = {item["properties"]["site_id"]: item["properties"] for item in sites}

        def in_area_listed(props: dict) -> bool:
            return bool(
                props.get("origin") == "universe"
                and props.get("counts_as_site")
                and not props.get("duplicate_of")
                and props.get("in_area")
                and not props.get("land_only")
                and props.get("listed")
            )

        listed = [item["properties"] for item in sites if in_area_listed(item["properties"])]
        self.assertTrue(all(props.get("city") in {"LAS", "PHX", "MIA"} for props in listed))
        groups = linked_deal_groups(deals)
        for feature in deals:
            props = feature["properties"]
            self.assertEqual(stage_group(props.get("stage")), props.get("stage_group"), props.get("deal_id"))
            folder = props.get("folder_url") or ""
            universe_id = str(props.get("universe_id") or "").strip()
            if folder and universe_id in by_id:
                self.assertEqual(by_id[universe_id].get("folder_url"), folder, props.get("deal_id"))
            if universe_id and by_id.get(universe_id, {}).get("linked_deal_id"):
                site = by_id[universe_id]
                expected = groups.get(universe_id) or {"primary": "", "ids": []}
                shipped = site.get("linked_deal_ids")
                linked_ids = shipped if isinstance(shipped, list) else expected["ids"]
                self.assertIn(props.get("deal_id"), linked_ids, props.get("deal_id"))
                self.assertEqual(site.get("linked_deal_id"), expected["primary"], universe_id)
                if isinstance(shipped, list):
                    self.assertEqual(shipped, expected["ids"], universe_id)
        listing_ids = [str(item["properties"].get("listing_id") or "") for item in layer]
        self.assertTrue(all(re.fullmatch(r"L-\d+", item) for item in listing_ids))
        self.assertEqual(len(listing_ids), len(set(listing_ids)))
        with (ROOT / "data/drift_report.csv").open(newline="", encoding="utf-8") as handle:
            drift_rows = list(csv.DictReader(handle))
        leads = [row["lead id"] for row in drift_rows]
        known_ids = {item["properties"]["deal_id"] for item in deals} | set(by_id)
        self.assertEqual(len(leads), len(set(leads)))
        self.assertTrue(leads)
        self.assertTrue(all(lead in known_ids for lead in leads))
        gap = universe_link_gap(deals)
        linked = 0
        unlocated = 0
        for feature in deals:
            props = feature["properties"]
            if props.get("kind") not in {"pipeline", "land"}:
                continue
            if str(props.get("universe_id") or "").strip():
                linked += 1
            elif not (feature.get("geometry") or {}).get("coordinates"):
                unlocated += 1
        self.assertEqual(gap["linked"], linked)
        self.assertGreater(linked, 0)
        self.assertEqual(gap["unlocated_without_universe"], unlocated)
        if universe_gap_status(deals)["located_ids"]:
            self.assertTrue(universe_gap_problems(deals))
        else:
            self.assertEqual(universe_gap_problems(deals), [])
        deal_by_id = {item["properties"]["deal_id"]: item["properties"] for item in deals}
        by_apn, by_street = universe_match_index([item["properties"] for item in sites])
        for entry in gap["located_missing"]:
            row = deal_by_id[entry["deal_id"]]
            self.assertIsNone(
                match_workbook_site(row["city"], "", row.get("address") or "", by_apn, by_street),
                entry["deal_id"],
            )
            self.assertTrue(row.get("address") or row.get("name"))


class SharedUniverseLink(unittest.TestCase):
    def test_an_assemblage_keeps_every_deal_on_one_counted_row(self):
        features = [
            {"properties": {"deal_id": "LAND-PHX-9751", "kind": "land", "stage_group": "dropped", "universe_id": "WB-PHX-9750", "name": "57 N Example Ave", "stage": "Dropped"}},
            {"properties": {"deal_id": "LAND-PHX-9752", "kind": "land", "stage_group": "dropped", "universe_id": "WB-PHX-9750", "name": "58 N Example Ave", "stage": "Dropped"}},
            {"properties": {"deal_id": "PIPE-PHX-0001", "kind": "pipeline", "stage_group": "desk", "universe_id": "PHX-U1", "name": "Wash", "stage": "1 Desk screen"}},
        ]
        groups = linked_deal_groups(features)
        shared = groups["WB-PHX-9750"]
        self.assertEqual(shared["primary"], "LAND-PHX-9751")
        self.assertEqual(shared["ids"], ["LAND-PHX-9751", "LAND-PHX-9752"])
        self.assertIn("LAND-PHX-9752", shared["ids"])
        self.assertEqual(groups["PHX-U1"]["ids"], ["PIPE-PHX-0001"])
        self.assertEqual(groups["PHX-U1"]["primary"], "PIPE-PHX-0001")
        mixed = linked_deal_groups([
            {"properties": {"deal_id": "LAND-X", "kind": "land", "stage_group": "desk", "universe_id": "U", "name": "Lot", "stage": "1 Desk screen"}},
            {"properties": {"deal_id": "PIPE-X", "kind": "pipeline", "stage_group": "desk", "universe_id": "U", "name": "Wash", "stage": "1 Desk screen"}},
        ])
        self.assertEqual(mixed["U"]["primary"], "PIPE-X")
        self.assertEqual(mixed["U"]["ids"], ["PIPE-X", "LAND-X"])


class UniverseGapGate(unittest.TestCase):
    def _deals(self):
        return json.loads((ROOT / "data/generated/deals.geojson").read_text())["features"]

    def _point(self, deal_id, city, universe_id="", coordinates=None):
        return {
            "type": "Feature",
            "geometry": {"type": "Point", "coordinates": coordinates or [-112.0, 33.4]},
            "properties": {"kind": "pipeline", "deal_id": deal_id, "city": city, "universe_id": universe_id},
        }

    def test_committed_gap_fails_only_for_covered_markets(self):
        deals = self._deals()
        status = universe_gap_status(deals)
        problems = universe_gap_problems(deals)
        text = "\n".join(universe_gap_lines(deals))
        blob = "\n".join(problems)
        for deal_id in status["located_ids"]:
            self.assertIn(deal_id, blob)
            self.assertIn(f"- {deal_id}", text)
        for item in status["outside"]:
            if item["deal_id"]:
                self.assertNotIn(item["deal_id"], blob)
                self.assertIn(item["deal_id"], text)
        if status["located_ids"]:
            self.assertIn("The check fails.", text)
        else:
            self.assertEqual(problems, [])
            self.assertIn("Located LAS, PHX, and MIA deals without a Universe row: 0.", text)

    def test_sna_alone_does_not_fail(self):
        features = [self._point("PIPE-SNA-0002", "SNA", coordinates=[-117.9, 33.65])]
        self.assertEqual(universe_gap_problems(features), [])
        text = "\n".join(universe_gap_lines(features))
        self.assertIn("Located LAS, PHX, and MIA deals without a Universe row: 0.", text)
        self.assertIn("- PIPE-SNA-0002 (SNA)", text)
        self.assertNotIn("The check fails.", text)

    def test_any_covered_market_deal_without_a_row_is_named(self):
        features = [self._point("PIPE-PHX-9999", "PHX"), self._point("PIPE-SNA-0002", "SNA", coordinates=[-117.9, 33.65])]
        problems = universe_gap_problems(features)
        self.assertEqual(len(problems), 1)
        self.assertIn("PIPE-PHX-9999", problems[0])
        self.assertNotIn("PIPE-SNA-0002", problems[0])
        text = "\n".join(universe_gap_lines(features))
        self.assertTrue(text.startswith("Located LAS, PHX, and MIA deals without a Universe row: 1. The check fails."))
        self.assertIn("- PIPE-PHX-9999", text)
        self.assertIn("- PIPE-SNA-0002 (SNA)", text)

    def test_a_linked_deal_passes(self):
        features = [self._point("LAND-PHX-0002", "PHX", universe_id="PHX-U1")]
        self.assertEqual(universe_gap_problems(features), [])
        self.assertIn(
            "Located LAS, PHX, and MIA deals without a Universe row: 0.",
            "\n".join(universe_gap_lines(features)),
        )

    def test_one_open_covered_market_id_fails_with_no_exception(self):
        features = [self._point("LAND-PHX-0002", "PHX")]
        problems = universe_gap_problems(features)
        self.assertEqual(len(problems), 1)
        self.assertIn("LAND-PHX-0002", problems[0])
        self.assertIn("- LAND-PHX-0002", "\n".join(universe_gap_lines(features)))

    def test_a_deal_id_does_not_invent_a_covered_market(self):
        features = [self._point("LAND-PHX-0043", "UNK", coordinates=[-112.1, 33.49])]
        self.assertEqual(universe_gap_problems(features), [])
        text = "\n".join(universe_gap_lines(features))
        self.assertIn("- LAND-PHX-0043 (UNK)", text)
        self.assertIn("Located LAS, PHX, and MIA deals without a Universe row: 0.", text)

    def test_an_unlocated_deal_stays_out_of_the_gate(self):
        features = [
            {
                "type": "Feature",
                "geometry": None,
                "properties": {"kind": "pipeline", "deal_id": "PIPE-PHX-9998", "city": "PHX", "universe_id": ""},
            }
        ]
        self.assertEqual(universe_gap_problems(features), [])
        text = "\n".join(universe_gap_lines(features))
        self.assertNotIn("PIPE-PHX-9998", text)
        self.assertIn("Located LAS, PHX, and MIA deals without a Universe row: 0.", text)

    def test_a_blank_deal_id_in_a_covered_market_fails(self):
        features = [
            {
                "type": "Feature",
                "geometry": {"type": "Point", "coordinates": [-80.2, 26.0]},
                "properties": {"kind": "land", "deal_id": "  ", "city": "MIA", "universe_id": ""},
            }
        ]
        problems = universe_gap_problems(features)
        self.assertTrue(any("no deal id" in item for item in problems))

    def test_a_blank_deal_id_outside_the_covered_markets_does_not_fail(self):
        features = [
            {
                "type": "Feature",
                "geometry": {"type": "Point", "coordinates": [-117.9, 33.65]},
                "properties": {"kind": "pipeline", "deal_id": "  ", "city": "SNA", "universe_id": ""},
            }
        ]
        self.assertEqual(universe_gap_problems(features), [])


if __name__ == "__main__":
    unittest.main()
