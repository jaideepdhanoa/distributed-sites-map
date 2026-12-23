"""Shipped files stay free of removed proximity fields.

Capacity evidence may appear in the site dossier, acquisition forms, and list or panel views.
Map pin code stays off that list, so a grade mark cannot land on a pin.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from scripts.build_data import display_language_problems  # noqa: E402

GENERATED = (
    "sites.geojson",
    "areas.geojson",
    "depots.geojson",
    "parcels.geojson",
    "parcels-PHX.geojson",
    "parcels-LAS.geojson",
    "parcels-MIA.geojson",
    "deals.geojson",
    "funnel.json",
    "build_report.json",
)
PANEL_FILES = {
    # Signed-in planning tables show monthly supply and demand. Map pins remain unchanged.
    "lib/tracker/model.ts",
    "app/tracker/Views.tsx",
    "app/tracker/TrackerRecords.tsx",
    "app/tracker/Tracker.tsx",
    # The acquisition workspace records capacity requests and evidence. The
    # operating review records the promised kW for a specific date and layout.
    "app/acquisition/AcquisitionCaseReview.tsx",
    "app/acquisition/ApprovalHandoff.tsx",
    "app/acquisition/CapacityForms.tsx",
    "app/acquisition/AcquisitionWorkspace.tsx",
    "app/acquisition/CapacityWorkspace.tsx",
    # The market report compares requirements to evidenced supply. The property
    # research panel describes what can be inferred from mapped utility assets.
    "app/acquisition/MarketReviewPack.tsx",
    "app/acquisition/PropertyResearch.tsx",
    "app/acquisition/SharedPropertyResearch.tsx",
    "lib/acquisition/propertyResearchEngine.ts",
    "lib/acquisition/depotEvidenceChecks.ts",
    "lib/acquisition/useAssessment.ts",
    "lib/acquisition/marketPack.ts",
    "lib/acquisition/marketPackStore.ts",
    "lib/acquisition/capacity.ts",
    "lib/acquisition/capacityCsv.ts",
    "lib/acquisition/capacityStore.ts",
    "lib/api/handlers/acquisition/capacity.ts",
    "lib/api/dispatch.ts",
    "lib/acquisition/approvalHandoff.ts",
    "app/acquisition/EvidenceForm.tsx",
    "lib/acquisition/screening.ts",
    "components/DistributedOperatingReview.tsx",
    "lib/selection/operatingReviewNote.ts",
    "lib/noteDisplay.ts",
    "components/KeyStrip.tsx",
    "components/PowerEvidence.tsx",
    "components/MapPowerCard.tsx",
    "lib/mapPower.ts",
    "components/Detail.tsx",
    "components/Explorer.tsx",
    "components/ListView.tsx",
    "lib/listRows.ts",
    "components/PipelineList.tsx",
    "components/SiteTable.tsx",
    "components/CompareTray.tsx",
    "lib/keyNumbers.ts",
    "lib/types.ts",
    "lib/api/handlers/data/sites.ts",
    "lib/api/handlers/data/sites-id.ts",
}
SURFACE = ("components", "lib", "app")


def capacity_outside_panel() -> list[str]:
    problems = []
    for folder in SURFACE:
        for path in (ROOT / folder).rglob("*"):
            if path.suffix not in {".ts", ".tsx"}:
                continue
            rel = path.relative_to(ROOT).as_posix()
            if rel in PANEL_FILES:
                continue
            if "capacity" in path.read_text().lower():
                problems.append(f"capacity appears outside the panel in {rel}")
    return problems


def main() -> None:
    loaded = {}
    for name in GENERATED:
        loaded[name] = json.loads((ROOT / "data" / "generated" / name).read_text())
    problems = display_language_problems(loaded)
    problems.extend(capacity_outside_panel())
    if problems:
        raise SystemExit("Surface check failed.\n" + "\n".join(problems[:30]))
    print("Surface check passed.")


if __name__ == "__main__":
    main()
