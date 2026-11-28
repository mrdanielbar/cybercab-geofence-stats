#!/usr/bin/env python3
"""v4.1 Austin-only mockup: card reorder, larger titles, Cybercab range as a true-scale serpentine."""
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
import contextily as ctx
import contextily.tile as _ctxt
from shapely.geometry import shape

warnings.filterwarnings("ignore")
_ctxt.USER_AGENT = "tesla-robotaxi-geofence-map/4.2 (small research render; OSM tile policy followed; cached)"

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"
OUT = ROOT / "mockups"
OUT.mkdir(exist_ok=True)

VMIN, VMAX = 0.001, 0.3
NORM = mcolors.LogNorm(VMIN, VMAX)
CMAP = LinearSegmentedColormap.from_list(
    "blue_red",
    ["#08306b", "#2171b5", "#6baed6", "#fee391", "#fd8d3c", "#e31a1c", "#7f0000"],
    N=256,
)
WIDTH = {1: 3.6, 2: 3.1, 3: 2.2, 4: 1.6, 5: 1.2, 6: 1.0, 7: 0.8}

# Tesla Cybercab specs / invited-buyer configurator, reported 19 Nov 2026:
# "279 mi (EPA est.)". Not the unadjusted EPA CSI figure (418.226 mi, May 2026).
CYBERCAB_RANGE_MI = 279.0
CYBERCAB_LABEL = "Cybercab range ~279 mi (EPA est.)"


def miles_to_merc(miles: float, lat: float) -> float:
    """Web Mercator length that equals `miles` of true ground distance at latitude `lat`.

    Same scale convention as the map (and as the v4 5-mile bar): meters-per-pixel
    in EPSG:3857, converted by cos(lat).
    """
    return miles * 1609.344 / math.cos(math.radians(lat))


def merc_to_miles(merc: float, lat: float) -> float:
    return merc * math.cos(math.radians(lat)) / 1609.344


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
    """Keep the same scale (same width/height), slide the view so the geofence
    sits toward the left and a strip opens on the right for the range line."""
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
    """Back-and-forth polyline of Mercator length total_merc, fitting in a box
    of max_width_merc × max_height_merc. Width is used in full so the coil
    stays inside the map; leg height is (total - width) / n_legs.
    """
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


def draw_serpentine(ax, fence_bounds, lat, ext):
    """True-scale 279 mi range. Stroke and label are 2× v4.1; footprint uses
    fewer, longer legs over as much of the map height as will fit. A literal
    2× bounding box would not fit at true scale (map is only ~25 mi tall).
    """
    total = miles_to_merc(CYBERCAB_RANGE_MI, lat)
    gap = miles_to_merc(0.80, lat)
    x0 = fence_bounds[2] + gap
    right_limit = ext[2] - miles_to_merc(0.50, lat)
    max_width = max(right_limit - x0, miles_to_merc(4.0, lat))
    # Use nearly the full map height so legs are longer and fewer than v4.1.
    # Leave room above for the 2× label and below for the 5 mi scale bar.
    label_room = miles_to_merc(1.70, lat)
    y_lo = ext[1] + miles_to_merc(1.35, lat)
    max_height = (ext[3] - label_room) - y_lo
    label_above = True
    xs, ys, length, n, H_mi, pitch_mi = serpentine_path(
        x0, y_lo, total, max_width, max_height, lat
    )
    # 2× stroke vs v4.1 (halo 4.0 / line 2.15).
    ax.plot(xs, ys, color="black", lw=8.0, solid_capstyle="butt", solid_joinstyle="miter", zorder=15, alpha=0.85)
    ax.plot(xs, ys, color="#f4f1ea", lw=4.3, solid_capstyle="butt", solid_joinstyle="miter", zorder=16)
    ax.scatter([xs[0], xs[-1]], [ys[0], ys[-1]], s=42, c="#f4f1ea", edgecolors="black", linewidths=1.2, zorder=17)
    ax.text(
        (xs[0] + xs[-1]) / 2, ys.max() + miles_to_merc(0.28, lat),
        CYBERCAB_LABEL, ha="center", va="bottom", fontsize=21, color="white", zorder=18,
        fontweight="normal",
        bbox=dict(fc="black", ec="none", alpha=0.55, pad=3.2),
    )
    return dict(n=n, H_mi=H_mi, pitch_mi=pitch_mi, length_mi=merc_to_miles(length, lat), length_merc=length)


def draw_card(fig, rect, row):
    ax = fig.add_axes(rect, facecolor="#1a1a1a")
    for sp in ax.spines.values():
        sp.set_color("#555555")
        sp.set_linewidth(0.8)
    ax.set_xticks([])
    ax.set_yticks([])
    ax.set_xlim(0, 1)
    ax.set_ylim(0, 1)

    x = 0.08
    # City name only at the top, 2× v4.1 (24pt → 48pt). Every stat is title-above-number.
    ax.text(x, 0.988, "Austin", fontsize=48, fontweight="bold", color="white", va="top", ha="left")

    # 1. % of US annual VMT — largest number.
    ax.text(x, 0.860, "% of US annual VMT", fontsize=16, color="#d8d8d8", va="top", ha="left")
    ax.text(x, 0.818, f"{row.vmt_pct_us:.3f}%", fontsize=52, fontweight="bold", color="white", va="top", ha="left")

    # 2. Population % of US, with city rank beside the number.
    # Rank is City of Austin (incorporated place), not the geofence population.
    ax.text(x, 0.665, "Population, % of US", fontsize=14.5, color="#d8d8d8", va="top", ha="left")
    ax.text(x, 0.622, f"{row.pop_pct_us:.3f}%", fontsize=26, fontweight="bold", color="white", va="top", ha="left")
    ax.text(0.92, 0.622, "#12 US city", fontsize=14.5, color="#e8e8e8", va="top", ha="right")

    # 3–4. Vehicle counts: placeholders.
    ax.text(x, 0.520, "Robotaxis in geofence", fontsize=14, color="#d8d8d8", va="top", ha="left")
    ax.text(x, 0.477, "— (placeholder)", fontsize=20, fontweight="bold", color="#9a9a9a", va="top", ha="left")
    ax.text(x, 0.415, "Teslas in geofence", fontsize=14, color="#d8d8d8", va="top", ha="left")
    ax.text(x, 0.372, "— (placeholder)", fontsize=20, fontweight="bold", color="#9a9a9a", va="top", ha="left")

    # 5–7. Area, road, annual miles.
    items = [
        (0.330, "Area, % of US land", f"{row.area_pct_us_land:.4f}%", f"{row.area_sq_mi:,.0f} sq mi"),
        (0.215, "Road miles, % of US", f"{row.road_pct_us:.3f}%", f"{row.road_mi_hpms:,.0f} mi"),
        (0.100, "Annual miles", f"{row.vmt_annual / 1e9:.2f} B", None),
    ]
    for y, title, num, extra in items:
        ax.text(x, y, title, fontsize=14, color="#d8d8d8", va="top", ha="left")
        ax.text(x, y - 0.036, num, fontsize=18, fontweight="bold", color="white", va="top", ha="left")
        if extra:
            ax.text(x, y - 0.072, extra, fontsize=11, color="#c0c0c0", va="top", ha="left")


def render():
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

    fig = plt.figure(figsize=(18, 12), dpi=100, facecolor="#111111")
    ax = fig.add_axes([0.0, 0.175, 0.73, 0.815], facecolor="#111111")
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

    for fs, grp in segs.sort_values(["f_system", "pct"]).groupby("f_system", sort=True):
        grp.plot(
            ax=ax,
            color=[hex_color(v) for v in grp.pct],
            linewidth=WIDTH.get(int(fs), 1.2) * 1.05,
            capstyle="round",
            zorder=3 + int(fs),
        )
    fence.plot(ax=ax, facecolor="none", edgecolor="#d0d0d0", linewidth=1.6, zorder=12)
    scalebar(ax, ext, 5, lat)
    info = draw_serpentine(ax, fb, lat, ext)

    m_per_px_merc = (ext[2] - ext[0]) / px_w
    m_per_px_true = m_per_px_merc * math.cos(math.radians(lat))
    print(
        f"scale: {m_per_px_true:.3f} true m/px  ({m_per_px_true/1609.344:.5f} mi/px); "
        f"merc {m_per_px_merc:.3f} m/px; axes {px_w:.0f}x{px_h:.0f} px"
    )
    print(
        f"serpentine: {info['n']} legs, H={info['H_mi']:.2f} mi, pitch={info['pitch_mi']:.3f} mi, "
        f"length={info['length_mi']:.3f} mi (target {CYBERCAB_RANGE_MI})"
    )
    print(f"map width {merc_to_miles(ext[2]-ext[0], lat):.2f} mi  (range would be {CYBERCAB_RANGE_MI / merc_to_miles(ext[2]-ext[0], lat):.2f}× a straight bar)")

    draw_card(fig, [0.745, 0.175, 0.240, 0.815], card)

    cax = fig.add_axes([0.16, 0.095, 0.52, 0.016])
    sm = plt.cm.ScalarMappable(norm=NORM, cmap=CMAP)
    cb = fig.colorbar(sm, cax=cax, orientation="horizontal")
    ticks = [0.001, 0.003, 0.01, 0.03, 0.1, 0.3]
    cb.set_ticks(ticks)
    cb.set_ticklabels(["0.001%", "0.003%", "0.01%", "0.03%", "0.1%", "0.3%"])
    cb.ax.tick_params(labelsize=9.5, colors="white", pad=2)
    cb.ax.xaxis.set_label_position("top")
    cb.set_label(
        "Section annual VMT as a share of all counted-road VMT inside the Austin geofence  (log scale)",
        fontsize=9.5, color="white", labelpad=6,
    )
    cb.outline.set_edgecolor("#aaaaaa")
    cb.outline.set_linewidth(0.6)
    cb.ax.xaxis.set_tick_params(color="white")
    for sp in cb.ax.spines.values():
        sp.set_edgecolor("#aaaaaa")

    foot = (
        "Each line is one undissolved HPMS 2024 section, coloured by its annual VMT ÷ counted-road VMT in the Austin geofence "
        "(locals with no AADT omitted from the heat and the VMT total).  "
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
    fig.text(0.012, 0.062, "\n".join(textwrap.wrap(foot, 175)), fontsize=6.7, color="#c8c8c8", va="top", linespacing=1.25)

    path = OUT / "austin-geofence-v4.2.png"
    fig.savefig(path, dpi=100, facecolor=fig.get_facecolor())
    plt.close(fig)
    print("wrote", path, path.stat().st_size)
    # v4 original must still be present and unchanged
    for prev in ("austin-geofence-v4.png", "austin-geofence-v4.1.png"):
        q = OUT / prev
        print(prev, "still present", q.exists(), q.stat().st_size if q.exists() else 0)


if __name__ == "__main__":
    render()
