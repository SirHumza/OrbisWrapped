# Orbis Wrapped

**Your PlayStation year. Unwrapped.**

Orbis Wrapped is a local PS4 gaming recap for GoldHEN users. It reads your GoldHEN playtime stats, game names from `app.db`, and optional orbisRPC sessions, then turns them into a swipeable story and a 1080×1350 poster you can post. Nothing leaves your computer.

Made by [SirHumza](https://github.com/SirHumza).

## Download the desktop app

Builds are made for:

- **macOS** `.dmg` (Intel `x86_64` and Apple Silicon `arm64`)
- **Windows 10/11** `.msi` / `.exe`
- **Linux** `.deb` and `.AppImage`

You can build them locally or let GitHub Actions build all targets. Download the artifact for your system from the workflow run, open it, and launch **Orbis Wrapped**. No account, no cloud, no internet needed.

The desktop app starts a small local server in the background and shows the interface in its own window. Data stays in your user application folder:

- macOS: `~/Library/Application Support/com.sirhumza.orbiswrapped`
- Windows: `%APPDATA%\com.sirhumza.orbiswrapped`
- Linux: `~/.local/share/com.sirhumza.orbiswrapped`

## Run from source

You need Python 3.10 or newer. No Python packages are required.

```bash
python3 server.py
```

The app opens at `http://127.0.0.1:8765/`. Options:

```bash
python3 server.py --port 8765 --data-dir ./data --no-browser
```

## Connect to your PS4

1. Turn on GoldHEN FTP on your PS4. Default port is `2121`, user anonymous.
2. Enter your PS4's IP address in the app and press **Connect to PS4**.
3. Or import files directly: GoldHEN `stats/*.ini`, `app.db`, orbisRPC `playtime.log`, or a saved Orbis Wrapped snapshot `.json`.

The app only reads from the console:

- `/data/GoldHEN/stats/*.ini`
- `/system_data/priv/mms/app.db`
- `/user/appmeta/<TITLE_ID>/icon0.png`
- `/data/orbisRPC/playtime.log` and `playtime.log.1` (optional)

## What the numbers mean

- **GoldHEN stats:** each `CUSA….ini` file has `Time_Played` and `Game_Starts` in `[GoldHEN Game Stats]`. Orbis Wrapped checks whether `Time_Played` behaves like seconds, minutes, or milliseconds and keeps the raw values. You can switch the unit manually.
- **All-time, not yearly:** GoldHEN stats are lifetime totals. Orbis Wrapped does not invent dates or yearly numbers. It labels the recap as GoldHEN lifetime playtime.
- **orbisRPC ledger:** lines in `playtime.log` are `<title_id> <name> <seconds>` for finished sessions. The ledger has no dates, and it rotates to `playtime.log.1`. Orbis Wrapped shows those sessions as undated facts and does not add them to your GoldHEN totals, so nothing is counted twice.
- **app.db:** used for game names. Icons come from `appmeta` when available.

## Saved snapshots and export

A snapshot is saved locally after each collection or import. Reopen it from the landing page, export it as JSON, or import it on another computer. The final slide lets you download the poster PNG and copy a caption.

## Build the desktop app

Prerequisites: Node 22, Python 3.11, Rust stable, and the Tauri CLI dependencies for your OS.

```bash
# 1. Build the local server sidecar
python -m pip install pyinstaller
pyinstaller --noconfirm --onedir --name orbis-server --add-data "$PWD/web:web" --distpath build/sidecar --workpath build/pyinstaller --specpath build/pyinstaller server.py
mkdir -p desktop/src-tauri/resources
rm -rf desktop/src-tauri/resources/orbis-server
cp -R build/sidecar/orbis-server desktop/src-tauri/resources/orbis-server

# macOS: avoid Gatekeeper slowing the first launch
codesign --force --deep --sign - desktop/src-tauri/resources/orbis-server/orbis-server

# 2. Build the app
cd desktop
npm install
npx tauri build
```

Output bundles are in `desktop/src-tauri/target/release/bundle/`.

To build all three release targets (`.dmg`, `.msi`/`.exe`, `.deb`/`.AppImage`), push a tag or run the **Desktop builds** workflow in GitHub Actions. It builds on native macOS, Windows, and Linux runners and uploads one artifact per target.

## Tests

```bash
python3 -m unittest discover -s tests -v
```

## Notes

- The browser version (`python3 server.py`) does not connect to PS4 over FTP; the local Python server does. The Tauri window loads that local server, so FTP works in the desktop app.
- Orbis Wrapped is a community project. It is not affiliated with Sony or PlayStation.
- Orbis Wrapped does not touch orbisStats or change anything on your console.
