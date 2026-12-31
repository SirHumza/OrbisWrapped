# Orbis Wrapped

A browser-based, local-first PlayStation 4 retrospective by [SirHumza](https://github.com/SirHumza).

## Run it

Open the GitHub Pages site, or serve this directory with any static HTTP server:

```sh
python3 -m http.server 4173
```

Then visit http://localhost:4173. No backend, account, npm install, or build step is required. The application is mobile-friendly and works as a static site. To publish it on GitHub Pages, open **Settings → Pages** and set the build source to **GitHub Actions**; the deployment workflow runs on pushes to `main`.

## Import your data

- **orbisRPC:** select `playtime.log` and rotated `.log` files from `/data/orbisRPC/`. Each valid row is `<title_id> <name> <seconds>`.
- **GoldHEN:** select INI or JSON title statistics. INI sections are matched by title ID; `Time_Played` accepts seconds or `HH:MM:SS`; `Game_Starts` is the recorded launch count.
- **PS4 app database:** optionally select `app.db` to resolve title IDs to names. SQLite runs in browser memory. The SQL.js runtime is downloaded from cdnjs only when you choose a database file.
- **Backup:** restore an `orbis-wrapped-data.json` export.

When both orbisRPC and GoldHEN cover a title, orbisRPC time and session counts are authoritative; GoldHEN supplies fallback totals for titles absent from the ledger. Counts are never added together for the same title.

## Privacy and accuracy

Files are parsed locally in your browser and are never uploaded. The app does not require an account or send analytics. The optional SQLite runtime is fetched from cdnjs when app.db is selected; otherwise the app's functionality is offline-capable after the page assets load.

The available source formats do not provide reliable session timestamps. The retrospective is therefore explicitly all-time: it does not invent annual totals, dates, session streaks, or playtime trends. app.db is used only for title-name lookup. JSON backup and a 1080 × 1350 PNG poster can be exported locally.

## Development

Requires Node.js 18+.

```sh
npm test
```

The parser and aggregation tests use Node's built-in test runner.

## Desktop and Python app

A Tauri desktop app and local Python server version (with FTP support) lives in this repo too. See [DESKTOP.md](DESKTOP.md).
