#!/usr/bin/env python3
"""Orbis Wrapped - local web server.

Serves the Orbis Wrapped experience on 127.0.0.1 and exposes a small local API
for collecting PS4 stats (GoldHEN INI + app.db, optional orbisRPC playtime
ledger), importing files, and saving a local snapshot. Nothing is uploaded.
"""

from __future__ import annotations

import argparse
import base64
import binascii
import json
import os
import stat
import sys
import threading
import time
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import collector
from collector import CollectError, TITLE_ID_RE, VERSION

ROOT = Path(__file__).resolve().parent
RESOURCE_ROOT = Path(getattr(sys, "_MEIPASS", ROOT))
WEB_DIR = RESOURCE_ROOT / "web"
DEFAULT_DATA_DIR = ROOT / "data"
MAX_REQUEST_BYTES = 40 * 1024 * 1024

STATIC_FILES = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/index.html": ("index.html", "text/html; charset=utf-8"),
    "/style.css": ("style.css", "text/css; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
    "/logo.png": ("logo.png", "image/png"),
}


class ApiError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


def _load_snapshot(data_dir: Path) -> dict[str, Any] | None:
    path = data_dir / "snapshot.json"
    if not path.is_file():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError):
        return None
    if not isinstance(data, dict) or not isinstance(data.get("stats"), list):
        return None
    return data


def _summary(snapshot: dict[str, Any]) -> dict[str, Any]:
    stats = snapshot.get("stats", [])
    unit = snapshot.get("unit", "raw")
    key = "seconds" if unit == "seconds" else "raw"
    total = sum(int(row.get(key) or 0) for row in stats)
    ranked = sorted(stats, key=lambda row: -(row.get(key) or 0))
    top = ranked[0] if ranked else None
    rpc = snapshot.get("rpc")
    return {
        "created_at": snapshot.get("created_at"),
        "source": snapshot.get("source"),
        "host": snapshot.get("host"),
        "unit": unit,
        "confidence": snapshot.get("confidence"),
        "stats_count": len(stats),
        "total": total,
        "top_name": top.get("name") if top else None,
        "has_rpc": bool(isinstance(rpc, dict) and rpc.get("sessions")),
    }


def _decode_b64(text: Any, label: str) -> bytes:
    if not isinstance(text, str):
        raise ApiError(400, f"{label} is not valid base64 text.")
    if text.startswith("data:") and "," in text:
        text = text.split(",", 1)[1]
    try:
        return base64.b64decode(text, validate=True)
    except (binascii.Error, ValueError) as error:
        raise ApiError(400, f"{label} is not valid base64 data.") from error


def _clean_rpc_summary(value: Any) -> dict[str, Any] | None:
    if not isinstance(value, dict):
        return None
    titles = []
    for row in value.get("titles") or []:
        if not isinstance(row, dict):
            continue
        tid = row.get("title_id")
        if not isinstance(tid, str) or not TITLE_ID_RE.fullmatch(tid):
            continue
        titles.append({
            "title_id": tid,
            "name": str(row.get("name") or ""),
            "seconds": max(0, int(row.get("seconds") or 0)),
            "sessions": max(0, int(row.get("sessions") or 0)),
            "longest": max(0, int(row.get("longest") or 0)),
        })
    if not titles:
        return None
    longest = value.get("longest") if isinstance(value.get("longest"), dict) else {}
    return {
        "source": "orbisRPC playtime ledger",
        "dated": False,
        "note": str(value.get("note") or "orbisRPC sessions are undated."),
        "total_seconds": max(0, int(value.get("total_seconds") or 0)),
        "sessions": max(0, int(value.get("sessions") or 0)),
        "average_seconds": max(0, int(value.get("average_seconds") or 0)),
        "longest": {
            "title_id": str(longest.get("title_id") or ""),
            "name": str(longest.get("name") or ""),
            "seconds": max(0, int(longest.get("seconds") or 0)),
        },
        "titles": sorted(titles, key=lambda row: -row["seconds"]),
    }


def _clean_imported_snapshot(data: Any) -> dict[str, Any]:
    if not isinstance(data, dict) or not isinstance(data.get("stats"), list) or not data["stats"]:
        raise ApiError(400, "Snapshot JSON has no stats.")
    unit = data.get("unit")
    if unit not in ("seconds", "raw"):
        raise ApiError(400, "Snapshot JSON has an invalid time unit.")
    stats = []
    for row in data["stats"]:
        if not isinstance(row, dict):
            continue
        tid = row.get("title_id")
        if not isinstance(tid, str) or not TITLE_ID_RE.fullmatch(tid):
            continue
        raw = row.get("raw")
        starts = row.get("starts")
        if isinstance(raw, bool) or not isinstance(raw, int) or raw < 0:
            continue
        if isinstance(starts, bool) or not isinstance(starts, int) or starts < 0:
            starts = 0
        name = row.get("name")
        stats.append({
            "title_id": tid,
            "name": name.strip() if isinstance(name, str) and name.strip() else tid,
            "category": str(row.get("category") or ""),
            "raw": raw,
            "starts": starts,
            "seconds": raw if unit == "seconds" else None,
            "icon": False,
        })
    if not stats:
        raise ApiError(400, "Snapshot JSON has no valid stats.")
    created = data.get("created_at")
    snapshot = {
        "version": 1,
        "app_version": VERSION,
        "created_at": created if isinstance(created, str) else collector._now(),
        "source": str(data.get("source") or "import"),
        "host": data.get("host") if isinstance(data.get("host"), str) else None,
        "unit": unit,
        "confidence": str(data.get("confidence") or "manual"),
        "unit_evidence": data.get("unit_evidence") if isinstance(data.get("unit_evidence"), dict) else {
            "unit": unit, "confidence": str(data.get("confidence") or "manual"),
            "summary": "Imported snapshot.",
        },
        "scope": {"kind": "lifetime", "year": None, "note": "GoldHEN per-title stats are lifetime counters and store no dates."},
        "stats": stats,
        "rpc": _clean_rpc_summary(data.get("rpc")),
        "warnings": [str(item) for item in data.get("warnings", []) if isinstance(item, str)][:50],
    }
    return snapshot


def build_import(snapshot_override: dict[str, Any] | None, files_payload: Any) -> tuple[dict[str, Any], dict[str, bytes]]:
    """Handle POST /api/import payloads: saved snapshot JSON or raw source files."""
    if snapshot_override is not None:
        return snapshot_override, {}
    if not isinstance(files_payload, list) or not files_payload:
        raise ApiError(400, "No files were received.")
    total = 0
    stats_files: dict[str, bytes] = {}
    appdb_raw: bytes | None = None
    rpc_entries: list[dict[str, Any]] = []
    warnings: list[str] = []
    snapshot_json: Any = None
    for item in files_payload:
        if not isinstance(item, dict):
            raise ApiError(400, "Invalid file entry.")
        raw_name = item.get("name")
        if not isinstance(raw_name, str) or not raw_name:
            raise ApiError(400, "A file entry has no name.")
        base = raw_name.replace("\\", "/").rsplit("/", 1)[-1]
        data = _decode_b64(item.get("data"), base)
        total += len(data)
        if total > MAX_REQUEST_BYTES:
            raise ApiError(400, "Imported files are too large.")
        lower = base.lower()
        if lower.endswith(".ini"):
            if len(data) > collector.MAX_INI_BYTES:
                warnings.append(f"{base}: exceeds the 4 KiB stats-file limit; skipped")
                continue
            stats_files[base] = data
        elif lower == "app.db" or lower.endswith(".db"):
            if len(data) > collector.MAX_APPDB_BYTES:
                warnings.append(f"{base}: app.db exceeds the size limit; skipped")
                continue
            if appdb_raw is None:
                appdb_raw = data
        elif lower in ("playtime.log", "playtime.log.1") or lower.endswith(".log"):
            if len(data) > collector.MAX_RPC_LEDGER_BYTES:
                warnings.append(f"{base}: ledger exceeds the size limit; skipped")
                continue
            entries, ledger_warnings = collector.parse_rpc_playtime_log(data)
            rpc_entries.extend(entries)
            warnings.extend(ledger_warnings[:20])
        elif lower.endswith(".json"):
            try:
                snapshot_json = json.loads(data.decode("utf-8"))
            except (UnicodeError, json.JSONDecodeError):
                warnings.append(f"{base}: not valid JSON; skipped")
        else:
            warnings.append(f"{base}: unsupported file type; skipped")
    if snapshot_json is not None and not stats_files and appdb_raw is None and not rpc_entries:
        return _clean_imported_snapshot(snapshot_json), {}
    records, parse_warnings, unattributed = collector.parse_stats_files(stats_files)
    warnings.extend(parse_warnings)
    if not records:
        raise ApiError(400, "No valid GoldHEN stat files were found in the import.")
    appdb: dict[str, dict[str, str]] = {}
    if appdb_raw is not None:
        try:
            appdb = collector.parse_appdb(appdb_raw)
        except ValueError as error:
            warnings.append(f"app.db could not be parsed ({error}); title IDs are shown.")
    snapshot = collector.build_snapshot(
        records, appdb, source="import",
        unattributed=unattributed, warnings=warnings, rpc_entries=rpc_entries,
    )
    return snapshot, {}


def make_handler(data_dir: Path):
    class Handler(BaseHTTPRequestHandler):
        server_version = "OrbisWrapped/" + VERSION
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt: str, *args: Any) -> None:  # keep output quiet
            if os.environ.get("ORBISWRAPPED_DEBUG"):
                super().log_message(fmt, *args)

        def _send_json(self, status: int, payload: Any) -> None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _send_error_json(self, status: int, message: str) -> None:
            self._send_json(status, {"ok": False, "error": message})

        def _read_body(self) -> bytes:
            try:
                length = int(self.headers.get("Content-Length", "0"))
            except ValueError as error:
                raise ApiError(400, "Invalid Content-Length.") from error
            if length < 0 or length > MAX_REQUEST_BYTES:
                raise ApiError(413, "Request is too large.")
            data = self.rfile.read(length) if length else b""
            if len(data) != length:
                raise ApiError(400, "Request body was incomplete.")
            return data

        def _read_json(self) -> dict[str, Any]:
            raw = self._read_body()
            if not raw:
                return {}
            try:
                data = json.loads(raw.decode("utf-8"))
            except (UnicodeError, json.JSONDecodeError) as error:
                raise ApiError(400, "Request body must be valid JSON.") from error
            if not isinstance(data, dict):
                raise ApiError(400, "Request body must be a JSON object.")
            return data

        def do_GET(self) -> None:  # noqa: N802
            path = self.path.split("?", 1)[0]
            try:
                if path in STATIC_FILES:
                    self._serve_static(*STATIC_FILES[path])
                    return
                if path.startswith("/fonts/"):
                    self._serve_font(path)
                    return
                if path == "/api/status":
                    snapshot = _load_snapshot(data_dir)
                    self._send_json(200, {
                        "ok": True, "version": VERSION,
                        "has_snapshot": snapshot is not None,
                        "summary": _summary(snapshot) if snapshot else None,
                    })
                    return
                if path == "/api/snapshot":
                    snapshot = _load_snapshot(data_dir)
                    if snapshot is None:
                        raise ApiError(404, "No saved snapshot yet.")
                    self._send_json(200, {"ok": True, "snapshot": snapshot})
                    return
                if path == "/api/export":
                    snapshot = _load_snapshot(data_dir)
                    if snapshot is None:
                        raise ApiError(404, "No saved snapshot to export.")
                    body = json.dumps(snapshot, ensure_ascii=False, indent=2).encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json; charset=utf-8")
                    self.send_header("Content-Disposition", 'attachment; filename="orbis-wrapped-data.json"')
                    self.send_header("Content-Length", str(len(body)))
                    self.send_header("Cache-Control", "no-store")
                    self.end_headers()
                    self.wfile.write(body)
                    return
                if path.startswith("/api/icon/"):
                    self._serve_icon(path)
                    return
                if path.startswith("/api/"):
                    raise ApiError(404, "Unknown API endpoint.")
                raise ApiError(404, "Not found.")
            except ApiError as error:
                self._send_error_json(error.status, error.message)
            except (BrokenPipeError, ConnectionResetError):
                return

        def do_POST(self) -> None:  # noqa: N802
            path = self.path.split("?", 1)[0]
            try:
                if path == "/api/collect":
                    body = self._read_json()
                    host = body.get("host")
                    if not isinstance(host, str) or not host.strip():
                        raise ApiError(400, "Enter the PS4 IP address.")
                    port_raw = body.get("port", 2121)
                    try:
                        port = int(port_raw)
                    except (TypeError, ValueError) as error:
                        raise ApiError(400, "FTP port must be a number.") from error
                    try:
                        snapshot, icons = collector.collect_from_ftp(host.strip(), port)
                    except CollectError as error:
                        raise ApiError(502, str(error)) from error
                    collector.save_snapshot(data_dir, snapshot, icons)
                    self._send_json(200, {"ok": True, "snapshot": snapshot})
                    return
                if path == "/api/import":
                    body = self._read_json()
                    snapshot, icons = build_import(body.get("snapshot"), body.get("files"))
                    collector.save_snapshot(data_dir, snapshot, icons)
                    self._send_json(200, {"ok": True, "snapshot": snapshot})
                    return
                if path == "/api/unit":
                    body = self._read_json()
                    unit = body.get("unit")
                    if unit not in ("seconds", "raw"):
                        raise ApiError(400, "Unit must be seconds or raw.")
                    snapshot = _load_snapshot(data_dir)
                    if snapshot is None:
                        raise ApiError(404, "No saved snapshot yet.")
                    snapshot["unit"] = unit
                    snapshot["confidence"] = "manual"
                    evidence = snapshot.get("unit_evidence") if isinstance(snapshot.get("unit_evidence"), dict) else {}
                    evidence = dict(evidence)
                    evidence["manual_unit"] = unit
                    evidence["summary"] = f"Time_Played is treated as {unit} because you selected it manually."
                    snapshot["unit_evidence"] = evidence
                    for row in snapshot["stats"]:
                        row["seconds"] = row.get("raw", 0) if unit == "seconds" else None
                    collector.save_snapshot(data_dir, snapshot, _existing_icons(data_dir))
                    self._send_json(200, {"ok": True, "snapshot": snapshot})
                    return
                if path.startswith("/api/"):
                    raise ApiError(404, "Unknown API endpoint.")
                raise ApiError(404, "Not found.")
            except ApiError as error:
                self._send_error_json(error.status, error.message)
            except CollectError as error:
                self._send_error_json(400, str(error))
            except (BrokenPipeError, ConnectionResetError):
                return

        def _serve_static(self, filename: str, content_type: str) -> None:
            path = WEB_DIR / filename
            if not path.is_file():
                self._send_error_json(404, "Application files are missing.")
                return
            body = path.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            self.wfile.write(body)

        def _serve_font(self, request_path: str) -> None:
            name = request_path[len("/fonts/"):]
            if not name or "/" in name or "\\" in name or not name.lower().endswith((".woff2", ".ttf")):
                raise ApiError(404, "Not found.")
            path = WEB_DIR / "fonts" / name
            if not path.is_file():
                raise ApiError(404, "Not found.")
            body = path.read_bytes()
            content_type = "font/woff2" if name.lower().endswith(".woff2") else "font/ttf"
            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "public, max-age=3600")
            self.end_headers()
            self.wfile.write(body)

        def _serve_icon(self, request_path: str) -> None:
            name = request_path[len("/api/icon/"):]
            if not name.endswith(".png"):
                raise ApiError(404, "Not found.")
            title_id = name[:-4]
            if not TITLE_ID_RE.fullmatch(title_id):
                raise ApiError(404, "Not found.")
            path = data_dir / "icons" / f"{title_id}.png"
            if not path.is_file():
                raise ApiError(404, "No icon.")
            body = path.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            self.wfile.write(body)

    return Handler


def _existing_icons(data_dir: Path) -> dict[str, bytes]:
    icons: dict[str, bytes] = {}
    icon_dir = data_dir / "icons"
    if icon_dir.is_dir():
        for path in icon_dir.glob("*.png"):
            try:
                icons[path.stem] = path.read_bytes()
            except OSError:
                pass
    return icons


def create_server(host: str, port: int, data_dir: Path) -> ThreadingHTTPServer:
    handler = make_handler(data_dir)
    return ThreadingHTTPServer((host, port), handler)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run Orbis Wrapped locally.")
    parser.add_argument("--port", type=int, default=8765, help="local port (default 8765)")
    parser.add_argument("--host", default="127.0.0.1", help="bind address (default 127.0.0.1)")
    parser.add_argument("--data-dir", type=Path, default=DEFAULT_DATA_DIR, help="local data folder")
    parser.add_argument("--no-browser", action="store_true", help="do not open the browser")
    parser.add_argument("--parent-pid", type=int, default=0, help=argparse.SUPPRESS)
    args = parser.parse_args(argv)

    args.data_dir.mkdir(parents=True, exist_ok=True)
    server = None
    chosen_port = args.port
    for offset in range(0, 25):
        try:
            server = create_server(args.host, args.port + offset, args.data_dir)
            chosen_port = args.port + offset
            break
        except OSError:
            continue
    if server is None:
        print("Could not find a free local port.", file=sys.stderr)
        return 1
    url = f"http://{args.host}:{chosen_port}/"
    print(f"Orbis Wrapped {VERSION} is running at {url}")
    print(f"Data folder: {args.data_dir}")
    print("Press Ctrl+C to stop.")
    if args.parent_pid:
        def _watch_parent() -> None:
            parent_pid = args.parent_pid
            while True:
                time.sleep(1.0)
                alive = True
                if os.name == "nt":
                    import ctypes
                    handle = ctypes.windll.kernel32.OpenProcess(0x1000, False, parent_pid)
                    alive = bool(handle)
                    if handle:
                        ctypes.windll.kernel32.CloseHandle(handle)
                else:
                    try:
                        os.kill(parent_pid, 0)
                    except OSError:
                        alive = False
                if not alive:
                    os._exit(0)
        threading.Thread(target=_watch_parent, daemon=True).start()
    if not args.no_browser:
        threading.Timer(0.4, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping Orbis Wrapped.")
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
