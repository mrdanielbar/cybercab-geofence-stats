#!/usr/bin/env python3
"""v4.19 card maps: new files only. Crop clean v4.15 fence+roads, redraw
a single-stroke serpentine and car, pad to the shared 1.417 frame.

  python3 geofences/scripts/render_city_v419.py --all
  python3 geofences/scripts/render_city_v419.py miami

Never overwrites v4.18 or earlier. Pass --force to redo a v4.19 file.
"""
from __future__ import annotations

import json, math, sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "geofences"
CARDS = ROOT / "geofences" / "data" / "cards.json"
VIEW415 = Path("/tmp/v415-map_view.json")
CUTOUT = ROOT / "assets" / "cybercab-cutout.png"
FONT = Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf")
FONT_B = Path("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf")

VERSION = "v4.19"
SUFFIX = f"-geofence-{VERSION}.png"
TARGET_AR = 754 / 532
SCREEN_W = 754
# 2x the 1280 inner box so 21.6 px pitch ≈ 10.8 px on screen.
CANVAS_H = 1064
CANVAS_W = int(round(CANVAS_H * TARGET_AR))  # 1508

CYBERCAB_RANGE_MI = 279.0
CYBERCAB_LABEL = "Cybercab range (est.)"
BAR_PX = 11.0
RADIUS_PX = 9.0
PITCH_PX = 21.6
TINY_AIR = 10.0
CAB_W = 108  # live v4.15/v4.18 source width; never upscale the 943px cutout
BOT_BAND = 120
GOLD = "#C4AB8C"
GOLD_OUTLINE = "#1a1208"
WIDE_AR = 1.15  # mercator bbox aspect; Miami definitely, others if any

# Orlando is handled as "v4.15 + shift fence up", not the horizontal strip.
HORIZONTAL_SLUGS = {"miami"}


def miles_to_merc(miles, lat):
    return miles * 1609.344 / math.cos(math.radians(lat))


def merc_lat(y):
    # EPSG:3857 y -> lat
    return math.degrees(math.atan(math.sinh(y / 6378137.0)))


def fmt_run_count(n):
    if n is None:
        return ""
    if abs(n - round(n)) < 0.05:
        return f"×{int(round(n))} runs"
    return f"×{n:.1f} runs"


def load_json(p):
    return json.loads(Path(p).read_text())


def card_jobs():
    cards = load_json(CARDS)
    return [(c["slug"], c["card_stem"]) for c in cards["cities"]]


def src_png(stem, slug):
    p = OUT / f"{stem}-geofence-v4.15.png"
    if p.exists():
        return p
    p = OUT / f"{slug}-geofence-v4.15.png"
    return p


def gold_mask(arr):
    r, g, b = arr[..., 0], arr[..., 1], arr[..., 2]
    # rose-gold / copper bar; keep out pink roads and pale labels
    return (r > 110) & (g > 70) & (b < 170) & (r > g + 15) & (r > b + 20) & ((r.astype(int) + g + b) > 260)


def wipe_leftover_gold(arr, bg, radius=4):
    """Erase leftover v4.15 car/coil gold from a fence crop (dilated)."""
    mask = gold_mask(arr)
    if not mask.any():
        return arr
    h, w = mask.shape
    padded = np.pad(mask, radius, constant_values=False)
    dil = np.zeros_like(mask)
    r2 = radius * radius
    for dy in range(-radius, radius + 1):
        for dx in range(-radius, radius + 1):
            if dy * dy + dx * dx <= r2:
                dil |= padded[radius + dy:radius + dy + h, radius + dx:radius + dx + w]
    out = arr.copy()
    out[dil] = bg
    return out


def coil_cut_x(arr, frac):
    """Cut just left of the v4.15 coil. Trust map_view frac; only nudge if a
    *tall* gold stack sits right next to that guess (never chase red roads)."""
    h, w = arr.shape[:2]
    guess = int(round(frac * w)) if frac else int(w * 0.72)
    mask = gold_mask(arr)
    # A serpent column is gold over a large share of the height, near `guess`.
    lo, hi = max(0, guess - 36), min(w, guess + 12)
    cov = mask.mean(axis=0)
    tall = np.where((cov[lo:hi] > 0.20))[0]
    if len(tall):
        guess = lo + int(tall[0])
    return max(40, min(w - 20, guess - 8))


def sample_basemap(arr, cut_x=None):
    h, w = arr.shape[:2]
    bands = []
    bands.append(arr[:16, :, :3])
    bands.append(arr[-16:, :, :3])
    bands.append(arr[:, :16, :3])
    if cut_x:
        bands.append(arr[:, max(0, cut_x - 16):cut_x, :3])
    pix = np.concatenate([b.reshape(-1, 3) for b in bands], axis=0)
    # drop near-white labels and near-gold
    keep = (pix.max(axis=1) < 180) & (pix[:, 0] < pix[:, 1] + 30)
    if keep.any():
        pix = pix[keep]
    return tuple(int(x) for x in np.median(pix, axis=0))


def fillet_polyline(xs, ys, radius, n_arc=22):
    xs = np.asarray(xs, dtype=float)
    ys = np.asarray(ys, dtype=float)
    if len(xs) < 3 or radius <= 0:
        return xs, ys
    out_x, out_y = [xs[0]], [ys[0]]
    for i in range(1, len(xs) - 1):
        p0 = np.array([xs[i - 1], ys[i - 1]])
        p1 = np.array([xs[i], ys[i]])
        p2 = np.array([xs[i + 1], ys[i + 1]])
        u, v = p1 - p0, p2 - p1
        lu, lv = float(np.hypot(*u)), float(np.hypot(*v))
        if lu < 1e-9 or lv < 1e-9:
            continue
        u /= lu
        v /= lv
        det = u[0] * v[1] - u[1] * v[0]
        turn = math.atan2(det, float(np.clip(np.dot(u, v), -1.0, 1.0)))
        if abs(turn) < 1e-6:
            out_x.append(p1[0]); out_y.append(p1[1])
            continue
        half = abs(turn) / 2.0
        offset = min(radius / max(math.tan(half), 1e-9), lu * 0.49, lv * 0.49)
        r = offset * math.tan(half)
        start = p1 - u * offset
        end = p1 + v * offset
        n_in = np.array([-u[1], u[0]])
        sign = 1.0 if turn > 0 else -1.0
        center = start + n_in * sign * r
        a0 = math.atan2(start[1] - center[1], start[0] - center[0])
        a1 = math.atan2(end[1] - center[1], end[0] - center[0])
        if sign > 0 and a1 <= a0:
            a1 += 2 * math.pi
        if sign < 0 and a1 >= a0:
            a1 -= 2 * math.pi
        for ang in np.linspace(a0, a1, n_arc + 1)[:-1]:
            out_x.append(center[0] + r * math.cos(ang))
            out_y.append(center[1] + r * math.sin(ang))
        out_x.append(end[0]); out_y.append(end[1])
    out_x.append(xs[-1]); out_y.append(ys[-1])
    return np.asarray(out_x), np.asarray(out_y)


def tight_serpentine(x0, y_lo, y_hi, total, pitch, min_last_frac=0.22):
    H = y_hi - y_lo
    if H <= 1e-6 or pitch <= 1e-6 or total <= 0:
        return None
    k1 = max(1, int(math.ceil((total - H) / (H + pitch) - 1e-12)))
    last = total - k1 * (H + pitch)
    if last > H + 1e-6:
        k1 += 1
        last = total - k1 * (H + pitch)
    if last <= 1e-9:
        if k1 <= 1:
            return None
        k1 -= 1
        last = total - k1 * (H + pitch)
    min_last = min_last_frac * H
    if last < min_last * 0.45:
        # drop the stub
        k, k1_full, last, n_runs = k1, k1, H, float(k1)
        last_is_full = True
    elif last < min_last:
        last = min_last
        k, k1_full, n_runs = k1 + 1, k1, k1 + last / H
        last_is_full = False
    else:
        k, k1_full, n_runs = k1 + 1, k1, k1 + last / H
        last_is_full = abs(last - H) < 1e-6
    xs, ys = [x0], [y_hi]
    going_down = True
    x = x0
    for i in range(k):
        Hi = H if (i < k1_full or last_is_full) else last
        y_end = (y_hi - Hi) if going_down else (y_lo + Hi)
        xs.append(x); ys.append(y_end)
        if i < k - 1:
            x = x + pitch
            xs.append(x); ys.append(y_end)
            going_down = not going_down
    length = sum(math.hypot(xs[i + 1] - xs[i], ys[i + 1] - ys[i]) for i in range(len(xs) - 1))
    return {
        "xs": np.array(xs), "ys": np.array(ys), "length": length,
        "n_runs": n_runs, "H": H, "width": (k - 1) * pitch,
        "x0": x0, "y_lo": y_lo, "y_hi": y_hi, "pitch": pitch, "k": k,
    }


def flip_horizontal(fitted):
    out = dict(fitted)
    out["xs"], out["ys"] = np.array(fitted["ys"]), np.array(fitted["xs"])
    return out


def draw_serpent_overlay(w, h, xs, ys, dpi=100):
    """Transparent RGBA overlay, pixel coordinates, y down."""
    fig = plt.figure(figsize=(w / dpi, h / dpi), dpi=dpi, facecolor="none")
    ax = fig.add_axes([0, 0, 1, 1], facecolor="none")
    ax.set_xlim(0, w)
    ax.set_ylim(h, 0)
    ax.set_axis_off()
    fx, fy = fillet_polyline(xs, ys, RADIUS_PX, n_arc=22)
    def lw(px):
        return px * 72.0 / dpi
    ax.plot(fx, fy, color=GOLD_OUTLINE, lw=lw(BAR_PX + 1.6),
            solid_capstyle="round", solid_joinstyle="round", zorder=1, clip_on=False)
    ax.plot(fx, fy, color=GOLD, lw=lw(BAR_PX),
            solid_capstyle="round", solid_joinstyle="round", zorder=2, clip_on=False)
    fig.canvas.draw()
    buf = np.asarray(fig.canvas.buffer_rgba())
    plt.close(fig)
    # canvas is dpi*figsize; should be exactly w x h
    im = Image.fromarray(buf)
    if im.size != (w, h):
        im = im.resize((w, h), Image.Resampling.BILINEAR)
    return im


def load_cab():
    im = Image.open(CUTOUT).convert("RGBA")
    src_w, src_h = im.size
    w = min(CAB_W, src_w)
    h = int(round(w * src_h / src_w))
    return im.resize((w, h), Image.Resampling.LANCZOS)


def font(size, bold=False):
    p = FONT_B if bold and FONT_B.exists() else FONT
    return ImageFont.truetype(str(p), size)


def draw_caption(canvas, box, n_runs, mid_align="h"):
    """Two-line label centered under the serpentine midpoint. The car sits
    to the left of the text and is excluded from the centering. Font is
    30% smaller than the live 15.75 pt (~22 px) label; car stays 108 px wide.
    """
    cab = load_cab()
    line1 = CYBERCAB_LABEL
    line2 = fmt_run_count(n_runs)
    fs = 15  # 22 px live × 0.70
    f1 = font(fs, bold=False)
    f2 = font(fs, bold=True)
    tmp = Image.new("RGBA", (10, 10), (0, 0, 0, 0))
    d = ImageDraw.Draw(tmp)
    w1 = d.textbbox((0, 0), line1, font=f1)[2]
    w2 = d.textbbox((0, 0), line2, font=f2)[2]
    text_w = max(w1, w2)
    lh = fs + 2
    text_h = lh + 4 + lh
    gap = 8
    x0, y0, x1, y1 = [float(v) for v in box]
    mid_x = (x0 + x1) / 2.0
    # Text block is centered on the serpent; car is to the left of it.
    tx = int(round(mid_x - text_w / 2.0))
    gy = int(y1 + 10)
    group_h = max(cab.size[1], text_h + 8)
    if gy + group_h > canvas.size[1] - 6:
        gy = canvas.size[1] - 6 - group_h
    # Clamp the text only if it would clip the canvas; never shift it
    # sideways to make room for the car (car is excluded from centering).
    tx = max(6, min(tx, canvas.size[0] - 6 - text_w))
    gx = tx - gap - cab.size[0]
    if gx < 6:
        gx = 6
    if gx + cab.size[0] + 2 > tx:
        gx = max(6, tx - cab.size[0] - 2)
    ty = gy + (group_h - text_h) // 2
    plate = Image.new("RGBA", (text_w + 14, text_h + 10), (0, 0, 0, 140))
    canvas.paste(plate, (tx - 7, ty - 5), plate)
    canvas.paste(cab, (gx, gy + (group_h - cab.size[1]) // 2), cab)
    draw = ImageDraw.Draw(canvas)
    draw.text((tx, ty), line1, font=f1, fill=(255, 255, 255, 255))
    draw.text((tx, ty + lh + 4), line2, font=f2, fill=(255, 255, 255, 255))
    return (min(gx, tx), gy, max(gx + cab.size[0], tx + text_w), gy + group_h)


def draw_scale_bar(canvas, cx, y, length_px, label="5 mi"):
    """Classic map scale: segmented hollow/filled bar, end ticks, larger
    label *below* the bar. `cx` is the bar's horizontal center, `y` its top."""
    length_px = int(round(length_px))
    if length_px < 24:
        return
    x0 = int(round(cx - length_px / 2.0))
    x1 = x0 + length_px
    y = int(y)
    # stay on canvas
    if x0 < 8:
        x1 -= x0 - 8
        x0 = 8
    if x1 > canvas.size[0] - 8:
        x0 -= (x1 - (canvas.size[0] - 8))
        x1 = canvas.size[0] - 8
    bar_h = 8
    tick = 6
    draw = ImageDraw.Draw(canvas)
    # outline + two alternating segments (filled | hollow)
    mid = (x0 + x1) // 2
    # filled left half
    draw.rectangle([x0, y, mid, y + bar_h], fill=(255, 255, 255), outline=(255, 255, 255))
    # hollow right half
    draw.rectangle([mid, y, x1, y + bar_h], fill=None, outline=(255, 255, 255), width=2)
    # end ticks (bounds) and a mid tick
    for x in (x0, mid, x1):
        draw.line([(x, y - tick), (x, y + bar_h + tick)], fill=(255, 255, 255), width=2)
    fs = 20  # larger than the previous 17 pt scale label, and below the bar
    f = font(fs, bold=False)
    tw = draw.textbbox((0, 0), label, font=f)[2]
    tx = int(round((x0 + x1) / 2 - tw / 2))
    ty = y + bar_h + tick + 4
    # dark hairline plate so the type holds on the basemap
    pad = 3
    plate = Image.new("RGBA", (tw + pad * 2, fs + pad * 2), (0, 0, 0, 120))
    canvas.paste(plate, (tx - pad, ty - pad), plate)
    draw = ImageDraw.Draw(canvas)
    draw.text((tx, ty), label, font=f, fill=(255, 255, 255, 255))


def content_bbox(arr, bg, tol=18):
    diff = np.abs(arr[..., :3].astype(int) - np.array(bg)[None, None, :]).sum(axis=2)
    mask = diff > tol
    # also treat colorful roads/fence as content
    ys, xs = np.where(mask)
    if len(xs) == 0:
        return 0, 0, arr.shape[1], arr.shape[0]
    return int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1


def write_map_view(slug, stem, rec):
    path = ROOT / "geofences" / "data" / "map_view.json"
    data = load_json(path) if path.exists() else {}
    data[slug] = rec
    if stem != slug:
        data[stem] = dict(rec)
    path.write_text(json.dumps(data, indent=2) + "\n")


def render_one(slug, stem, views, force=False):
    dest = OUT / f"{stem}{SUFFIX}"
    if dest.exists() and not force:
        print(f"skip existing {dest.name} (pass --force to redo)", flush=True)
        return dest
    src_path = src_png(stem, slug)
    if not src_path.exists():
        raise FileNotFoundError(src_path)
    view = views.get(stem) or views.get(slug) or {}
    src = Image.open(src_path).convert("RGB")
    arr = np.array(src)
    sh, sw = arr.shape[:2]
    frac = float(view.get("serpentine_left_frac") or 0.7)
    cut = coil_cut_x(arr, frac)
    fence = arr[:, :cut, :]
    bg = sample_basemap(arr, cut)
    ext = view.get("extent")
    if not ext:
        raise RuntimeError(f"no v4.15 extent for {slug}")
    # mpp of the original v4.15 pixels
    mpp0 = (float(ext[2]) - float(ext[0])) / sw
    lat = merc_lat((float(ext[1]) + float(ext[3])) / 2.0)
    total0 = miles_to_merc(CYBERCAB_RANGE_MI, lat) / mpp0  # path length in v4.15 pixels

    # Drop the v4.15 bottom annotation band so we can redraw a classic scale.
    old_band = 128
    fence_body = fence[:max(40, sh - old_band), :]
    fence_body = wipe_leftover_gold(fence_body, bg, radius=5)
    cx0, cy0, cx1, cy1 = content_bbox(fence_body, bg)
    pad = 16
    cx0, cy0 = max(0, cx0 - pad), max(0, cy0 - pad)
    cx1, cy1 = min(cut, cx1 + pad), min(fence_body.shape[0], cy1 + pad)
    fence_c = wipe_leftover_gold(fence_body[cy0:cy1, cx0:cx1], bg, radius=4)
    fw, fh = fence_c.shape[1], fence_c.shape[0]

    layout = "horizontal" if (slug in HORIZONTAL_SLUGS) else "vertical"
    # canvas: prefer 1508x1064; for orlando keep a bit more width if useful
    W, H = CANVAS_W, CANVAS_H
    canvas = Image.new("RGB", (W, H), bg)

    pitch = max(PITCH_PX, 10.0 * W / SCREEN_W)
    half = BAR_PX / 2 + 0.8

    if layout == "horizontal":
        # Leave a strip tall enough for rounded U-turns at >=10 px screen pitch
        # plus a caption band under the last run.
        CAPTION_ROOM = 90
        SCALE_GAP = 52
        SIDE_AIR = 28
        min_strip = int((8 * pitch) + BAR_PX + 2 * TINY_AIR + 20) + SCALE_GAP + CAPTION_ROOM
        max_fence_h = H - min_strip - 16
        max_fence_w = W - 24
        s = min(max_fence_w / fw, max_fence_h / fh)
        nw, nh = int(fw * s), int(fh * s)
        fence_im = Image.fromarray(fence_c).resize((nw, nh), Image.Resampling.LANCZOS)
        fx = (W - nw) // 2
        fy = 16
        canvas.paste(fence_im, (fx, fy))
        scale_px = (5.0 / CYBERCAB_RANGE_MI) * total0 * s
        draw_scale_bar(canvas, fx + nw / 2, fy + nh + 6, scale_px, "5 mi")
        total = total0 * s
        strip_top = fy + nh + SCALE_GAP
        y0 = strip_top + half + TINY_AIR

        def run_span(fx_, nw_):
            # Same thin air both sides; serpent block centered under the fence.
            left = max(SIDE_AIR, fx_)
            right = min(W - SIDE_AIR, fx_ + nw_)
            if right - left < 200:
                left, right = SIDE_AIR, W - SIDE_AIR
            return left + half, right - half

        x_lo, x_hi = run_span(fx, nw)
        fitted_v = tight_serpentine(y0, x_lo, x_hi, total, pitch)
        if not fitted_v:
            raise RuntimeError(f"horizontal pack failed for {slug}")
        fitted = flip_horizontal(fitted_v)
        # If the stack plus caption would clip, shrink the fence and retry.
        y_max = float(fitted["ys"].max()) + half + TINY_AIR
        if y_max > H - CAPTION_ROOM:
            overflow = y_max - (H - CAPTION_ROOM)
            s2 = s * max(0.6, (nh - overflow) / max(nh, 1))
            nw, nh = int(fw * s2), int(fh * s2)
            canvas = Image.new("RGB", (W, H), bg)
            fence_im = Image.fromarray(fence_c).resize((nw, nh), Image.Resampling.LANCZOS)
            fx = (W - nw) // 2
            fy = 16
            canvas.paste(fence_im, (fx, fy))
            total = total0 * s2
            s = s2
            scale_px = (5.0 / CYBERCAB_RANGE_MI) * total0 * s
            draw_scale_bar(canvas, fx + nw / 2, fy + nh + 6, scale_px, "5 mi")
            strip_top = fy + nh + SCALE_GAP
            y0 = strip_top + half + TINY_AIR
            x_lo, x_hi = run_span(fx, nw)
            fitted_v = tight_serpentine(y0, x_lo, x_hi, total, pitch)
            if not fitted_v:
                raise RuntimeError(f"horizontal pack retry failed for {slug}")
            fitted = flip_horizontal(fitted_v)
        overlay = draw_serpent_overlay(W, H, fitted["xs"], fitted["ys"])
        canvas = canvas.convert("RGBA")
        canvas.alpha_composite(overlay)
        canvas = canvas.convert("RGB")
        # Caption mid is the full-run span (y_lo/y_hi before the flip), not
        # the leftover short stub, so the label sits under the serpent center.
        box = (float(fitted_v["y_lo"]) - half, float(fitted["ys"].min()) - half,
               float(fitted_v["y_hi"]) + half, float(fitted["ys"].max()) + half)
        draw_caption(canvas, box, fitted["n_runs"], mid_align="h")
        used_s = s
    else:
        # Vertical coil to the right of the fence. For Orlando, shift the
        # geofence up toward the vertical center of the taller 1.417 frame.
        # First place the fence as large as we can, leaving right room for the coil
        # and a bottom band for the mid-aligned (centered-under) caption.
        right_room = 28 * pitch  # plenty; we'll tighten after fit
        s = min((W - 80 - 8 * pitch) / fw, (H - BOT_BAND - 16) / fh)
        s = min(s, 1.35)
        nw, nh = int(fw * s), int(fh * s)
        fence_im = Image.fromarray(fence_c).resize((nw, nh), Image.Resampling.LANCZOS)
        fx = 16
        if slug == "orlando":
            # shift up toward center: vertically center the fence in the frame
            fy = max(16, (H - BOT_BAND - nh) // 2)
        else:
            # sit the fence in the upper-left, leaving the bottom band clear
            fy = 16
            if fy + nh > H - BOT_BAND:
                fy = max(12, H - BOT_BAND - nh)
        canvas.paste(fence_im, (fx, fy))
        scale_px = (5.0 / CYBERCAB_RANGE_MI) * total0 * s
        draw_scale_bar(canvas, fx + nw / 2, fy + nh + 6, scale_px, "5 mi")
        total = total0 * s
        x0 = fx + nw + 22 + half
        y_lo = 16 + half + TINY_AIR
        y_hi = H - BOT_BAND - half - TINY_AIR
        if y_hi <= y_lo + 40:
            y_hi = H - 20 - half
            y_lo = 16 + half
        fitted = tight_serpentine(x0, y_lo, y_hi, total, pitch)
        if not fitted:
            raise RuntimeError(f"vertical pack failed for {slug}")
        # if the coil runs off the right, nudge left or shrink
        coil_right = x0 + fitted["width"] + half + 16
        if coil_right > W - 8:
            shift = coil_right - (W - 8)
            x0 = x0 - shift
            if x0 < fx + nw + 12:
                # shrink fence a bit
                s *= 0.92
                nw, nh = int(fw * s), int(fh * s)
                canvas = Image.new("RGB", (W, H), bg)
                fence_im = Image.fromarray(fence_c).resize((nw, nh), Image.Resampling.LANCZOS)
                if slug == "orlando":
                    fy = max(16, (H - BOT_BAND - nh) // 2)
                canvas.paste(fence_im, (fx, fy))
                scale_px = (5.0 / CYBERCAB_RANGE_MI) * total0 * s
                draw_scale_bar(canvas, fx + nw / 2, fy + nh + 6, scale_px, "5 mi")
                total = total0 * s
                x0 = fx + nw + 22 + half
            fitted = tight_serpentine(x0, y_lo, y_hi, total, pitch)
            if not fitted:
                raise RuntimeError(f"vertical pack retry failed for {slug}")
        overlay = draw_serpent_overlay(W, H, fitted["xs"], fitted["ys"])
        canvas = canvas.convert("RGBA")
        canvas.alpha_composite(overlay)
        canvas = canvas.convert("RGB")
        xs, ys = fitted["xs"], fitted["ys"]
        box = (float(xs.min()) - half, float(ys.min()) - half,
               float(xs.max()) + half, float(ys.max()) + half)
        # mid-align: center the caption on the serpent (horizontally under it)
        # Place the box's y1 at the bottom of the coil so caption sits under and centered.
        draw_caption(canvas, box, fitted["n_runs"], mid_align="h")
        used_s = s

    dest.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(dest, optimize=True)
    rec = {
        "extent": [float(ext[0]), float(ext[1]), float(ext[2]), float(ext[3])],
        "serpentine_left": None,
        "serpentine_left_frac": None,
        "labels": view.get("labels") or [],
        "map_w": W, "map_h": H, "fig_w": W, "fig_h": H,
        "map_x": 0, "map_y": 0,
        "aspect": round(W / H, 4),
        "layout": layout,
        "n_runs": round(float(fitted["n_runs"]), 2),
        "scale_vs_v415": round(float(used_s), 4),
        "source": src_path.name,
    }
    write_map_view(slug, stem, rec)
    print(
        f"wrote {dest.name} {W}x{H} {layout} {fmt_run_count(fitted['n_runs'])} "
        f"s={used_s:.3f} cut={cut} {dest.stat().st_size}",
        flush=True,
    )
    return dest


def main():
    views = load_json(VIEW415)
    force = "--force" in sys.argv
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    jobs = card_jobs()
    if args and "--all" not in sys.argv:
        wanted = set(args)
        jobs = [j for j in jobs if j[0] in wanted or j[1] in wanted]
        if not jobs:
            jobs = [(a, a) for a in args]
    seen = set()
    uniq = []
    for slug, stem in jobs:
        if stem in seen:
            continue
        seen.add(stem)
        uniq.append((slug, stem))
    for slug, stem in uniq:
        render_one(slug, stem, views, force=force)


if __name__ == "__main__":
    main()
