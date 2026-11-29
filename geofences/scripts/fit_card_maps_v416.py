#!/usr/bin/env python3
"""Pad v4.16 map-only crops to the compact card frame aspect (4:3) and
center the range-plate text (car icon excluded).

Never crops the geofence or the serpentine. Adds basemap canvas so each
PNG fills the card map frame with a thin uniform margin. Keeps a minimum
air gap between the serpentine and the image edges.
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

ROOT = Path(__file__).resolve().parents[2]
GEOF = ROOT / "geofences"
VIEW_PATH = GEOF / "data" / "map_view.json"

# Compact-card map avail box at 1280 (12 px pad on a 776x588 host) is 752x564 = 4:3.
TARGET_AR = 4 / 3
MIN_EDGE_AIR = 20  # px around the serpentine vs the image edge
PLATE_INSET = 14   # keep centered text off the rounded plate corners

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


def find_plate(arr: np.ndarray):
    h, w = arr.shape[:2]
    y0 = max(0, h - 160)
    band = arr[y0:]
    lum = band.mean(axis=2)
    dark = (lum < 22) & (np.abs(band[:, :, 0].astype(int) - band[:, :, 2].astype(int)) < 16)
    dark[:, : w // 5] = False
    if not dark.any():
        return None
    lab, n = ndimage.label(dark)
    best, score = None, -1
    for i in range(1, n + 1):
        ys, xs = np.where(lab == i)
        width = int(xs.max()) - int(xs.min()) + 1
        height = int(ys.max()) - int(ys.min()) + 1
        if width < 140 or height < 36:
            continue
        sc = width * height + int(ys.max()) * 4
        if sc > score:
            score = sc
            best = (int(xs.min()), y0 + int(ys.min()), int(xs.max()) + 1, y0 + int(ys.max()) + 1)
    return best


def center_legend_text(im: Image.Image) -> Image.Image:
    """Horizontally center each text line in the black plate. The car is left alone."""
    arr = np.array(im.convert("RGB"))
    plate = find_plate(arr)
    if plate is None:
        return im
    x0, y0, x1, y1 = plate
    # Inset to the typographic area (avoid rounded corners / padding).
    ix0, ix1 = x0 + PLATE_INSET, x1 - PLATE_INSET
    iy0, iy1 = y0 + 6, y1 - 6
    if ix1 - ix0 < 80 or iy1 - iy0 < 20:
        return im
    roi = arr[iy0:iy1, ix0:ix1]
    lum = roi.mean(axis=2)
    # White / light glyphs (and their antialiased edges).
    text = lum > 70
    if not text.any():
        return im
    # Split into lines on the y histogram.
    rows = text.any(axis=1)
    lines = []
    i = 0
    n = len(rows)
    while i < n:
        if rows[i]:
            j = i
            while j < n and rows[j]:
                j += 1
            if j - i >= 6:
                lines.append((i, j))
            i = j
        else:
            i += 1
    if not lines:
        return im
    out = arr.copy()
    for ly0, ly1 in lines:
        band = text[ly0:ly1]
        cols = np.where(band.any(axis=0))[0]
        if len(cols) == 0:
            continue
        lx0, lx1 = int(cols.min()), int(cols.max()) + 1
        # Pad 2 px for antialiasing.
        sy0, sy1 = iy0 + ly0, iy0 + ly1
        sx0, sx1 = ix0 + lx0, ix0 + lx1
        sy0p, sy1p = max(y0 + 2, sy0 - 2), min(y1 - 2, sy1 + 2)
        sx0p, sx1p = max(x0 + 4, sx0 - 2), min(x1 - 4, sx1 + 2)
        sprite = out[sy0p:sy1p, sx0p:sx1p].copy()
        slum = sprite.mean(axis=2)
        plate_fill = np.median(arr[y0 + 8:y1 - 8, x0 + 20:x1 - 20].reshape(-1, 3), axis=0)
        tw = sx1p - sx0p
        new_sx0 = int(round((x0 + x1) / 2 - tw / 2))
        new_sx0 = max(x0 + 6, min(x1 - 6 - tw, new_sx0))
        # Clear the full typographic band so no slivers of the old line remain,
        # then paste the line sprite centered in the plate.
        out[sy0p:sy1p, x0 + 6:x1 - 6] = plate_fill.astype(np.uint8)
        dest = out[sy0p:sy1p, new_sx0:new_sx0 + tw]
        keep = slum > 28
        dest[keep] = sprite[keep]
        out[sy0p:sy1p, new_sx0:new_sx0 + tw] = dest
    return Image.fromarray(out)


def coil_edge_box(arr: np.ndarray):
    h, w = arr.shape[:2]
    mask = gold_mask(arr)
    # Drop the car / plate band so air is measured on the serpentine itself.
    mask[h - 150 :, :] = False
    mask = ndimage.binary_closing(mask, iterations=4)
    ys, xs = np.where(mask)
    if len(xs) == 0:
        return None
    return int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1


def basemap_color(arr: np.ndarray, side: str) -> np.ndarray:
    h, w = arr.shape[:2]
    if side == "top":
        sample = arr[: min(12, h), :].reshape(-1, 3)
    elif side == "bottom":
        # Avoid the caption plate (very dark) and gold.
        band = arr[max(0, h - 80):, :]
        lum = band.mean(axis=2)
        chroma = band.max(axis=2).astype(int) - band.min(axis=2).astype(int)
        ok = (lum > 18) & (lum < 80) & (chroma < 25)
        sample = band[ok] if ok.any() else band.reshape(-1, 3)
    elif side == "left":
        sample = arr[:, : min(12, w)].reshape(-1, 3)
    else:
        sample = arr[:, max(0, w - 16):].reshape(-1, 3)
        lum = sample.mean(axis=1)
        chroma = sample.max(axis=1).astype(int) - sample.min(axis=1).astype(int)
        ok = (lum > 18) & (lum < 80) & (chroma < 40)
        sample = sample[ok] if ok.any() else sample
    col = np.median(sample.astype(np.int16), axis=0)
    return np.clip(col, 0, 255).astype(np.uint8)


def pad_to_frame(im: Image.Image) -> tuple[Image.Image, tuple[int, int, int, int]]:
    """Return (padded image, (pad_left, pad_top, pad_right, pad_bottom))."""
    arr = np.array(im.convert("RGB"))
    h, w = arr.shape[:2]
    coil = coil_edge_box(arr)
    # Minimum air around the serpentine vs image edges (do not crop; only add).
    extra_l = extra_t = extra_r = extra_b = 0
    if coil:
        cx0, cy0, cx1, cy1 = coil
        extra_l = max(0, MIN_EDGE_AIR - cx0)
        extra_t = max(0, MIN_EDGE_AIR - cy0)
        extra_r = max(0, MIN_EDGE_AIR - (w - cx1))
        extra_b = max(0, MIN_EDGE_AIR - (h - cy1))
    w2, h2 = w + extra_l + extra_r, h + extra_t + extra_b
    # Grow to 4:3 without shrinking / cropping.
    if w2 / h2 > TARGET_AR:
        h_target = int(round(w2 / TARGET_AR))
        if h_target < h2:
            h_target = h2
            w_target = int(round(h2 * TARGET_AR))
        else:
            w_target = w2
    else:
        w_target = int(round(h2 * TARGET_AR))
        if w_target < w2:
            w_target = w2
            h_target = int(round(w2 / TARGET_AR))
        else:
            h_target = h2
    # Remainder after the required serpentine-air extras is centered.
    rest_x = w_target - w2
    rest_y = h_target - h2
    pad_l = extra_l + rest_x // 2
    pad_r = extra_r + (rest_x - rest_x // 2)
    pad_t = extra_t + rest_y // 2
    pad_b = extra_b + (rest_y - rest_y // 2)
    canvas = Image.new("RGB", (w_target, h_target), tuple(int(c) for c in basemap_color(arr, "top")))
    # Fill sides with matching local color.
    if pad_t:
        top = Image.new("RGB", (w_target, pad_t), tuple(int(c) for c in basemap_color(arr, "top")))
        canvas.paste(top, (0, 0))
    if pad_b:
        bot = Image.new("RGB", (w_target, pad_b), tuple(int(c) for c in basemap_color(arr, "bottom")))
        canvas.paste(bot, (0, pad_t + h))
    if pad_l:
        left = Image.new("RGB", (pad_l, h), tuple(int(c) for c in basemap_color(arr, "left")))
        canvas.paste(left, (0, pad_t))
    if pad_r:
        right = Image.new("RGB", (pad_r, h), tuple(int(c) for c in basemap_color(arr, "right")))
        canvas.paste(right, (pad_l + w, pad_t))
    canvas.paste(im.convert("RGB"), (pad_l, pad_t))
    return canvas, (pad_l, pad_t, pad_r, pad_b)


def update_view(view: dict, old_w: int, old_h: int, new_w: int, new_h: int, pads) -> dict:
    pad_l, pad_t, pad_r, pad_b = pads
    rec = dict(view)
    ext = list(view.get("extent") or [0, 0, old_w, old_h])
    mpp_x = (ext[2] - ext[0]) / old_w if old_w else 1
    mpp_y = (ext[3] - ext[1]) / old_h if old_h else 1
    # Pixel y=0 is north = extent[3].
    rec["extent"] = [
        ext[0] - mpp_x * pad_l,
        ext[1] - mpp_y * pad_b,
        ext[2] + mpp_x * pad_r,
        ext[3] + mpp_y * pad_t,
    ]
    rec["map_w"] = new_w
    rec["fig_w"] = new_w
    rec["map_h"] = new_h
    rec["fig_h"] = new_h
    rec["aspect"] = round(new_w / new_h, 4)
    rec["map_x"] = 0
    rec["map_y"] = 0
    # Geographic serpentine_left is unchanged. Fractions shift with left/width.
    if view.get("fence_frac") is not None:
        rec["fence_frac"] = round((float(view["fence_frac"]) * old_w + pad_l) / new_w, 4)
    if view.get("serpentine_left_frac") is not None:
        rec["serpentine_left_frac"] = round((float(view["serpentine_left_frac"]) * old_w + pad_l) / new_w, 4)
    return rec


def main() -> None:
    views = json.loads(VIEW_PATH.read_text())
    for stem in STEMS:
        path = GEOF / f"{stem}-geofence-v4.16.png"
        im = Image.open(path).convert("RGB")
        old_w, old_h = im.size
        im = center_legend_text(im)
        out, pads = pad_to_frame(im)
        new_w, new_h = out.size
        out.save(path, "PNG", optimize=True)
        if stem not in views:
            raise SystemExit(f"map_view missing {stem}")
        views[stem] = update_view(views[stem], old_w, old_h, new_w, new_h, pads)
        if stem == "austin-2026-11-09" and "austin" in views:
            views["austin"] = update_view(views["austin"], old_w, old_h, new_w, new_h, pads)
        print(
            f"{stem}: {old_w}x{old_h} -> {new_w}x{new_h}  "
            f"pad LTRB={pads}  ar {new_w/new_h:.4f}  "
            f"(target {TARGET_AR:.4f})"
        )
    VIEW_PATH.write_text(json.dumps(views, indent=2) + "\n")
    print("updated", VIEW_PATH)


if __name__ == "__main__":
    main()
