"""Data collection and validation for Orbis Wrapped.

Everything here is read-only on the PS4 and runs locally. No data leaves the
machine. GoldHEN per-title stats are lifetime counters with no dates, and the
Time_Played unit is not documented, so this module validates candidate units
against the actual numbers before converting anything.
"""

from __future__ import annotations

import configparser
import ftplib
import io
import os
import re
import sqlite3
import statistics
import tempfile
from datetime import datetime, timezone
from typing import Any, Callable

VERSION = "1.0.0"

MAX_INI_BYTES = 4096
MAX_APPDB_BYTES = 16 * 1024 * 1024
MAX_ICON_BYTES = 2 * 1024 * 1024
MAX_STATS_FILES = 1000
TITLE_ID_RE = re.compile(r"[A-Za-z0-9_-]{3,24}")
PNG_MAGIC = b"\x89PNG\r\n\x1a\n"

STATS_PATH = "/data/GoldHEN/stats"
APPDB_PATH = "/system_data/priv/mms/app.db"
APP_META_PATH = "/user/appmeta"
RPC_DIR = "/data/orbisRPC"
MAX_RPC_LEDGER_BYTES = 256 * 1024
MAX_SESSION_SECONDS = 30 * 24 * 3600

TIME_UNIT_CANDIDATES = (
    ("seconds", 1.0),
    ("minutes", 60.0),
    ("milliseconds", 0.001),
)


class CollectError(Exception):
    """A user-facing collection or input error."""


def _now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def parse_stats_ini(name: str, raw_bytes: bytes) -> dict[str, Any] | None:
    """Parse one GoldHEN stats INI strictly. Returns None for an unnamed file.

    Raises ValueError for malformed input so callers can report it.
    """
    if len(raw_bytes) > MAX_INI_BYTES:
        raise ValueError("exceeds the 4 KiB stats-file limit")
    title_id = name[:-4]
    if title_id and not TITLE_ID_RE.fullmatch(title_id):
        raise ValueError("invalid title ID filename")
    parser = configparser.ConfigParser(interpolation=None, strict=True)
    parser.optionxform = str
    try:
        parser.read_string(raw_bytes.decode("utf-8"))
    except (UnicodeError, configparser.Error) as error:
        raise ValueError("invalid GoldHEN INI") from error
    if parser.defaults() or parser.sections() != ["GoldHEN Game Stats"]:
        raise ValueError("must contain exactly [GoldHEN Game Stats]")
    section = parser["GoldHEN Game Stats"]
    if set(section) != {"Time_Played", "Game_Starts"}:
        raise ValueError("must contain Time_Played and Game_Starts only")
    time_text = section["Time_Played"].strip()
    starts_text = section["Game_Starts"].strip()
    if not re.fullmatch(r"[0-9]+", time_text) or not re.fullmatch(r"[0-9]+", starts_text):
        raise ValueError("counters must be non-negative decimal integers")
    if not title_id:
        return None
    return {
        "title_id": title_id,
        "raw": int(time_text, 10),
        "starts": int(starts_text, 10),
    }


def parse_stats_files(files: dict[str, bytes]) -> tuple[list[dict[str, Any]], list[str], int]:
    """Parse a map of basename -> bytes into records plus warnings."""
    records: list[dict[str, Any]] = []
    warnings: list[str] = []
    unattributed = 0
    seen: set[str] = set()
    for name in sorted(files):
        base = name.replace("\\", "/").rsplit("/", 1)[-1]
        if not base.lower().endswith(".ini"):
            continue
        key = base[:-4].casefold()
        if key in seen:
            warnings.append(f"{base}: duplicate title ID skipped")
            continue
        seen.add(key)
        try:
            record = parse_stats_ini(base, files[name])
        except ValueError as error:
            warnings.append(f"{base}: {error}; skipped")
            continue
        if record is None:
            unattributed += 1
            continue
        records.append(record)
    return records, warnings, unattributed


def parse_appdb(raw_bytes: bytes) -> dict[str, dict[str, str]]:
    """Read title names and categories from a copy of the PS4 app.db."""
    tmp_path = None
    try:
        with tempfile.NamedTemporaryFile(suffix=".db", delete=False) as stream:
            tmp_path = stream.name
            stream.write(raw_bytes)
        connection = sqlite3.connect(f"file:{tmp_path}?mode=ro", uri=True)
        try:
            rows = connection.execute(
                "SELECT titleId, key, val FROM tbl_appinfo WHERE key IN ('TITLE', 'CATEGORY')"
            ).fetchall()
        finally:
            connection.close()
    except (OSError, sqlite3.Error) as error:
        raise ValueError("app.db is not a readable PS4 app database") from error
    finally:
        if tmp_path:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass
    result: dict[str, dict[str, str]] = {}
    for title_id, key, value in rows:
        if not isinstance(title_id, str) or not TITLE_ID_RE.fullmatch(title_id):
            continue
        entry = result.setdefault(title_id, {})
        if key == "TITLE" and isinstance(value, str) and value.strip():
            entry["name"] = value.strip()
        elif key == "CATEGORY" and isinstance(value, str):
            entry["category"] = value.strip()
    return result


def parse_rpc_playtime_log(raw_bytes: bytes) -> tuple[list[dict[str, Any]], list[str]]:
    """Parse orbisRPC's playtime.log format: '<title_id> <name> <seconds>' per line.

    The format has no date field, so these sessions are undated. They are used
    only for separate session facts, never to fabricate a yearly recap.
    """
    entries: list[dict[str, Any]] = []
    warnings: list[str] = []
    for line_no, raw_line in enumerate(raw_bytes.decode("utf-8", "replace").splitlines(), 1):
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        parts = line.split()
        if len(parts) < 3:
            warnings.append(f"orbisRPC ledger line {line_no}: malformed; skipped")
            continue
        title_id, seconds_text = parts[0], parts[-1]
        if not TITLE_ID_RE.fullmatch(title_id) or not re.fullmatch(r"[0-9]+", seconds_text):
            warnings.append(f"orbisRPC ledger line {line_no}: malformed; skipped")
            continue
        seconds = int(seconds_text, 10)
        if seconds <= 0 or seconds > MAX_SESSION_SECONDS:
            warnings.append(f"orbisRPC ledger line {line_no}: implausible duration; skipped")
            continue
        name = " ".join(parts[1:-1]).strip()
        if not name or name == "?":
            name = ""
        entries.append({"title_id": title_id, "name": name, "seconds": seconds})
    return entries, warnings


def summarize_rpc_sessions(entries: list[dict[str, Any]]) -> dict[str, Any] | None:
    """Summarize undated orbisRPC session durations. Never merged into totals."""
    if not entries:
        return None
    by_title: dict[str, dict[str, Any]] = {}
    for entry in entries:
        row = by_title.setdefault(entry["title_id"], {
            "title_id": entry["title_id"], "name": entry["name"],
            "seconds": 0, "sessions": 0, "longest": 0,
        })
        if entry.get("name") and (not row["name"] or row["name"] == entry["title_id"]):
            row["name"] = entry["name"]
        row["seconds"] += entry["seconds"]
        row["sessions"] += 1
        row["longest"] = max(row["longest"], entry["seconds"])
    longest = max(entries, key=lambda item: item["seconds"])
    total = sum(entry["seconds"] for entry in entries)
    titles = sorted(by_title.values(), key=lambda row: (-row["seconds"], row["title_id"]))
    return {
        "source": "orbisRPC playtime ledger",
        "dated": False,
        "note": (
            "orbisRPC playtime.log stores only title, name and duration. "
            "It has no dates, so these sessions cannot be placed in a year."
        ),
        "total_seconds": total,
        "sessions": len(entries),
        "average_seconds": round(total / len(entries)),
        "longest": {"title_id": longest["title_id"], "name": longest.get("name", ""), "seconds": longest["seconds"]},
        "titles": titles,
    }


def infer_time_unit(records: list[dict[str, Any]]) -> dict[str, Any]:
    """Validate candidate units for GoldHEN Time_Played against the data.

    A candidate passes only if the implied total playtime and per-launch
    session lengths are plausible. If exactly one candidate passes, it is
    selected as validated. Otherwise no conversion is applied (raw units).
    """
    total_raw = sum(row["raw"] for row in records)
    checks: list[dict[str, Any]] = []
    plausible: list[str] = []
    with_starts = [row for row in records if row["starts"] > 0 and row["raw"] > 0]

    for unit, scale in TIME_UNIT_CANDIDATES:
        total_hours = total_raw * scale / 3600.0
        sessions = [row["raw"] * scale / row["starts"] / 60.0 for row in with_starts]
        median_minutes = statistics.median(sessions) if sessions else None
        max_minutes = max(sessions) if sessions else None
        reasons: list[str] = []
        if total_hours < 1.0:
            reasons.append("total playtime would be under 1 hour")
        if total_hours > 100000.0:
            reasons.append("total playtime would be over 100,000 hours")
        if sessions:
            if median_minutes is not None and median_minutes < 1.0:
                reasons.append("median time per launch would be under 1 minute")
            if median_minutes is not None and median_minutes > 600.0:
                reasons.append("median time per launch would be over 10 hours")
            if max_minutes is not None and max_minutes > 1440.0:
                reasons.append("some game would average over 24 hours per launch")
        ok = not reasons
        if ok:
            plausible.append(unit)
        checks.append({
            "unit": unit,
            "scale_to_seconds": scale,
            "total_hours": round(total_hours, 2),
            "median_session_minutes": round(median_minutes, 2) if median_minutes is not None else None,
            "max_session_minutes": round(max_minutes, 2) if max_minutes is not None else None,
            "plausible": ok,
            "reasons": reasons,
        })

    if len(plausible) == 1:
        unit = plausible[0]
        confidence = "validated"
        summary = (
            f"Time_Played matches {unit}: total playtime and per-launch averages "
            "are plausible for that unit, and the other units are not."
        )
    else:
        unit = "raw"
        confidence = "ambiguous"
        summary = (
            "Time_Played could not be validated to a single unit. Values are kept "
            "raw and not converted. You can still choose a unit manually."
        )
    return {
        "unit": unit,
        "confidence": confidence,
        "summary": summary,
        "source_record_count": len(records),
        "checks": checks,
    }


def build_snapshot(
    records: list[dict[str, Any]],
    appdb: dict[str, dict[str, str]],
    *,
    source: str,
    host: str | None = None,
    unattributed: int = 0,
    warnings: list[str] | None = None,
    unit_override: str | None = None,
    rpc_entries: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Create the normalized, local snapshot consumed by the web app."""
    if not records:
        raise CollectError("No valid GoldHEN stat files were found.")
    inference = infer_time_unit(records)
    if unit_override in ("seconds", "raw"):
        unit = unit_override
        confidence = "manual"
        inference = dict(inference)
        inference["manual_unit"] = unit
        inference["summary"] = (
            f"Time_Played is treated as {unit} because the operator selected it manually."
        )
    else:
        unit = inference["unit"]
        confidence = inference["confidence"]
    all_warnings = list(warnings or [])
    if not appdb:
        all_warnings.append("Game names could not be read from app.db; title IDs are shown instead.")
    rpc_names = {}
    for entry in rpc_entries or []:
        if entry.get("name"):
            rpc_names.setdefault(entry["title_id"], entry["name"])
    missing_names = 0
    stats = []
    for row in records:
        info = appdb.get(row["title_id"], {})
        name = info.get("name") or rpc_names.get(row["title_id"]) or row["title_id"]
        if not info.get("name") and not rpc_names.get(row["title_id"]):
            missing_names += 1
        stats.append({
            "title_id": row["title_id"],
            "name": name,
            "category": info.get("category", ""),
            "raw": row["raw"],
            "starts": row["starts"],
            "seconds": row["raw"] if unit == "seconds" else None,
            "icon": False,
        })
    if missing_names and appdb:
        all_warnings.append(f"{missing_names} title(s) had no name in app.db; their title ID is shown.")
    if unattributed:
        all_warnings.append(f"{unattributed} stat file(s) had no title ID and were skipped.")
    return {
        "version": 1,
        "app_version": VERSION,
        "created_at": _now(),
        "source": source,
        "host": host,
        "unit": unit,
        "confidence": confidence,
        "unit_evidence": inference,
        "scope": {
            "kind": "lifetime",
            "year": None,
            "note": "GoldHEN per-title stats are lifetime counters and store no dates.",
        },
        "stats": stats,
        "rpc": summarize_rpc_sessions(rpc_entries or []),
        "warnings": all_warnings,
    }


def pick_icon_title_ids(records: list[dict[str, Any]], limit: int = 6) -> list[str]:
    """Choose the titles worth fetching cover icons for."""
    ranked = sorted(records, key=lambda row: (-row["raw"], row["title_id"]))
    chosen = [row["title_id"] for row in ranked[: max(1, limit - 1)]]
    launched = max(records, key=lambda row: (row["starts"], row["raw"]), default=None)
    if launched and launched["title_id"] not in chosen:
        chosen.append(launched["title_id"])
    return chosen


def _ftp_read(ftp: ftplib.FTP, path: str, limit: int) -> bytes:
    buffer = io.BytesIO()
    size = 0

    def write(chunk: bytes) -> None:
        nonlocal size
        size += len(chunk)
        if size > limit:
            raise CollectError(f"{path} is larger than the {limit} byte limit")
        buffer.write(chunk)

    try:
        ftp.retrbinary(f"RETR {path}", write)
    except ftplib.all_errors as error:
        raise CollectError(f"could not read {path} over FTP") from error
    return buffer.getvalue()


def _ftp_connect(host: str, port: int, timeout: float) -> ftplib.FTP:
    ftp = ftplib.FTP(timeout=timeout)
    try:
        ftp.connect(host, port, timeout)
    except (OSError, ftplib.all_errors) as error:
        raise CollectError(
            f"Could not reach PS4 FTP at {host}:{port}. Check the console IP, "
            "GoldHEN FTP, and that the PS4 is awake."
        ) from error
    try:
        ftp.login("anonymous", "")
    except ftplib.all_errors as error:
        ftp.close()
        raise CollectError("PS4 FTP refused anonymous login.") from error
    return ftp


def collect_from_ftp(
    host: str,
    port: int = 2121,
    *,
    timeout: float = 12.0,
    progress: Callable[[str], None] | None = None,
) -> tuple[dict[str, Any], dict[str, bytes]]:
    """Read GoldHEN stats and app.db from the PS4 over FTP. Read-only."""
    report = progress or (lambda message: None)
    host = host.strip()
    if not host:
        raise CollectError("Enter the PS4 IP address.")
    if not 1 <= port <= 65535:
        raise CollectError("FTP port must be between 1 and 65535.")
    report("Connecting to PS4 FTP...")
    ftp = _ftp_connect(host, port, timeout)
    warnings: list[str] = []
    files: dict[str, bytes] = {}
    raw_db: bytes | None = None
    try:
        report("Reading GoldHEN stats...")
        try:
            ftp.cwd(STATS_PATH)
            listing = ftp.nlst()
        except ftplib.all_errors as error:
            raise CollectError(
                f"Connected, but {STATS_PATH} was not available. Start GoldHEN, "
                "play a game once, and check that FTP is enabled."
            ) from error
        basenames = []
        for entry in listing:
            base = entry.replace("\\", "/").rsplit("/", 1)[-1]
            if base.lower().endswith(".ini"):
                basenames.append(base)
        if not basenames:
            raise CollectError("No GoldHEN stat files were found in /data/GoldHEN/stats.")
        if len(basenames) > MAX_STATS_FILES:
            raise CollectError(f"Too many stat files ({len(basenames)}; limit {MAX_STATS_FILES}).")
        for base in sorted(set(basenames)):
            if base != ".ini" and not TITLE_ID_RE.fullmatch(base[:-4]):
                warnings.append(f"{base}: invalid filename; skipped")
                continue
            try:
                files[base] = _ftp_read(ftp, f"{STATS_PATH}/{base}", MAX_INI_BYTES + 1)
            except CollectError as error:
                warnings.append(f"{base}: {error}")
        if not files:
            raise CollectError("No readable GoldHEN stat files were found.")

        report("Reading app.db for game names...")
        appdb: dict[str, dict[str, str]] = {}
        try:
            raw_db = _ftp_read(ftp, APPDB_PATH, MAX_APPDB_BYTES)
            try:
                appdb = parse_appdb(raw_db)
            except ValueError as error:
                warnings.append(f"app.db could not be parsed ({error}); title IDs are shown.")
        except CollectError as error:
            warnings.append(f"app.db could not be read ({error}); title IDs are shown.")

        rpc_entries: list[dict[str, Any]] = []
        for ledger_name in ("playtime.log", "playtime.log.1"):
            try:
                raw_ledger = _ftp_read(ftp, f"{RPC_DIR}/{ledger_name}", MAX_RPC_LEDGER_BYTES)
            except CollectError:
                continue
            ledger_entries, ledger_warnings = parse_rpc_playtime_log(raw_ledger)
            rpc_entries.extend(ledger_entries)
            if ledger_name == "playtime.log":
                warnings.extend(ledger_warnings)

        records, parse_warnings, unattributed = parse_stats_files(files)
        warnings.extend(parse_warnings)
        if not records:
            raise CollectError("GoldHEN stat files were found but none were valid.")

        report("Fetching game art...")
        icons: dict[str, bytes] = {}
        for title_id in pick_icon_title_ids(records):
            try:
                icon = _ftp_read(ftp, f"{APP_META_PATH}/{title_id}/icon0.png", MAX_ICON_BYTES)
            except CollectError:
                continue
            if icon.startswith(PNG_MAGIC):
                icons[title_id] = icon
    finally:
        try:
            ftp.quit()
        except (OSError, ftplib.all_errors):
            try:
                ftp.close()
            except OSError:
                pass

    snapshot = build_snapshot(
        records, appdb, source="ftp", host=host,
        unattributed=unattributed, warnings=warnings, rpc_entries=rpc_entries,
    )
    for row in snapshot["stats"]:
        row["icon"] = row["title_id"] in icons
    return snapshot, icons


def save_snapshot(data_dir: os.PathLike[str] | str, snapshot: dict[str, Any], icons: dict[str, bytes] | None = None) -> None:
    """Persist the snapshot and its icons locally, atomically."""
    from pathlib import Path

    root = Path(data_dir)
    root.mkdir(parents=True, exist_ok=True)
    icon_dir = root / "icons"
    icon_dir.mkdir(exist_ok=True)
    for old in icon_dir.glob("*.png"):
        try:
            old.unlink()
        except OSError:
            pass
    saved: list[str] = []
    for title_id, data in (icons or {}).items():
        if not TITLE_ID_RE.fullmatch(title_id) or not data.startswith(PNG_MAGIC):
            continue
        (icon_dir / f"{title_id}.png").write_bytes(data)
        saved.append(title_id)
    for row in snapshot.get("stats", []):
        row["icon"] = row["title_id"] in saved
    pending = root / "snapshot.json.tmp"
    pending.write_text(json_dumps(snapshot), encoding="utf-8")
    os.replace(pending, root / "snapshot.json")


def json_dumps(snapshot: dict[str, Any]) -> str:
    import json

    return json.dumps(snapshot, ensure_ascii=False, indent=2)
