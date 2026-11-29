#!/usr/bin/env python3
"""Tight-crop Tampa and Miami v4.15 maps so the serpentine is ~1.1× the fence height."""
from __future__ import annotations
import json
import shutil
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageChops

ROOT = Path("/workspace/cybercab-geofence-stats")
GEOF = ROOT / "geofences"
VIEW_PATH = GEOF / "data" / "map_view.json"
CUTOUT = ROOT / "assets" / "cybercab-cutout.png"
FONT_PATH = Path("/usr/share/fonts/truetype/sand-box/google/Inter/Inter-VariableFont_opsz,wght.ttf")
FALLBACK_FONT = Path("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf")

RUNS = {"tampa": "×27.6 runs", "miami": "×28.9 runs"}
LINE1 = "Cybercab range (est.)"
TOP_PAD = 47  # matches Houston / the good cities
RATIO = 1.12  # gold height / fence height, in line with Houston ~1.13

def load_font(size, weight=500):
    path = FONT_PATH if FONT_PATH.exists() else FALLBACK_FONT
    font = ImageFont.truetype(str(path), size=size)
    try:
        font.set_variation_by_axes([14, weight])
    except Exception:
        try:
            font.set_variation_by_name("Medium" if weight >= 500 else "Regular")
        except Exception:
            pass
    return font

def gold_mask(arr):
    r, g, b = arr[:,:,0].astype(int), arr[:,:,1].astype(int), arr[:,:,2].astype(int)
    return (r > 120) & (g > 80) & (b < 80) & (r > b + 40) & (g > b + 20)

def fence_bbox(arr, x_cut, bottom_guard=140):
    r, g, b = arr[:,:,0].astype(int), arr[:,:,1].astype(int), arr[:,:,2].astype(int)
    lum = arr.mean(axis=2)
    region = lum[:, :x_cut]
    fence = (region > 190) & (np.abs(r[:,:x_cut]-g[:,:x_cut]) < 30) & (np.abs(r[:,:x_cut]-b[:,:x_cut]) < 30)
    h = arr.shape[0]
    fence[h-bottom_guard:, :] = False
    fence[:20, :] = False
    ys, xs = np.where(fence)
    if len(ys) == 0:
        raise RuntimeError("no fence")
    return int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())

def basemap_fill(arr, x_cut):
    h, w = arr.shape[:2]
    sample = arr[int(h*0.08):int(h*0.22), int(w*0.04):min(x_cut, int(w*0.30)), :3].astype(np.int16)
    slum = sample.mean(axis=2)
    keep = (slum > 16) & (slum < 60)
    fill = np.median(sample[keep] if keep.any() else sample.reshape(-1, 3), axis=0)
    return tuple(int(x) for x in fill)

def extract_serpentine(im, mask):
    """RGBA crop of the gold coils with a soft alpha edge.
    Drop the bottom caption/car band so the old Cybercab icon is not
    treated as part of the coil."""
    h = mask.shape[0]
    mask = mask.copy()
    mask[h-150:, :] = False
    m = Image.fromarray((mask * 255).astype(np.uint8), "L")
    m = m.filter(ImageFilter.MaxFilter(5))
    m = m.filter(ImageFilter.GaussianBlur(0.7))
    rgba = im.convert("RGBA")
    rgba.putalpha(m)
    ys, xs = np.where(np.array(m) > 8)
    pad = 4
    box = (max(0, xs.min()-pad), max(0, ys.min()-pad),
           min(im.size[0], xs.max()+pad+1), min(im.size[1], ys.max()+pad+1))
    return rgba.crop(box), box

def draw_caption(im, line2, font_px=36):
    w, h = im.size
    font = load_font(font_px, 500)
    font2 = load_font(font_px, 500)
    dummy = ImageDraw.Draw(im)
    b1 = dummy.textbbox((0, 0), LINE1, font=font)
    b2 = dummy.textbbox((0, 0), line2, font=font2)
    tw = max(b1[2] - b1[0], b2[2] - b2[0])
    th = (b1[3] - b1[1]) + (b2[3] - b2[1]) + int(font_px * 0.22)
    cut = Image.open(CUTOUT).convert("RGBA")
    icon_h = th
    icon_w = max(1, int(round(icon_h * cut.size[0] / cut.size[1])))
    icon = cut.resize((icon_w, icon_h), Image.Resampling.LANCZOS)
    gap = max(8, font_px // 4)
    pad = max(6, font_px // 6)
    group_w = icon_w + gap + tw
    x_right_margin, y_bot_margin = 16, 18
    x0 = w - x_right_margin - group_w - pad
    preferred = int(w * 0.78 - group_w / 2)
    if preferred >= int(w * 0.42):
        x0 = min(x0, preferred)
    x0 = max(int(w * 0.36), x0)
    y0 = h - y_bot_margin - th - pad
    y0 = max(h - 150, y0)
    plate = Image.new("RGBA", im.size, (0, 0, 0, 0))
    pdraw = ImageDraw.Draw(plate)
    tx = x0 + icon_w + gap
    ty = y0
    pdraw.rounded_rectangle(
        [tx - pad, ty - pad, tx + tw + pad, ty + th + pad],
        radius=4, fill=(0, 0, 0, 210),
    )
    composed = Image.alpha_composite(im.convert("RGBA"), plate)
    composed.paste(icon, (x0, y0), icon)
    draw = ImageDraw.Draw(composed)
    l1h = b1[3] - b1[1]
    draw.text((tx - b1[0], ty - b1[1]), LINE1, font=font, fill=(255, 255, 255, 255))
    draw.text((tx - b2[0], ty + l1h + int(font_px * 0.22) - b2[1]), line2, font=font2, fill=(255, 255, 255, 255))
    return composed.convert("RGB")

def recrop(slug, view):
    src = GEOF / f"{slug}-geofence-v4.15.png"
    backup = Path(f"/tmp/{slug}-geofence-v4.15.orig.png")
    if not backup.exists():
        shutil.copy2(src, backup)
    im = Image.open(backup if backup.exists() else src).convert("RGB")
    arr = np.array(im)
    h, w = arr.shape[:2]
    gold = gold_mask(arr)
    ys, xs = np.where(gold)
    gx0, gx1, gy0, gy1 = int(xs.min()), int(xs.max()), int(ys.min()), int(ys.max())
    # Caption/car gold sits left of the coils (Miami). Use coil-only x
    # so fence detection is not cut off before the eastern lobe.
    coil = gold.copy()
    coil[h-150:, :] = False
    cys, cxs = np.where(coil)
    coil_x0 = int(cxs.min()) if len(cxs) else gx0
    fx0, fy0, fx1, fy1 = fence_bbox(arr, coil_x0 - 8)
    fence_h = fy1 - fy0 + 1
    print(f"{slug}: {w}x{h} fence y={fy0}-{fy1} h={fence_h} gold y={gy0}-{gy1} x={gx0}-{gx1}")

    crop_y0 = max(0, fy0 - TOP_PAD)
    crop_y1 = h  # keep scale bar + bottom band
    fill = basemap_fill(arr, gx0 - 8)
    serp, sbox = extract_serpentine(im, gold)
    target_h = max(8, int(round(fence_h * RATIO)))
    scale = target_h / serp.size[1]
    target_w = max(8, int(round(serp.size[0] * scale)))
    serp_s = serp.resize((target_w, target_h), Image.Resampling.LANCZOS)

    # Crop vertically first
    cropped = im.crop((0, crop_y0, w, crop_y1))
    # Clear everything east of the fence (old tall coils, leftover
    # basemap labels, the old caption/car) so the new coil pack sits
    # on a clean field. Never paint into the fence bbox.
    GAP = 48
    wipe_x0 = fx1 + GAP
    carr = np.array(cropped)
    # Also erase leftover caption-car gold that may sit left of wipe_x0
    # but below the fence (Miami's original car).
    fence_bot_new = fy1 - crop_y0
    cap_y0 = fence_bot_new + 8
    leftover = np.zeros(carr.shape[:2], dtype=bool)
    leftover[:, wipe_x0:] = True
    gold_bot = gold_mask(carr)
    gold_bot[:cap_y0, :] = False
    leftover |= gold_bot
    leftover[:, : fx1 + 8] = False  # keep fence + scale bar
    leftover[: max(0, (fy0 - crop_y0) - 8), : wipe_x0] = False
    # Soft left edge: don't hard-rect the first few pixels over basemap texture
    # (the solid fill starts fully at wipe_x0; gold-car wipe can be left of that).
    rng = np.random.default_rng(0)
    noise = rng.integers(-2, 3, size=carr.shape, dtype=np.int16)
    fill_arr = np.clip(np.array(fill, dtype=np.int16) + noise, 0, 255).astype(np.uint8)
    carr[leftover] = fill_arr[leftover]
    cropped = Image.fromarray(carr)

    # Place scaled serpentine: vertically align with the fence (same top as fence, plus a little)
    fence_top_new = fy0 - crop_y0
    fence_bot_new = fy1 - crop_y0
    # Center the coil on the fence vertically
    sy = fence_top_new + ((fence_bot_new - fence_top_new + 1) - target_h) // 2
    sy = max(8, min(sy, cropped.size[1] - target_h - 80))  # leave room for caption
    sx = wipe_x0
    cropped = cropped.convert("RGBA")
    cropped.paste(serp_s, (sx, sy), serp_s)

    # Tight right crop: coil + pad
    new_w = min(cropped.size[0], sx + target_w + 18)
    cropped = cropped.crop((0, 0, new_w, cropped.size[1])).convert("RGB")

    font_px = max(36, int(round(13 * cropped.size[0] / 447)))
    out = draw_caption(cropped, RUNS[slug], font_px=font_px)
    dest = GEOF / f"{slug}-geofence-v4.15.png"
    out.save(dest, "PNG", optimize=True)

    # Verify
    a2 = np.array(out)
    g2 = gold_mask(a2)
    ys, xs = np.where(g2)
    ngy0, ngy1 = int(ys.min()), int(ys.max())
    nfx0, nfy0, nfx1, nfy1 = fence_bbox(a2, int(xs.min()) - 8)
    nf_h = nfy1 - nfy0 + 1
    ng_h = ngy1 - ngy0 + 1
    print(f"  out {out.size[0]}x{out.size[1]} fence y={nfy0}-{nfy1} h={nf_h} ({nf_h/out.size[1]:.2%}) "
          f"gold h={ng_h} ratio={ng_h/nf_h:.2f} top={nfy0}")

    # Update map_view extent + sizes
    old_w, old_h = w, h
    ext = list(view["extent"])
    # y: row 0 = north = ext[3]
    y0, y1 = crop_y0, crop_y1
    new_ext3 = ext[3] - (y0 / old_h) * (ext[3] - ext[1])
    new_ext1 = ext[3] - (y1 / old_h) * (ext[3] - ext[1])
    new_ext2 = ext[0] + (new_w / old_w) * (ext[2] - ext[0])
    view["extent"] = [float(ext[0]), float(new_ext1), float(new_ext2), float(new_ext3)]
    view["map_w"] = view["fig_w"] = int(out.size[0])
    view["map_h"] = view["fig_h"] = int(out.size[1])
    view["map_x"] = view["map_y"] = 0
    view["aspect"] = round(out.size[0] / out.size[1], 4)
    # Coils were moved; record their new image-x in mercator + fraction.
    coil_frac = float(sx / max(1, new_w))
    view["serpentine_left"] = float(view["extent"][0] + coil_frac * (view["extent"][2] - view["extent"][0]))
    view["serpentine_left_frac"] = coil_frac
    view["fence_frac"] = round((fx1 - fx0 + 1) / max(1, new_w), 4)
    return view

def main():
    bak = Path("/tmp/map_view_pre_tampa_miami.json")
    if not bak.exists():
        shutil.copy2(VIEW_PATH, bak)
    view = json.loads(bak.read_text())
    for slug in ("tampa", "miami"):
        view[slug] = recrop(slug, dict(view[slug]))
    VIEW_PATH.write_text(json.dumps(view, indent=2) + "\n")
    print("wrote", VIEW_PATH)

if __name__ == "__main__":
    main()
