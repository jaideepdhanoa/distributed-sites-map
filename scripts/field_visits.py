"""Read the private visit worksheet using native cell links and source values."""
from __future__ import annotations

from collections import Counter
from datetime import date, timedelta
from hashlib import sha256
import json
import math
from pathlib import Path
import re
from tempfile import NamedTemporaryFile
from urllib.parse import parse_qs, urlencode, urlsplit

POINTER = "visit-shortlist-source.json"
NORMALIZED = "field-visits.json"
FIELD_TAB = "Field visits"
CASE_TAB = "Economics & layouts"
DECISIONS = {"To decide", "Visit", "Maybe", "Pass"}
BOOKING = {"Ready to arrange", "Evidence needed first", "On hold"}
SHEET_MIME = "application/vnd.google-apps.spreadsheet"

FIELD_COLUMNS = {
    "Property & address ↗": "name", "Visit decision": "decision", "Preferred date": "preferredDate",
    "Market": "market", "Visit priority / service area": "priority", "Seller asking price": "askingPrice",
    "Primary layout · conditional stalls": "stalls", "Base $ / charge": "base", "Higher-utility $ / charge": "higher",
    "What drives the economics": "economics", "Layout to test": "layout", "What to validate on site": "question",
    "Site URL": "siteUrl", "Booking status": "bookingStatus", "Booking condition": "bookingCondition",
    "Broker-confirmed date": "confirmedDate",
}
CASE_COLUMNS = {
    "Property ↗": "property", "Case": "kind", "Conditional stalls": "stalls", "Area to release or measure": "area",
    "Base $ / charge": "base", "Higher-utility $ / charge": "higher", "Ask on file": "askingPrice",
    "Price used in model": "price", "Price terms / scope": "priceScope", "Base utility allowance": "baseUtility",
    "Higher utility allowance": "higherUtility", "Managed power (kW)": "power", "Annual wash / shop cash credited": "retainedCash",
    "Annual displaced income modeled": "displacedIncome", "Conversion works modeled": "conversionWorks",
    "Price ceiling at base utility": "baseCeiling", "Price ceiling at higher utility": "higherCeiling",
    "Utility ceiling at modeled price": "utilityCeiling", "Extra annual cash needed · base": "baseGap",
    "Extra annual cash needed · higher": "higherGap", "Extra works headroom · higher utility": "worksHeadroom",
    "Charges / year": "chargesPerYear", "What must be true": "condition", "Visit question": "question",
    "What would change the decision": "trigger",
}
CEILINGS = {"baseCeiling", "higherCeiling", "utilityCeiling", "worksHeadroom"}
NUMBERS = CEILINGS | {"stalls", "base", "higher", "askingPrice", "price", "baseUtility", "higherUtility",
                     "power", "retainedCash", "baseGap", "higherGap", "chargesPerYear"}


def cell_value(cell):
    data = cell.get("effectiveValue") or {}
    if "errorValue" in data:
        raise ValueError("A worksheet cell contains a formula error.")
    for key in ("numberValue", "stringValue", "boolValue"):
        if key in data:
            return data[key]
    if str(cell.get("formattedValue", "")).strip():
        raise ValueError("A populated worksheet cell is missing its native value.")
    return None


def text_value(value):
    return str(value).strip() if value is not None and str(value).strip() else None


def rows(sheet, columns, marker):
    grid, = sheet.get("data", [])
    start = grid.get("startRow", 0) + 1
    index = None
    for number, row in enumerate(grid.get("rowData", []), start):
        cells = row.get("values", [])
        if index is None:
            labels = [cell.get("formattedValue", "") for cell in cells]
            if marker not in labels:
                continue
            index = {}
            for position, label in enumerate(labels):
                key = columns.get(label)
                if marker == "Visit decision" and (label.lower().endswith(("’s note", "'s note")) or label == "Reviewer note"):
                    key = "note"
                if key:
                    if key in index:
                        raise ValueError(f"Duplicate worksheet heading in {marker}.")
                    index[key] = position
            required = set(columns.values())
            if marker == "Visit decision":
                required.add("note")
            if not required.issubset(index):
                raise ValueError(f"Check required worksheet headings in {marker}.")
            continue
        record = {key: cells[col] if col < len(cells) else {} for key, col in index.items()}
        if any(cell_value(cell) not in (None, "") for cell in record.values()):
            yield number, record
    if index is None:
        raise ValueError(f"Could not find worksheet headings in {marker}.")


def site_key(url):
    parsed = urlsplit(url or "")
    ids = parse_qs(parsed.query).get("site", [])
    if (parsed.scheme != "https" or parsed.netloc.lower() not in {"distributedsites.com", "www.distributedsites.com"}
            or len(ids) != 1 or not re.fullmatch(r"PIPE-[A-Z]{3}-\d{4,}", ids[0])):
        raise ValueError("A stable Distributed Sites property link is required.")
    return ids[0]


def as_date(value):
    if value in (None, ""):
        return None
    if type(value) in (int, float) and float(value).is_integer():
        return (date(1899, 12, 30) + timedelta(days=int(value))).isoformat()
    return date.fromisoformat(str(value).strip()).isoformat()


def values(cells, keys):
    result = {}
    for key in sorted(keys):
        value = cell_value(cells.get(key, {}))
        if key in {"preferredDate", "confirmedDate"}:
            result[key] = as_date(value)
        elif key in NUMBERS:
            if type(value) in (int, float) and math.isfinite(value):
                result[key] = value
            else:
                result[key] = None
                if text_value(value):
                    # A source expression such as "None" (unattainable even at zero)
                    # must remain distinguishable from a blank or an actual zero.
                    result.setdefault("sourceLabels", {})[key] = str(value)
        elif key in {"displacedIncome", "conversionWorks"} and type(value) in (int, float):
            result[key] = value
        else:
            result[key] = text_value(value)
    return result


def fingerprint(value):
    return sha256(json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()


def normalize(grid, modified):
    spreadsheet_id = grid["spreadsheetId"]
    if not re.fullmatch(r"[\w-]+", spreadsheet_id):
        raise ValueError("Invalid worksheet identifier.")
    tabs = {tab["properties"]["title"]: tab for tab in grid["sheets"]}
    if not {FIELD_TAB, CASE_TAB}.issubset(tabs):
        raise ValueError("The visit worksheet needs its field and economics tabs.")
    root = f"https://docs.google.com/spreadsheets/d/{spreadsheet_id}/edit#gid="
    visit_link = root + str(tabs[FIELD_TAB]["properties"]["sheetId"])
    case_link = root + str(tabs[CASE_TAB]["properties"]["sheetId"])
    sites = {}
    for number, cells in rows(tabs[FIELD_TAB], FIELD_COLUMNS, "Visit decision"):
        try:
            site = site_key(cell_value(cells["siteUrl"]))
            property_link = cells["name"].get("hyperlink")
            if property_link and site_key(property_link) != site:
                raise ValueError("The two field property links disagree.")
            record = values(cells, (set(FIELD_COLUMNS.values()) - {"siteUrl"}) | {"note"})
            if site in sites or not record["name"] or not record["market"] or not record["priority"]:
                raise ValueError("Duplicate site or missing field identity.")
            if record["decision"] not in DECISIONS or (record["bookingStatus"] and record["bookingStatus"] not in BOOKING):
                raise ValueError("Invalid visit decision or booking status.")
            record.update(cases=[], sourceRow=number, sourceUrl=f"{visit_link}&range=A{number}")
            for key, destination in [("askingPrice", "askingBasis"), ("economics", "assumptions"), ("stalls", "area")]:
                record[destination] = text_value(cells[key].get("note"))
            sites[site] = record
        except (TypeError, ValueError, OverflowError) as exc:
            raise ValueError(f"Check field visit row {number}.") from exc
    for number, cells in rows(tabs[CASE_TAB], CASE_COLUMNS, "Case"):
        try:
            site = site_key(cells["property"].get("hyperlink"))
            if site not in sites:
                raise ValueError("Case has no matching field row.")
            case = values(cells, set(CASE_COLUMNS.values()) - {"property"})
            if not case["kind"]:
                raise ValueError("Missing case description.")
            case["sourceUrl"] = f"{case_link}&range=A{number}"
            sites[site]["cases"].append(case)
        except (TypeError, ValueError, OverflowError) as exc:
            raise ValueError(f"Check field economics row {number}.") from exc
    for site, record in sites.items():
        # Keep a footprint key stable on normal price edits. When the sheet
        # compares several sensitivities on that footprint, distinguish their
        # modeled terms without depending on worksheet order.
        cases = record["cases"]
        footprints = [fingerprint([site, c["kind"], c["area"], c["stalls"]]) for c in cases]
        repetitions = Counter(footprints)
        seen = set()
        for case, key in zip(cases, footprints):
            if repetitions[key] > 1:
                terms = {k: v for k, v in case.items() if k != "sourceUrl"}
                key = fingerprint([key, terms])
            case["caseKey"] = key[:20]
            if case["caseKey"] in seen:
                raise ValueError(f"Two identical alternatives on field row {record['sourceRow']} need distinct terms.")
            seen.add(case["caseKey"])
        primary = [case for case in record["cases"] if case["kind"].lower() == "primary"]
        if len(primary) > 1 or (not primary and any(record[k] is not None for k in ("base", "higher"))):
            raise ValueError(f"Check the primary case for field row {record['sourceRow']}.")
        if primary and any(record[k] != primary[0][k] and
                           not (record[k] is not None and primary[0][k] is not None and
                                math.isclose(record[k], primary[0][k], abs_tol=0.005, rel_tol=0))
                           for k in ("stalls", "base", "higher")):
            raise ValueError(f"The field summary disagrees with the primary economics on field row {record['sourceRow']}.")
    return {"source": {"url": visit_link, "revision": fingerprint(sites), "modifiedAt": modified}, "sites": sites}


def fetch_from_pointer(pointer, token, get):
    config = json.loads(pointer)
    if not isinstance(config, dict) or set(config) != {"spreadsheetId"} or not isinstance(config["spreadsheetId"], str):
        raise ValueError("The private visit source pointer must specify one spreadsheetId.")
    sheet_id = config["spreadsheetId"]
    if not re.fullmatch(r"[\w-]+", sheet_id):
        raise ValueError("Invalid private visit source identifier.")
    meta_url = f"https://www.googleapis.com/drive/v3/files/{sheet_id}?fields=id,mimeType,modifiedTime,version,trashed"
    meta = json.loads(get(meta_url, token))
    if meta.get("trashed") or meta.get("mimeType") != SHEET_MIME or not meta.get("modifiedTime") or not meta.get("version"):
        raise ValueError("The private visit source must be a current native spreadsheet.")
    query = urlencode({"ranges": [f"'{FIELD_TAB}'", f"'{CASE_TAB}'"], "includeGridData": "true",
                       "fields": "spreadsheetId,sheets(properties(title,sheetId),data(startRow,startColumn,rowData(values(effectiveValue,formattedValue,hyperlink,note))))"}, doseq=True)
    grid = json.loads(get(f"https://sheets.googleapis.com/v4/spreadsheets/{sheet_id}?{query}", token))
    if grid.get("spreadsheetId") != sheet_id or meta.get("version") != json.loads(get(meta_url, token)).get("version"):
        raise ValueError("The private visit worksheet changed during sync. Retry from the current source.")
    return normalize(grid, meta["modifiedTime"])


def write_private(path: Path, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as temp:
        json.dump(payload, temp, sort_keys=True, ensure_ascii=False)
    Path(temp.name).replace(path)
