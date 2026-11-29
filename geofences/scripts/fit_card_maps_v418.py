#!/usr/bin/env python3
"""v4.18: pad every city to one shared frame aspect with real darkened OSM
basemap (not black / flat fill). Also fix Miami/Orlando stray coil stubs,
widen those coils so on-screen pitch is at least 10px at 1280, and inset
Miami's legend 'C'.

Writes *-geofence-v4.18.png. Does not overwrite v4.17 or earlier.

The compact-card map frame at 1280 is 778x556 with a 12px inset, so the
inner box is 754x532 (aspect 754/532). Every PNG is padded to that aspect
with even minimum content padding, then extra real basemap on the sides
needed to hit the aspect.
"""
from __future__ import annotations

import json
import math
import sys
import time
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

import contextily as ctx
import contextily.tile as _ctxt

ROOT = Path(__file__).resolve().parents[2]
GEOF = ROOT / "geofences"
VIEW_PATH = GEOF / "data" / "map_view.json"
OUT_SUFFIX = "-geofence-v4.18.png"
SRC_SUFFIX = "-geofence-v4.17.png"

# Inner map box at 1280 (778x556 crop with 12px pad).
TARGET_INNER_AR = 754 / 532
MIN_PAD = 40
MIN_C_AIR = 20
# On-screen pitch at 1280: baked * 754 / png_w >= 10.
MIN_SCREEN_PITCH = 10.25
SCREEN_INNER_W = 754

_ctxt.USER_AGENT = (
    "tesla-robotaxi-geofence-map/4.18 (small research render; OSM tile policy followed; cached)"
)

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

TILE_SOURCES = [
    ctx.providers.OpenStreetMap.Mapnik,
    ctx.providers.OpenStreetMap.DE,
    ctx.providers.OpenStreetMap.HOT,
    ctx.providers.OpenStreetMap.France,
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
    y0 = max(0, h - 480)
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
    h, w = arr.shape[:2]
    lum = arr.mean(axis=2)
    dark_plate = (lum < 20) & (np.abs(arr[:, :, 0].astype(int) - arr[:, :, 2].astype(int)) < 16)
    dark_plate = ndimage.binary_opening(dark_plate, iterations=1)
    bright = lum > 200
    mask = gold_mask(arr) | red_fence_mask(arr) | dark_plate | bright | bronze_car_mask(arr)
    mask = ndimage.binary_closing(mask, iterations=3)
    mask = ndimage.binary_dilation(mask, iterations=2)
    ys, xs = np.where(mask)
    if len(xs) == 0:
        return 0, 0, w, h
    return int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1


def median_pitch(arr: np.ndarray) -> float | None:
    h = arr.shape[0]
    m = gold_mask(arr)
    m[h - 160 :, :] = False
    lab, n = ndimage.label(m)
    xs_legs = []
    for i in range(1, n + 1):
        ys, xs = np.where(lab == i)
        ww, hh = int(xs.max() - xs.min() + 1), int(ys.max() - ys.min() + 1)
        if hh > 200 and ww < 40:
            xs_legs.append(int(np.median(xs)))
    xs_legs = sorted(xs_legs)
    if len(xs_legs) < 3:
        return None
    pitches = np.diff(xs_legs)
    return float(np.median(pitches))


def sample_basemap_color(arr: np.ndarray, box) -> np.ndarray:
    x0, y0, x1, y1 = box
    x0, y0 = max(0, x0), max(0, y0)
    x1, y1 = min(arr.shape[1], x1), min(arr.shape[0], y1)
    patch = arr[y0:y1, x0:x1]
    if patch.size == 0:
        return np.array([28, 28, 28], dtype=np.uint8)
    lum = patch.mean(axis=2)
    chroma = patch.max(axis=2).astype(int) - patch.min(axis=2).astype(int)
    ok = (lum > 16) & (lum < 80) & (chroma < 30)
    sample = patch[ok] if ok.any() else patch.reshape(-1, 3)
    return np.median(sample, axis=0).astype(np.uint8)


def erase_stray_coils(arr: np.ndarray) -> np.ndarray:
    """Remove stub U-turns beside/behind the legend plate (Miami, Orlando)."""
    out = arr.copy()
    plate = find_plate(out)
    if plate is None:
        return out
    px0, py0, px1, py1 = plate
    h, w = out.shape[:2]
    gold = gold_mask(out)
    car = bronze_car_mask(out)
    # Caption band, left of the plate: leftover short U-turns.
    band_y0 = max(0, py0 - 30)
    band_y1 = min(h, py1 + 8)
    region = gold[band_y0:band_y1, 0:px0]
    region = region & ~car[band_y0:band_y1, 0:px0]
    # Keep tall coil legs that belong to the main serpentine (they end above the band).
    # Only wipe components that are short (stubs / U-turns in the caption band).
    lab, n = ndimage.label(region)
    wipe = np.zeros_like(region)
    for i in range(1, n + 1):
        ys, xs = np.where(lab == i)
        hh = int(ys.max() - ys.min() + 1)
        if hh < 120:  # stubs, not full legs
            wipe[lab == i] = True
    wipe = ndimage.binary_dilation(wipe, iterations=2)
    if wipe.any():
        # Fill from basemap just above the caption, left of the coils if possible.
        fill = sample_basemap_color(out, (max(0, px0 - 400), max(0, band_y0 - 80), px0, band_y0))
        dest = out[band_y0:band_y1, 0:px0]
        dest[wipe] = fill
        out[band_y0:band_y1, 0:px0] = dest
    # Coils that run down behind / through the plate: restore plate fill.
    plate_fill = np.median(out[py0 + 8:py1 - 8, px0 + 24:px1 - 24].reshape(-1, 3), axis=0).astype(np.uint8)
    overlap = gold[py0:py1, px0:px1]
    if overlap.any():
        dest = out[py0:py1, px0:px1]
        dest[overlap] = plate_fill
        # also a 2px dilate so antialiased gold edges go
        edge = ndimage.binary_dilation(overlap, iterations=1)
        dest[edge] = plate_fill
        out[py0:py1, px0:px1] = dest
    return out


def widen_coils(arr: np.ndarray, need_pitch: float) -> np.ndarray:
    """Scale the serpentine in X and drop leftmost loops so png width is unchanged."""
    current = median_pitch(arr)
    if current is None or current >= need_pitch - 0.3:
        return arr
    scale = need_pitch / current
    h, w = arr.shape[:2]
    plate = find_plate(arr)
    cap_top = plate[1] - 8 if plate else h - 160
    gold = gold_mask(arr)
    work = gold.copy()
    work[max(0, cap_top):, :] = False
    work = ndimage.binary_closing(work, iterations=3)
    ys, xs = np.where(work)
    if len(xs) == 0:
        return arr
    cx0, cy0, cx1, cy1 = int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1
    # Small extra pad around the sprite so U-turns are not clipped.
    cx0, cy0 = max(0, cx0 - 4), max(0, cy0 - 4)
    cx1 = min(w, cx1 + 4)
    cy1 = min(h, cap_top, cy1 + 4)
    sprite = arr[cy0:cy1, cx0:cx1].copy()
    smask = work[cy0:cy1, cx0:cx1]
    smask = ndimage.binary_dilation(smask, iterations=2)
    sw = cx1 - cx0
    tw = max(1, int(round(sw * scale)))
    th = cy1 - cy0
    sprite_im = Image.fromarray(sprite).resize((tw, th), Image.Resampling.LANCZOS)
    mask_im = Image.fromarray((smask.astype(np.uint8) * 255)).resize((tw, th), Image.Resampling.BILINEAR)
    sprite_r = np.array(sprite_im)
    mask_r = np.array(mask_im) > 80
    # Keep the original right edge (and right margin). Crop leftover width from the left.
    if tw > sw:
        cut = tw - sw
        sprite_r = sprite_r[:, cut:]
        mask_r = mask_r[:, cut:]
        tw = mask_r.shape[1]
    # Fill the old coil box with basemap taken from just left of the coils.
    fill = sample_basemap_color(arr, (max(0, cx0 - 80), cy0, cx0, cy1))
    out = arr.copy()
    out[cy0:cy1, cx0:cx1] = fill
    # Paste the widened (left-trimmed) coils on the original box.
    dest = out[cy0:cy0 + mask_r.shape[0], cx0:cx0 + tw]
    # If after trim the height/width still match
    mh, mw = mask_r.shape
    dest = out[cy0:cy0 + mh, cx1 - mw:cx1]
    if dest.shape[:2] != (mh, mw):
        return arr  # bail rather than corrupt
    dest[mask_r] = sprite_r[mask_r]
    out[cy0:cy0 + mh, cx1 - mw:cx1] = dest
    return out


def inset_legend_c(im_arr: np.ndarray) -> np.ndarray:
    """Ensure the 'C' sits MIN_C_AIR px inside the plate's left edge."""
    arr = im_arr.copy()
    plate = find_plate(arr)
    if plate is None:
        return arr
    x0, y0, x1, y1 = plate
    roi = arr[y0 + 4:y1 - 4, x0:x1]
    lum = roi.mean(axis=2)
    text = lum > 140
    if not text.any():
        return arr
    rows = text.any(axis=1)
    lines, i, n = [], 0, len(rows)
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
        return arr
    widths = []
    for ly0, ly1 in lines:
        cols = np.where(text[ly0:ly1].any(axis=0))[0]
        if len(cols):
            widths.append(int(cols.max()) - int(cols.min()) + 1 + 4)
    if not widths:
        return arr
    need = max(widths) + 2 * MIN_C_AIR
    if (x1 - x0) < need:
        extra = need - (x1 - x0) + 4
        h, w = arr.shape[:2]
        if x1 + extra > w:
            pad = np.zeros((h, x1 + extra - w, 3), dtype=np.uint8)
            pad[:] = arr[:, w - 1]
            arr = np.concatenate([arr, pad], axis=1)
        fill = np.median(arr[y0 + 8:y1 - 8, x0 + 20:x1 - 20].reshape(-1, 3), axis=0).astype(np.uint8)
        arr[y0:y1, x1:x1 + extra] = fill
        x1 = x1 + extra
    plate_fill = np.median(arr[y0 + 8:y1 - 8, x0 + 20:x1 - 20].reshape(-1, 3), axis=0).astype(np.uint8)
    leftmost = x1
    for ly0, ly1 in lines:
        cols = np.where(text[ly0:ly1].any(axis=0))[0]
        if len(cols) == 0:
            continue
        lx0, lx1c = int(cols.min()), int(cols.max()) + 1
        sy0, sy1 = y0 + 4 + ly0, y0 + 4 + ly1
        sx0, sx1 = x0 + lx0, x0 + lx1c
        sy0p, sy1p = max(y0 + 2, sy0 - 2), min(y1 - 2, sy1 + 2)
        sx0p, sx1p = max(x0, sx0 - 2), min(x1, sx1 + 2)
        sprite = arr[sy0p:sy1p, sx0p:sx1p].copy()
        slum = sprite.mean(axis=2)
        tw = sx1p - sx0p
        new_sx0 = int(round((x0 + x1) / 2 - tw / 2))
        new_sx0 = max(x0 + MIN_C_AIR, min(x1 - MIN_C_AIR - tw, new_sx0))
        arr[sy0p:sy1p, x0:x1] = plate_fill
        dest = arr[sy0p:sy1p, new_sx0:new_sx0 + tw]
        keep = slum > 28
        dest[keep] = sprite[keep]
        arr[sy0p:sy1p, new_sx0:new_sx0 + tw] = dest
        leftmost = min(leftmost, new_sx0)
    if leftmost - x0 > 8:
        arr[y0 + 4:y1 - 4, x0 + 2:leftmost - 2] = plate_fill
    return arr


def merc_lat(y: float) -> float:
    return math.degrees(math.atan(math.sinh(y / 6378137.0)))


def fetch_dark_basemap(extent, out_w: int, out_h: int) -> np.ndarray:
    """extent is (west, south, east, north) in Web Mercator."""
    west, south, east, north = extent
    lat = merc_lat((south + north) / 2.0)
    z = int(min(15, max(8, math.ceil(
        math.log2(156543.03 * math.cos(math.radians(lat)) * out_w / max(east - west, 1.0))
    ))))
    img = e = last_err = None
    for src in TILE_SOURCES:
        name = getattr(src, "name", None) or src.get("name", src)
        for attempt in range(1, 4):
            try:
                print(f"    tiles {name} z={z} attempt {attempt}", flush=True)
                img, e = ctx.bounds2img(
                    west, south, east, north,
                    zoom=z, source=src, ll=False,
                    max_retries=4, wait=1.5, timeout=(30, 90),
                )
                last_err = None
                break
            except Exception as err:
                last_err = err
                print(f"    tiles {name} attempt {attempt} failed: {err}", flush=True)
                time.sleep(1.5 * attempt)
        if img is not None:
            break
    if img is None:
        raise RuntimeError(f"basemap tiles failed") from last_err
    # e is matplotlib extent (left, right, bottom, top) = (west, east, south, north).
    ret_w, ret_e, ret_s, ret_n = e
    gray = img[..., :3].astype(float) @ np.array([0.299, 0.587, 0.114])
    dark = (255 - gray) * 0.20 + 26
    dark = np.stack([dark.clip(0, 255)] * 3, axis=-1).astype(np.uint8)
    ih, iw = dark.shape[:2]
    # Crop to the requested extent, then resize.
    px = iw / (ret_e - ret_w)
    py = ih / (ret_n - ret_s)
    c0 = int(round((west - ret_w) * px))
    c1 = int(round((east - ret_w) * px))
    r0 = int(round((ret_n - north) * py))
    r1 = int(round((ret_n - south) * py))
    c0, r0 = max(0, c0), max(0, r0)
    c1, r1 = min(iw, c1), min(ih, r1)
    if c1 <= c0 or r1 <= r0:
        crop = dark
    else:
        crop = dark[r0:r1, c0:c1]
    return np.array(Image.fromarray(crop).resize((out_w, out_h), Image.Resampling.BILINEAR))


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
        view["serpentine_left"] = old["serpentine_left"]
        view["serpentine_left_frac"] = round(
            (old["serpentine_left"] - view["extent"][0]) / (view["extent"][2] - view["extent"][0]), 4
        )
    if old.get("fence_frac") is not None:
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




def loose_coil_mask(arr: np.ndarray) -> np.ndarray:
    """Gold/bronze traces including darker U-turn antialiasing, not red fences."""
    r, g, b = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]
    return (r > 80) & (g > 40) & (r + 8 >= g) & (r > b + 20) & (g > b)




def lift_coils_above_plate(arr: np.ndarray, air: int = 24) -> np.ndarray:
    """Slide coil legs and U-turns up so they sit above the legend plate.

    The plate and the full car (left of the plate from the plate top down)
    stay put. Leftover U-turn fragments that overlapped the car are wiped
    as small gold components; the car blob itself is not touched.
    """
    plate = find_plate(arr)
    if plate is None:
        return arr
    px0, py0, px1, py1 = plate
    h, w = arr.shape[:2]
    gold = gold_mask(arr)
    ys, xs = np.where(gold)
    if len(xs) == 0:
        return arr
    cx0 = max(0, int(xs.min()) - 8)
    # Full car, from the plate top down — includes the roof, so it is not
    # lifted with the coils.
    car_x0, car_x1 = max(0, px0 - 280), px0
    car_y0, car_y1 = py0, min(h, py1 + 16)

    protected = np.zeros((h, w), dtype=bool)
    protected[py0:py1, px0:px1] = True
    protected[car_y0:car_y1, car_x0:car_x1] = True

    gray = arr.mean(axis=2)
    lit = gray > 45
    lit[:, :cx0] = False
    lit[:max(0, py0 - 80), :] = False
    lit[min(h, py1 + 30):, :] = False
    lit[protected] = False
    lys, lxs = np.where(lit)
    if len(lys) == 0:
        lys, lxs = ys, xs
    coil_bottom = int(lys.max()) + 1
    coil_top = int(ys.min())
    shift = coil_bottom - (py0 - air)
    # Keep at least MIN_PAD of canvas above the shifted coil tops.
    max_shift = coil_top - MIN_PAD
    if shift > max_shift:
        shift = max(0, max_shift)
    if shift <= 0:
        return arr
    cy0 = max(0, coil_top - 6)
    cy1 = min(h, coil_bottom + 6)
    cx1 = w
    sprite = arr[cy0:cy1, cx0:cx1].copy()
    prot_local = protected[cy0:cy1, cx0:cx1]
    midy = (cy0 + min(cy1, py0)) // 2
    fill = sample_basemap_color(arr, (max(0, cx0 - 120), max(0, midy - 40), cx0, min(h, midy + 40)))
    out = arr.copy()
    src_fill = np.zeros((h, w), dtype=bool)
    src_fill[cy0:cy1, cx0:cx1] = True
    src_fill &= ~protected
    out[src_fill] = fill
    dest_y0 = cy0 - shift
    if dest_y0 < 0:
        return arr
    sh = cy1 - cy0
    dest = out[dest_y0:dest_y0 + sh, cx0:cx1]
    if dest.shape[:2] != (sh, cx1 - cx0):
        return arr
    dest_prot = protected[dest_y0:dest_y0 + sh, cx0:cx1]
    take = ~prot_local & ~dest_prot
    dest[take] = sprite[take]
    out[dest_y0:dest_y0 + sh, cx0:cx1] = dest

    # Wipe leftover U-turn fragments on/above the car. Keep the largest
    # gold component in the car box (the car); fill smaller ones.
    region = np.zeros((h, w), dtype=bool)
    region[max(0, py0 - 10):car_y1, car_x0:car_x1] = True
    leftover = loose_coil_mask(out) & region
    labeled, nlab = ndimage.label(leftover)
    if nlab:
        sizes = ndimage.sum(leftover, labeled, index=range(1, nlab + 1))
        if np.ndim(sizes) == 0:
            sizes = [int(sizes)]
        biggest = int(np.argmax(sizes)) + 1
        wipe = leftover & (labeled != biggest)
        wipe = ndimage.binary_dilation(wipe, iterations=1)
        wipe &= region
        # Never wipe the largest component (the car body).
        wipe[labeled == biggest] = False
        if wipe.any():
            out[wipe] = fill
            print(f"    wiped {int(wipe.sum())} leftover U-turn px (kept car component {int(sizes[biggest-1])} px)")
    # U-turns that touched the car stay in the car component. Wipe the
    # band above the roof (first wide solid gold row) only.
    loose = loose_coil_mask(out)
    roof = py0 + 28
    for y in range(py0, min(car_y1, py0 + 80)):
        row = loose[y, car_x0:car_x1]
        longest = cur = 0
        for v in row:
            if v:
                cur += 1
                if cur > longest:
                    longest = cur
            else:
                cur = 0
        if longest >= 70:
            roof = y
            break
    band = loose.copy()
    band[:, :car_x0] = False
    band[:, car_x1:] = False
    band[:max(0, py0 - 8), :] = False
    band[roof:, :] = False
    if band.any():
        band = ndimage.binary_dilation(band, iterations=1)
        band[:, :car_x0] = False
        band[:, car_x1:] = False
        band[roof:, :] = False
        out[band] = fill
        print(f"    wiped {int(band.sum())} roof-band leftover px (roof y={roof})")
    print(f"    lifted coils by {shift}px (bottom {coil_bottom} -> {coil_bottom - shift}, plate top {py0})")
    return out


def pad_to_aspect(arr: np.ndarray, old_view: dict):
    """Pad with real basemap so the PNG has TARGET_INNER_AR and even min pad."""
    x0, y0, x1, y1 = content_bbox(arr)
    h, w = arr.shape[:2]
    cw, ch = x1 - x0, y1 - y0
    pad = MIN_PAD
    # Desired window around content.
    need_w = cw + 2 * pad
    need_h = ch + 2 * pad
    # Grow to the target aspect without shrinking either side below min pad.
    if need_w / need_h > TARGET_INNER_AR:
        need_h = int(round(need_w / TARGET_INNER_AR))
    else:
        need_w = int(round(need_h * TARGET_INNER_AR))
    # Centre the extra beyond the min pad.
    extra_x = need_w - cw
    extra_y = need_h - ch
    pl = extra_x // 2
    pr = extra_x - pl
    pt = extra_y // 2
    pb = extra_y - pt
    # Window in source coordinates (may extend past the image).
    sx0, sy0 = x0 - pl, y0 - pt
    sx1, sy1 = x1 + pr, y1 + pb
    out_w, out_h = sx1 - sx0, sy1 - sy0
    # New geographic extent.
    new_view_preview = update_view(old_view, sx0, sy0, out_w, out_h)
    ext = new_view_preview["extent"]  # [w, s, e, n] if stored as x0,y0,x1,y3
    print(f"    canvas {out_w}x{out_h} ar={out_w/out_h:.4f}  min-pad LRTB=({pl},{pr},{pt},{pb})  fetch basemap")
    bg = fetch_dark_basemap((ext[0], ext[1], ext[2], ext[3]), out_w, out_h)
    # Paste the source image at its offset.
    dx, dy = -sx0, -sy0  # where source (0,0) lands in the output
    # Clip paste
    src_x0, src_y0 = max(0, -dx), max(0, -dy)
    dst_x0, dst_y0 = max(0, dx), max(0, dy)
    src_x1, src_y1 = min(w, out_w - dx), min(h, out_h - dy)
    dst_x1, dst_y1 = dst_x0 + (src_x1 - src_x0), dst_y0 + (src_y1 - src_y0)
    bg[dst_y0:dst_y1, dst_x0:dst_x1] = arr[src_y0:src_y1, src_x0:src_x1]
    return bg, sx0, sy0, out_w, out_h


def src_path(stem: str) -> Path:
    p = GEOF / f"{stem}{SRC_SUFFIX}"
    if not p.exists():
        raise SystemExit(f"missing {p}")
    return p


def main():
    views = json.loads(VIEW_PATH.read_text())
    stems = [s for s in sys.argv[1:] if not s.startswith("-")] or list(STEMS)
    for stem in stems:
        src = src_path(stem)
        arr = np.array(Image.open(src).convert("RGB"))
        print(f"{stem}: source {arr.shape[1]}x{arr.shape[0]}", flush=True)
        if stem in ("miami", "orlando"):
            arr = erase_stray_coils(arr)
        # Widen coils if the eventual png width (after AR pad) would put
        # on-screen pitch under 10px. For wide cities png_w stays ~source_w.
        x0, y0, x1, y1 = content_bbox(arr)
        cw, ch = x1 - x0, y1 - y0
        need_w = cw + 2 * MIN_PAD
        need_h = ch + 2 * MIN_PAD
        if need_w / need_h > TARGET_INNER_AR:
            out_w_est = need_w
        else:
            out_w_est = int(round(need_h * TARGET_INNER_AR))
        cur = median_pitch(arr)
        if cur is not None:
            screen = cur * SCREEN_INNER_W / out_w_est
            print(f"    pitch now {cur:.1f}px  est png_w={out_w_est}  screen@1280={screen:.1f}px")
            if screen < MIN_SCREEN_PITCH:
                # Because we keep png width for wide cities, raise baked pitch
                # to MIN_SCREEN_PITCH * out_w_est / SCREEN_INNER_W.
                need = MIN_SCREEN_PITCH * out_w_est / SCREEN_INNER_W
                print(f"    widening coils to baked ~{need:.1f}px")
                arr = widen_coils(arr, need)
                cur2 = median_pitch(arr)
                print(f"    pitch after widen {cur2}")
        if stem == "miami":
            arr = inset_legend_c(arr)
        key = stem if stem in views else ("austin-2026-11-09" if "austin" in stem else stem)
        if key not in views:
            raise SystemExit(f"no map_view for {key}")
        padded, ox, oy, nw, nh = pad_to_aspect(arr, views[key])
        if stem in ("miami", "orlando"):
            padded = lift_coils_above_plate(padded, air=24)
        dest = GEOF / f"{stem}{OUT_SUFFIX}"
        Image.fromarray(padded).save(dest, optimize=True)
        new_view = update_view(views[key], ox, oy, nw, nh)
        views[key] = new_view
        if key == "austin-2026-11-09" and "austin" in views:
            views["austin"] = dict(new_view)
        # verify pads and pitch
        cx0, cy0, cx1, cy1 = content_bbox(padded)
        pads = (cx0, nw - cx1, cy0, nh - cy1)
        pitch = median_pitch(padded)
        screen = (pitch * SCREEN_INNER_W / nw) if pitch else None
        print(f"    wrote {dest.name} {nw}x{nh} ar={nw/nh:.4f}  content-pad LRTB={pads}  pitch={pitch} screen={screen}")
    VIEW_PATH.write_text(json.dumps(views, indent=2) + "\n")
    print("updated", VIEW_PATH)


if __name__ == "__main__":
    main()
