#!/usr/bin/env python3
"""Apply the v4.16 serpentine rules in image space to the current v4.15 map-only crops.

Strand center-to-center spacing is increased 8% (bars keep their width).
The coil then ends with a real right margin (40 px). Writes *-geofence-v4.16.png
and updates geofences/data/map_view.json. Does not overwrite v4.15 files.

This is the image-space counterpart of COIL_PITCH_PX * 1.08 and
COIL_RIGHT_PAD_PX in render_city_v412.py, applied to the already-tight
v4.15 crops (including the Tampa/Miami recrop) so a full contextily
re-pack is not required.

Usage: python3 geofences/scripts/uncoil_serpentine_v416.py
   or: python3 geofences/scripts/render_city_v412.py --uncoil-v416
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter
from scipy import ndimage

ROOT = Path(__file__).resolve().parents[2]
GEOF = ROOT / "geofences"
VIEW_PATH = GEOF / "data" / "map_view.json"

PITCH_SCALE = 1.08
RIGHT_MARGIN_PX = 40
CAP_BAND = 150

# Explorer card stems (Austin uses the 9 Nov 2026 live crop).
STEMS = [
    "austin-2026-11-09",
    "dallas",
    "tampa",
    "orlando",
    "houston",
    "fort-worth",
    "san-antonio",
    "miami",
    "bay-area",
]


def gold_mask(arr: np.ndarray) -> np.ndarray:
    r, g, b = arr[:, :, 0].astype(int), arr[:, :, 1].astype(int), arr[:, :, 2].astype(int)
    return (r > 120) & (g > 80) & (b < 80) & (r > b + 40) & (g > b + 20)


def caption_band_top(arr: np.ndarray) -> int:
    """First row of the bottom caption/car band, or a conservative fallback."""
    h, w = arr.shape[:2]
    y0 = max(0, h - CAP_BAND)
    band = arr[y0:]
    lum = band.mean(axis=2)
    dark = (lum < 16) & (np.abs(band[:, :, 0].astype(int) - band[:, :, 2].astype(int)) < 12)
    # Plate lives on the right half.
    dark[:, : w // 2] = False
    if dark.any():
        ys, _ = np.where(dark)
        return y0 + int(ys.min())
    return h - 90

def coil_mask(arr: np.ndarray, cap_y: int | None = None) -> np.ndarray:
    """Gold serpentine. cap_y, if given, excludes the caption/car band."""
    mask = gold_mask(arr)
    if cap_y is not None:
        mask[max(0, cap_y) :, :] = False
    return ndimage.binary_closing(mask, iterations=4)


def leg_centers(mask: np.ndarray) -> list[float]:
    ys, xs = np.where(mask)
    if len(xs) == 0:
        return []
    y0, y1 = int(ys.min()), int(ys.max())
    mid0 = y0 + int((y1 - y0) * 0.35)
    mid1 = y0 + int((y1 - y0) * 0.65)
    band = mask[mid0:mid1].mean(axis=0)
    on = band > 0.15
    centers = []
    i = 0
    w = mask.shape[1]
    while i < w:
        if on[i]:
            j = i
            while j < w and on[j]:
                j += 1
            sl = band[i:j]
            xx = np.arange(i, j)
            cx = float((xx * sl).sum() / sl.sum()) if sl.sum() else (i + j - 1) / 2
            centers.append(cx)
            i = j
        else:
            i += 1
    # Merge any residual split-bar pairs (center gap < 14 px).
    merged: list[float] = []
    for c in centers:
        if merged and c - merged[-1] < 14:
            merged[-1] = (merged[-1] + c) / 2
        else:
            merged.append(c)
    return merged


def basemap_fill(arr: np.ndarray, x_cut: int) -> np.ndarray:
    h, w = arr.shape[:2]
    x_cut = max(8, min(w - 8, x_cut))
    # Sample a vertical strip of basemap just left of the coils.
    x0 = max(0, x_cut - 48)
    x1 = max(x0 + 8, x_cut - 4)
    strip = arr[:, x0:x1].astype(np.int16)
    col = np.median(strip, axis=1).astype(np.int16)
    fill = np.repeat(col[:, None, :], w, axis=1)
    rng = np.random.default_rng(1)
    noise = rng.integers(-2, 3, size=fill.shape, dtype=np.int16)
    return np.clip(fill + noise, 0, 255).astype(np.uint8)


def extract_coil_rgba(im, mask):
    m = Image.fromarray((mask.astype(np.uint8) * 255), "L")
    m = m.filter(ImageFilter.MaxFilter(5))
    m = m.filter(ImageFilter.GaussianBlur(0.7))
    rgba = im.convert("RGBA")
    rgba.putalpha(m)
    a = np.array(m)
    ys, xs = np.where(a > 8)
    pad_x, pad_y = 8, 10
    box = (
        max(0, int(xs.min()) - pad_x),
        max(0, int(ys.min()) - pad_y),
        min(im.size[0], int(xs.max()) + pad_x + 1),
        min(im.size[1], int(ys.max()) + pad_y + 1),
    )
    return rgba.crop(box), box


def find_caption_strip(arr, coil_x0):
    """Return (cut_x, cap_y) for a solid rectangular caption move.

    Everything in the bottom band from cut_x to the right edge (car +
    plate) is copied as an opaque strip so the car cannot ghost and the
    scale bar left of cut_x is left untouched.
    """
    h, w = arr.shape[:2]
    y0 = h - CAP_BAND
    band = arr[y0:]
    lum = band.mean(axis=2)
    dark = (lum < 20) & (np.abs(band[:, :, 0].astype(int) - band[:, :, 2].astype(int)) < 16)
    # Plate is a wide dark rounded rect in the lowest ~110 px. Do not
    # clip by coil_x — that can sit to the right of the real plate.
    dark[:, : w // 5] = False
    dark[: max(0, CAP_BAND - 110), :] = False
    if not dark.any():
        dark[-80:, w // 3 :] = lum[-80:, w // 3 :] < 20
    if not dark.any():
        return None
    lab, n = ndimage.label(dark)
    best = None
    best_score = -1
    for i in range(1, n + 1):
        ys, xs = np.where(lab == i)
        width = int(xs.max()) - int(xs.min()) + 1
        height = int(ys.max()) - int(ys.min()) + 1
        if width < 140 or height < 24:
            continue
        bottom = int(ys.max())
        score = width * height + bottom * 4
        if score > best_score:
            best_score = score
            best = (int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1)
    if best is None:
        ys, xs = np.where(dark)
        best = (int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1)
    plate = best
    y_hi = min(CAP_BAND, plate[3] + 8)
    r, g, bch = band[:, :, 0].astype(int), band[:, :, 1].astype(int), band[:, :, 2].astype(int)
    loose = (r > 90) & (g > 55) & (bch < 100) & (r > bch + 25) & (g > bch + 8)
    gold = ndimage.binary_dilation(gold_mask(band) | loose, iterations=4)
    left_lim = max(0, plate[0] - 280)
    gold[:, :left_lim] = False
    gold[:, plate[2] + 8 :] = False
    # The car is the gold blob that overlaps the plate's rows (coils sit above).
    lab, nlab = ndimage.label(gold)
    car = None
    best = -1
    for i in range(1, nlab + 1):
        ys, xs = np.where(lab == i)
        if int(ys.max()) < plate[1] - 4:
            continue  # coil bottoms above the plate
        if int(xs.max()) < plate[0] - 30:
            continue
        score = int(ys.max())  # prefer the lowest blob
        if score > best:
            best = score
            car = (int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1)
    if car is not None:
        cut_x = max(0, min(plate[0], car[0]) - 8)
        cap_y_in = min(plate[1], car[1])
    else:
        cut_x = max(0, plate[0] - 8)
        cap_y_in = plate[1]
    probe_y0 = max(0, cap_y_in)
    probe_y1 = min(CAP_BAND, plate[3] + 8)
    # Leftmost car-like column near the plate, including a ghost/rear
    # separated by a short basemap gap (Miami v4.15 has a double car).
    walk_lim = max(0, plate[0] - 340)
    if probe_y1 > probe_y0 and plate[0] > walk_lim:
        ref = band[probe_y0:probe_y1, max(0, walk_lim): max(walk_lim + 1, plate[0] - 200)]
        if ref.size:
            ref_col = np.median(ref.reshape(-1, 3), axis=0)
        else:
            ref_col = np.array([32, 32, 32], dtype=float)
        is_car = []
        for x in range(walk_lim, plate[0]):
            col = band[probe_y0:probe_y1, x].astype(float)
            lumc = col.mean(axis=1) if col.size else np.array([0])
            if lumc.max() > 180:
                is_car.append(False)
                continue
            chroma = col.max(axis=1) - col.min(axis=1)
            dist = np.sqrt(((col - ref_col) ** 2).sum(axis=1))
            is_car.append(bool(col.size) and (dist.max() >= 22 or chroma.max() >= 22))
        # Runs of car columns; take the rightmost run (touches the plate)
        # plus any run within 50 px (ghost car).
        runs = []
        i = 0
        while i < len(is_car):
            if is_car[i]:
                j = i
                while j < len(is_car) and is_car[j]:
                    j += 1
                runs.append((walk_lim + i, walk_lim + j))
                i = j
            else:
                i += 1
        if runs:
            main = runs[-1]
            left = main[0]
            for a, b in runs:
                if main[0] - b <= 50:
                    left = min(left, a)
            cut_x = max(0, min(cut_x, left) - 8)
    if cut_x > 8:
        sl = lum[probe_y0:probe_y1, max(0, cut_x - 120):cut_x]
        if sl.size:
            col_max = sl.max(axis=0)
            bright = np.where(col_max > 180)[0]
            if len(bright):
                cut_x = max(0, cut_x - 120) + int(bright.max()) + 4
    cap_y = y0 + max(0, cap_y_in - 3)
    return (cut_x, cap_y)



def extract_caption_sprite(arr, coil_x0, coil_y1):
    """Kept for older call sites; uncoil_one uses find_caption_strip."""
    rec = find_caption_strip(arr, coil_x0)
    if rec is None:
        return None, None
    cut_x, cap_y = rec
    return None, (cut_x, cap_y, arr.shape[1] - cut_x, arr.shape[0] - cap_y)


def uncoil_one(stem: str, view: dict) -> dict:
    src = GEOF / f"{stem}-geofence-v4.15.png"
    dest = GEOF / f"{stem}-geofence-v4.16.png"
    im = Image.open(src).convert("RGB")
    arr = np.array(im)
    h, w = arr.shape[:2]
    # Locate the caption strip first so the coil mask can stop above the car.
    # Temporary coil-x guess: first gold on the right half.
    prelim = gold_mask(arr)
    _, pxs = np.where(prelim)
    coil_x_guess = int(np.percentile(pxs, 15)) if len(pxs) else arr.shape[1] // 2
    strip = find_caption_strip(arr, coil_x_guess)
    cap_y = strip[1] if strip is not None else None
    mask = coil_mask(arr, cap_y)
    ys, xs = np.where(mask)
    if len(xs) == 0:
        raise RuntimeError(f"no coil gold in {src}")
    x0, x1 = int(xs.min()), int(xs.max())
    y0, y1 = int(ys.min()), int(ys.max())
    centers = leg_centers(mask)
    if len(centers) < 2:
        raise RuntimeError(f"could not find coil legs in {src}")
    n = len(centers)
    pitch = float(np.median(np.diff(centers)))
    coil_rgba, cbox = extract_coil_rgba(im, mask)
    coil_w, coil_h = coil_rgba.size
    new_coil_w = max(coil_w + 1, int(round(coil_w * PITCH_SCALE)))
    coil_s = coil_rgba.resize((new_coil_w, coil_h), Image.Resampling.LANCZOS)
    # Re-find the strip with the true coil left edge.
    strip = find_caption_strip(arr, x0) or strip

    new_w = max(w, cbox[0] + new_coil_w + RIGHT_MARGIN_PX)
    extra = new_w - w

    fill = basemap_fill(arr, x0 - 8)
    # Start from the original image so the fence, scale bar, and bottom
    # band stay intact. Only the coil slot, the old caption, and the new
    # right margin are painted.
    canvas = Image.new("RGB", (new_w, h))
    canvas.paste(im, (0, 0))
    if new_w > w:
        ext = Image.fromarray(fill).crop((w - 1, 0, w, h)).resize((new_w - w, h))
        canvas.paste(ext, (w, 0))

    def wipe_rect(x, y, rw, rh):
        if rw <= 0 or rh <= 0:
            return
        x = max(0, x); y = max(0, y)
        rw = min(rw, new_w - x); rh = min(rh, h - y)
        patch = Image.fromarray(fill).crop((min(w - 1, x), y, min(w, x + 1), y + rh)).resize((rw, rh))
        canvas.paste(patch, (x, y))

    # Wipe the original coil (do not reach into the caption strip).
    wipe_y1 = (strip[1] if strip is not None else h) - 1
    wipe_h = min((cbox[3] - cbox[1]) + 16, wipe_y1 - (cbox[1] - 6))
    wipe_rect(cbox[0] - 6, cbox[1] - 6, (cbox[2] - cbox[0]) + 12, wipe_h)
    # Wipe the new right margin area (already filled if we extended).
    if new_w > w:
        wipe_rect(w, 0, new_w - w, h)

    canvas = canvas.convert("RGBA")
    canvas.paste(coil_s, (cbox[0], cbox[1]), coil_s)

    if strip is not None:
        cut_x, cap_y = strip
        shift = new_coil_w - coil_w
        def caption_wipe(x, y, rw, rh):
            if rw <= 0 or rh <= 0:
                return
            x = max(0, x); y = max(0, y)
            rw = min(rw, new_w - x); rh = min(rh, h - y)
            sx1 = max(0, cut_x - 4)
            sx0 = max(0, sx1 - 24)
            sample = arr[y:min(h, y + rh), sx0:sx1].reshape(-1, 3).astype(np.int16)
            if len(sample):
                chroma = np.max(sample, axis=1) - np.min(sample, axis=1)
                lumv = sample.mean(axis=1)
                ok = (lumv < 140) & (lumv > 8) & (chroma < 40)
                use = sample[ok] if ok.any() else sample
                col = np.median(use, axis=0)
            else:
                col = np.array([32, 32, 32], dtype=np.int16)
            patch = np.zeros((rh, rw, 3), dtype=np.uint8)
            patch[:, :] = np.clip(col, 0, 255).astype(np.uint8)
            canvas.paste(Image.fromarray(patch), (x, y))
        caption_wipe(cut_x, cap_y, new_w - cut_x, h - cap_y)
        strip_im = im.crop((cut_x, cap_y, w, h))
        dest_x = min(cut_x + shift, new_w - strip_im.size[0] - 8)
        dest_x = max(cut_x, dest_x)
        canvas.paste(strip_im, (dest_x, cap_y))

    rgb = canvas.convert("RGB")
    rgb.save(dest, "PNG", optimize=True)

    a2 = np.array(rgb)
    m2 = coil_mask(a2)
    c2 = leg_centers(m2)
    p2 = float(np.median(np.diff(c2))) if len(c2) > 1 else 0
    ys2, xs2 = np.where(m2)
    right_gap = a2.shape[1] - 1 - int(xs2.max())
    print(
        f"{stem}: {w}x{h} -> {new_w}x{h}  legs {n}->{len(c2)}  "
        f"pitch {pitch:.2f}->{p2:.2f} ({(p2 / pitch if pitch else 0):.3f}x)  "
        f"right_gap {w - 1 - x1}->{right_gap}  extra {extra}px"
    )
    if abs(len(c2) - n) > 2:
        print(f"  WARN leg count changed for {stem}")
    if pitch and p2 < pitch * 1.04:
        print(f"  WARN pitch did not grow enough for {stem} (detector may split recropped bars)")
    if right_gap < RIGHT_MARGIN_PX - 6:
        print(f"  WARN right margin {right_gap} < {RIGHT_MARGIN_PX} for {stem}")

    rec = dict(view)
    old_w = float(view.get("map_w") or w)
    ext = list(view.get("extent") or [0, 0, old_w, h])
    mpp = (ext[2] - ext[0]) / old_w if old_w else 1
    ext[2] = ext[0] + mpp * new_w
    rec["extent"] = ext
    rec["map_w"] = new_w
    rec["fig_w"] = new_w
    rec["map_h"] = int(view.get("map_h") or h)
    rec["fig_h"] = int(view.get("fig_h") or h)
    rec["aspect"] = round(new_w / rec["map_h"], 4)
    if view.get("fence_frac") is not None:
        rec["fence_frac"] = round(float(view["fence_frac"]) * old_w / new_w, 4)
    if view.get("serpentine_left_frac") is not None:
        rec["serpentine_left_frac"] = round(float(view["serpentine_left_frac"]) * old_w / new_w, 4)
    return rec


def main() -> None:
    views = json.loads(VIEW_PATH.read_text())
    # Backup once.
    bak = Path("/tmp/map_view_pre_v416.json")
    if not bak.exists():
        bak.write_text(json.dumps(views, indent=2))
        print("wrote", bak)
    for stem in STEMS:
        key = stem
        if key not in views:
            raise SystemExit(f"map_view missing key {key}")
        views[key] = uncoil_one(stem, views[key])
    VIEW_PATH.write_text(json.dumps(views, indent=2) + "\n")
    print("updated", VIEW_PATH)


if __name__ == "__main__":
    main()
