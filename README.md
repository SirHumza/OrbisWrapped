<p align="center">
  <img src="web/logo.png" alt="Orbis Wrapped" width="120">
</p>

<h1 align="center">ORBIS WRAPPED</h1>

<p align="center"><strong>Your PS4 story. Unwrapped.</strong><br>
Real games. Real hours. No guesswork.</p>

<p align="center">
  <a href="https://github.com/SirHumza/OrbisWrapped/actions/workflows/desktop.yml"><img alt="Desktop builds" src="https://github.com/SirHumza/OrbisWrapped/actions/workflows/desktop.yml/badge.svg"></a>
  <a href="https://discord.gg/BWEyfcT7ZQ"><img alt="Join the Discord" src="https://img.shields.io/badge/Discord-Join%20the%20community-5865F2?logo=discord&logoColor=white"></a>
</p>

---

Every year, Spotify users get their Wrapped. PlayStation players get a stats screen with numbers and no soul.

**Orbis Wrapped fixes that.** It turns the playtime your PS4 already keeps into a story you actually want to swipe through: your main game, your top five, the weird habits, the late-night marathons, and the poster you'll want to post.

Not a dashboard. A story.

## What you get

- **Your #1 game** — the one that owned your console, with real cover art and the hours to prove it.
- **Your top five** — ranked, with real icons from your PS4.
- **Your gaming personality** — a title that fits how you actually play.
- **Your habits and deep cuts** — launches, library depth, marathons, rare finds, and the titles you forgot you owned.
- **orbisRPC sessions** — your longest recorded sits, kept separate from lifetime totals.
- **A 1080×1350 poster** — built to be shared, ready to download at the end.
- **A saved recap** — come back later, reopen it, export it, or import it on another computer.

No account. No cloud. No analytics. Nothing leaves your machine.

Questions, feedback, or just want to show off your poster? [Jump into the Discord](https://discord.gg/BWEyfcT7ZQ).

## Download

Grab the build for your computer from the [Desktop builds workflow](https://github.com/SirHumza/OrbisWrapped/actions/workflows/desktop.yml):

| Platform | Build |
| --- | --- |
| macOS (Intel) | `.dmg` |
| macOS (Apple Silicon) | `.dmg` |
| Windows 10 / 11 | `.msi` / `.exe` |
| Linux | `.deb` / `.AppImage` |

Open the app, hit **Connect PS4**, and let it read your GoldHEN stats over local FTP. Or drop in your files yourself. It takes about ten seconds.

## Connect your PS4

1. Turn on GoldHEN FTP on your PS4 (port `2121`, anonymous login).
2. Enter your PS4's IP address in the app.
3. Hit **Connect PS4**.

Or bring the files yourself:

- GoldHEN `stats/*.ini`
- `app.db` for game names
- orbisRPC `playtime.log` (optional)
- A saved Orbis Wrapped `.json` snapshot

Everything is read-only on the console. The app never writes to your PS4.

## Run it without the installer

You only need Python 3.10 or newer. No Python packages, no npm, no build step.

```bash
git clone https://github.com/SirHumza/OrbisWrapped.git
cd OrbisWrapped
python3 server.py
```

It opens at `http://127.0.0.1:8765/`.

## What it reads

- **GoldHEN stats** — `/data/GoldHEN/stats/*.ini`
- **Game names** — `/system_data/priv/mms/app.db`
- **Game icons** — `/user/appmeta/<TITLE_ID>/icon0.png`
- **orbisRPC sessions** — `/data/orbisRPC/playtime.log` and `playtime.log.1`

## Real numbers, no made-up ones

Most "year in review" apps would happily invent a date to make a nicer chart. Orbis Wrapped doesn't.

- GoldHEN stats are **lifetime totals**. The recap says all-time, because that's what the data is.
- `Time_Played` has no official unit. Orbis Wrapped checks whether seconds, minutes, or milliseconds make sense for your data, keeps the raw values, and lets you switch the unit yourself.
- orbisRPC's `playtime.log` is `<title_id> <name> <seconds>` for finished sessions. It rotates and **has no dates**, so those sessions are shown as undated facts and never added to your GoldHEN totals. Nothing gets counted twice.
- Missing names and icons use clean fallbacks. Bad files get skipped with a warning instead of breaking the recap.

## Private by default

No accounts. No servers. No tracking. The desktop app runs a small local server on `127.0.0.1` and keeps your saved recap in your own app data folder.

## Build the desktop app yourself

You need Node 22, Python 3.11, Rust, and the Tauri dependencies for your OS.

```bash
python -m pip install pyinstaller

pyinstaller --noconfirm --onedir --name orbis-server \
  --add-data "$PWD/web:web" \
  --distpath build/sidecar --workpath build/pyinstaller --specpath build/pyinstaller server.py

mkdir -p desktop/src-tauri/resources
rm -rf desktop/src-tauri/resources/orbis-server
cp -R build/sidecar/orbis-server desktop/src-tauri/resources/orbis-server

# macOS only: sign the sidecar so Gatekeeper doesn't slow it down
codesign --force --deep --sign - desktop/src-tauri/resources/orbis-server/orbis-server

cd desktop
npm install
npx tauri build
```

Bundles land in `desktop/src-tauri/target/release/bundle/`.

Push to `main` or run **Desktop builds** in GitHub Actions to build macOS, Windows, and Linux installers on real runners. The workflow uploads one artifact per platform.

## Tests

```bash
python3 -m unittest discover -s tests -v
```

---

<p align="center">
  Built for the PS4 community by <a href="https://github.com/SirHumza">SirHumza</a>.<br>
  <a href="https://discord.gg/BWEyfcT7ZQ">Join the Discord</a> · Not affiliated with Sony or PlayStation.
</p>
