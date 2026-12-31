# Orbis Wrapped

A browser-based, local-first PlayStation 4 retrospective. Made by [SirHumza](https://github.com/SirHumza).

## Launch

Open the GitHub Pages deployment or serve this repository with any static HTTP server:

```sh
python3 -m http.server 4173
```

Open `http://localhost:4173`. No backend, account, build process or npm install is required. The application decompresses its bundled JavaScript and CSS in the browser.

## Import sources

- **orbisRPC** — select `playtime.log` and `playtime.log.1` from `/data/orbisRPC/`. The parser follows the daemon's append-only `<title_id> <name> <seconds>` format.
- **GoldHEN** — import INI or JSON title statistics. INI sections are matched by title ID; `Time_Played` is interpreted as seconds (also accepts `HH:MM:SS`) and `Game_Starts` as launch/session count.
- **PS4 app database** — import `app.db` to resolve title IDs to names. It is opened read-only in browser memory. The SQLite WebAssembly runtime is fetched from cdnjs only when a database is imported.
- **Backup** — re-import `orbis-wrapped-data.json` exported by the app.

When both sources cover a title, orbisRPC ledger time and session counts are authoritative; GoldHEN supplies fallback totals. GoldHEN launch counts are not added to orbisRPC session counts for the same title. This prevents double-counting.

## Privacy and accuracy

Imported data is processed locally and never uploaded. Optional cover art is fetched from pkg-zone by title ID; disable artwork to keep network requests local. Export a JSON data backup or a 1080 × 1350 PNG poster.

The source formats do not contain reliable session timestamps, so the experience is explicitly all-time. It does not invent annual totals, session dates, or playtime trends. app.db is a title-name lookup only.

## Implementation

The runtime bundles are stored as gzip-compressed assets under `src/` and decompressed by the page. The source project was tested with Node's built-in test runner against ledger parsing, GoldHEN INI/JSON parsing, title mapping, source precedence, and Wrapped calculations.
