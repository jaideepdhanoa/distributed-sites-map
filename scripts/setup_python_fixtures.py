"""Create a small synthetic export on an empty checkout for Python CI.

Run with --check after creation to apply the snapshot validator using the sample's
reference sites. The protected sync uses build_data.py --check with its real data.
"""
from __future__ import annotations

import argparse
import csv
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "data"
PENDING = ("PHX-U97001", "LAS-U97001")
CLEARED = "MIA-U97001"
PIPE = "PIPE-MIA-9701"
LAND = "LAND-PHX-9701"


def write_json(name, value):
    path = DATA / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value) + "\n", encoding="utf-8")


def point(properties):
    return {"type": "Feature", "geometry": {"type": "Point", "coordinates": [0, 0]}, "properties": properties}


def layer(features):
    return {"type": "FeatureCollection", "features": features}


def create():
    if DATA.exists():
        raise SystemExit("Synthetic fixtures require an empty checkout without a data directory.")
    sites = []
    for sid in (*PENDING, CLEARED):
        cleared = sid == CLEARED
        sites.append(point({
            "site_id": sid, "city": sid.split("-")[0], "name": "Example site", "origin": "universe",
            "counts_as_site": True, "in_area": True, "land_tier": "L4", "is_candidate": cleared,
            "listed": cleared, "network_status": "cleared" if cleared else None,
            "verification": "county-checked", "verdict": "PASS" if cleared else "MAYBE",
        }))
    rows = [
        {"deal_id": PIPE, "kind": "pipeline", "source_line": "Listing", "name": "Sample c-store", "city": "MIA", "stage": "1 Desk screen",
         "stage_group": "desk", "universe_id": CLEARED, "is_c_store": True, "broker_contacted": True,
         "cap_a_substation_mi": 0.25, "cap_a_line_ft": 500},
        {"deal_id": LAND, "kind": "land", "source_line": "Listing", "name": "Sample vacant parcel", "city": "PHX", "stage": "Dropped",
         "stage_group": "dropped", "universe_id": PENDING[0], "is_c_store": False, "listing_url": "https://example.test/listings/sample"},
    ]
    cities = {"PHX": 1, "LAS": 1, "MIA": 1}
    funnel = {"stages": [
        {"id": "census", "total": 3, "by_city": cities}, {"id": "unique", "total": 3, "by_city": cities},
        {"id": "in_area", "name": "Service area", "total": 3, "by_city": cities},
        {"id": "land_tier", "L10": {"total": 0}, "L4": {"total": 3}, "held_fits": {"total": 0}},
        {"id": "listed", "of": 1}, {"id": "contacted", "unit": "deals", "total": 1,
         "by_city": {"LAS": 0, "PHX": 0, "MIA": 1}, "note": "Live deals contacted. Dropped deals excluded."},
    ]}
    report = {"in_area": {"total": 3}, "land_tiers": {"L4": 3, "L10": 0}, "deals": {
        "pipeline": 1, "land": 1, "shipped_linked": 2, "located_without_universe": 0,
        "unlocated_without_universe": 0, "located_without_universe_ids": [],
    }}
    for name in ("areas", "parcels", "parcels-PHX", "parcels-LAS", "parcels-MIA"):
        write_json(f"generated/{name}.geojson", layer([]))
    write_json("generated/depots.geojson", layer([point({"id": "depot-example", "city": "MIA"})]))
    write_json("generated/sites.geojson", layer(sites))
    write_json("source/previous/sites.geojson", layer(sites))
    write_json("generated/deals.geojson", layer([point(row) for row in rows]))
    grid = []
    for kind, label, shape in (
        ("substation", "Example substation · 0.25 mi", {"type": "Polygon", "coordinates": [[[0.00362, 0], [0.004, 0], [0.004, 0.001], [0.00362, 0]]]}),
        ("line", "Example line · 500 ft", {"type": "LineString", "coordinates": [[-0.001, 0.00138], [0.001, 0.00138]]}),
    ):
        grid.append({"type": "Feature", "geometry": shape, "properties": {
            "deal_id": PIPE, "site_id": CLEARED, "kind": kind, "label": label}})
    write_json("generated/grid.geojson", layer(grid))
    write_json("generated/unscreened.geojson", layer([point({"listing_id": "L-9701"})]))
    write_json("generated/funnel.json", funnel)
    write_json("generated/build_report.json", report)
    write_json("generated/comms.json", {"rows": [{"comms_id": "CM-9701", "summary": "Sample update"}],
                                       "sites": {PIPE: ["CM-9701"]}, "unexpected_directions": []})
    write_json("generated/nda.json", {"register": [], "sites": []})
    write_json("generated/open-loops.json", {"register": [], "sites": []})
    write_json("pricing/sources.json", {"sites": [{"id": PIPE, "segment": "C-store"}],
                                        "land": [{"id": LAND, "segment": "Vacant", "link": rows[1]["listing_url"]}]})
    write_json("workbook_stages.json", {"rows": rows, "pipeline": {"1 Desk screen": 1}, "land": {"Dropped": 1}})
    drift = {"lead id": PIPE, "workbook Stage": "1 Desk screen", "KO reason": "Lot too small",
             "map stage": "1 Desk screen", "rule applied": "desk"}
    with (DATA / "drift_report.csv").open("w", newline="", encoding="utf-8") as stream:
        writer = csv.DictWriter(stream, fieldnames=list(drift))
        writer.writeheader()
        writer.writerow(drift)
    write_json("generated/suggested_drops.json", [{"id": PIPE, "stage": "1 Desk screen", "reason": "Lot too small"}])
    write_json("fixtures/public-next-step.json", {"signed_in_next_step": "Confirm the title report.",
                                                 "public_next_step": "", "dropped_fragments": ["title report"]})


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="validate the sample snapshot")
    if parser.parse_args().check:
        from build_data import validate_committed

        validate_committed(reference_sites=(PENDING, CLEARED))
        print("Synthetic snapshot passed validation.")
    else:
        create()
