#!/usr/bin/env python3
"""v4.4 Austin variants, based on the v4.3 layout.

A) Road width follows the same log heat value as colour (0.4–3.5 px; red on top).
B) Vertical tapered legend sits in the gap between the geofence and the range line.
   Bottom colourbar is removed and that space is reclaimed.
C) A cut-out Cybercab icon rides the serpentine at start, middle, or end.

Writes austin-geofence-v4.4-{start,middle,end}.png and a side-by-side compare.
Does not overwrite v4.3 (or the earlier v4.4.png / v4.5.png).
"""
from __future__ import annotations

import json, math, textwrap, warnings
from pathlib import Path

import numpy as np
import pandas as pd
import geopandas as gpd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib import colors as mcolors
from matplotlib.colors import LinearSegmentedColormap
from matplotlib.collections import LineCollection
from PIL import Image
import contextily as ctx
import contextily.tile as _ctxt
from shapely.geometry import shape

warnings.filterwarnings("ignore")
_ctxt.USER_AGENT = "tesla-robotaxi-geofence-map/4.4 (small research render; OSM tile policy followed; cached)"

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"
OUT = ROOT / "mockups"
OUT.mkdir(exist_ok=True)
ASSETS = ROOT / "assets"
CUTOUT = ASSETS / "cybercab-cutout.png"

VMIN, VMAX = 0.001, 0.3
NORM = mcolors.LogNorm(VMIN, VMAX)
CMAP = LinearSegmentedColormap.from_list(
    "blue_red",
    ["#08306b", "#2171b5", "#6baed6", "#fee391", "#fd8d3c", "#e31a1c", "#7f0000"],
    N=256,
)

# Line width in points; figure dpi is 100, so this is also output pixels.
LW_MIN, LW_MAX = 0.4, 3.5

CYBERCAB_RANGE_MI = 279.0
CYBERCAB_LABEL = "Cybercab range (est.)"
CYBERCAB_LABEL_PT = 10.5

# Icon size in output pixels (small, sits on the range line).
CAB_WIDTH_PX = 54


def miles_to_merc(miles: float, lat: float) -> float:
    return miles * 1609.344 / math.cos(math.radians(lat))


def merc_to_miles(merc: float, lat: float) -> float:
    return merc * math.cos(math.radians(lat)) / 1609.344


def heat_t(pct) -> np.ndarray:
    """0 at VMIN (blue, thinnest), 1 at VMAX (red, thickest). Same as the colour scale."""
    v = np.clip(np.asarray(pct, dtype=float), VMIN, VMAX)
    return (np.log(v) - np.log(VMIN)) / (np.log(VMAX) - np.log(VMIN))


def heat_width(pct) -> np.ndarray:
    return LW_MIN + heat_t(pct) * (LW_MAX - LW_MIN)


def hex_color(pct: float) -> str:
    v = min(max(float(pct), VMIN), VMAX)
    return mcolors.to_hex(CMAP(NORM(v)))


def osm_basemap(ax, ext, px_w):
    lat = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * ((ext[1] + ext[3]) / 2 + 20037508.34) / 40075016.68))))
    z = int(min(15, max(8, math.ceil(math.log2(156543.03 * math.cos(math.radians(lat)) * px_w / (ext[2] - ext[0]))))))
    img, e = ctx.bounds2img(ext[0], ext[1], ext[2], ext[3], zoom=z, source=ctx.providers.OpenStreetMap.Mapnik, ll=False)
    a = img[..., :3].astype(float)
    gray = a @ np.array([0.299, 0.587, 0.114])
    out = (255 - gray) * 0.20 + 26
    out = np.stack([out.clip(0, 255)] * 3, axis=-1).astype("uint8")
    ax.imshow(out, extent=e, interpolation="bilinear", zorder=0, origin="upper")
    ax.set_xlim(ext[0], ext[2])
    ax.set_ylim(ext[1], ext[3])


def fit_extent(ax, fence_bounds, pad=0.08):
    b = fence_bounds
    dx, dy = (b[2] - b[0]) * pad, (b[3] - b[1]) * pad
    ext = (b[0] - dx, b[1] - dy, b[2] + dx, b[3] + dy)
    bb = ax.get_position()
    ar = bb.width * ax.figure.get_figwidth() / (bb.height * ax.figure.get_figheight())
    w, h = ext[2] - ext[0], ext[3] - ext[1]
    cx, cy = (ext[0] + ext[2]) / 2, (ext[1] + ext[3]) / 2
    if w / h < ar:
        w = h * ar
    else:
        h = w / ar
    return (cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2)


def shift_extent_left(ext, fence_bounds, lat, left_pad_mi=1.7):
    w = ext[2] - ext[0]
    left = fence_bounds[0] - miles_to_merc(left_pad_mi, lat)
    return (left, ext[1], left + w, ext[3])


def scalebar(ax, ext, miles, lat, color="white"):
    L = miles_to_merc(miles, lat)
    x0 = ext[0] + (ext[2] - ext[0]) * 0.025
    y0 = ext[1] + (ext[3] - ext[1]) * 0.035
    ax.plot([x0, x0 + L], [y0, y0], color=color, lw=3, zorder=14, solid_capstyle="butt")
    ax.text(
        x0 + L / 2, y0 + (ext[3] - ext[1]) * 0.010, f"{miles} mi",
        ha="center", va="bottom", fontsize=8.5, color=color, zorder=14,
        bbox=dict(fc="black", ec="none", alpha=0.45, pad=1.2),
    )


def serpentine_path(x0, y_lo, total_merc, max_width_merc, max_height_merc, lat):
    width = min(max_width_merc, total_merc * 0.5)
    remain = total_merc - width
    n = max(2, math.ceil(remain / max_height_merc - 1e-12))
    H = remain / n
    if H > max_height_merc:
        n += 1
        H = remain / n
    pitch = width / (n - 1)
    y_hi = y_lo + H
    xs, ys = [x0], [y_hi]
    going_down = True
    x = x0
    for i in range(n):
        ys.append(y_lo if going_down else y_hi)
        xs.append(x)
        if i < n - 1:
            x = x + pitch
            xs.append(x)
            ys.append(y_lo if going_down else y_hi)
            going_down = not going_down
    length = sum(math.hypot(xs[i + 1] - xs[i], ys[i + 1] - ys[i]) for i in range(len(xs) - 1))
    return np.array(xs), np.array(ys), length, n, merc_to_miles(H, lat), merc_to_miles(pitch, lat)


def point_along(xs, ys, frac):
    d = np.hypot(np.diff(xs), np.diff(ys))
    cum = np.concatenate([[0.0], np.cumsum(d)])
    target = float(np.clip(frac, 0, 1)) * cum[-1]
    i = int(np.searchsorted(cum, target, side="right") - 1)
    i = min(max(i, 0), len(d) - 1)
    t = (target - cum[i]) / d[i] if d[i] > 0 else 0.0
    return xs[i] + t * (xs[i + 1] - xs[i]), ys[i] + t * (ys[i + 1] - ys[i])


def plot_heat_roads(ax, segs):
    """Colour and width from the same log share; thin blue first, thick red on top."""
    g = segs.explode(index_parts=False, ignore_index=True)
    t = heat_t(g.pct.values)
    order = np.argsort(t, kind="mergesort")
    lines, widths, colors = [], [], []
    for i in order:
        geom = g.geometry.iloc[i]
        if geom is None or geom.is_empty or geom.geom_type != "LineString":
            continue
        xy = np.asarray(geom.coords)
        if len(xy) < 2:
            continue
        lines.append(xy)
        widths.append(float(LW_MIN + t[i] * (LW_MAX - LW_MIN)))
        colors.append(hex_color(g.pct.iloc[i]))
    lc = LineCollection(
        lines, colors=colors, linewidths=widths,
        capstyle="round", joinstyle="round", zorder=5,
    )
    ax.add_collection(lc)
    return len(lines), float(min(widths)), float(max(widths))


def draw_tapered_legend(ax, x_c, y_lo, y_hi, w_lo, w_hi, lat):
    """Vertical legend, red (thick) at the top, blue (thin) at the bottom."""
    n = 256
    for i in range(n):
        t0, t1 = i / n, (i + 1) / n
        t = 0.5 * (t0 + t1)
        y0 = y_lo + t0 * (y_hi - y_lo)
        y1 = y_lo + t1 * (y_hi - y_lo)
        w = w_lo + t * (w_hi - w_lo)
        ax.fill(
            [x_c - w / 2, x_c + w / 2, x_c + w / 2, x_c - w / 2],
            [y0, y0, y1, y1],
            facecolor=CMAP(t), edgecolor="none", linewidth=0, zorder=13, clip_on=True,
        )
    # Thin outline so the taper reads on the dark basemap.
    outline_y = np.linspace(y_lo, y_hi, 128)
    t = (outline_y - y_lo) / (y_hi - y_lo)
    w = w_lo + t * (w_hi - w_lo)
    ax.plot(x_c + w / 2, outline_y, color="#dddddd", lw=0.6, zorder=14, solid_capstyle="butt")
    ax.plot(x_c - w / 2, outline_y, color="#dddddd", lw=0.6, zorder=14, solid_capstyle="butt")
    ax.plot([x_c - w_hi / 2, x_c + w_hi / 2], [y_hi, y_hi], color="#dddddd", lw=0.6, zorder=14)
    ax.plot([x_c - w_lo / 2, x_c + w_lo / 2], [y_lo, y_lo], color="#dddddd", lw=0.6, zorder=14)

    ticks = [0.001, 0.003, 0.01, 0.03, 0.1, 0.3]
    labels = ["0.001%", "0.003%", "0.01%", "0.03%", "0.1%", "0.3%"]
    pad = w_hi / 2 + miles_to_merc(0.12, lat)
    for v, lab in zip(ticks, labels):
        y = y_lo + float(heat_t(v)) * (y_hi - y_lo)
        ax.text(
            x_c + pad, y, lab, color="white", fontsize=7.5,
            ha="left", va="center", zorder=15,
            bbox=dict(fc="black", ec="none", alpha=0.45, pad=1.1),
        )
    ax.text(
        x_c, y_hi + miles_to_merc(0.28, lat),
        "VMT share  ·  weight",
        color="white", fontsize=7.5, ha="center", va="bottom", zorder=15,
        bbox=dict(fc="black", ec="none", alpha=0.45, pad=1.2),
    )


def place_cab(ax, cutout, x, y, ext, px_w, width_px=CAB_WIDTH_PX, y_anchor="wheels"):
    """Sit the cutout on the path. y_anchor='wheels' puts the bottom on the line."""
    m_per_px_merc = (ext[2] - ext[0]) / px_w
    w = width_px * m_per_px_merc
    h = w * (cutout.shape[0] / cutout.shape[1])
    if y_anchor == "wheels":
        y0, y1 = y, y + h
    elif y_anchor == "center":
        y0, y1 = y - h / 2, y + h / 2
    else:
        y0, y1 = y - h, y
    ax.imshow(
        cutout, extent=(x - w / 2, x + w / 2, y0, y1),
        origin="upper", interpolation="lanczos", zorder=20,
        aspect="auto", clip_on=True,
    )
    return w, h


def draw_serpentine(ax, fence_bounds, lat, ext, gap_mi, cab_frac=None, cutout=None, px_w=None):
    total = miles_to_merc(CYBERCAB_RANGE_MI, lat)
    # Leave a column between the geofence and the first leg for the tapered legend
    # and so the icon does not overlap the tick labels.
    legend_col_mi = 3.15
    x0 = fence_bounds[2] + miles_to_merc(legend_col_mi, lat)
    right_limit = ext[2] - miles_to_merc(0.50, lat)
    max_width = max(right_limit - x0, miles_to_merc(4.0, lat))
    label_room = miles_to_merc(1.15, lat)
    y_lo = ext[1] + miles_to_merc(1.35, lat)
    max_height = (ext[3] - label_room) - y_lo
    xs, ys, length, n, H_mi, pitch_mi = serpentine_path(
        x0, y_lo, total, max_width, max_height, lat
    )
    ax.plot(xs, ys, color="black", lw=8.0, solid_capstyle="butt", solid_joinstyle="miter", zorder=15, alpha=0.85)
    ax.plot(xs, ys, color="#f4f1ea", lw=4.3, solid_capstyle="butt", solid_joinstyle="miter", zorder=16)
    # End dots only where the car is not sitting.
    if cab_frac is None or abs(cab_frac - 0.0) > 0.02:
        ax.scatter([xs[0]], [ys[0]], s=42, c="#f4f1ea", edgecolors="black", linewidths=1.2, zorder=17)
    if cab_frac is None or abs(cab_frac - 1.0) > 0.02:
        ax.scatter([xs[-1]], [ys[-1]], s=42, c="#f4f1ea", edgecolors="black", linewidths=1.2, zorder=17)

    ax.text(
        (xs[0] + xs[-1]) / 2, ys.max() + miles_to_merc(0.22, lat),
        CYBERCAB_LABEL, ha="center", va="bottom", fontsize=CYBERCAB_LABEL_PT, color="white", zorder=18,
        fontweight="normal",
        bbox=dict(fc="black", ec="none", alpha=0.55, pad=2.0),
    )

    # Vertical tapered legend in the gap, aligned with the coil height.
    w_hi = miles_to_merc(0.62, lat)
    w_lo = miles_to_merc(0.10, lat)
    # Bar is centred in the left part of the gap; labels sit to its right.
    x_c = fence_bounds[2] + miles_to_merc(0.55, lat) + w_hi / 2
    draw_tapered_legend(ax, x_c, y_lo, ys.max(), w_lo, w_hi, lat)

    cab_xy = None
    if cab_frac is not None and cutout is not None:
        # Keep the start icon below the range title; drop a short way down the first leg.
        if cab_frac <= 0.0:
            # ~0.85 mi down the first (downward) leg, so the car stays under the title.
            drop = miles_to_merc(0.85, lat)
            cx, cy = xs[0], ys[0] - drop
        elif cab_frac >= 1.0:
            # Last leg is the rightmost and ends at the bottom. Sit ~1.1 mi up that
            # leg and nudge left so the 54 px icon is not clipped by the axes.
            up = miles_to_merc(1.10, lat)
            left = miles_to_merc(0.28, lat)
            cx, cy = xs[-1] - left, ys[-1] + up
        else:
            cx, cy = point_along(xs, ys, cab_frac)
        place_cab(ax, cutout, cx, cy, ext, px_w, width_px=CAB_WIDTH_PX, y_anchor="wheels")
        cab_xy = (cx, cy)

    return dict(
        n=n, H_mi=H_mi, pitch_mi=pitch_mi,
        length_mi=merc_to_miles(length, lat), length_merc=length,
        gap_mi=legend_col_mi, x0=x0, fence_right=fence_bounds[2],
        xs=xs, ys=ys, cab_xy=cab_xy,
        legend_x=x_c,
    )


def draw_card(fig, rect, row):
    ax = fig.add_axes(rect, facecolor="#1a1a1a")
    for sp in ax.spines.values():
        sp.set_color("#555555")
        sp.set_linewidth(0.8)
    ax.set_xticks([])
    ax.set_yticks([])
    ax.set_xlim(0, 1)
    ax.set_ylim(0, 1)

    x = 0.09
    xr = 0.91
    ax.text(x, 0.955, "% of US annual VMT", fontsize=16, color="#d8d8d8", va="top", ha="left")
    ax.text(x, 0.912, f"{row.vmt_pct_us:.3f}%", fontsize=52, fontweight="bold", color="white", va="top", ha="left")
    ax.text(x, 0.755, "Population, % of US", fontsize=14.5, color="#d8d8d8", va="top", ha="left")
    ax.text(x, 0.710, f"{row.pop_pct_us:.3f}%", fontsize=26, fontweight="bold", color="white", va="top", ha="left")
    ax.text(xr, 0.710, "#12 US city", fontsize=14.5, color="#e8e8e8", va="top", ha="right")
    ax.text(x, 0.575, "Robotaxis in geofence", fontsize=14, color="#d8d8d8", va="top", ha="left")
    ax.text(x, 0.530, "— (placeholder)", fontsize=20, fontweight="bold", color="#9a9a9a", va="top", ha="left")
    ax.text(x, 0.455, "Teslas in geofence", fontsize=14, color="#d8d8d8", va="top", ha="left")
    ax.text(x, 0.410, "— (placeholder)", fontsize=20, fontweight="bold", color="#9a9a9a", va="top", ha="left")
    items = [
        (0.335, "Area, % of US land", f"{row.area_pct_us_land:.4f}%", f"{row.area_sq_mi:,.0f} sq mi"),
        (0.215, "Road miles, % of US", f"{row.road_pct_us:.3f}%", f"{row.road_mi_hpms:,.0f} mi"),
        (0.095, "Annual miles", f"{row.vmt_annual / 1e9:.2f} B", None),
    ]
    for y, title, num, extra in items:
        ax.text(x, y, title, fontsize=14, color="#d8d8d8", va="top", ha="left")
        ax.text(x, y - 0.038, num, fontsize=18, fontweight="bold", color="white", va="top", ha="left")
        if extra:
            ax.text(x, y - 0.076, extra, fontsize=11, color="#c0c0c0", va="top", ha="left")


def render_one(placement: str, cutout: np.ndarray, segs, fence, card):
    frac = {"start": 0.0, "middle": 0.5, "end": 1.0}[placement]

    # Reclaim the old bottom-colourbar band: shorter figure, same 1314×978 map
    # so the 279 mi range stays at true scale.
    fig_w, fig_h = 18.0, 12.2
    fig = plt.figure(figsize=(fig_w, fig_h), dpi=100, facecolor="#111111")

    MARGIN = 0.0133
    GUTTER = 0.0133
    CARD_W = 0.230
    MAP_W = 0.730
    FOOT_PX = 78
    MAP_PX_H = 978
    CONTENT_Y = FOOT_PX / (fig_h * 100)
    CONTENT_H = MAP_PX_H / (fig_h * 100)
    card_x = MARGIN
    map_x = MARGIN + CARD_W + GUTTER

    ax = fig.add_axes([map_x, CONTENT_Y, MAP_W, CONTENT_H], facecolor="#111111")
    fig.canvas.draw()
    fb = tuple(fence.total_bounds)
    lat = fence.to_crs(4326).iloc[0].centroid.y
    ext = fit_extent(ax, fb, pad=0.08)
    ext = shift_extent_left(ext, fb, lat, left_pad_mi=1.7)
    ax.set_xlim(ext[0], ext[2])
    ax.set_ylim(ext[1], ext[3])
    ax.set_aspect("equal")
    ax.set_axis_off()
    px_w = ax.get_position().width * fig.get_figwidth() * fig.dpi
    px_h = ax.get_position().height * fig.get_figheight() * fig.dpi
    osm_basemap(ax, ext, px_w)

    n_lines, wmin, wmax = plot_heat_roads(ax, segs)
    fence.plot(ax=ax, facecolor="none", edgecolor="#d0d0d0", linewidth=1.6, zorder=12)
    scalebar(ax, ext, 5, lat)
    info = draw_serpentine(
        ax, fb, lat, ext, gap_mi=3.15,
        cab_frac=frac, cutout=cutout, px_w=px_w,
    )

    m_per_px_merc = (ext[2] - ext[0]) / px_w
    m_per_px_true = m_per_px_merc * math.cos(math.radians(lat))
    mi_per_px = m_per_px_true / 1609.344
    print(
        f"[{placement}] scale {m_per_px_true:.3f} true m/px ({mi_per_px:.5f} mi/px); "
        f"axes {px_w:.0f}x{px_h:.0f}; roads {n_lines}  width {wmin:.2f}–{wmax:.2f} pt"
    )
    print(
        f"[{placement}] serpentine {info['n']} legs, H={info['H_mi']:.2f} mi, "
        f"pitch={info['pitch_mi']:.3f} mi, length={info['length_mi']:.3f} mi, "
        f"legend-gap {info['gap_mi']:.2f} mi"
    )

    draw_card(fig, [card_x, CONTENT_Y, CARD_W, CONTENT_H], card)

    title_y = CONTENT_Y + CONTENT_H + (1.0 - (CONTENT_Y + CONTENT_H)) * 0.48
    fig.text(0.5, title_y, "Austin", fontsize=48, fontweight="bold", color="white", ha="center", va="center")

    foot = (
        "Each line is one undissolved HPMS 2024 section, coloured and weighted by its annual VMT ÷ counted-road VMT in the Austin geofence "
        f"(log scale 0.001%–0.3%; line width {LW_MIN}–{LW_MAX} px, blue thinnest / red thickest).  "
        "Locals with no AADT are omitted from the heat and the VMT total.  "
        "US land: Census 2020 GEOINFO, 3,533,038 sq mi (50 states+DC, land only).  "
        "US roads: FHWA HM-20 2025, 4,213,536 mi.  "
        "US VMT: FHWA VM-2 2025, 3,318,485,319,230.  "
        "Pop: 2020 Census blocks, area-weighted, ÷ 331,449,281.  "
        "Geofence: Robotaxi Tracker, 18 Oct 2026 (CC BY 4.0).  "
        "Cybercab range line is 279 mi at the map’s true scale, folded because a straight bar would be 8× the panel width; "
        "figure is Tesla’s invited-buyer configurator, “279 mi (EPA est.),” reported 19 Nov 2026.  "
        "Robotaxis / Teslas in geofence are placeholders.  "
        "City rank: #12 US city, Census Vintage 2025 place estimates, July 1, 2025 (Austin city 1,002,632); "
        "Census press release CB26-80, 14 May 2026, Table 5.  Rank is the incorporated city, not the geofence population.  "
        "Geofence history is in data/austin_geofence_history.csv and data/geofences.sqlite, not on this map.  "
        "Not Tesla miles.  Basemap © OpenStreetMap contributors."
    )
    fig.text(
        MARGIN, 14 / (fig_h * 100),
        "\n".join(textwrap.wrap(foot, 175)),
        fontsize=6.7, color="#c8c8c8", va="bottom", linespacing=1.25,
    )

    path = OUT / f"austin-geofence-v4.4-{placement}.png"
    fig.savefig(path, dpi=100, facecolor=fig.get_facecolor())
    plt.close(fig)
    print("wrote", path, path.stat().st_size)
    return path


def write_compare(paths):
    imgs = [Image.open(p).convert("RGB") for p in paths]
    # Scale each panel to 1200 px wide, keep aspect.
    w = 1200
    panels = []
    labels = ["start", "middle", "end"]
    for im, lab in zip(imgs, labels):
        h = round(im.height * (w / im.width))
        im = im.resize((w, h), Image.Resampling.LANCZOS)
        panels.append((im, lab))
    pad, cap = 16, 36
    out_w = w * 3 + pad * 4
    out_h = panels[0][0].height + cap + pad * 2
    canvas = Image.new("RGB", (out_w, out_h), (17, 17, 17))
    # captions via a tiny matplotlib overlay would be easier for type; draw with PIL default.
    from PIL import ImageDraw, ImageFont
    try:
        font = ImageFont.truetype("DejaVuSans.ttf", 22)
    except Exception:
        font = ImageFont.load_default()
    draw = ImageDraw.Draw(canvas)
    x = pad
    for im, lab in panels:
        canvas.paste(im, (x, pad + cap))
        tw = draw.textlength(lab, font=font)
        draw.text((x + (w - tw) / 2, 10), lab, fill=(240, 240, 240), font=font)
        x += w + pad
    dest = OUT / "austin-geofence-v4.4-compare.png"
    canvas.save(dest, quality=92)
    print("wrote", dest, Image.open(dest).size, dest.stat().st_size)
    return dest


def main():
    # Refuse to touch v4.3 or earlier public-facing files.
    for locked in ("austin-geofence-v4.3.png", "austin-geofence-v4.png",
                   "austin-geofence-v4.1.png", "austin-geofence-v4.2.png"):
        p = OUT / locked
        print("locked", locked, "present", p.exists(), p.stat().st_size if p.exists() else 0)

    if not CUTOUT.exists():
        raise SystemExit(f"missing cutout: {CUTOUT}")
    cut = np.array(Image.open(CUTOUT).convert("RGBA"))

    card = pd.read_csv(ROOT / "data" / "austin_card.csv").iloc[0]
    feat = next(
        f for f in json.loads((DATA / "geofences.geojson").read_text())["features"]
        if f["properties"]["city"] == "Austin"
    )
    fence = gpd.GeoSeries([shape(feat["geometry"])], crs=4326).to_crs(3857)
    segs = gpd.read_file(DATA / "segments_austin.gpkg")
    segs = segs[segs.has_aadt & segs.vmt_annual.notna() & (segs.vmt_annual > 0)].copy()
    total = float(segs.vmt_annual.sum())
    segs["pct"] = segs.vmt_annual / total * 100.0
    segs = segs.to_crs(3857)

    paths = []
    for placement in ("start", "middle", "end"):
        paths.append(render_one(placement, cut, segs, fence, card))
    write_compare(paths)


if __name__ == "__main__":
    main()
