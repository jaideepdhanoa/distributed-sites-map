import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.trade_area_reader import READ_COLUMNS, PROTECTED_ID, read_trade_rows, trade_change


class TradeReaderTest(unittest.TestCase):
    def test_both_tabs_follow_moved_columns_and_open_ended_rows(self):
        for tab, offset, last in (("Pipeline", 140, "EX"), ("Land Sites", 151, "FI")):
            prefix = f"'{tab}'!"
            headers = [""] * offset + list(READ_COLUMNS)
            first = [""] * offset + ["PIPE-LAS-9001", "Example"]
            final = [""] * offset + ["PIPE-LAS-9002", "Example"] + [0] * 10 + ["Yes", "Reviewed"]
            spans = {
                prefix + "4:4": [headers],
                prefix + f"A5:{last}9": [first, [""] * offset + [PROTECTED_ID]],
                prefix + f"A11:{last}": [[]] * 190 + [final],
            }
            result = read_trade_rows(spans.pop, tab)
            self.assertEqual(spans, {})
            self.assertEqual(list(result), ["PIPE-LAS-9001", "PIPE-LAS-9002"])
            self.assertIsNone(result["PIPE-LAS-9001"]["Trade-area checked"])
            self.assertEqual(result["PIPE-LAS-9002"]["Trade-area checked"], "Yes")
            self.assertEqual(result["PIPE-LAS-9002"]["Trade-area notes"], "Reviewed")
            self.assertEqual(result["PIPE-LAS-9002"]["Washes within 1 mile"], 0)

    def test_missing_and_duplicate_headers_fail_before_planning(self):
        for fields in (READ_COLUMNS[:-2], READ_COLUMNS + ("Trade-area checked",)):
            with self.assertRaisesRegex(ValueError, "Trade-area checked"):
                read_trade_rows(lambda _: [fields])

    def test_duplicate_id_is_ambiguous(self):
        with self.assertRaisesRegex(ValueError, "Duplicate site ID"):
            read_trade_rows(lambda span: [READ_COLUMNS] if span.endswith("4:4") else [["PIPE-LAS-9001"]])

    def test_only_sourced_facts_and_no_derived_flags(self):
        facts = {"trade_growth": -0.03, "trade_washes_1mi": 0, "trade_aadt_road": "Test Road"}
        sources = {key: "Sample source" for key in facts}
        change = trade_change("PIPE-LAS-9001", 4, "Sample review", facts, sources)
        self.assertEqual(change["payload"], {"facts": facts, "sources": sources})
        self.assertEqual(change["expected_version"], 4)
        for bad in ({"trade_area_checked": "Yes"}, {"trade_area_notes": "Test"},
                    {"trade_growth": "3%"}, {"trade_washes_3mi": None}, {"trade_aadt": False}):
            with self.assertRaises(ValueError):
                trade_change("PIPE-LAS-9001", 4, "Sample review", bad, dict.fromkeys(bad, "Sample"))
        for key in ("trade_growth", "trade_aadt_road"):
            with self.assertRaises(ValueError):
                trade_change("PIPE-LAS-9001", 4, "Sample review", facts, {**sources, key: ""})


if __name__ == "__main__":
    unittest.main()
