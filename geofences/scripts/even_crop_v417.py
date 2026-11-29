#!/usr/bin/env python3
"""v4.17 even-pad crops from the uncoiled (pre-4:3) v4.16 maps.

Tight, equal content-to-edge padding on all 4 sides of every city.
Never crops the geofence or the serpentine. Writes new *-geofence-v4.17.png
files and does not overwrite v4.16 or earlier.

Also: remove Miami's duplicate car, inset the legend 'C' from the plate edge,
and extend any short edge with a copied basemap strip (no flat-fill seam).
"""
from __future__ import annotations

import json
import shutil
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

ROOT = Path(__file__).resolve().parents[2]
GEOF = ROOT / "geofences"
VIEW_PATH = GEOF / "data" / "map_view.json"
# Uncoiled, not 4:3-padded. Preferred source so we don't inherit the Miami seam
# or the 15–22% letterbox from v4.16 fit.
SRC_DIR = Path("/tmp/v416-pre-fit")
OUT_SUFFIX = "-geofence-v4.17.png"
PAD_FRAC = 0.04
PAD_MIN = 32
PAD_MAX = 48
MIN_C_AIR = 18  # source px between plate edge and the 'C'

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


def red_fence_mask(arr: np.ndarray) -> np.ndarray:
    r, g, b = arr[:, :, 0].astype(int), arr[:, :, 1].astype(int), arr[:, :, 2].astype(int)
    return (r > 140) & (r > g + 40) & (r > b + 40) & (g < 130)


def bronze_car_mask(arr: np.ndarray) -> np.ndarray:
    r, g, b = arr[:, :, 0].astype(int), arr[:, :, 1].astype(int), arr[:, :, 2].astype(int)
    lum = arr.mean(axis=2)
    return (r > 80) & (g > 50) & (b < 120) & (r > b + 20) & (r > g - 15) & (lum > 40) & (lum < 220)


def find_plate(arr: np.ndarray):
    h, w = arr.shape[:2]
    y0 = max(0, h - 200)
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


def content_bbox(arr: np.ndarray):
    """BBox of geofence, serpentine, legend plate, car, and scale bar."""
    h, w = arr.shape[:2]
    lum = arr.mean(axis=2)
    dark_plate = (lum < 20) & (np.abs(arr[:, :, 0].astype(int) - arr[:, :, 2].astype(int)) < 16)
    # Ignore tiny dark flecks; keep the plate and scale-bar ticks if dark.
    dark_plate = ndimage.binary_opening(dark_plate, iterations=1)
    bright = lum > 200  # scale bar, white glyphs
    mask = gold_mask(arr) | red_fence_mask(arr) | dark_plate | bright | bronze_car_mask(arr)
    mask = ndimage.binary_closing(mask, iterations=3)
    mask = ndimage.binary_dilation(mask, iterations=2)
    ys, xs = np.where(mask)
    if len(xs) == 0:
        return 0, 0, w, h
    return int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1


def extend_canvas(arr: np.ndarray, left: int, top: int, right: int, bottom: int) -> np.ndarray:
    """Pad with copied basemap strips and blend at the joint. No flat fill."""
    if left <= 0 and top <= 0 and right <= 0 and bottom <= 0:
        return arr
    h, w = arr.shape[:2]
    out_h, out_w = h + top + bottom, w + left + right
    out = np.zeros((out_h, out_w, 3), dtype=np.uint8)
    out[top:top + h, left:left + w] = arr

    def fill_band(dest_slice, src_strip, axis):
        """Tile src_strip into dest_slice, then blur a 6px seam."""
        dest = out[dest_slice]
        sh = src_strip.shape
        if src_strip.size == 0:
            return
        if axis == "y":  # stack rows
            reps = int(np.ceil(dest.shape[0] / sh[0]))
            tile = np.vstack([src_strip] * reps)[: dest.shape[0]]
            # mirror alternate copies so the repeat is less striped
            if reps > 1:
                parts = []
                for i in range(reps):
                    parts.append(src_strip if i % 2 == 0 else src_strip[::-1])
                tile = np.vstack(parts)[: dest.shape[0]]
        else:
            reps = int(np.ceil(dest.shape[1] / sh[1]))
            parts = []
            for i in range(reps):
                parts.append(src_strip if i % 2 == 0 else src_strip[:, ::-1])
            tile = np.hstack(parts)[:, : dest.shape[1]]
        dest[:] = tile

    if top > 0:
        n = min(12, h)
        fill_band((slice(0, top), slice(left, left + w)), arr[:n][::-1], "y")
    if bottom > 0:
        n = min(12, h)
        fill_band((slice(top + h, out_h), slice(left, left + w)), arr[h - n:][::-1], "y")
    if left > 0:
        n = min(12, w)
        fill_band((slice(top, top + h), slice(0, left)), arr[:, :n][:, ::-1], "x")
    if right > 0:
        n = min(12, w)
        fill_band((slice(top, top + h), slice(left + w, out_w)), arr[:, w - n:][:, ::-1], "x")
    # corners
    if top > 0 and left > 0:
        out[:top, :left] = out[:top, left:left + 1]
    if top > 0 and right > 0:
        out[:top, left + w:] = out[:top, left + w - 1:left + w]
    if bottom > 0 and left > 0:
        out[top + h:, :left] = out[top + h:, left:left + 1]
    if bottom > 0 and right > 0:
        out[top + h:, left + w:] = out[top + h:, left + w - 1:left + w]

    # Blend a short seam so the joint is not a hard line.
    def blend_h(y, src_y, band):
        for i in range(band):
            t = (i + 1) / (band + 1)
            ya, yb = y + i, src_y
            if 0 <= ya < out_h and 0 <= yb < out_h:
                out[ya] = (out[ya] * (1 - t) + out[yb] * t).astype(np.uint8)

    def blend_v(x, src_x, band):
        for i in range(band):
            t = (i + 1) / (band + 1)
            xa, xb = x + i, src_x
            if 0 <= xa < out_w and 0 <= xb < out_w:
                out[:, xa] = (out[:, xa] * (1 - t) + out[:, xb] * t).astype(np.uint8)

    if top > 0:
        blend_h(max(0, top - 4), top, 8)
    if bottom > 0:
        blend_h(top + h - 4, top + h - 1, 8)
    if left > 0:
        blend_v(max(0, left - 4), left, 8)
    if right > 0:
        blend_v(left + w - 4, left + w - 1, 8)
    return out


def extract_car_sprite(arr: np.ndarray):
    plate = find_plate(arr)
    if plate is None:
        return None
    x0, y0, x1, y1 = plate
    h, w = arr.shape[:2]
    cx0 = max(0, x0 - 280)
    cy0 = max(0, y0 - 50)
    cx1 = min(w, x0 + 8)
    cy1 = min(h, y1 + 16)
    region = arr[cy0:cy1, cx0:cx1]
    mask = bronze_car_mask(region)
    mask = ndimage.binary_closing(mask, iterations=3)
    mask = ndimage.binary_dilation(mask, iterations=2)
    # keep the largest component group in the lower half (the car, not coils)
    lab, n = ndimage.label(mask)
    if n == 0:
        return None
    best, bn = 0, 0
    for i in range(1, n + 1):
        ys, xs = np.where(lab == i)
        # prefer mid/low, reasonably wide
        width = int(xs.max()) - int(xs.min()) + 1
        area = len(xs)
        sc = area + width * 8 + int(ys.mean())
        if sc > bn and width > 40:
            bn, best = sc, i
    if not best:
        return None
    keep = lab == best
    keep = ndimage.binary_dilation(keep, iterations=2)
    ys, xs = np.where(keep)
    sx0, sy0, sx1, sy1 = int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1
    sprite = region[sy0:sy1, sx0:sx1].copy()
    smask = keep[sy0:sy1, sx0:sx1]
    return sprite, smask, (cx0 + sx0, cy0 + sy0, cx0 + sx1, cy0 + sy1)



def remove_miami_duplicate(im: Image.Image, donor: Image.Image) -> Image.Image:
    """Erase both Miami cars and paste a single car from a clean donor city."""
    arr = np.array(im.convert("RGB"))
    donor_arr = np.array(donor.convert("RGB"))
    extracted = extract_car_sprite(donor_arr)
    if extracted is None:
        print("  WARN: no donor car sprite")
        return im
    sprite, smask, _ = extracted
    plate = find_plate(arr)
    if plate is None:
        return im
    px0, py0, px1, py1 = plate
    h, w = arr.shape[:2]
    # Stay strictly left of the plate so legend text is never touched.
    rx0 = max(0, px0 - 280)
    ry0 = max(0, py0 - 50)
    rx1 = px0
    ry1 = min(h, py1 + 16)
    region = arr[ry0:ry1, rx0:rx1]
    mask = bronze_car_mask(region)
    mask = ndimage.binary_closing(mask, iterations=4)
    mask = ndimage.binary_dilation(mask, iterations=4)
    if not mask.any():
        return im
    sample_y0 = max(0, ry0 - 40)
    sample = arr[sample_y0:ry0, rx0:rx1]
    if sample.size == 0:
        sample = arr[max(0, ry0):ry0 + 8, rx0:rx1]
    lum = sample.mean(axis=2)
    chroma = sample.max(axis=2).astype(int) - sample.min(axis=2).astype(int)
    ok = (lum > 8) & (lum < 90) & (chroma < 40)
    fill = np.median(sample[ok] if ok.any() else sample.reshape(-1, 3), axis=0).astype(np.uint8)
    out = arr.copy()
    dest = out[ry0:ry1, rx0:rx1]
    ys, xs = np.where(mask)
    bx0 = max(0, int(xs.min()) - 6)
    by0 = max(0, int(ys.min()) - 6)
    by1 = min(dest.shape[0], int(ys.max()) + 7)
    bx1 = dest.shape[1]  # up to the plate
    dest[by0:by1, bx0:bx1] = fill
    out[ry0:ry1, rx0:rx1] = dest

    target_h = max(70, int(round((py1 - py0) * 1.15)))
    sh, sw = sprite.shape[:2]
    scale = target_h / sh
    tw, th = max(1, int(round(sw * scale))), max(1, int(round(sh * scale)))
    sprite_im = Image.fromarray(sprite).resize((tw, th), Image.Resampling.LANCZOS)
    mask_im = Image.fromarray((smask.astype(np.uint8) * 255)).resize((tw, th), Image.Resampling.BILINEAR)
    sprite_r = np.array(sprite_im)
    mask_r = np.array(mask_im) > 80
    # Trim any empty columns on the sprite's right so we can sit close to the plate.
    cols = np.where(mask_r.any(axis=0))[0]
    rows = np.where(mask_r.any(axis=1))[0]
    if len(cols) and len(rows):
        sprite_r = sprite_r[rows.min():rows.max() + 1, cols.min():cols.max() + 1]
        mask_r = mask_r[rows.min():rows.max() + 1, cols.min():cols.max() + 1]
    th, tw = mask_r.shape
    gap = 14
    dx1 = px0 - gap
    dx0 = dx1 - tw
    dy_mid = (py0 + py1) // 2
    dy0 = dy_mid - th // 2
    if dx0 < 0:
        sprite_r = sprite_r[:, -dx0:]
        mask_r = mask_r[:, -dx0:]
        dx0 = 0
    if dy0 < 0:
        sprite_r = sprite_r[-dy0:]
        mask_r = mask_r[-dy0:]
        dy0 = 0
    dy1 = dy0 + mask_r.shape[0]
    dx1 = dx0 + mask_r.shape[1]
    if dx1 > px0 - 4:
        cut = dx1 - (px0 - 4)
        sprite_r = sprite_r[:, : max(1, sprite_r.shape[1] - cut)]
        mask_r = mask_r[:, : max(1, mask_r.shape[1] - cut)]
        dx1 = dx0 + mask_r.shape[1]
    if dy1 > h:
        sprite_r = sprite_r[: h - dy0]
        mask_r = mask_r[: h - dy0]
        dy1 = h
    dest = out[dy0:dy1, dx0:dx1]
    dest[mask_r] = sprite_r[mask_r]
    out[dy0:dy1, dx0:dx1] = dest
    # The second car overlapped the plate's left side, so find_plate's x0
    # starts to the right of a brown smear that still sits on the rounded
    # corner. Extend the plate left to just after the new car and cover it.
    plate_fill = np.median(arr[py0 + 8:py1 - 8, px0 + 24:px1 - 24].reshape(-1, 3), axis=0).astype(np.uint8)
    cover_l = dx1 + 4
    cover_r = px0 + 16
    if cover_l < cover_r:
        out[py0:py1, cover_l:cover_r] = plate_fill
    return Image.fromarray(out)


def inset_legend_c(im: Image.Image) -> Image.Image:
    """Give the 'C' of Cybercab air from the plate's left edge. Car stays put."""
    arr = np.array(im.convert("RGB"))
    plate = find_plate(arr)
    if plate is None:
        return im
    x0, y0, x1, y1 = plate
    # Detect glyphs across the whole plate, including the left edge.
    # Threshold is high enough to ignore bronze ghost-car leftovers.
    roi = arr[y0 + 4:y1 - 4, x0:x1]
    lum = roi.mean(axis=2)
    text = lum > 140
    if not text.any():
        return im
    rows = text.any(axis=1)
    lines = []
    i, n = 0, len(rows)
    while i < n:
        if rows[i]:
            j = i
            while j < n and rows[j]:
                j += 1
            if j - i >= 5:
                lines.append((i, j))
            i = j
        else:
            i += 1
    if not lines:
        return im
    # Measure the widest line (with 2px aa pad).
    widths = []
    for ly0, ly1 in lines:
        cols = np.where(text[ly0:ly1].any(axis=0))[0]
        if len(cols) == 0:
            continue
        widths.append(int(cols.max()) - int(cols.min()) + 1 + 4)
    if not widths:
        return im
    need = max(widths) + 2 * MIN_C_AIR
    out = arr.copy()
    # Widen the plate to the right if the text cannot sit with MIN_C_AIR.
    if (x1 - x0) < need:
        extra = need - (x1 - x0) + 4
        h, w = arr.shape[:2]
        if x1 + extra > w:
            # extend canvas to the right with basemap, then continue
            out = extend_canvas(out, 0, 0, (x1 + extra) - w, 0)
            arr = out
        # grow the black plate
        fill = np.median(arr[y0 + 8:y1 - 8, x0 + 20:x1 - 20].reshape(-1, 3), axis=0).astype(np.uint8)
        out[y0:y1, x1:x1 + extra] = fill
        # keep a 2px rounded look on the new right edge by leaving corners a tad
        x1 = x1 + extra
    plate_fill = np.median(out[y0 + 8:y1 - 8, x0 + 20:x1 - 20].reshape(-1, 3), axis=0).astype(np.uint8)
    leftmost_text = x1
    for ly0, ly1 in lines:
        band = text[ly0:ly1]
        cols = np.where(band.any(axis=0))[0]
        if len(cols) == 0:
            continue
        lx0, lx1 = int(cols.min()), int(cols.max()) + 1
        sy0, sy1 = y0 + 4 + ly0, y0 + 4 + ly1
        sx0, sx1 = x0 + lx0, x0 + lx1
        sy0p, sy1p = max(y0 + 2, sy0 - 2), min(y1 - 2, sy1 + 2)
        sx0p, sx1p = max(x0, sx0 - 2), min(x1, sx1 + 2)
        sprite = out[sy0p:sy1p, sx0p:sx1p].copy()
        slum = sprite.mean(axis=2)
        tw = sx1p - sx0p
        new_sx0 = int(round((x0 + x1) / 2 - tw / 2))
        new_sx0 = max(x0 + MIN_C_AIR, min(x1 - MIN_C_AIR - tw, new_sx0))
        out[sy0p:sy1p, x0:x1] = plate_fill
        dest = out[sy0p:sy1p, new_sx0:new_sx0 + tw]
        keep = slum > 28
        dest[keep] = sprite[keep]
        out[sy0p:sy1p, new_sx0:new_sx0 + tw] = dest
        leftmost_text = min(leftmost_text, new_sx0)
    # Wipe the plate's left margin (ghost cars, leftover glyphs) so the C
    # sits on clean black. Keep a few pixels at the rounded corners.
    if leftmost_text - x0 > 8:
        out[y0 + 4:y1 - 4, x0 + 2:leftmost_text - 2] = plate_fill
    return Image.fromarray(out)


def even_crop(arr: np.ndarray, pad: int):
    """Crop (or pad) so content has `pad` pixels of air on every side."""
    x0, y0, x1, y1 = content_bbox(arr)
    h, w = arr.shape[:2]
    # Desired source window (may extend past the image).
    sx0, sy0 = x0 - pad, y0 - pad
    sx1, sy1 = x1 + pad, y1 + pad
    left = max(0, -sx0)
    top = max(0, -sy0)
    right = max(0, sx1 - w)
    bottom = max(0, sy1 - h)
    work = arr
    ox, oy = 0, 0
    if left or top or right or bottom:
        work = extend_canvas(arr, left, top, right, bottom)
        ox, oy = left, top
        # content in the extended canvas
        x0, y0, x1, y1 = x0 + ox, y0 + oy, x1 + ox, y1 + oy
        sx0, sy0, sx1, sy1 = x0 - pad, y0 - pad, x1 + pad, y1 + pad
    # Now the window is inside `work`.
    sx0 = max(0, sx0)
    sy0 = max(0, sy0)
    sx1 = min(work.shape[1], sx1)
    sy1 = min(work.shape[0], sy1)
    cropped = work[sy0:sy1, sx0:sx1]
    # sx0/sy0 in the ORIGINAL image (for extent math): original (0,0) is at (ox,oy) in work.
    orig_sx0 = sx0 - ox
    orig_sy0 = sy0 - oy
    return cropped, orig_sx0, orig_sy0


def update_view(old: dict, orig_sx0: int, orig_sy0: int, new_w: int, new_h: int) -> dict:
    view = dict(old)
    ext = list(old["extent"])
    mpp_x = (ext[2] - ext[0]) / old["map_w"]
    mpp_y = (ext[3] - ext[1]) / old["map_h"]
    view["extent"] = [
        ext[0] + mpp_x * orig_sx0,
        ext[3] - mpp_y * (orig_sy0 + new_h),
        ext[0] + mpp_x * (orig_sx0 + new_w),
        ext[3] - mpp_y * orig_sy0,
    ]
    if old.get("serpentine_left") is not None:
        # Keep the world-x; recompute frac against the new width.
        view["serpentine_left"] = old["serpentine_left"]
        view["serpentine_left_frac"] = round(
            (old["serpentine_left"] - view["extent"][0]) / (view["extent"][2] - view["extent"][0]), 4
        )
    if old.get("fence_frac") is not None and old.get("serpentine_left_frac") is not None:
        # fence_frac is a horizontal frac of the old map; remap via pixel.
        old_px = float(old["fence_frac"]) * old["map_w"]
        view["fence_frac"] = round((old_px - orig_sx0) / new_w, 4)
    view["map_w"] = new_w
    view["map_h"] = new_h
    view["fig_w"] = new_w
    view["fig_h"] = new_h
    view["map_x"] = 0
    view["map_y"] = 0
    view["aspect"] = round(new_w / new_h, 4)
    view["labels"] = old.get("labels") or []
    return view


def src_path(stem: str) -> Path:
    p = SRC_DIR / f"{stem}{'-geofence-v4.16.png'}"
    if p.exists():
        return p
    # fallback to repo v4.16 (would include 4:3 pad — last resort)
    return GEOF / f"{stem}-geofence-v4.16.png"


def main():
    if not SRC_DIR.exists():
        raise SystemExit(f"missing source dir {SRC_DIR}")
    views = json.loads((SRC_DIR / "map_view.json").read_text()) if (SRC_DIR / "map_view.json").exists() else json.loads(VIEW_PATH.read_text())
    # Prefer pre-fit views (uncoiled, not 4:3). If the repo view is 4:3, still
    # start from pre-fit when present.
    donor = Image.open(src_path("orlando")).convert("RGB")

    report = []
    for stem in STEMS:
        src = src_path(stem)
        im = Image.open(src).convert("RGB")
        src_wh = im.size
        if stem == "miami":
            im = remove_miami_duplicate(im, donor)
        im = inset_legend_c(im)
        arr = np.array(im)
        x0, y0, x1, y1 = content_bbox(arr)
        cw, ch = x1 - x0, y1 - y0
        pad = int(round(PAD_FRAC * min(cw, ch)))
        pad = max(PAD_MIN, min(PAD_MAX, pad))
        cropped, ox, oy = even_crop(arr, pad)
        out_im = Image.fromarray(cropped)
        dest = GEOF / f"{stem}{OUT_SUFFIX}"
        if dest.exists() and dest.resolve() == src.resolve():
            raise SystemExit(f"refusing to overwrite source {dest}")
        out_im.save(dest, optimize=True)
        nh, nw = cropped.shape[0], cropped.shape[1]
        # Verify even pads
        cx0, cy0, cx1, cy1 = content_bbox(cropped)
        pads = (cx0, cy0, nw - cx1, nh - cy1)
        key = stem if stem in views else stem
        if key not in views and stem == "austin-2026-11-09" and "austin" in views:
            # keep both keys in sync if present
            pass
        if key in views:
            new_view = update_view(views[key], ox, oy, nw, nh)
            views[key] = new_view
            if key == "austin-2026-11-09" and "austin" in views:
                views["austin"] = dict(new_view)
        report.append((stem, src_wh, (nw, nh), pad, pads, dest.stat().st_size))
        print(f"{stem}: {src_wh[0]}x{src_wh[1]} -> {nw}x{nh}  pad={pad}  content-edge LRTB={pads}  wrote {dest.name}")

    VIEW_PATH.write_text(json.dumps(views, indent=2) + "\n")
    print("updated", VIEW_PATH)
    return report


if __name__ == "__main__":
    main()
