"""Read-only boundary for the external trade-area sweep.

Pass a callable returning Sheets values (UNFORMATTED_VALUE) for one A1 range.
Use read_trade_rows for both planning and verification. Only the caller's
versioned /api/changes client may submit a change; this module never writes.
"""

import math
import re
from collections.abc import Callable

ReadValues = Callable[[str], list[list]]
TRADE_COLUMNS = {
    "trade_aadt": "AADT (nearest)",
    "trade_aadt_road": "AADT road",
    "trade_aadt_m": "AADT segment distance (m)",
    "trade_aadt_max": "AADT max within 800 m",
    "trade_population": "Population within 3 miles",
    "trade_growth": "Population growth (3-mile)",
    "trade_income": "Median household income (3-mile)",
    "trade_washes_1mi": "Washes within 1 mile",
    "trade_washes_3mi": "Washes within 3 miles",
}
READ_COLUMNS = ("Site ID", "Site", *TRADE_COLUMNS.values(),
                "Access and visibility notes", "Trade-area checked", "Trade-area notes")
PROTECTED_ID = "PIPE-PHX-0006"  # lib/alerts/excluded.ts


def _column(number):
    result = ""
    while number:
        number, digit = divmod(number - 1, 26)
        result = chr(65 + digit) + result
    return result


def read_trade_rows(read: ReadValues, tab: str = "Pipeline") -> dict[str, dict]:
    """Return original header names and values by stable site ID, not row position."""
    if tab not in ("Pipeline", "Land Sites"):
        raise ValueError("Unsupported trade tab")
    prefix = f"'{tab}'!"
    header = read(prefix + "4:4")
    names = [str(name or "").strip() for name in header[0]] if header else []
    bad = [name for name in READ_COLUMNS if names.count(name) != 1]
    if bad:
        raise ValueError("Missing or duplicate trade headers: " + ", ".join(bad))
    indexes = {name: names.index(name) for name in READ_COLUMNS}
    end = _column(max(indexes.values()) + 1)
    result = {}
    # Keep the quarantined row out of both reads. Sheets trims trailing blanks.
    for span in (f"A5:{end}9", f"A11:{end}"):
        for row in read(prefix + span):
            fields = {name: row[i] if i < len(row) else None for name, i in indexes.items()}
            site_id = str(fields["Site ID"] or "").strip().upper()
            if not site_id or site_id == PROTECTED_ID:
                continue
            if site_id in result:
                raise ValueError("Duplicate site ID in trade tab")
            result[site_id] = fields
    return result


def _citation(text):
    if not isinstance(text, str) or not 1 <= len(text.strip()) <= 200:
        raise ValueError("A source of 1 to 200 characters is required")
    return text.strip()


def trade_change(site_id: str, version: int, source: str, facts: dict, sources: dict) -> dict:
    """Build one existing Pipeline site change from newly sourced facts only.

    Caller supplies the current Neon version and a fraction for growth. Do not
    send the mirror row as evidence. Leave unknown facts out to avoid clearing.
    """
    if not re.fullmatch(r"PIPE-[A-Z]{3}-[0-9]{4}", site_id) or site_id == PROTECTED_ID:
        raise ValueError("Expected an active Pipeline site ID")
    if type(version) is not int or version < 1:
        raise ValueError("Expected the current site version")
    if not facts or not facts.keys() <= TRADE_COLUMNS.keys() or sources.keys() != facts.keys():
        raise ValueError("Supply only supported trade facts with matching sources")
    values = {}
    for key, value in facts.items():
        if key == "trade_aadt_road":
            if not isinstance(value, str) or not value.strip():
                raise ValueError("Expected a road name")
            value = value.strip()
        elif (type(value) not in (int, float) or not math.isfinite(value)
              or (key != "trade_growth" and value < 0)):
            raise ValueError("Expected an unformatted trade number")
        values[key] = value
    return {
        "entity_type": "site", "site_id": site_id, "expected_version": version,
        "source": _citation(source),
        "payload": {"facts": values, "sources": {k: _citation(v) for k, v in sources.items()}},
    }
