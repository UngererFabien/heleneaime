#!/usr/bin/env python3
"""Turn originals/ into the files the website shows.

originals/echo.*        the ultrasound image
originals/heartbeat.*   the recording (audio, or a video with sound)
originals/secrets.json  the word in the link (#word) and the date (ddmmyy) that unlock the photos
originals/photos/       every photo
originals/centre/       photos to place around the middle of the scan
originals/selection.json  optional: {"start": [names], "skip": [names], "photos": [{"file", "focus": [x, y]}]}
                        start = the one or two photos the reveal opens on, photos = the ones to use

Run: .venv/bin/python tools/build.py          (real files)
     .venv/bin/python tools/build.py --demo   (invented stand-ins)
"""
import argparse, hashlib, json, math, os, random, re, shutil, subprocess, sys, tempfile, time, unicodedata, wave
from multiprocessing import Pool
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageOps
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from pillow_heif import register_heif_opener

register_heif_opener()
ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "docs" / "assets"
TILE, PER_ROW, CELL = 128, 16, 40
ROUNDS = 1_000_000  # makes each guess slow
KINDS = {".jpg", ".jpeg", ".png", ".heic", ".heif", ".webp", ".tif", ".tiff"}


def load(path):
    return ImageOps.exif_transpose(Image.open(path)).convert("RGB")


def taken(path):
    """Year and month only; location and everything else is dropped."""
    exif = Image.open(path).getexif()
    raw = str(exif.get_ifd(0x8769).get(36867) or "")
    return f"{raw[:4]}-{raw[5:7]}" if raw[:4].isdigit() and raw[5:7].isdigit() and raw[:4] > "1900" and "01" <= raw[5:7] <= "12" else None


def plain(word):
    """Same clean-up as app.js: case, accents and punctuation do not matter."""
    return re.sub(r"[^a-z0-9]", "", unicodedata.normalize("NFKD", word).lower())


def lock(made, out):
    """Encrypt everything in `made` into `out`. The recording stays open: it plays before the date."""
    path = ROOT / "originals" / "secrets.json"
    if not path.exists():
        sys.exit(f"Need {path} with word, date (ddmmyy) and salt (32 hex characters)")
    s = json.loads(path.read_text())
    word, date = plain(s["word"]), s["date"]
    if not word or not re.fullmatch(r"\d{6}", date):
        sys.exit("secrets.json needs a word, and a date of six digits")
    key = hashlib.pbkdf2_hmac("sha256", f"{word}:{date}".encode(), bytes.fromhex(s["salt"]), ROUNDS, 32)
    box = AESGCM(key)
    names = []
    for f in sorted(p for p in made.rglob("*") if p.is_file()):
        name = f.relative_to(made)
        (out / name).parent.mkdir(parents=True, exist_ok=True)
        if f.name == "heartbeat.m4a":
            shutil.copyfile(f, out / name)
            continue
        iv = os.urandom(12)
        name = name.with_suffix(".bin").as_posix()
        (out / name).write_bytes(iv + box.encrypt(iv, f.read_bytes(), name.encode()))
        names.append(name)
    (out / "lock.json").write_text(json.dumps({
        "salt": s["salt"], "rounds": ROUNDS, "version": int(time.time()),
        "first": [n for n in names if not n.startswith("p/")]}))


def standardise(a):
    a = a - a.mean(-1, keepdims=True)
    return a / (a.std(-1, keepdims=True) + 0.04)


def shrink(job):
    """One photo: a light copy for the site, and its square tile."""
    path, at, out = job
    try:
        im, date = load(path), taken(path)
        im.thumbnail((1200, 1200), Image.LANCZOS)
        w, h = im.size
        side = min(w, h)
        fx, fy = at or (0.5, (int((h - side) * 0.35) + side / 2) / h)  # faces sit above the middle
        x = int(min(max(fx * w - side / 2, 0), w - side))
        y = int(min(max(fy * h - side / 2, 0), h - side))
        im.save(out, quality=75, method=4)
        tile = im.crop((x, y, x + side, y + side)).resize((TILE, TILE), Image.LANCZOS)
        return tile, {"src": f"p/{out.stem}.bin", "crop": [x, y, side], "date": date}, None
    except Exception as e:
        return None, None, str(e)


def scan_tint(path):
    """Colour of the scan's midtones if it is warm, otherwise the amber of the opening heart."""
    a = np.asarray(load(path).resize((200, 200)), float)
    top = a.max(-1)
    mid = a[(top > 70) & (top < 230)]
    c = np.median(mid, axis=0) if len(mid) else np.ones(3)
    c = c / c.max()
    warm = c[0] >= c[1] * 0.97 and c[2] < c[1] * 0.9
    return np.clip(c, 0.3, 1) if warm else np.array([1.0, 0.77, 0.46])


def build(src, crop, cells):
    echo = next((p for p in sorted(src.glob("echo.*")) if p.suffix.lower() in KINDS), None)
    if not echo and (ROOT / ".demo" / "echo.png").exists():
        echo = ROOT / ".demo" / "echo.png"
        print("  WARNING: no originals/echo.*, using the invented scan")
    centre_files = sorted(p for p in (src / "centre").glob("*") if p.suffix.lower() in KINDS)
    chosen, focus, start = src / "selection.json", {}, []
    if chosen.exists():
        s = json.loads(chosen.read_text())
        start = s.get("start", [])
        centre_files = [p for p in centre_files if p.stem not in s.get("skip", [])]
        focus = {p["file"]: p.get("focus") for p in s["photos"]}
        files = [src / p["file"] for p in s["photos"] if not p["file"].startswith("centre/")]
    else:
        files = sorted(p for p in (src / "photos").rglob("*") if p.suffix.lower() in KINDS)
        start = [p.stem for p in files if p.stem.lower().startswith("hero")][:1]
    # Opening photos first, then the rest of the centre, then everything else
    files = sorted(centre_files + files, key=lambda p: (start.index(p.stem) if p.stem in start else 9, p not in centre_files))
    middle = sum(p.stem in start or p in centre_files for p in files)
    if not echo or not files:
        sys.exit(f"Need {src}/echo.jpg and at least one photo in {src}/photos/")

    # Readable versions only ever exist in a temporary folder outside the site
    holder = tempfile.TemporaryDirectory()
    fresh = Path(holder.name)
    (fresh / "p").mkdir()

    photos, tiles = [], []
    jobs = [(p, focus.get(p.relative_to(src).as_posix()), fresh / "p" / f"{i:04}.webp") for i, p in enumerate(files)]
    with Pool(max(1, (os.cpu_count() or 2) // 2)) as pool:
        for path, (tile, info, error) in zip(files, pool.imap(shrink, jobs, 4)):
            if error:
                sys.exit(f"Could not read {path.name}: {error}. Remove it and run again.")
            tiles.append(tile)
            photos.append(info)
    if not photos:
        sys.exit("None of the photos could be read")

    sheets = []
    for first in range(0, len(tiles), PER_ROW ** 2):
        part = tiles[first:first + PER_ROW ** 2]
        sheet = Image.new("RGB", (PER_ROW * TILE, math.ceil(len(part) / PER_ROW) * TILE))
        for j, t in enumerate(part):
            sheet.paste(t, (j % PER_ROW * TILE, j // PER_ROW * TILE))
        name = f"sheet{len(sheets)}.webp"
        sheet.save(fresh / name, quality=80, method=5)
        sheets.append(f"sheet{len(sheets)}.bin")

    scan = load(echo).convert("L")
    if crop:
        w, h = scan.size
        scan = scan.crop((int(crop[0] * w), int(crop[1] * h), int(crop[2] * w), int(crop[3] * h)))
    scan = ImageOps.autocontrast(scan, cutoff=(1, 0.5))
    cols = max(1, round(math.sqrt(cells * scan.width / scan.height)))
    rows = max(1, round(cells / cols))

    # Choose, for each cell, a photo whose light and shade follow the scan there,
    # while spreading photos evenly and keeping copies of one photo apart.
    n = 4
    want = np.asarray(scan.resize((cols * n, rows * n), Image.LANCZOS), float) / 255
    want = want.reshape(rows, n, cols, n).transpose(0, 2, 1, 3).reshape(rows * cols, -1)
    have = np.stack([np.asarray(t.convert("L").resize((n, n), Image.BOX), float).ravel() / 255 for t in tiles])
    cost = ((standardise(want)[:, None] - standardise(have)[None]) ** 2).mean(-1)
    cost += 1.5 * (want.mean(-1)[:, None] - have.mean(-1)[None]) ** 2
    rng = np.random.default_rng(2)
    cost += rng.random(cost.shape) * 0.25
    grid = np.full((rows, cols), -1)
    used = np.zeros(len(photos))
    # The opening pair sits side by side in the middle, the chosen photos fill rings around it
    r0, c0, pair = rows // 2, cols // 2, min(2, max(1, len(start)))
    mid = c0 + (pair - 1) / 2
    ring = sorted(np.ndindex(rows, cols), key=lambda q: (max(abs(q[0] - r0), abs(q[1] - mid) - (pair - 1) / 2), (q[0] - r0) ** 2 + (q[1] - mid) ** 2, q))
    for i, spot in zip(range(middle), ring):
        grid[spot] = i
        used[i] += 1
    gap = min(6, int(math.sqrt(len(photos)) / 2))
    share = rows * cols / len(photos)
    for k in rng.permutation(rows * cols):
        r, c = divmod(int(k), cols)
        if grid[r, c] >= 0:
            continue
        score = cost[k] + 2.0 * used / share
        near = grid[max(0, r - gap):r + gap + 1, max(0, c - gap):c + gap + 1]
        score[near[near >= 0]] += 5
        grid[r, c] = best = int(score.argmin())
        used[best] += 1

    # Resting picture: photos in the scan's own tones. Black areas are lifted a little
    # so the photos remain faintly visible there.
    size = (cols * CELL, rows * CELL)
    tone = np.asarray(scan.resize(size, Image.LANCZOS), np.float32) / 255
    tone = 0.075 + 0.925 * tone
    small = []
    for t in tiles:
        g = np.asarray(ImageOps.autocontrast(t.convert("L").resize((CELL, CELL), Image.LANCZOS), cutoff=1), np.float32)
        small.append(np.clip(g / max(g.mean(), 20), 0, 2.1))
    texture = np.concatenate([np.concatenate([small[i] for i in row], axis=1) for row in grid], axis=0)
    light = np.clip(tone * (0.64 + 0.36 * texture), 0, 1)
    tint = scan_tint(echo)
    # Shadows and midtones take the colour of the scan, the brightest points stay pale
    rgb = np.clip(light[..., None] ** (1 + 0.5 * (1 - tint)) * (1 - (1 - tint) * 0.95 * (1 - light[..., None] ** 5)), 0, 1)
    Image.fromarray((rgb * 255).astype(np.uint8)).save(fresh / "mosaic.jpg", quality=82, optimize=True, progressive=True)

    (fresh / "index.json").write_text(json.dumps({
        "cols": cols, "rows": rows, "tile": TILE, "perRow": PER_ROW, "sheets": sheets,
        "start": [c0, r0, pair], "cells": grid.ravel().tolist(), "photos": photos,
    }, separators=(",", ":")))

    beat = next(iter(sorted(src.glob("heartbeat.*"))), None)
    if beat:
        try:
            subprocess.run(["afconvert", "-f", "m4af", "-d", "aac", str(beat), str(fresh / "heartbeat.m4a")], check=True)
        except (OSError, subprocess.CalledProcessError):
            sys.exit(f"Could not convert {beat.name}. Export it as .m4a, .mp3 or .wav and run again.")
    else:
        print("  no heartbeat recording found: the site will be silent")

    locked = OUT.with_name("assets.new")
    shutil.rmtree(locked, ignore_errors=True)
    locked.mkdir()
    lock(fresh, locked)
    holder.cleanup()
    shutil.rmtree(OUT, ignore_errors=True)
    locked.rename(OUT)
    mb = sum(f.stat().st_size for f in OUT.rglob("*") if f.is_file()) / 1e6
    print(f"{len(photos)} photos in {cols} x {rows} cells, {mb:.1f} MB in {OUT.relative_to(ROOT)}")


def demo(src):
    """Invented scan, photos and heartbeat, only for trying the site."""
    shutil.rmtree(src, ignore_errors=True)
    (src / "photos").mkdir(parents=True)
    rnd = random.Random(4)
    for i in range(90):
        w, h = rnd.choice([(900, 675), (675, 900)])
        hue = rnd.randrange(255)
        col = lambda dh, s, v: tuple(Image.new("HSV", (1, 1), ((hue + dh) % 255, s, v)).convert("RGB").getpixel((0, 0)))
        im = Image.new("RGB", (w, h), col(0, 90, rnd.randint(110, 235)))
        d = ImageDraw.Draw(im)
        d.rectangle((0, h * rnd.uniform(.5, .8), w, h), fill=col(60, 120, rnd.randint(50, 150)))
        for k in range(rnd.choice([1, 2, 2])):
            x, y, r = w * (.38 + .25 * k), h * .42, h * .1
            d.ellipse((x - r * 1.5, y + r, x + r * 1.5, y + r * 6), fill=col(100 + 70 * k, 150, 190))
            d.ellipse((x - r, y - r, x + r, y + r), fill=(rnd.randint(150, 235), 170, 135))
        im.filter(ImageFilter.GaussianBlur(2)).save(src / "photos" / f"{'hero' if i == 0 else 'demo'}{i:03}.jpg")
    im = Image.new("L", (1200, 900), 0)
    d = ImageDraw.Draw(im)
    d.pieslice((-150, -500, 1350, 880), 35, 145, fill=62)
    d.ellipse((230, 260, 980, 740), fill=12)
    d.ellipse((290, 330, 590, 610), fill=150, outline=240, width=12)   # head
    d.polygon([(300, 440), (268, 478), (305, 492)], fill=190)          # nose
    d.ellipse((520, 450, 900, 710), fill=135, outline=205, width=8)    # body
    d.line((600, 520, 500, 640, 430, 610), fill=205, width=30)         # arm
    d.line((840, 600, 900, 480, 800, 440), fill=190, width=36)         # leg
    a = np.asarray(im.filter(ImageFilter.GaussianBlur(9)), float)
    noise = np.random.default_rng(1).normal(1, .45, (300, 400))
    noise = np.asarray(Image.fromarray((np.clip(noise, 0, 2) * 127).astype(np.uint8)).resize((1200, 900)), float) / 127
    Image.fromarray(np.clip(a * noise, 0, 255).astype(np.uint8)).save(src / "echo.png")
    rate, beat = 22050, 60 / 144
    t = np.arange(int(rate * beat * 24)) / rate
    p = t % beat
    env = np.exp(-((p - .07) / .035) ** 2) + .55 * np.exp(-((p - .23) / .03) ** 2)
    hiss = np.convolve(np.random.default_rng(3).normal(size=t.size), np.hanning(40) / 20, "same")
    s = env * (.6 * hiss + .5 * np.sin(2 * np.pi * 95 * t)) + .02 * hiss
    with wave.open(str(src / "heartbeat.wav"), "wb") as f:
        f.setparams((1, 2, rate, 0, "NONE", ""))
        f.writeframes((s / abs(s).max() * 26000).astype("<i2").tobytes())


if __name__ == "__main__":
    a = argparse.ArgumentParser()
    a.add_argument("--demo", action="store_true", help="use invented files")
    a.add_argument("--crop", type=float, nargs=4, metavar=("L", "T", "R", "B"), help="part of the scan to keep, as fractions, e.g. 0.1 0.1 0.9 0.85")
    a.add_argument("--cells", type=int, default=6500, help="number of cells in the mosaic")
    o = a.parse_args()
    src = ROOT / (".demo" if o.demo else "originals")
    if o.demo:
        demo(src)
    build(src, o.crop, o.cells)
