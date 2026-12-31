#!/usr/bin/env python3
"""Generate Orbis Wrapped desktop icons from web/logo.png."""
from pathlib import Path
import subprocess
import sys

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "web" / "logo.png"
OUT = ROOT / "desktop" / "src-tauri" / "icons"
OUT.mkdir(parents=True, exist_ok=True)


def make_icon(size=1024):
    img = Image.open(SRC).convert("RGBA")
    side = min(img.size)
    img = img.crop(((img.width - side) // 2, (img.height - side) // 2, (img.width + side) // 2, (img.height + side) // 2))
    return img.resize((size, size), Image.LANCZOS)


def main():
    base = make_icon(1024)
    base.save(OUT / "icon.png")
    base.resize((32, 32), Image.LANCZOS).save(OUT / "32x32.png")
    base.resize((128, 128), Image.LANCZOS).save(OUT / "128x128.png")
    base.resize((256, 256), Image.LANCZOS).save(OUT / "128x128@2x.png")
    base.save(OUT / "icon.ico", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    iconset = OUT / "icon.iconset"
    iconset.mkdir(exist_ok=True)
    specs = [(16, "icon_16x16.png"), (32, "icon_16x16@2x.png"), (32, "icon_32x32.png"), (64, "icon_32x32@2x.png"),
             (128, "icon_128x128.png"), (256, "icon_128x128@2x.png"), (256, "icon_256x256.png"), (512, "icon_256x256@2x.png"),
             (512, "icon_512x512.png"), (1024, "icon_512x512@2x.png")]
    for px, name in specs:
        base.resize((px, px), Image.LANCZOS).save(iconset / name)
    subprocess.run(["iconutil", "-c", "icns", str(iconset), "-o", str(OUT / "icon.icns")], check=True)
    for item in iconset.iterdir():
        item.unlink()
    iconset.rmdir()
    print("icons written to", OUT)


if __name__ == "__main__":
    sys.exit(main())
