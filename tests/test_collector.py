import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from collector import (
    build_snapshot,
    infer_time_unit,
    parse_rpc_playtime_log,
    parse_stats_files,
    parse_stats_ini,
    save_snapshot,
    summarize_rpc_sessions,
)


class GoldHenStatsTest(unittest.TestCase):
    def test_valid_ini(self):
        raw = b"[GoldHEN Game Stats]\nTime_Played=3600\nGame_Starts=2\n"
        row = parse_stats_ini("CUSA00001.ini", raw)
        self.assertEqual(row, {"title_id": "CUSA00001", "raw": 3600, "starts": 2})

    def test_rejects_extra_keys_and_negative(self):
        with self.assertRaises(ValueError):
            parse_stats_ini("CUSA00001.ini", b"[GoldHEN Game Stats]\nTime_Played=1\nGame_Starts=1\nOther=2\n")
        with self.assertRaises(ValueError):
            parse_stats_ini("CUSA00001.ini", b"[GoldHEN Game Stats]\nTime_Played=-1\nGame_Starts=1\n")

    def test_skips_bad_files_and_unattributed(self):
        files = {
            "CUSA001.ini": b"[GoldHEN Game Stats]\nTime_Played=7200\nGame_Starts=4\n",
            "CUSA002.ini": b"junk",
            ".ini": b"[GoldHEN Game Stats]\nTime_Played=60\nGame_Starts=1\n",
        }
        records, warnings, unattributed = parse_stats_files(files)
        self.assertEqual(len(records), 1)
        self.assertEqual(unattributed, 1)
        self.assertEqual(len(warnings), 1)

    def test_unit_validation_prefers_seconds(self):
        records = [
            {"title_id": f"CUSA0000{i}", "raw": 50000 + i * 1000, "starts": 20} for i in range(6)
        ]
        result = infer_time_unit(records)
        self.assertEqual(result["unit"], "seconds")
        self.assertEqual(result["confidence"], "validated")


class OrbisRpcLedgerTest(unittest.TestCase):
    def test_ledger_is_undated_and_summarized(self):
        raw = b"CUSA00001 Grand Theft Auto V 3600\nCUSA00002 God of War 1800\n# comment\nbad line\n"
        entries, warnings = parse_rpc_playtime_log(raw)
        self.assertEqual(len(entries), 2)
        self.assertEqual(len(warnings), 1)
        summary = summarize_rpc_sessions(entries)
        self.assertIsNotNone(summary)
        self.assertFalse(summary["dated"])
        self.assertEqual(summary["total_seconds"], 5400)
        self.assertEqual(summary["sessions"], 2)
        self.assertEqual(summary["longest"]["seconds"], 3600)
        self.assertEqual(summary["titles"][0]["name"], "Grand Theft Auto V")

    def test_snapshot_does_not_merge_ledger_into_totals(self):
        records = [{"title_id": "CUSA00001", "raw": 3600, "starts": 2}]
        snapshot = build_snapshot(records, {"CUSA00001": {"title": "Test Game", "category": "gd"}}, source="import")
        self.assertEqual(sum(row["raw"] for row in snapshot["stats"]), 3600)
        self.assertNotIn("sessions", snapshot["stats"][0])
        with tempfile.TemporaryDirectory() as tmp:
            save_snapshot(tmp, snapshot)
            saved = json.loads((Path(tmp) / "snapshot.json").read_text())
            self.assertEqual(saved["stats"][0]["title_id"], "CUSA00001")


if __name__ == "__main__":
    unittest.main()
