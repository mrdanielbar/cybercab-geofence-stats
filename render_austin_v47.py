#!/usr/bin/env python3
"""v4.7 Austin mockup, from official v4.6.

- 'Cybercab range (est.)' title is 1.5× (15.75 pt), kept clear of the car and bars.
- Serpentine horizontals are straight, flat segments with square mitred corners.
- Gold is a cross-sectional metal sheen across each bar (dark bronze edges,
  off-centre champagne highlight), identical on every bar. No start-to-end shift.
- Robotaxi count is 778 (est.), source line: Robotaxi Tracker, 28 Nov 2026.

Writes out/austin-geofence-v4.7.png (or mockups/ when run from the public repo).
Does not overwrite earlier versioned PNGs. 279 mi true scale and cutout unchanged.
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
from shapely.geometry import shape, box as shapely_box

warnings.filterwarnings("ignore")
_ctxt.USER_AGENT = "tesla-robotaxi-geofence-map/4.7 (small research render; OSM tile policy followed; cached)"

ROOT = Path(__file__).resolve().parent
# Public clone keeps processed inputs under data/ and writes mockups/.
# The working tree keeps segments in v2/ and the polygon in v3/, and writes out/.
if (ROOT / "data" / "segments_austin.gpkg").exists() and (ROOT / "data" / "geofences.geojson").exists():
    DATA = ROOT / "data"
    OUT = ROOT / "mockups"
    GEOJSON = DATA / "geofences.geojson"
    SEGS = DATA / "segments_austin.gpkg"
    CARD_CSV = DATA / "austin_card.csv"
else:
    DATA = ROOT / "data"
    OUT = ROOT / "out"
    GEOJSON = ROOT.parent / "v3" / "data" / "geofences.geojson"
    SEGS = ROOT.parent / "v2" / "data" / "segments_austin.gpkg"
    CARD_CSV = DATA / "austin_card.csv"
OUT.mkdir(exist_ok=True)
CUTOUT = ROOT / "assets" / "cybercab-cutout.png"

VMIN, VMAX = 0.001, 0.3
NORM = mcolors.LogNorm(VMIN, VMAX)
CMAP = LinearSegmentedColormap.from_list(
    "blue_red",
    # Brighter low-end blue so thin roads stay visible on the dark basemap.
    ["#5eb8f5", "#3d8fd4", "#7ebce0", "#fee391", "#fd8d3c", "#e31a1c", "#7f0000"],
    N=256,
)
# Cross-section of a polished gold bar (left/bottom → right/top).
# Highlight sits slightly off-centre, as if lit from the upper left.
METAL_STOPS = [
    (0.00, (0x3D, 0x24, 0x08)),
    (0.10, (0x6B, 0x3D, 0x0A)),
    (0.38, (0xF8, 0xEF, 0xD0)),  # champagne highlight
    (0.62, (0xD4, 0xA0, 0x17)),
    (0.85, (0x9A, 0x5C, 0x0D)),
    (1.00, (0x5C, 0x33, 0x08)),
]
BAR_WIDTH_PX = 11.0

# Width is linear in VMT share, with a 1.0 px floor so low-share roads stay visible.
# Colour-scale cap (0.3%) → 7 px. Colour itself stays on the log scale.
LW_MIN, LW_MAX = 1.0, 7.0

# 1.6× the v4.5 rank size (14.5 pt).
RANK_PT = 14.5 * 1.6

CYBERCAB_RANGE_MI = 279.0
CYBERCAB_LABEL = "Cybercab range (est.)"
CYBERCAB_LABEL_PT = 10.5 * 1.5  # 15.75

GAP_MI_V42 = 0.80
GAP_MI = GAP_MI_V42 * 1.15  # 0.92 mi; v4.3 gap rule

# v4.4 icon was 54 px wide; 2× = 108 px.
CAB_WIDTH_PX_V44 = 54
CAB_WIDTH_PX = CAB_WIDTH_PX_V44 * 2


def miles_to_merc(miles: float, lat: float) -> float:
    return miles * 1609.344 / math.cos(math.radians(lat))


def merc_to_miles(merc: float, lat: float) -> float:
    return merc * math.cos(math.radians(lat)) / 1609.344


def hex_color(pct: float) -> str:
    v = min(max(float(pct), VMIN), VMAX)
    return mcolors.to_hex(CMAP(NORM(v)))


def heat_width(pct) -> np.ndarray:
    """Linear in share of geofence VMT, clipped to the colour-scale cap."""
    t = np.clip(np.asarray(pct, dtype=float) / VMAX, 0.0, 1.0)
    return LW_MIN + t * (LW_MAX - LW_MIN)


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


def scalebar_bottom_right(ax, ext, miles, lat, right_x, color="white"):
    """5 mi bar at the bottom of the map, right-aligned just left of right_x."""
    L = miles_to_merc(miles, lat)
    pad_x = miles_to_merc(0.35, lat)
    pad_y = (ext[3] - ext[1]) * 0.035
    x1 = right_x - pad_x
    x0 = x1 - L
    y0 = ext[1] + pad_y
    ax.plot([x0, x1], [y0, y0], color=color, lw=3, zorder=14, solid_capstyle="butt")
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


def plot_heat_roads(ax, segs):
    """Colour on the log scale; width linear in share. Thin first, thick red on top."""
    g = segs.explode(index_parts=False, ignore_index=True)
    widths = heat_width(g.pct.values)
    order = np.argsort(widths, kind="mergesort")
    lines, lws, colors = [], [], []
    for i in order:
        geom = g.geometry.iloc[i]
        if geom is None or geom.is_empty or geom.geom_type != "LineString":
            continue
        xy = np.asarray(geom.coords)
        if len(xy) < 2:
            continue
        lines.append(xy)
        lws.append(float(widths[i]))
        colors.append(hex_color(g.pct.iloc[i]))
    ax.add_collection(LineCollection(
        lines, colors=colors, linewidths=lws,
        capstyle="round", joinstyle="round", zorder=5,
    ))
    return len(lines), float(min(lws)), float(max(lws))


def place_cab_left_of_start(ax, cutout, x_leg, y_start, ext, px_w, fence_geom, lat):
    """2× v4.4 icon, to the left of the first serpentine leg, under the title.

    Returns (cx, cy, w, h, notes).
    """
    m_per_px = (ext[2] - ext[0]) / px_w
    w = CAB_WIDTH_PX * m_per_px
    h = w * (cutout.shape[0] / cutout.shape[1])
    # Small gap between the car's right edge and the first leg.
    pad = miles_to_merc(0.18, lat)
    x1 = x_leg - pad
    x0 = x1 - w
    # Keep the roof below the 'Cybercab range (est.)' title (title starts ~0.22 mi above y_start).
    title_clearance = miles_to_merc(0.18, lat)
    y1 = y_start - title_clearance
    y0 = y1 - h
    notes = []

    cab_box = shapely_box(x0, y0, x1, y1)
    if fence_geom is not None and cab_box.intersects(fence_geom):
        # Nudge up/right as far as the title and the leg allow, then left if needed.
        # Prefer staying left of the line; if the box still hits the fence, shift up
        # (car sits higher, still under the title) and/or slightly shrink the pad.
        inter = cab_box.intersection(fence_geom)
        if not inter.is_empty:
            # Push the box up so its bottom clears the fence max y, if that still
            # leaves title clearance.
            new_y0 = fence_geom.bounds[3] + miles_to_merc(0.08, lat)
            new_y1 = new_y0 + h
            title_top_limit = y_start - title_clearance
            if new_y1 <= title_top_limit + miles_to_merc(0.05, lat):
                y0, y1 = new_y0, new_y1
                notes.append("nudged cab up to clear the geofence")
            else:
                # Sit the top just under the title and accept a smaller vertical
                # overlap risk; also try shifting right toward the leg (still left of it).
                y1 = title_top_limit
                y0 = y1 - h
                notes.append("cab parked under the title to clear the geofence as much as possible")
        cab_box = shapely_box(x0, y0, x1, y1)

    # If the left side would go over the geofence's east edge, we still keep
    # the car left of the line and report any remaining overlap.
    still = fence_geom is not None and shapely_box(x0, y0, x1, y1).intersects(fence_geom)
    if still:
        notes.append("cab box still clips the geofence outline slightly; kept left of the line")

    # Clip to the axes so we don't paint over the card.
    if x0 < ext[0]:
        notes.append("cab would cross the left map edge; this should not happen")
    ax.imshow(
        cutout, extent=(x0, x1, y0, y1),
        origin="upper", interpolation="lanczos", zorder=20,
        aspect="auto", clip_on=True,
    )
    return dict(x0=x0, x1=x1, y0=y0, y1=y1, w_mi=merc_to_miles(w, lat),
                h_mi=merc_to_miles(h, lat), notes=notes, overlaps_fence=still)



def metal_cross_section(n=128, toward_high=False):
    """1D gold-bar gradient. toward_high=True puts the highlight near the top (horizontals)."""
    stops_x, stops_c = zip(*METAL_STOPS)
    xs = np.linspace(0.0, 1.0, n)
    rgb = np.column_stack([np.interp(xs, stops_x, ch) for ch in zip(*stops_c)])
    if toward_high:
        rgb = rgb[::-1]
    return np.clip(rgb, 0, 255).astype(np.uint8)


def gold_bar_images():
    """Vertical bars vary in x; horizontals vary in y, highlight toward the top."""
    vert = metal_cross_section(128, toward_high=False)
    horiz = metal_cross_section(128, toward_high=True)
    # (h, w, 4) so imshow maps columns to x and rows to y.
    gv = np.zeros((2, len(vert), 4), dtype=np.uint8)
    gv[:, :, :3] = vert[None, :, :]
    gv[:, :, 3] = 255
    gh = np.zeros((len(horiz), 2, 4), dtype=np.uint8)
    gh[:, :, :3] = horiz[:, None, :]
    gh[:, :, 3] = 255
    return gv, gh


def draw_gold_range_line(ax, xs, ys, width_merc, outline_merc):
    """Identical polished-gold bars: straight segments, square corners, cross-sectional sheen."""
    xs = np.asarray(xs, dtype=float)
    ys = np.asarray(ys, dtype=float)
    hw = width_merc / 2.0
    pad = outline_merc
    gv, gh = gold_bar_images()
    nseg = len(xs) - 1
    for i in range(nseg):
        x0, y0, x1, y1 = xs[i], ys[i], xs[i + 1], ys[i + 1]
        if abs(x1 - x0) < 1e-9 and abs(y1 - y0) < 1e-9:
            continue
        extend_start, extend_end = True, True  # square caps align with connector outer edges
        vertical = abs(x1 - x0) <= abs(y1 - y0)
        if vertical:
            sy = 1.0 if y1 > y0 else -1.0
            y_a = y0 - sy * hw if extend_start else y0
            y_b = y1 + sy * hw if extend_end else y1
            y_lo, y_hi = (y_a, y_b) if y_a < y_b else (y_b, y_a)
            ax.fill(
                [x0 - hw - pad, x0 + hw + pad, x0 + hw + pad, x0 - hw - pad],
                [y_lo - pad, y_lo - pad, y_hi + pad, y_hi + pad],
                facecolor="#1a1208", edgecolor="none", zorder=15, linewidth=0, joinstyle="miter",
            )
            ax.imshow(
                gv, extent=(x0 - hw, x0 + hw, y_lo, y_hi),
                origin="lower", interpolation="bilinear", aspect="auto",
                zorder=16, clip_on=True,
            )
        else:
            sx = 1.0 if x1 > x0 else -1.0
            x_a = x0 - sx * hw if extend_start else x0
            x_b = x1 + sx * hw if extend_end else x1
            x_lo, x_hi = (x_a, x_b) if x_a < x_b else (x_b, x_a)
            ax.fill(
                [x_lo - pad, x_hi + pad, x_hi + pad, x_lo - pad],
                [y0 - hw - pad, y0 - hw - pad, y0 + hw + pad, y0 + hw + pad],
                facecolor="#1a1208", edgecolor="none", zorder=15, linewidth=0, joinstyle="miter",
            )
            ax.imshow(
                gh, extent=(x_lo, x_hi, y0 - hw, y0 + hw),
                origin="lower", interpolation="bilinear", aspect="auto",
                zorder=16, clip_on=True,
            )


def draw_serpentine(ax, fence_bounds, lat, ext, fence_geom, cutout, px_w):
    total = miles_to_merc(CYBERCAB_RANGE_MI, lat)
    gap = miles_to_merc(GAP_MI, lat)
    x0 = fence_bounds[2] + gap
    right_limit = ext[2] - miles_to_merc(0.50, lat)
    max_width = max(right_limit - x0, miles_to_merc(4.0, lat))
    label_room = miles_to_merc(1.15, lat)
    y_lo = ext[1] + miles_to_merc(1.35, lat)
    max_height = (ext[3] - label_room) - y_lo
    xs, ys, length, n, H_mi, pitch_mi = serpentine_path(
        x0, y_lo, total, max_width, max_height, lat
    )
    m_per_px = (ext[2] - ext[0]) / px_w
    draw_gold_range_line(ax, xs, ys, BAR_WIDTH_PX * m_per_px, 0.8 * m_per_px)

    ax.text(
        (xs[0] + xs[-1]) / 2, ys.max() + miles_to_merc(0.30, lat),
        CYBERCAB_LABEL, ha="center", va="bottom", fontsize=CYBERCAB_LABEL_PT, color="white", zorder=18,
        fontweight="normal",
        bbox=dict(fc="black", ec="none", alpha=0.55, pad=2.2),
    )

    cab = place_cab_left_of_start(ax, cutout, xs[0], ys[0], ext, px_w, fence_geom, lat)
    return dict(
        n=n, H_mi=H_mi, pitch_mi=pitch_mi,
        length_mi=merc_to_miles(length, lat), length_merc=length,
        gap_mi=GAP_MI, x0=x0, fence_right=fence_bounds[2],
        xs=xs, ys=ys, cab=cab,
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
    x, xr = 0.09, 0.91
    mid = 0.52
    ax.text(x, 0.955, "% of US annual VMT", fontsize=16, color="#d8d8d8", va="top", ha="left")
    ax.text(x, 0.905, f"{row.vmt_pct_us:.3f}%", fontsize=52, fontweight="bold", color="white", va="top", ha="left")
    ax.text(
        x, 0.770,
        f"{row.vmt_annual / 1e9:.2f} B annual VMT in geofence",
        fontsize=13.5, color="#e8e8e8", va="top", ha="left",
    )
    # Rank is 1.6× (23.2 pt) and does not fit on the same baseline as 0.241%,
    # so it sits directly under the population figure in the same block.
    ax.text(x, 0.650, "Population, % of US", fontsize=14.5, color="#d8d8d8", va="top", ha="left")
    ax.text(x, 0.600, f"{row.pop_pct_us:.3f}%", fontsize=26, fontweight="bold", color="white", va="top", ha="left")
    ax.text(x, 0.525, "#12 US city", fontsize=RANK_PT, color="#e8e8e8", va="top", ha="left")
    ax.text(x, 0.395, "Robotaxis in geofence", fontsize=14, color="#d8d8d8", va="top", ha="left")
    ax.text(x, 0.345, "778 (est.)", fontsize=20, fontweight="bold", color="white", va="top", ha="left")
    ax.text(x, 0.288, "Robotaxi Tracker, 28 Nov 2026", fontsize=8, color="#a8a8a8", va="top", ha="left")
    # Area % and road miles % share one row.
    ax.text(x, 0.205, "Area, % of US land", fontsize=12.5, color="#d8d8d8", va="top", ha="left")
    ax.text(x, 0.160, f"{row.area_pct_us_land:.4f}%", fontsize=18, fontweight="bold", color="white", va="top", ha="left")
    ax.text(x, 0.115, f"{row.area_sq_mi:,.0f} sq mi", fontsize=11, color="#c0c0c0", va="top", ha="left")
    ax.text(mid, 0.205, "Road miles, % of US", fontsize=12.5, color="#d8d8d8", va="top", ha="left")
    ax.text(mid, 0.160, f"{row.road_pct_us:.3f}%", fontsize=18, fontweight="bold", color="white", va="top", ha="left")
    ax.text(mid, 0.115, f"{row.road_mi_hpms:,.0f} mi", fontsize=11, color="#c0c0c0", va="top", ha="left")


def render():
    cutout = np.array(Image.open(CUTOUT).convert("RGBA"))
    card = pd.read_csv(CARD_CSV).iloc[0]
    feat = next(
        f for f in json.loads(GEOJSON.read_text())["features"]
        if f["properties"]["city"] == "Austin"
    )
    fence = gpd.GeoSeries([shape(feat["geometry"])], crs=4326).to_crs(3857)
    fence_geom = fence.iloc[0]
    segs = gpd.read_file(SEGS)
    segs = segs[segs.has_aadt & segs.vmt_annual.notna() & (segs.vmt_annual > 0)].copy()
    total = float(segs.vmt_annual.sum())
    segs["pct"] = segs.vmt_annual / total * 100.0
    segs = segs.to_crs(3857)

    # v4.3 canvas: room under the map for a uniform horizontal legend.
    fig_w, fig_h = 18.0, 13.0
    fig = plt.figure(figsize=(fig_w, fig_h), dpi=100, facecolor="#111111")

    MARGIN = 0.0133
    GUTTER = 0.0133
    CARD_W = 0.230
    MAP_W = 0.730
    CONTENT_Y = 210 / (fig_h * 100)
    CONTENT_H = 978 / (fig_h * 100)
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
    info = draw_serpentine(ax, fb, lat, ext, fence_geom, cutout, px_w)
    # 5 mi bar at the bottom-right of the map, just left of the range line
    # (where the vertical legend column used to end).
    scalebar_bottom_right(ax, ext, 5, lat, right_x=info["x0"])

    m_per_px_true = ((ext[2] - ext[0]) / px_w) * math.cos(math.radians(lat))
    mi_per_px = m_per_px_true / 1609.344
    print(f"scale {m_per_px_true:.3f} true m/px ({mi_per_px:.5f} mi/px); axes {px_w:.0f}x{px_h:.0f}")
    print(f"roads {n_lines}; width {wmin:.2f}–{wmax:.2f} pt (scale {LW_MIN}–{LW_MAX} at 0–{VMAX}% share, linear)")
    print(
        f"serpentine {info['n']} legs, H={info['H_mi']:.2f} mi, pitch={info['pitch_mi']:.3f} mi, "
        f"length={info['length_mi']:.3f} mi, gap {info['gap_mi']:.2f} mi (v4.3 rule)"
    )
    cab = info["cab"]
    print(f"cab box mi: w={cab['w_mi']:.2f} h={cab['h_mi']:.2f}; notes={cab['notes']}; overlap={cab['overlaps_fence']}")

    draw_card(fig, [card_x, CONTENT_Y, CARD_W, CONTENT_H], card)

    title_y = CONTENT_Y + CONTENT_H + (1.0 - (CONTENT_Y + CONTENT_H)) * 0.48
    fig.text(0.5, title_y, "Austin", fontsize=48, fontweight="bold", color="white", ha="center", va="center")

    # Horizontal, uniform-width legend under the map, same placement as v4.3.
    cbar_inset = 0.10
    cax = fig.add_axes([
        map_x + MAP_W * cbar_inset,
        150 / (fig_h * 100),
        MAP_W * (1.0 - 2 * cbar_inset),
        16 / (fig_h * 100),
    ])
    sm = plt.cm.ScalarMappable(norm=NORM, cmap=CMAP)
    cb = fig.colorbar(sm, cax=cax, orientation="horizontal")
    ticks = [0.001, 0.003, 0.01, 0.03, 0.1, 0.3]
    cb.set_ticks(ticks)
    cb.set_ticklabels(["0.001%", "0.003%", "0.01%", "0.03%", "0.1%", "0.3%"])
    cb.ax.tick_params(labelsize=9.5, colors="white", pad=2)
    cb.ax.xaxis.set_label_position("top")
    cb.set_label(
        "Section annual VMT as a share of all counted-road VMT inside the Austin geofence  (log colour; width linear in share)",
        fontsize=9.5, color="white", labelpad=6,
    )
    cb.outline.set_edgecolor("#aaaaaa")
    cb.outline.set_linewidth(0.6)
    cb.ax.xaxis.set_tick_params(color="white")
    for sp in cb.ax.spines.values():
        sp.set_edgecolor("#aaaaaa")

    foot = (
        "Sources: Tesla; FHWA (VM-2, HM-20, HPMS 2024); Census 2020 & Vintage 2025.  "
        "Geofence © EwoutH/robotaxi_stats, CC BY 4.0 (18 Oct 2026).  Basemap © OpenStreetMap contributors.  "
        "Heat is ordinary traffic, not Tesla miles.  Range line: 279 mi at true scale, Tesla “279 mi (EPA est.).”  "
        "Robotaxi count: 778 (est.), Robotaxi Tracker, 28 Nov 2026.  Method in the README."
    )
    fig.text(
        MARGIN, 100 / (fig_h * 100),
        "\n".join(textwrap.wrap(foot, 155)),
        fontsize=7.6, color="#c8c8c8", va="top", linespacing=1.35,
    )

    path = OUT / "austin-geofence-v4.7.png"
    fig.savefig(path, dpi=100, facecolor=fig.get_facecolor())
    plt.close(fig)
    print("wrote", path, path.stat().st_size)
    for prev in (
        "austin-geofence-v4.png", "austin-geofence-v4.1.png", "austin-geofence-v4.2.png",
        "austin-geofence-v4.3.png", "austin-geofence-v4.4-start.png",
        "austin-geofence-v4.4-middle.png", "austin-geofence-v4.4-end.png",
        "austin-geofence-v4.5-previous.png", "austin-geofence-v4.5.png",
        "austin-geofence-v4.6.png",
    ):
        q = OUT / prev
        print(prev, "present", q.exists(), q.stat().st_size if q.exists() else 0)


if __name__ == "__main__":
    render()
