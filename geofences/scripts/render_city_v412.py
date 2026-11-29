#!/usr/bin/env python3
"""v4.13 city map (generic). Rose-gold range line, centered scale bar, bottom clearance.

v4.12 notes follow.

Usage: python3 geofences/scripts/render_city_v412.py <slug>
(needs data/<slug>_card.csv, _meta.json, _current.geojson,
segments_<slug>_current.gpkg from compute_city_card.py, and data/fleet_growth.json;
for slug austin, data/segments_austin.gpkg and data/austin_current.geojson)

Original Dallas docstring follows.

Current Dallas geofence (EwoutH/robotaxi_stats, 25 Nov 2026). Combined stats
are for the whole geofence. Title names Dallas and Richardson because both
are major cities (Vintage 2025 pop ≥ 50,000) with more than 10% of the city's
population inside the geofence. Ranks: #9 Dallas, #260 Richardson (Vintage 2025).
Robotaxi count is 252 (est.), Robotaxi Tracker, 28 Nov 2026.

Writes geofences/<slug>-geofence-v4.16.png. Does not overwrite v4.15 or earlier files.
Also: python3 geofences/scripts/render_city_v412.py --uncoil-v416  applies +8% strand spacing and a 40 px right margin in image space, then pads each crop to the compact-card 4:3 frame and centers the range-plate text. --fit-card-v416 runs only the pad/center step. --even-crop-v417 writes v4.17 even-pad crops from the uncoiled pre-4:3 maps. --even-crop-v418 writes v4.18 shared-aspect crops with real basemap padding.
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
_ctxt.USER_AGENT = "tesla-robotaxi-geofence-map/4.13 (small research render; OSM tile policy followed; cached)"

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "data"
OUT = ROOT / "geofences"
import sys
import time
if "--uncoil-v416" in sys.argv:
    # Image-space +8% pitch and right margin on the current v4.15 crops,
    # then pad to the compact-card 4:3 frame and center the range-plate text.
    import runpy
    runpy.run_path(str(Path(__file__).with_name("uncoil_serpentine_v416.py")), run_name="__main__")
    runpy.run_path(str(Path(__file__).with_name("fit_card_maps_v416.py")), run_name="__main__")
    sys.exit(0)
if "--fit-card-v416" in sys.argv:
    import runpy
    runpy.run_path(str(Path(__file__).with_name("fit_card_maps_v416.py")), run_name="__main__")
    sys.exit(0)
if "--even-crop-v417" in sys.argv:
    import runpy
    runpy.run_path(str(Path(__file__).with_name("even_crop_v417.py")), run_name="__main__")
    sys.exit(0)
if "--even-crop-v418" in sys.argv:
    import runpy
    runpy.run_path(str(Path(__file__).with_name("fit_card_maps_v418.py")), run_name="__main__")
    sys.exit(0)
SLUG = sys.argv[1]
GEOJSON = DATA / f"{SLUG}_current.geojson"
SEGS = (
    DATA / "segments_austin.gpkg"
    if SLUG == "austin"
    else DATA / f"segments_{SLUG}_current.gpkg"
)
CARD_CSV = DATA / f"{SLUG}_card.csv"
META = json.loads((DATA / f"{SLUG}_meta.json").read_text())
GROWTH = json.loads((DATA / "fleet_growth.json").read_text())[SLUG]
DOUMA_PER = 250  # goal = round(residents / 250)

MIN_POP_IN_FENCE = 10_000  # "meaningful share": >10% of the city AND at least 10k residents inside
MAJORS = [m for m in META["majors"] if m["pop_in_geofence"] >= MIN_POP_IN_FENCE]
MAJORS.sort(key=lambda m: -m["pop_in_geofence"])
TITLE_OVERRIDE = {"bay-area": "San Francisco Bay Area"}
if SLUG in TITLE_OVERRIDE:
    TITLE = TITLE_OVERRIDE[SLUG]
else:
    TITLE = " / ".join(m["name"] for m in MAJORS) or META["city"]
RANK_LINES = [f"#{m['rank']} {m['name']}" for m in MAJORS[:3]]
MORE = max(len(MAJORS) - 3, 0)
RT = META["robotaxis"]
import datetime as _dt
FENCE_DATE = _dt.date.fromisoformat(META["valid_from"]).strftime("%-d %b %Y")
OUT.mkdir(exist_ok=True)
CUTOUT = ROOT / "assets" / "cybercab-cutout.png"
# Do not set Inter as the figure default: the variable TTF has no named
# weights in matplotlib, and every title/stat would fall back to 400.

VMIN, VMAX = 0.001, 0.3
NORM = mcolors.LogNorm(VMIN, VMAX)
def _blue_red_cmap(n=256):
    """Perceptual blue→red in Lab, via a vivid purple mid so the path does not go muddy."""
    from skimage import color as _skcolor
    # #2B6CFF → #8A3DFF (purple, already off the gray axis) → #FF2D2D
    hexes = ("#2B6CFF", "#8A3DFF", "#FF2D2D")
    labs = []
    for h in hexes:
        rgb = np.array([int(h[i:i+2], 16) for i in (1, 3, 5)], float) / 255.0
        labs.append(_skcolor.rgb2lab(rgb.reshape(1, 1, 3))[0, 0])
    labs = np.asarray(labs)
    tt = np.linspace(0.0, 1.0, n)
    x = tt * (len(hexes) - 1)
    k = np.minimum(x.astype(int), len(hexes) - 2)
    u = (x - k)[:, None]
    lab = labs[k] * (1.0 - u) + labs[k + 1] * u
    dip = 1.0 - 0.18 * (4.0 * tt * (1.0 - tt))
    lab[:, 1] *= dip
    lab[:, 2] *= dip
    rgb = np.clip(_skcolor.lab2rgb(lab.reshape(-1, 1, 3)).reshape(-1, 3), 0, 1)
    return LinearSegmentedColormap.from_list("vmt_blue_red", rgb, N=n)


CMAP = _blue_red_cmap()
# Polished gold, lit from the upper left. Same sheen on every stretch of the bar.
# Sampled from assets/cybercab-cutout.png (opaque body, luminance percentiles).
# Copper / rose-gold of the icon, not the older yellow-gold bar.
METAL_INTENSITY_STOPS = [
    (0.00, (0x42, 0x27, 0x12)),
    (0.22, (0x76, 0x4B, 0x20)),
    (0.50, (0xA6, 0x7F, 0x45)),
    (0.78, (0xC4, 0xAB, 0x8C)),
    (1.00, (0xD7, 0xC2, 0xA8)),
]
BAR_WIDTH_PX = 11.0
# Centerline fillet; must exceed half-width so the inner corner stays slightly rounded.
CORNER_RADIUS_PX = 9.0
# Light direction: from upper left and a bit above the page (unit vector x, y, z).
METAL_LIGHT = ( -0.50, 0.55, 0.67 )

# Width is linear in VMT share, with a 1.0 px floor so low-share roads stay visible.
# Colour-scale cap (0.3%) → 7 px. Colour itself stays on the log scale.
LW_MIN, LW_MAX = 1.0, 7.0

# 1.6× the v4.5 rank size (14.5 pt).
RANK_PT = 14.5 * 1.6

CYBERCAB_RANGE_MI = 279.0
CYBERCAB_LABEL = "Cybercab range (est.)"
CYBERCAB_LABEL_PT = 10.5 * 1.5  # 15.75

GAP_MI_V42 = 0.80
GAP_MI_V43 = GAP_MI_V42 * 1.15  # 0.92 mi; v4.3 gap rule
GAP_MI = GAP_MI_V43 * 1.5   # 1.38 mi; wider gap between fence and range line

# v4.4 icon was 54 px wide; 2× = 108 px.
CAB_WIDTH_PX_V44 = 54
CAB_WIDTH_PX = CAB_WIDTH_PX_V44 * 2

CAB_CLEAR_PX = 15.0
# Bottom of the map axes: empty band under the scale bar / run count, then the bar itself.
BOTTOM_CLEAR_PX = 48
SCALE_LABEL_PT = 8.5 * 2  # 17
SCALE_BAR_LW = 3.0
SCALE_STACK_PX = 32  # bar + 17 pt label + small gap
ANNOT_GAP_PX = 14    # between annotation band and the map / serpentine
BOTTOM_ROOM_PX = BOTTOM_CLEAR_PX + SCALE_STACK_PX + ANNOT_GAP_PX  # 94
FENCE_PAD_PX = 24
FENCE_MIN_WIDTH_FRAC = 0.61
# Fence gets a larger pad than the tight coil (never cropped).
FENCE_MARGIN_PX = 48.0
COIL_RIGHT_PAD_PX = 40.0
COIL_PITCH_PX = 21.6
CAB_LINE_ICON_PX = 48.0
BOT_BAND_PX = 128.0
CURRENT_PACK = None
US_VMT = 3_318_485_319_230
# Est. annual miles per robotaxi: Tesla Safety Report Austin week
# ending 18 Oct 2026 (437,800 mi) ÷ 7 ÷ ~460 Austin robotaxis then
# × 365. Fleet ~460 is the contemporaneous late-Oct 2026 count
# (Robotaxi Tracker path: 265 on 30 Sep, 674 on 31 Oct; ~460 mid-month).
AVG_ANNUAL_MI_PER_ROBOTAXI = 437_800 / 7 * 365 / 460  # 49,626

def format_pct_1sig(pct):
    """Round a percent to the first non-zero digit (1 significant digit); never '0.000%'."""
    if pct <= 0:
        return "0%"
    s = f"{pct:.12f}".rstrip("0")
    # first non-zero after decimal
    frac = s.split(".")[1] if "." in s else ""
    lead = 0
    for ch in frac:
        if ch == "0":
            lead += 1
        else:
            break
    decimals = lead + 1
    rounded = round(pct, decimals)
    # if rounding carried (e.g. 0.0096 -> 0.010 at 3 dp), drop trailing zero by using fewer decimals
    text = f"{rounded:.{decimals}f}"
    if text.endswith("0") and decimals > 1:
        text = f"{round(pct, decimals-1):.{decimals-1}f}"
    return text + "%"





def format_2sig(x):
    """Two significant digits as a plain decimal; never '0' for a positive input."""
    if x <= 0:
        return None
    exp = int(math.floor(math.log10(abs(x))))
    decimals = max(0, 1 - exp)
    rounded = round(float(x), decimals)
    if rounded == 0:
        decimals += 1
        rounded = round(float(x), decimals)
    return f"{rounded:.{decimals}f}"


def format_nat_vmt_pct(pct):
    """National VMT share: one decimal, or '<0.1%' when smaller."""
    if pct < 0.1:
        return "<0.1%"
    return f"{pct:.1f}%"


def draw_number_est(ax, x, y, number, fontsize=20, color="white"):
    """Bold number with a 50%-size '(est.)' on the same baseline."""
    t = ax.text(
        x, y, str(number), fontsize=fontsize, fontweight="bold",
        color=color, va="baseline", ha="left",
    )
    ax.figure.canvas.draw()
    bb = t.get_window_extent(renderer=ax.figure.canvas.get_renderer())
    x1 = ax.transData.inverted().transform((bb.x1, bb.y0))[0]
    # ~4 px gap in card data coords (card is ~414 px wide)
    ax.text(
        x1 + 0.012, y, "(est.)", fontsize=fontsize * 0.5,
        color="#c8c8c8", va="baseline", ha="left",
    )



def cab_size(cutout, m_per_px):
    w = CAB_WIDTH_PX * m_per_px
    h = w * (cutout.shape[0] / cutout.shape[1])
    return w, h


def measure_title_merc(ax, m_per_px):
    """Title width/height in map units, including the dark bbox pad."""
    tmp = ax.text(
        0, 0, CYBERCAB_LABEL, fontsize=CYBERCAB_LABEL_PT, color="white",
        fontweight="normal", va="bottom", ha="left",
        bbox=dict(fc="black", ec="none", alpha=0.55, pad=2.2),
    )
    ax.figure.canvas.draw()
    r = tmp.get_window_extent(renderer=ax.figure.canvas.get_renderer())
    tmp.remove()
    return r.width * m_per_px, r.height * m_per_px


def clearance_px(box, geom, m_per_px):
    if geom is None or geom.is_empty:
        return float("inf")
    if box.intersects(geom):
        inter = box.intersection(geom)
        # negative if overlapping, in px
        return -((inter.area ** 0.5) / m_per_px) if not inter.is_empty else 0.0
    return float(box.distance(geom) / m_per_px)


def place_cab_and_title(ax, cutout, xs, ys, ext, px_w, fence_geom, lat, width_merc, roads_geom=None):
    """Park the car with ≥15 px gap from fence, roads, bars, title, and map edges.

    The 1.38 mi fence-to-range gap is narrower than the 108 px car plus margins,
    so the car sits above the serpentine, beside the range title.
    """
    from shapely.geometry import LineString

    m_per_px = (ext[2] - ext[0]) / px_w
    clear = CAB_CLEAR_PX * m_per_px
    w, h = cab_size(cutout, m_per_px)
    title_w, title_h = measure_title_merc(ax, m_per_px)
    bar_top = float(ys.max()) + width_merc / 2.0
    # Shelf above the bars
    y0 = bar_top + clear
    y1 = y0 + h
    # If the shelf would hit the map top, drop it to keep 15 px under the axes edge
    if y1 + clear > ext[3]:
        y1 = ext[3] - clear
        y0 = y1 - h
    # Group: [car] 15px [title], centered on the serpentine, then clamped
    group_w = w + clear + title_w
    mid = (float(xs[0]) + float(xs[-1])) / 2.0
    x_left = mid - group_w / 2.0
    min_x = ext[0] + clear
    max_x = ext[2] - clear
    if x_left < min_x:
        x_left = min_x
    if x_left + group_w > max_x:
        x_left = max_x - group_w
    x0, x1 = x_left, x_left + w
    title_x = x1 + clear
    # Vertically center the title on the car
    title_y = (y0 + y1) / 2.0

    cab_box = shapely_box(x0, y0, x1, y1)
    title_box = shapely_box(title_x, title_y - title_h / 2.0, title_x + title_w, title_y + title_h / 2.0)
    bar_geom = LineString(list(zip(xs, ys))).buffer(width_merc / 2.0, cap_style=2, join_style=1)
    notes = ["cab above the range line, beside the title (1.38 mi gap too narrow for 108 px car + 15 px margins)"]

    # Nudge up if we still clip the bars (shouldn't after bar_top+clear)
    if cab_box.intersects(bar_geom):
        y0 = bar_geom.bounds[3] + clear
        y1 = y0 + h
        cab_box = shapely_box(x0, y0, x1, y1)
        title_y = (y0 + y1) / 2.0
        title_box = shapely_box(title_x, title_y - title_h / 2.0, title_x + title_w, title_y + title_h / 2.0)
        notes.append("nudged cab up to clear the bars")

    clears = {
        "fence": clearance_px(cab_box, fence_geom, m_per_px),
        "bars": clearance_px(cab_box, bar_geom, m_per_px),
        "title": clearance_px(cab_box, title_box, m_per_px),
        "roads": clearance_px(cab_box, roads_geom, m_per_px) if roads_geom is not None else float("inf"),
        "map_left": (x0 - ext[0]) / m_per_px,
        "map_right": (ext[2] - x1) / m_per_px,
        "map_bottom": (y0 - ext[1]) / m_per_px,
        "map_top": (ext[3] - y1) / m_per_px,
    }
    ok = all(v >= CAB_CLEAR_PX - 0.05 for v in clears.values())
    if not ok:
        notes.append("CLEARANCE SHORTFALL")

    ax.text(
        title_x, title_y, CYBERCAB_LABEL, ha="left", va="center",
        fontsize=CYBERCAB_LABEL_PT, color="white", zorder=18, fontweight="normal",
        bbox=dict(fc="black", ec="none", alpha=0.55, pad=2.2),
    )
    ax.imshow(
        cutout, extent=(x0, x1, y0, y1),
        origin="upper", interpolation="lanczos", zorder=20,
        aspect="auto", clip_on=True,
    )
    return dict(
        x0=x0, x1=x1, y0=y0, y1=y1,
        w_mi=merc_to_miles(w, lat), h_mi=merc_to_miles(h, lat),
        notes=notes, clears_px=clears, ok=ok,
        overlaps_fence=clears["fence"] < CAB_CLEAR_PX,
    )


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
    sources = [
        ctx.providers.OpenStreetMap.Mapnik,
        ctx.providers.OpenStreetMap.DE,
        ctx.providers.OpenStreetMap.HOT,
        ctx.providers.OpenStreetMap.France,
    ]
    last_err = None
    img = e = None
    for src in sources:
        name = getattr(src, "name", None) or src.get("name", src)
        for attempt in range(1, 4):
            try:
                print(f"tiles {name} z={z} attempt {attempt}", flush=True)
                img, e = ctx.bounds2img(
                    ext[0], ext[1], ext[2], ext[3],
                    zoom=z, source=src, ll=False,
                    max_retries=4, wait=1.5, timeout=(30, 90),
                )
                last_err = None
                break
            except Exception as err:
                last_err = err
                print(f"tiles {name} attempt {attempt} failed: {err}", flush=True)
                time.sleep(1.5 * attempt)
        if img is not None:
            break
    if img is None:
        raise RuntimeError(f"basemap tiles failed for {SLUG}") from last_err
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


def scalebar_under_map(ax, ext, miles, lat, map_left, map_right, y0, m_per_px, color="white", serp_left=None):
    """5 mi bar centered horizontally on the visible map (the cropped axes)."""
    L = miles_to_merc(miles, lat)
    pad = 8 * m_per_px
    # The bar sits in the bottom clearance, below the fence and the
    # range line, so it can be centered on the visible map.
    cx = (map_left + map_right) / 2.0
    x0, x1 = cx - L / 2.0, cx + L / 2.0
    if x0 < map_left + pad:
        x0, x1 = map_left + pad, map_left + pad + L
    if x1 > map_right - pad:
        x1, x0 = map_right - pad, map_right - pad - L
    # Snap to pixel centers so the bar is not 1–2 px off the visual mid-line (#37).
    def _snap(x):
        return map_left + round((x - map_left) / m_per_px) * m_per_px
    x0, x1, y0 = _snap(x0), _snap(x1), _snap(y0)
    ax.plot([x0, x1], [y0, y0], color=color, lw=SCALE_BAR_LW, zorder=14, solid_capstyle="butt")
    ax.text(
        (x0 + x1) / 2.0, y0 + 5 * m_per_px, f"{miles} mi",
        ha="center", va="bottom", fontsize=SCALE_LABEL_PT, color=color, zorder=14,
        fontweight="normal",
        bbox=dict(fc="black", ec="none", alpha=0.45, pad=1.6),
    )
    return x0, x1, y0


def draw_run_count(ax, xs, n, y0, m_per_px, color="white", va="top"):
    """Label back-and-forth runs under the serpentine when there are more than four."""
    if n is None or n <= 4:
        return
    cx = (float(min(xs)) + float(max(xs))) / 2.0
    ax.text(
        cx, y0, f"×{n} runs",
        ha="center", va=va, fontsize=SCALE_LABEL_PT, color=color, zorder=14,
        fontweight="normal",
        bbox=dict(fc="black", ec="none", alpha=0.45, pad=1.6),
    )


PLACE_LABEL_PRIORITY = {
    "bay-area": ["San Francisco", "Oakland", "San Jose", "Palo Alto"],
}

def _load_place_label_points(slug):
    """Census 2020 place representative points, clipped to the current fence."""
    path = ROOT / "geofences" / "data" / "place_label_points.json"
    if not path.exists():
        return []
    try:
        data = json.loads(path.read_text())
    except Exception:
        return []
    return list(data.get(slug) or [])


def draw_place_labels(ax, slug, ext, bar_geom=None, m_per_px=None):
    """Small, legible labels for the main cities inside the fence.

    Coordinates are representative points of Census 2020 place polygons
    clipped to the geofence (same places as the card meta). Labels are
    nudged or dropped so they do not overlap each other or the range line.
    """
    from matplotlib import patheffects as _pe

    raw = _load_place_label_points(slug)
    if not raw:
        return
    # Use the unfiltered meta majors (e.g. Doral in Miami) plus any
    # explicitly requested names such as Palo Alto.
    majors = {m["name"]: m for m in (META.get("majors") or [])}
    priority = PLACE_LABEL_PRIORITY.get(slug) or []
    cands = []
    for rec in raw:
        name = rec.get("name")
        if not name or name.lower() == "bay area":
            continue
        if name not in majors and name not in priority:
            continue
        cands.append(rec)
    if not cands:
        return

    def sort_key(rec):
        name = rec["name"]
        pri = priority.index(name) if name in priority else len(priority) + 1
        pop = rec.get("pop_in_geofence") or (majors.get(name) or {}).get("pop_in_geofence") or 0
        return (pri, -pop)

    cands.sort(key=sort_key)

    if m_per_px is None:
        # Fallback; caller should pass the axes scale.
        m_per_px = (ext[2] - ext[0]) / 1314.0
    fs = 10
    # Keep labels off the very edge and out of the bottom scale-bar band.
    pad = 14 * m_per_px
    placed = []

    def box_for(x, y, text):
        w = 0.58 * fs * max(len(text), 1) * m_per_px
        h = 1.25 * fs * m_per_px
        return shapely_box(x - w / 2, y - h / 2, x + w / 2, y + h / 2)

    def ok(box, x, y):
        if x < ext[0] + pad or x > ext[2] - pad or y < ext[1] + pad or y > ext[3] - pad:
            return False
        if bar_geom is not None and not bar_geom.is_empty and box.intersects(bar_geom):
            return False
        for other in placed:
            if box.intersects(other["box"]):
                return False
        return True

    # Try the natural point, then a tight ring of nudges.
    nudge_px = [
        (0, 0),
        (0, 16), (0, -16), (18, 0), (-18, 0),
        (16, 16), (16, -16), (-16, 16), (-16, -16),
        (0, 32), (0, -32), (32, 0), (-32, 0),
        (28, 20), (28, -20), (-28, 20), (-28, -20),
    ]
    for rec in cands:
        g = gpd.GeoSeries.from_xy([float(rec["lon"])], [float(rec["lat"])], crs=4326).to_crs(3857)
        x0, y0 = float(g.x.iloc[0]), float(g.y.iloc[0])
        chosen = None
        for dx, dy in nudge_px:
            x, y = x0 + dx * m_per_px, y0 + dy * m_per_px
            box = box_for(x, y, rec["name"])
            if ok(box, x, y):
                chosen = (x, y, box)
                break
        if not chosen:
            print(f"place label skipped (overlap): {rec['name']}", flush=True)
            continue
        x, y, box = chosen
        placed.append({"name": rec["name"], "x": x, "y": y, "box": box})

    for lab in placed:
        ax.text(
            lab["x"], lab["y"], lab["name"],
            ha="center", va="center",
            fontsize=fs, fontweight=600,
            color=(1, 1, 1, 0.92),
            zorder=13, clip_on=True,
            path_effects=[_pe.withStroke(linewidth=2.6, foreground=(0.05, 0.05, 0.07, 0.75))],
        )
    if placed:
        print("place labels:", ", ".join(l["name"] for l in placed), flush=True)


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


def serpentine_fit_fence(x0, y_lo, y_hi, total_merc, max_width_merc, min_pitch_merc, lat):
    """279 mi serpentine whose vertical edges sit exactly at y_lo and y_hi."""
    H = y_hi - y_lo
    if H <= 1e-9 or max_width_merc <= 1e-9:
        return None
    n_max = int(math.floor((total_merc - 1e-9) / H))
    if n_max < 2:
        return None
    n_min = max(2, math.ceil((total_merc - max_width_merc) / H - 1e-12))
    if n_min > n_max:
        return None
    for n in range(n_min, n_max + 1):
        width = total_merc - n * H
        if width <= 0 or width > max_width_merc + 10.0:
            continue
        pitch = width / (n - 1)
        if min_pitch_merc and pitch < min_pitch_merc - 1e-9:
            continue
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
        return (
            np.array(xs), np.array(ys), length, n,
            merc_to_miles(H, lat), merc_to_miles(pitch, lat),
        )
    return None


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


def fillet_polyline(xs, ys, radius, n_arc=14):
    """Replace every sharp corner with a short circular arc of uniform radius."""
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
            out_x.append(p1[0])
            out_y.append(p1[1])
            continue
        half = abs(turn) / 2.0
        offset = radius / math.tan(half)
        offset = min(offset, lu * 0.49, lv * 0.49)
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
        out_x.append(end[0])
        out_y.append(end[1])
    out_x.append(xs[-1])
    out_y.append(ys[-1])
    return np.asarray(out_x), np.asarray(out_y)


def densify_path(xs, ys, spacing):
    """Even samples along a polyline, about `spacing` apart in map units."""
    xs, ys = np.asarray(xs, float), np.asarray(ys, float)
    dist = np.hypot(np.diff(xs), np.diff(ys))
    s = np.concatenate([[0.0], np.cumsum(dist)])
    if s[-1] <= 0:
        return xs, ys
    n = max(int(math.ceil(s[-1] / spacing)) + 1, 2)
    t = np.linspace(0.0, s[-1], n)
    return np.interp(t, s, xs), np.interp(t, s, ys)


def path_normals(xs, ys):
    """Unit left-normals of a dense polyline (average of adjacent segment normals)."""
    pts = np.column_stack([xs, ys])
    d = np.diff(pts, axis=0)
    ln = np.hypot(d[:, 0], d[:, 1])
    ln = np.maximum(ln, 1e-12)
    T = d / ln[:, None]
    Nseg = np.column_stack([-T[:, 1], T[:, 0]])
    N = np.empty_like(pts)
    N[0] = Nseg[0]
    N[-1] = Nseg[-1]
    N[1:-1] = Nseg[:-1] + Nseg[1:]
    nn = np.hypot(N[:, 0], N[:, 1])
    nn = np.maximum(nn, 1e-12)
    return N / nn[:, None]


def metal_rgb(intensity):
    """Map 0–1 lighting intensity to polished-gold RGB in 0–1 floats."""
    stops_x, stops_c = zip(*METAL_INTENSITY_STOPS)
    rgb = np.column_stack([np.interp(intensity, stops_x, ch) for ch in zip(*stops_c)])
    return np.clip(rgb / 255.0, 0.0, 1.0)


def metal_sheen_rgb(s, normals):
    """Cylinder sheen at signed width coordinate s in [-1, 1], lit from upper left.

    The light is fixed in map space, so parallel stretches share the same highlight
    side (left on verticals, top on horizontals) and corners blend uniformly.
    """
    Lx, Ly, Lz = METAL_LIGHT
    nrm = math.hypot(Lx, Ly, Lz) or 1.0
    Lx, Ly, Lz = Lx / nrm, Ly / nrm, Lz / nrm
    # s = -1 is the +N (left-of-path) edge; 3D normal leans that way.
    nz = np.sqrt(np.clip(1.0 - s**2, 0.0, 1.0))
    nx = -s * normals[:, 0]
    ny = -s * normals[:, 1]
    ndotl = np.clip(nx * Lx + ny * Ly + nz * Lz, 0.0, 1.0)
    spec = ndotl ** 10
    intensity = np.clip(0.12 + 0.70 * ndotl + 0.28 * spec, 0.0, 1.0)
    return metal_rgb(intensity)


def draw_gold_range_line(ax, xs, ys, width_merc, outline_merc, radius_merc, spacing_merc):
    """One continuous bent metal bar: uniform width, filleted corners, one sheen."""
    xs, ys = fillet_polyline(xs, ys, radius_merc, n_arc=16)
    xs, ys = densify_path(xs, ys, spacing_merc)
    N = path_normals(xs, ys)
    hw = width_merc / 2.0
    pad = outline_merc

    # Single dark under-stroke, same rounded path, slightly wider.
    # Build the outline as a closed ribbon around the path (no segment caps).
    n_across = 25
    s = np.linspace(-1.0, 1.0, n_across)
    X = xs[:, None] + N[:, 0, None] * (s[None, :] * hw)
    Y = ys[:, None] + N[:, 1, None] * (s[None, :] * hw)
    # Outline polygon: left edge + reversed right edge, plus square-ish ends.
    ox = np.concatenate([
        xs + N[:, 0] * (hw + pad),
        (xs - N[:, 0] * (hw + pad))[::-1],
    ])
    oy = np.concatenate([
        ys + N[:, 1] * (hw + pad),
        (ys - N[:, 1] * (hw + pad))[::-1],
    ])
    ax.fill(ox, oy, facecolor="#1a1208", edgecolor="none", zorder=15, linewidth=0, joinstyle="round")

    # Intensity at every vertex, then a Gouraud mesh so the sheen is continuous
    # around the fillets and identical on every straight.
    C = np.empty((len(xs), n_across))
    Lx, Ly, Lz = METAL_LIGHT
    nrm = math.hypot(Lx, Ly, Lz) or 1.0
    Lx, Ly, Lz = Lx / nrm, Ly / nrm, Lz / nrm
    for j, sj in enumerate(s):
        nz = math.sqrt(max(0.0, 1.0 - sj * sj))
        nx = -sj * N[:, 0]
        ny = -sj * N[:, 1]
        ndotl = np.clip(nx * Lx + ny * Ly + nz * Lz, 0.0, 1.0)
        C[:, j] = np.clip(0.12 + 0.70 * ndotl + 0.28 * ndotl ** 10, 0.0, 1.0)
    cmap = LinearSegmentedColormap.from_list(
        "metal_rosegold",
        [(a, (r / 255, g / 255, b / 255)) for a, (r, g, b) in METAL_INTENSITY_STOPS],
        N=256,
    )
    ax.pcolormesh(
        X, Y, C, cmap=cmap, shading="gouraud", vmin=0.0, vmax=1.0,
        zorder=16, rasterized=True,
    )


def bar_half_merc(m_per_px):
    """Visual half-width of the metal bar, including the dark outline."""
    return (BAR_WIDTH_PX / 2.0 + 0.8) * m_per_px


def draw_serpentine(ax, fence_bounds, lat, ext, fence_geom, cutout, px_w, roads_geom=None, label_above_px=None):
    """Tight close-pitched range line; leftover length is a partial last run."""
    total = miles_to_merc(CYBERCAB_RANGE_MI, lat)
    m_per_px = (ext[2] - ext[0]) / px_w
    half = bar_half_merc(m_per_px)
    pack = CURRENT_PACK or {}
    if pack.get("fitted"):
        fitted = pack["fitted"]
        x0 = pack["x0"]
        y_lo, y_hi = pack["y_lo"], pack["y_hi"]
    else:
        gap = miles_to_merc(GAP_MI, lat)
        x0 = fence_bounds[2] + gap
        top_band = (label_above_px if label_above_px is not None else FENCE_MARGIN_PX) * m_per_px
        y_lo = ext[1] + BOT_BAND_PX * m_per_px + half
        y_hi = ext[3] - top_band - half
        fitted = tight_serpentine(x0, y_lo, y_hi, total, COIL_PITCH_PX * m_per_px)
        if fitted is None:
            raise RuntimeError(f"serpentine does not fit for {SLUG}")
    xs, ys = fitted["xs"], fitted["ys"]
    draw_gold_range_line(
        ax, xs, ys,
        BAR_WIDTH_PX * m_per_px, 0.8 * m_per_px,
        CORNER_RADIUS_PX * m_per_px, 1.2 * m_per_px,
    )
    n_runs = fitted["n_runs"]
    return dict(
        n=n_runs, n_runs=n_runs,
        H_mi=merc_to_miles(fitted["H"], lat),
        pitch_mi=merc_to_miles(fitted["pitch"], lat),
        length_mi=merc_to_miles(fitted["length"], lat), length_merc=fitted["length"],
        gap_mi=GAP_MI, x0=x0, fence_right=fence_bounds[2],
        xs=xs, ys=ys, cab=None, half=half, y_lo=fitted["y_lo"], y_hi=fitted["y_hi"],
    )


def draw_card(fig, rect, row):
    from matplotlib.patches import FancyBboxPatch, Rectangle

    ax = fig.add_axes(rect, facecolor="#1a1a1a")
    for sp in ax.spines.values():
        sp.set_color("#555555")
        sp.set_linewidth(0.8)
    ax.set_xticks([])
    ax.set_yticks([])
    ax.set_xlim(0, 1)
    ax.set_ylim(0, 1)
    x, mid = 0.09, 0.52

    goal = int(GROWTH["goal"])
    weekly = GROWTH.get("weekly")
    date_50 = GROWTH.get("date_50_label")
    pct_goal = (RT / goal * 100.0) if RT else None
    frac = min(1.0, RT / goal) if RT else 0.0
    share = (RT * AVG_ANNUAL_MI_PER_ROBOTAXI / float(row.vmt_annual) * 100.0) if RT else None
    per = (RT / float(row.pop_2020) * 100_000) if RT else None
    print(
        f"douma residents={float(row.pop_2020):,.1f} goal={goal:,} "
        f"current={RT if RT else 'n/a'} pct="
        f"{f'{pct_goal:.1f}%' if pct_goal is not None else 'n/a'} "
        f"weekly={f'{weekly*100:.2f}%' if weekly else 'n/a'} date50={date_50 or 'n/a'}",
        flush=True,
    )

    # Headline: Robotaxi saturation percentage = current / (residents/250),
    # plus the progress bar. Chicago-model explainer is the sub-label only.
    ax.text(
        x, 0.980,
        "Robotaxi saturation percentage",
        fontsize=12.5, color="#d8d8d8", va="top", ha="left",
    )
    if pct_goal is not None:
        draw_number_est(ax, x, 0.900, f"{pct_goal:.1f}%", fontsize=42)
    else:
        ax.text(x, 0.900, "n/a", fontsize=42, fontweight="bold", color="white", va="baseline", ha="left")
    ax.text(
        x, 0.876,
        "James Douma's Chicago model:\n1 robotaxi per ~250 people = saturation/equilibrium",
        fontsize=8, color="#a8a8a8", va="top", ha="left", linespacing=1.35,
    )

    bar_x, bar_w, bar_h, bar_y = x, 0.82, 0.020, 0.800
    ax.add_patch(Rectangle((bar_x, bar_y), bar_w, bar_h, facecolor="#2a2a2a", edgecolor="#555555", linewidth=0.6, zorder=2))
    if frac > 0:
        ax.add_patch(Rectangle((bar_x, bar_y), bar_w * frac, bar_h, facecolor="#FF2D2D", edgecolor="none", zorder=3))
    tick_x = bar_x + 0.5 * bar_w
    ax.plot([tick_x, tick_x], [bar_y - 0.004, bar_y + bar_h + 0.004], color="white", lw=0.9, zorder=4, solid_capstyle="butt")
    ax.text(tick_x, bar_y + bar_h + 0.005, "50%", fontsize=7, color="#d0d0d0", ha="center", va="bottom", zorder=4)

    ax.text(x, 0.786, "Current", fontsize=9, color="#d8d8d8", va="top", ha="left")
    ax.text(mid, 0.786, "Douma goal", fontsize=9, color="#d8d8d8", va="top", ha="left")
    if RT:
        draw_number_est(ax, x, 0.738, f"{RT:,}", fontsize=16)
    else:
        ax.text(x, 0.738, "n/a", fontsize=16, fontweight="bold", color="white", va="baseline", ha="left")
    ax.text(mid, 0.738, f"{goal:,}", fontsize=16, fontweight="bold", color="white", va="baseline", ha="left")

    # Geofence VMT: robotaxi share of fence traffic miles only — no raw miles.
    ax.text(x, 0.710, "Geofence VMT", fontsize=12.5, color="#d8d8d8", va="top", ha="left")
    if share is not None:
        draw_number_est(ax, x, 0.650, format_2sig(share) + "%", fontsize=26)
    else:
        ax.text(x, 0.650, "n/a", fontsize=26, fontweight="bold", color="white", va="baseline", ha="left")
    ax.text(x, 0.624, "robotaxi share of traffic miles in the fence", fontsize=8, color="#a8a8a8", va="top", ha="left")

    ax.text(x, 0.584, "Robotaxis per capita", fontsize=12.5, color="#d8d8d8", va="top", ha="left")
    if per is not None:
        draw_number_est(ax, x, 0.524, format_2sig(per), fontsize=26)
        ax.text(x, 0.498, "per 100,000 residents", fontsize=11, color="#c8c8c8", va="top", ha="left")
    else:
        ax.text(x, 0.524, "n/a", fontsize=26, fontweight="bold", color="white", va="baseline", ha="left")

    y_date, y_gr, y_src = 0.464, 0.430, 0.396
    if date_50 and date_50 != "reached":
        t_date = ax.text(
            x, y_date, f"50% of adoption goal by {date_50}",
            fontsize=16, fontweight="bold", color="white", va="top", ha="left",
        )
        ax.figure.canvas.draw()
        bb = t_date.get_window_extent(renderer=ax.figure.canvas.get_renderer())
        x1 = ax.transData.inverted().transform((bb.x1, bb.y0))[0]
        ax.text(x1 + 0.012, y_date, "(est.)", fontsize=8, color="#c8c8c8", va="top", ha="left")
    elif date_50 == "reached":
        ax.text(x, y_date, "50% of adoption goal: reached", fontsize=16, fontweight="bold", color="white", va="top", ha="left")
    else:
        ax.text(x, y_date, "50% of adoption goal: n/a", fontsize=16, fontweight="bold", color="white", va="top", ha="left")

    ax.text(x, y_gr, "Weekly fleet growth", fontsize=9, color="#d8d8d8", va="top", ha="left")
    if weekly is not None:
        draw_number_est(ax, mid, y_gr - 0.018, f"{weekly * 100:.1f}%", fontsize=15)
    else:
        ax.text(mid, y_gr, "n/a", fontsize=15, fontweight="bold", color="white", va="top", ha="left")

    ax.text(
        x, y_src,
        "S-curve model, base case (est.); see repo",
        fontsize=8, color="#a8a8a8", va="top", ha="left",
    )

    # Population, ranks, and area sit as a lower group anchored to the floor
    # so 1-rank and 3-rank cards do not collide with Area.
    y_area = 0.086
    n = len(RANK_LINES)
    if n <= 1:
        rank_pt, rank_step = RANK_PT, 0.050
    elif n == 2:
        rank_pt, rank_step = RANK_PT, 0.048
    else:
        rank_pt, rank_step = 16.0, 0.034
    more_h = 0.026 if MORE else 0.0
    y_rank = y_area + 0.020 + n * rank_step + more_h
    y_pop_num = y_rank + 0.050
    y_pop = y_pop_num + 0.042

    ax.text(x, y_pop, "Population, % of US", fontsize=11.5, color="#d8d8d8", va="top", ha="left")
    ax.text(mid, y_pop, "% of US annual VMT", fontsize=11.5, color="#d8d8d8", va="top", ha="left")
    ax.text(x, y_pop_num, f"{row.pop_pct_us:.3f}%", fontsize=20, fontweight="bold", color="white", va="top", ha="left")
    ax.text(mid, y_pop_num, format_nat_vmt_pct(float(row.vmt_pct_us)), fontsize=20, fontweight="bold", color="white", va="top", ha="left")
    for i, line in enumerate(RANK_LINES):
        ax.text(x, y_rank - i * rank_step, line, fontsize=rank_pt, color="#e8e8e8", va="top", ha="left")
    if MORE:
        ax.text(
            x, y_rank - n * rank_step,
            f"+ {MORE} more cities of 50k+",
            fontsize=10.5, color="#c0c0c0", va="top", ha="left",
        )

    ax.text(x, y_area, "Area, % of US land", fontsize=12, color="#d8d8d8", va="top", ha="left")
    ax.text(x, y_area - 0.036, f"{row.area_pct_us_land:.4f}%", fontsize=17, fontweight="bold", color="white", va="top", ha="left")
    ax.text(x, y_area - 0.070, f"{row.area_sq_mi:,.0f} sq mi", fontsize=11, color="#c0c0c0", va="top", ha="left")
    ax.text(mid, y_area, "Road miles, % of US", fontsize=12, color="#d8d8d8", va="top", ha="left")
    ax.text(mid, y_area - 0.036, f"{row.road_pct_us:.3f}%", fontsize=17, fontweight="bold", color="white", va="top", ha="left")
    ax.text(mid, y_area - 0.070, f"{row.road_mi_hpms:,.0f} mi", fontsize=11, color="#c0c0c0", va="top", ha="left")


def _write_map_view(slug, ext, info=None, crop=None):
    """Merge this city's map-axes extent into geofences/data/map_view.json."""
    path = ROOT / "geofences" / "data" / "map_view.json"
    data = {}
    if path.exists():
        try:
            data = json.loads(path.read_text())
        except Exception:
            data = {}
    rec = {"extent": [float(ext[0]), float(ext[1]), float(ext[2]), float(ext[3])]}
    if info and info.get("x0") is not None:
        rec["serpentine_left"] = float(info["x0"])
        rec["serpentine_left_frac"] = float((info["x0"] - ext[0]) / (ext[2] - ext[0]))
    majors = {m["name"]: m for m in (META.get("majors") or [])}
    priority = PLACE_LABEL_PRIORITY.get(slug) or []
    labels = []
    seen = set()
    for rec_lab in _load_place_label_points(slug):
        name = rec_lab.get("name")
        if not name or name.lower() == "bay area":
            continue
        if name not in majors and name not in priority:
            continue
        key = name.lower()
        if key in seen:
            continue
        seen.add(key)
        labels.append({"name": name, "lon": float(rec_lab["lon"]), "lat": float(rec_lab["lat"])})
    if slug == "bay-area":
        want = [n.lower() for n in (PLACE_LABEL_PRIORITY.get(slug) or [])]
        labels = sorted(labels, key=lambda r: want.index(r["name"].lower()) if r["name"].lower() in want else 99)[:4]
    rec["labels"] = labels
    if crop:
        rec.update(crop)
    data[slug] = rec
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2) + "\n")


def fmt_run_count(n):
    """Real run count, e.g. ×9 runs or ×9.5 runs."""
    if n is None:
        return ""
    if abs(n - round(n)) < 0.05:
        return f"×{int(round(n))} runs"
    return f"×{n:.1f} runs"


def tight_serpentine(x0, y_lo, y_hi, total, pitch):
    """Close-pitched legs; leftover length is a partial-height final run."""
    H = y_hi - y_lo
    if H <= 1e-9 or pitch <= 1e-9 or total <= 0:
        return None
    k1 = int(math.ceil((total - H) / (H + pitch) - 1e-12))
    k1 = max(1, k1)
    last = total - k1 * (H + pitch)
    if last > H + 1e-6:
        k1 += 1
        last = total - k1 * (H + pitch)
    if last <= 1e-9:
        if k1 <= 1:
            return None
        k1 -= 1
        last = total - k1 * (H + pitch)
    if last <= 1e-9 or last > H + 1e-5:
        return None
    k = k1 + 1
    xs, ys = [x0], [y_hi]
    going_down = True
    x = x0
    for i in range(k):
        Hi = H if i < k1 else last
        y_end = (y_hi - Hi) if going_down else (y_lo + Hi)
        xs.append(x)
        ys.append(y_end)
        if i < k - 1:
            x = x + pitch
            xs.append(x)
            ys.append(y_end)
            going_down = not going_down
    length = sum(
        math.hypot(xs[i + 1] - xs[i], ys[i + 1] - ys[i])
        for i in range(len(xs) - 1)
    )
    return {
        "xs": np.array(xs),
        "ys": np.array(ys),
        "length": length,
        "n_runs": k1 + last / H,
        "k": k,
        "last": last,
        "H": H,
        "width": (k - 1) * pitch,
        "x0": x0,
        "y_lo": y_lo,
        "y_hi": y_hi,
        "pitch": pitch,
    }


def place_cab_range_caption(ax, cutout, xs, ys, ext, px_w, n_runs, y_mid):
    """Two lines under the coil: [icon] Cybercab range (est.)
                                        ×N runs
    Icon top/bottom align with line-1 top and line-2 bottom. The block is
    centered under the zigzag and drawn unclipped.
    """
    m_per_px = (ext[2] - ext[0]) / px_w
    line1 = CYBERCAB_LABEL
    line2 = fmt_run_count(n_runs)
    label = f"{line1}\n{line2}"
    mid = (float(np.min(xs)) + float(np.max(xs))) / 2.0

    probe = ax.text(
        mid, y_mid, label, ha="left", va="center",
        fontsize=CYBERCAB_LABEL_PT, color="white",
        fontweight="normal", linespacing=1.2, clip_on=False,
    )
    ax.figure.canvas.draw()
    r = probe.get_window_extent(renderer=ax.figure.canvas.get_renderer())
    inv = ax.transData.inverted()
    p0 = inv.transform((r.x0, r.y0))
    p1 = inv.transform((r.x1, r.y1))
    probe.remove()
    text_w = abs(p1[0] - p0[0])
    text_h = abs(p1[1] - p0[1])
    icon_h = text_h
    icon_w = icon_h * (cutout.shape[1] / max(cutout.shape[0], 1))
    gap = 8 * m_per_px
    group_w = icon_w + gap + text_w
    x_left = mid - group_w / 2.0
    min_x = ext[0] + 6 * m_per_px
    max_x = ext[2] - 6 * m_per_px
    if x_left < min_x:
        x_left = min_x
    if x_left + group_w > max_x:
        x_left = max_x - group_w
    x0, x1 = x_left, x_left + icon_w
    y_top = y_mid + text_h / 2.0
    y_bot = y_mid - text_h / 2.0
    min_y = ext[1] + 6 * m_per_px
    max_y = ext[1] + (BOT_BAND_PX - 8) * m_per_px
    if y_bot < min_y:
        shift = min_y - y_bot
        y_bot += shift
        y_top += shift
    if y_top > max_y:
        shift = y_top - max_y
        y_bot -= shift
        y_top -= shift
    ax.imshow(
        cutout, extent=(x0, x1, y_bot, y_top),
        origin="upper", interpolation="lanczos", zorder=20,
        aspect="auto", clip_on=False,
    )
    ax.text(
        x1 + gap, (y_top + y_bot) / 2.0, label, ha="left", va="center",
        fontsize=CYBERCAB_LABEL_PT, color="white", zorder=18, fontweight="normal",
        linespacing=1.2, clip_on=False,
        bbox=dict(fc="black", ec="none", alpha=0.55, pad=2.0),
    )
    return {"ok": True, "notes": ["two-line cab caption under the serpentine"], "clears_px": {}}


def pack_map_extent(fb, lat, px_w, px_h, label_above_px, quiet=False):
    """Largest uncropped fence, generous fence pads, tight close-pitched coil."""
    global CURRENT_PACK
    total = miles_to_merc(CYBERCAB_RANGE_MI, lat)
    fence_w = fb[2] - fb[0]
    fence_h = fb[3] - fb[1]
    top_px = max(float(label_above_px or 0), FENCE_MARGIN_PX)

    def try_pack(mpp):
        half = bar_half_merc(mpp)
        left = FENCE_MARGIN_PX * mpp
        top = top_px * mpp
        bot = BOT_BAND_PX * mpp
        right = COIL_RIGHT_PAD_PX * mpp
        gap = miles_to_merc(GAP_MI, lat)
        pitch = COIL_PITCH_PX * mpp
        ext_w = px_w * mpp
        ext_h = px_h * mpp
        if left + fence_w + gap + pitch + right > ext_w + 1e-6:
            return None
        if top + fence_h + bot > ext_h + 1e-6:
            return None
        ext_left = fb[0] - left
        ext_bot = fb[1] - bot
        ext = (ext_left, ext_bot, ext_left + ext_w, ext_bot + ext_h)
        if fb[3] + top > ext[3] + 1e-6:
            return None
        y_lo = ext[1] + bot + half
        y_hi = ext[3] - top - half
        if y_hi <= y_lo + 1e-6:
            return None
        x0 = fb[2] + gap
        fitted = tight_serpentine(x0, y_lo, y_hi, total, pitch)
        if not fitted:
            return None
        coil_right = x0 + fitted["width"] + half
        if coil_right + right > ext[2] + 1e-6:
            return None
        slack = ext[2] - right - coil_right
        if slack > 1e-6:
            extra_left = slack * 0.6
            extra_gap = slack * 0.4
            ext = (ext[0] - extra_left, ext[1], ext[2] - extra_left, ext[3])
            x0 = x0 + extra_gap
            fitted = tight_serpentine(x0, y_lo, y_hi, total, pitch)
            if not fitted:
                return None
            coil_right = x0 + fitted["width"] + half
            if coil_right + right > ext[2] + 1e-6:
                return None
        return {
            "mpp": mpp,
            "ext": ext,
            "frac": fence_w / ext_w,
            "fitted": fitted,
            "x0": x0,
            "y_lo": y_lo,
            "y_hi": y_hi,
            "pitch": pitch,
            "half": half,
            "layout": "tight",
            "n_runs": fitted["n_runs"],
        }

    mpp_h = fence_h / max(px_h - top_px - BOT_BAND_PX, 1.0)
    mpp_w = fence_w / max(px_w - FENCE_MARGIN_PX * 2 - 80, 1.0)
    mpp_lo = max(mpp_h, mpp_w)
    mpp_hi = mpp_lo * 12.0
    best = None
    steps = 80
    first_i = None
    first_pack = None
    for i in range(steps + 1):
        mid = mpp_lo * (mpp_hi / mpp_lo) ** (i / steps)
        pack = try_pack(mid)
        if pack:
            first_i = i
            first_pack = pack
            break
    if first_pack is None:
        best = try_pack(mpp_hi)
    else:
        best = first_pack
        lo_b = mpp_lo if first_i == 0 else mpp_lo * (mpp_hi / mpp_lo) ** ((first_i - 1) / steps)
        hi_b = mpp_lo * (mpp_hi / mpp_lo) ** (first_i / steps)
        for _ in range(32):
            mid = (lo_b + hi_b) / 2.0
            pack = try_pack(mid)
            if pack:
                best = pack
                hi_b = mid
            else:
                lo_b = mid
    if best is None:
        raise RuntimeError(f"could not pack map extent for {SLUG}")
    CURRENT_PACK = best
    frac = best["frac"]
    if not quiet:
        why = (
            "ok, fence uses max uncropped size (>=61% width)"
            if frac + 0.0005 >= FENCE_MIN_WIDTH_FRAC
            else (
                f"best-effort: max uncropped fence width is {frac * 100:.1f}% of the map "
                f"(below 61%); not cropping"
            )
        )
        print(
            f"pack {SLUG}: fence {frac * 100:.1f}% of map width (min 61%), "
            f"mpp={best['mpp']:.4f}, coil {best['n_runs']:.1f} runs tight, {why}",
            flush=True,
        )
    return best["mpp"], best["ext"]


def render():
    cutout = np.array(Image.open(CUTOUT).convert("RGBA"))
    card = pd.read_csv(CARD_CSV).iloc[0]
    feat = json.loads(GEOJSON.read_text())["features"][0]
    fence = gpd.GeoSeries([shape(feat["geometry"])], crs=4326).to_crs(3857)
    fence_geom = fence.iloc[0]
    segs = gpd.read_file(SEGS)
    segs = segs[segs.has_aadt & segs.vmt_annual.notna() & (segs.vmt_annual > 0)].copy()
    total = float(segs.vmt_annual.sum())
    segs["pct"] = segs.vmt_annual / total * 100.0
    segs = segs.to_crs(3857)

    # v4.13 canvas: no color-bar legend; the lower band is used by the map and the footer.
    # Default card map is 16:9 (1880×1058). For tall fences that cannot
    # reach 61% width uncropped in that frame, narrow the map toward 1:1
    # so the same uncropped fence fills a larger share of the width.
    MAP_PX_W_MAX, MAP_PX_H_BASE = 1880, 1058
    MAP_PX_W_MIN = 1058
    # Compact card at 1280 is taller than 16:9 / 1.2 (pane ~0.71 w/h).
    # Render a taller map (more N/S basemap) so the pane can be filled
    # without letterboxing or cropping the fence/zigzag.
    TARGET_MAP_ASPECT = 0.64  # width/height
    PAD_PX, CARD_PX, GUTTER_PX = 24, 414, 24
    # Pre-pack at 16:9 to size the frame, then build the figure once.
    cab_h_px = CAB_WIDTH_PX * (cutout.shape[0] / cutout.shape[1])
    LABEL_ABOVE_PX = FENCE_MARGIN_PX
    fb0 = tuple(fence.total_bounds)
    lat0 = fence.to_crs(4326).geometry.iloc[0].centroid.y
    mpp16, ext16 = pack_map_extent(fb0, lat0, MAP_PX_W_MAX, MAP_PX_H_BASE, LABEL_ABOVE_PX, quiet=True)
    frac16 = (fb0[2] - fb0[0]) / (ext16[2] - ext16[0])
    MAP_PX_W = MAP_PX_W_MAX
    if frac16 + 1e-6 < FENCE_MIN_WIDTH_FRAC:
        fw_px = (fb0[2] - fb0[0]) / mpp16
        trial_w = int(round(max(MAP_PX_W_MIN, min(MAP_PX_W_MAX, fw_px / FENCE_MIN_WIDTH_FRAC))))
        if trial_w < MAP_PX_W_MAX:
            mpp_t, ext_t = pack_map_extent(fb0, lat0, trial_w, MAP_PX_H_BASE, LABEL_ABOVE_PX, quiet=True)
            frac_t = (fb0[2] - fb0[0]) / (ext_t[2] - ext_t[0])
            if frac_t > frac16 + 0.002:
                MAP_PX_W = trial_w
                print(
                    f"aspect {SLUG}: 16:9 fence was {frac16 * 100:.1f}%; "
                    f"narrowing map to {MAP_PX_W}×{MAP_PX_H_BASE} (aspect {MAP_PX_W / MAP_PX_H_BASE:.3f}) "
                    f"gives {frac_t * 100:.1f}% without cropping",
                    flush=True,
                )
            else:
                print(
                    f"aspect {SLUG}: trial {trial_w}×{MAP_PX_H_BASE} was {frac_t * 100:.1f}%, "
                    f"not better than 16:9 {frac16 * 100:.1f}%; keeping 16:9",
                    flush=True,
                )
    # Tight frame around the fence + a coil of similar height (v1.005 tall
    # 0.64 canvases left empty basemap above the fence). Keep MAP_PX_H at the
    # packed base height unless a fence is even taller.
    MAP_PX_H = MAP_PX_H_BASE
    MAP_TOP_PX, MAP_BOT_PX = 112, 130
    FIG_PX_W = PAD_PX + CARD_PX + GUTTER_PX + MAP_PX_W + PAD_PX
    FIG_PX_H = MAP_TOP_PX + MAP_PX_H + MAP_BOT_PX
    if __import__("os").environ.get("PACK_ONLY"):
        print(
            f"PACK_ONLY {SLUG}: map={MAP_PX_W}x{MAP_PX_H} fig={FIG_PX_W}x{FIG_PX_H} "
            f"aspect={MAP_PX_W / MAP_PX_H:.3f} fence={frac16 * 100:.1f}% (16:9 prepack)",
            flush=True,
        )
        return
    fig_w, fig_h = FIG_PX_W / 100.0, FIG_PX_H / 100.0
    fig = plt.figure(figsize=(fig_w, fig_h), dpi=100, facecolor="#111111")

    MARGIN = PAD_PX / FIG_PX_W
    GUTTER = GUTTER_PX / FIG_PX_W
    CARD_W = CARD_PX / FIG_PX_W
    MAP_W = MAP_PX_W / FIG_PX_W
    # Legend removed: drop the color bar and give its band to the map and card.
    CONTENT_Y = MAP_BOT_PX / FIG_PX_H
    CONTENT_H = MAP_PX_H / FIG_PX_H
    card_x = MARGIN
    map_x = MARGIN + CARD_W + GUTTER

    ax = fig.add_axes([map_x, CONTENT_Y, MAP_W, CONTENT_H], facecolor="#111111")
    fig.canvas.draw()
    fb = fb0
    lat = lat0
    px_w0 = ax.get_position().width * fig.get_figwidth() * fig.dpi
    px_h0 = ax.get_position().height * fig.get_figheight() * fig.dpi
    mpp, ext = pack_map_extent(fb, lat, px_w0, px_h0, LABEL_ABOVE_PX)
    fw_px = (fb[2] - fb[0]) / mpp
    fh_px = (fb[3] - fb[1]) / mpp
    print(f"zoom pack mpp={mpp:.3f} fence_px={fw_px:.0f}x{fh_px:.0f}", flush=True)
    if __import__("os").environ.get("METADATA_ONLY"):
        info = CURRENT_PACK or {}
        _write_map_view(SLUG, ext, info, crop={
            "map_w": int(round(MAP_PX_W)),
            "map_h": int(round(MAP_PX_H)),
            "fig_w": int(round(FIG_PX_W)),
            "fig_h": int(round(FIG_PX_H)),
            "map_x": int(round(PAD_PX + CARD_PX + GUTTER_PX)),
            "map_y": int(round(MAP_TOP_PX)),
            "aspect": round(MAP_PX_W / MAP_PX_H, 4),
            "fence_frac": round(float((fb[2] - fb[0]) / (ext[2] - ext[0])), 4),
        })
        plt.close(fig)
        print(f"METADATA_ONLY wrote map_view {SLUG} {MAP_PX_W}x{MAP_PX_H}", flush=True)
        return
    ax.set_xlim(ext[0], ext[2])
    ax.set_ylim(ext[1], ext[3])
    ax.set_aspect("equal")
    ax.set_axis_off()
    px_w = ax.get_position().width * fig.get_figwidth() * fig.dpi
    px_h = ax.get_position().height * fig.get_figheight() * fig.dpi
    osm_basemap(ax, ext, px_w)

    n_lines, wmin, wmax = plot_heat_roads(ax, segs)
    fence.plot(ax=ax, facecolor="none", edgecolor="#d0d0d0", linewidth=1.6, zorder=12)
    roads_union = segs.geometry.unary_union if len(segs) else None
    info = draw_serpentine(ax, fb, lat, ext, fence_geom, cutout, px_w, roads_geom=roads_union, label_above_px=LABEL_ABOVE_PX)
    bar_keepout = None
    if info.get("xs") is not None and info.get("half") is not None:
        from shapely.geometry import LineString as _LS
        mpp = (ext[2] - ext[0]) / px_w
        bar_keepout = _LS(list(zip(info["xs"], info["ys"]))).buffer(info["half"] + 8 * mpp)
    # Do not bake municipality names into the PNG; the page draws them in HTML
    # so they are not duplicated (#57). Record the map extent for placement.
    map_x_px = PAD_PX + CARD_PX + GUTTER_PX
    map_y_px = MAP_TOP_PX
    _write_map_view(SLUG, ext, info, crop={
        "map_w": int(round(MAP_PX_W)),
        "map_h": int(round(MAP_PX_H)),
        "fig_w": int(round(FIG_PX_W)),
        "fig_h": int(round(FIG_PX_H)),
        "map_x": int(round(map_x_px)),
        "map_y": int(round(map_y_px)),
        "aspect": round(MAP_PX_W / MAP_PX_H, 4),
        "fence_frac": round(float((fb[2] - fb[0]) / (ext[2] - ext[0])), 4),
    })
    # Scale bar centered under the geofence; cab + range + ×N runs under the coil.
    m_per_px_ann = (ext[2] - ext[0]) / px_w
    y_bar = ext[1] + (BOT_BAND_PX * 0.58) * m_per_px_ann
    scalebar_under_map(ax, ext, 5, lat, fb[0], fb[2], y_bar, m_per_px_ann)
    y_cap = ext[1] + (BOT_BAND_PX * 0.50) * m_per_px_ann
    cab = place_cab_range_caption(ax, cutout, info["xs"], info["ys"], ext, px_w, info["n_runs"], y_cap)
    info["cab"] = cab
    fence_frac = (fb[2] - fb[0]) / (ext[2] - ext[0])
    fence_h_px = (fb[3] - fb[1]) / m_per_px_ann
    coil_h_px = (float(np.max(info["ys"])) - float(np.min(info["ys"])) + 2 * info["half"]) / m_per_px_ann
    content_h_px = px_h - BOTTOM_ROOM_PX - LABEL_ABOVE_PX
    print(
        f"fence width {fence_frac * 100:.1f}% of map (min 61%); "
        f"fence height {fence_h_px:.0f}px, coil height {coil_h_px:.0f}px, "
        f"content {content_h_px:.0f}px",
        flush=True,
    )
    if fence_frac + 0.0005 < FENCE_MIN_WIDTH_FRAC:
        print(
            f"NOTE {SLUG}: fence width below 61% after max uncropped pack (not cropping)",
            flush=True,
        )

    m_per_px_true = ((ext[2] - ext[0]) / px_w) * math.cos(math.radians(lat))
    mi_per_px = m_per_px_true / 1609.344
    print(f"scale {m_per_px_true:.3f} true m/px ({mi_per_px:.5f} mi/px); axes {px_w:.0f}x{px_h:.0f}")
    print(f"roads {n_lines}; width {wmin:.2f}–{wmax:.2f} pt (scale {LW_MIN}–{LW_MAX} at 0–{VMAX}% share, linear)")
    print(
        f"serpentine {fmt_run_count(info['n_runs'])}, H={info['H_mi']:.2f} mi, pitch={info['pitch_mi']:.3f} mi, "
        f"length={info['length_mi']:.3f} mi, gap {info['gap_mi']:.2f} mi"
    )
    cab = info.get("cab") or {}
    print(f"cab caption: {cab.get('notes')}; ok={cab.get('ok')}")

    draw_card(fig, [card_x, CONTENT_Y, CARD_W, CONTENT_H], card)

    title_y = CONTENT_Y + CONTENT_H + (1.0 - (CONTENT_Y + CONTENT_H)) * 0.48
    fig.text(0.5, title_y, TITLE, fontsize=48 if len(TITLE) < 26 else 40, fontweight="bold", color="white", ha="center", va="center")


    foot = (
        "Sources: Tesla; FHWA (VM-2, HM-20, HPMS 2024); Census 2020 & Vintage 2025.  "
        f"Geofence © EwoutH/robotaxi_stats, CC BY 4.0 ({FENCE_DATE}).  Basemap © OpenStreetMap contributors.  "
        "Range line: 279 mi at true scale, Tesla “279 mi (EPA est.).”  "
        + (f"Robotaxi count: {RT:,} (est.), Robotaxi Tracker, 28 Nov 2026.  " if RT else "Robotaxi count: n/a (not listed by Robotaxi Tracker).  ") + "Robotaxi VMT est. from Tesla Safety Report week to 18 Oct 2026, annualized.  Method in the README."
    )
    fig.text(
        MARGIN, 100 / (fig_h * 100),
        "\n".join(textwrap.wrap(foot, 200)),
        fontsize=7.6, color="#c8c8c8", va="top", linespacing=1.35,
    )

    path = OUT / f"{SLUG}-geofence-v4.16.png"
    fig.savefig(path, dpi=100, facecolor=fig.get_facecolor())
    plt.close(fig)
    print("wrote", path, path.stat().st_size)
    for prev in (
        "austin-geofence-v4.7.png", "austin-geofence-v4.8.png", "austin-geofence-v4.9.png",
        "dallas-geofence-v4.8.png", "dallas-geofence-v4.9.png",
    ):
        q = OUT / prev
        print(prev, "present", q.exists(), q.stat().st_size if q.exists() else 0)


if __name__ == "__main__":
    render()
