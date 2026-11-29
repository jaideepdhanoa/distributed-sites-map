"""Broward folio and pin routing with synthetic parcels and mocked ArcGIS responses."""

import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))

from build_data import build_parcels, fetch_parcel


SAMPLE_FOLIO = "490000009701"
BROWARD_SERVICE = "PARCEL_POLY_BCPA_TAXROLL"
RING = [[-80.205, 26.206], [-80.206, 26.206], [-80.206, 26.207], [-80.205, 26.206]]


def _polygon(folio: str = SAMPLE_FOLIO, sqft: int = 43_560):
    return {
        "geometry": {"type": "Polygon", "coordinates": [RING]},
        "properties": {"FOLIO": folio, "GIS_SQUARE_FOOT": sqft, "NAME_LINE_1": "Example Parcel Owner"},
    }


def _broward_site():
    return {
        "site_id": "MIA-U9701",
        "city": "MIA",
        "origin": "universe",
        "apn": SAMPLE_FOLIO,
        "address": "61 FIXTURE RD",
        "name": "Example Wash",
        "lon": -80.207,
        "lat": 26.208,
        "counts_as_site": True,
        "in_area": True,
        "land_only": False,
        "duplicate_of": None,
    }


def _broward_deal():
    return {
        "type": "Feature",
        "geometry": {"type": "Point", "coordinates": [-80.208, 26.209]},
        "properties": {
            "deal_id": "PIPE-MIA-9701",
            "city": "MIA",
            "address": "61 W Fixture Rd",
            "apn": "",
            "name": "Example Wash",
        },
    }


class BrowardParcels(unittest.TestCase):
    def test_broward_folio_is_fetched_from_broward_and_attached(self):
        calls = []

        def fake(url):
            calls.append(url)
            self.assertIn(BROWARD_SERVICE, url)
            self.assertIn("490000009701", url)
            self.assertNotIn("miamidade", url)
            return _polygon()

        with patch("build_data.http_geojson", side_effect=fake):
            feat = fetch_parcel("MIA", SAMPLE_FOLIO, "61 FIXTURE RD", -80.207, 26.208)
        self.assertEqual(len(calls), 1)
        self.assertIn("FOLIO", calls[0])
        self.assertEqual(feat["county"], "Broward")
        self.assertEqual(feat["apn"], SAMPLE_FOLIO)
        self.assertEqual(feat["match"], "parcel number")
        self.assertEqual(feat["acres"], 1.0)
        self.assertEqual(feat["geometry"]["type"], "Polygon")

    def test_deal_without_a_folio_matches_the_broward_pin(self):
        calls = []

        def fake(url):
            calls.append(url)
            self.assertIn(BROWARD_SERVICE, url)
            self.assertNotIn("miamidade", url)
            return _polygon()

        with patch("build_data.http_geojson", side_effect=fake):
            feat = fetch_parcel("MIA", "", "61 W Fixture Rd", -80.208, 26.209)
        self.assertTrue(calls)
        self.assertIn("geometry=", calls[0])
        self.assertNotIn("where=", calls[0])
        self.assertEqual(feat["match"], "pin location")
        self.assertEqual(feat["county"], "Broward")
        self.assertEqual(feat["apn"], SAMPLE_FOLIO)

    def test_build_attaches_broward_and_does_not_skip_broward(self):
        site = _broward_site()
        deal = _broward_deal()

        def fake(url):
            self.assertIn(BROWARD_SERVICE, url)
            self.assertNotIn("miamidade", url)
            return _polygon()

        with patch("build_data.http_geojson", side_effect=fake):
            features, meta = build_parcels([site], True, [deal])
        self.assertNotIn("broward_unavailable", meta["counts"])
        self.assertEqual(meta["none_rows"], [])
        self.assertEqual(site["parcel_match"], "parcel number")
        self.assertEqual(site["parcel_acres"], 1.0)
        self.assertEqual(deal["properties"]["parcel_match"], "pin location")
        self.assertEqual(deal["properties"]["parcel_acres"], 1.0)
        by_id = {item["properties"]["site_id"]: item for item in features}
        self.assertEqual(by_id["MIA-U9701"]["properties"]["county"], "Broward")
        self.assertEqual(by_id["MIA-U9701"]["properties"]["match"], "parcel number")
        self.assertEqual(by_id["MIA-U9701"]["properties"]["apn"], SAMPLE_FOLIO)
        self.assertEqual(by_id["PIPE-MIA-9701"]["properties"]["match"], "pin location")
        self.assertEqual(by_id["PIPE-MIA-9701"]["geometry"]["type"], "Polygon")
        note = meta["note"]
        self.assertIn("Broward", note)
        self.assertNotIn("broward_unavailable", note)

    def test_a_broward_miss_is_not_marked_unavailable(self):
        site = _broward_site()
        site["site_id"] = "MIA-U9702"
        site["address"] = "62 Fixture Rd"
        site["apn"] = "510000000901"
        site["lat"] = 25.753
        calls = []

        def fake(url):
            calls.append(url)
            return None

        with patch("build_data.http_geojson", side_effect=fake):
            features, meta = build_parcels([site], True, [])
        self.assertNotIn("broward_unavailable", meta["counts"])
        self.assertEqual(meta["counts"].get("not_found"), 1)
        self.assertEqual(features, [])
        self.assertEqual(site["parcel_match"], "none")
        self.assertTrue(any(BROWARD_SERVICE in url for url in calls))
        self.assertEqual(meta["none_rows"][0]["reason"], "no parcel at this pin")

    def test_clark_and_miami_dade_parcel_numbers_stay_on_their_layers(self):
        def clark(url):
            self.assertIn("CC_PARCELS_SHP", url)
            self.assertNotIn(BROWARD_SERVICE, url)
            return {
                "geometry": {"type": "Polygon", "coordinates": [RING]},
                "properties": {"PARCEL": "13000000902", "ASSR_ACRES": 2, "OWNER": "Example"},
            }

        with patch("build_data.http_geojson", side_effect=clark):
            feat = fetch_parcel("LAS", "13000000902", "63 Sample Dr", -115.172, 36.121)
        self.assertEqual(feat["county"], "Clark")
        self.assertEqual(feat["match"], "parcel number")

        def dade(url):
            self.assertIn("miamidade.gov", url)
            self.assertNotIn(BROWARD_SERVICE, url)
            return {
                "geometry": {"type": "Polygon", "coordinates": [RING]},
                "properties": {"FOLIO": "0100000000903", "TRUE_OWNER1": "Example", "LOT_SIZE": 43560, "DOR_DESC": "Store"},
            }

        with patch("build_data.http_geojson", side_effect=dade):
            feat = fetch_parcel("MIA", "0100000000903", "64 NW Example Ave, Miami, FL", -80.209, 25.753)
        self.assertEqual(feat["county"], "Miami-Dade")
        self.assertEqual(feat["match"], "parcel number")
        self.assertEqual(feat["acres"], 1.0)


if __name__ == "__main__":
    unittest.main()
