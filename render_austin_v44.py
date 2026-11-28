#!/usr/bin/env python3
"""v4.4 Austin-only mockup: larger type, spaced layout, stylised Cybercab
icon at the start of the true-scale range serpentine, and a tighter
infographic treatment (accent colour, rounded card, subtle glow).

Does not overwrite v4.2 or v4.3."""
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
from matplotlib import font_manager as fm
from matplotlib.colors import LinearSegmentedColormap
from matplotlib.patches import Circle, FancyBboxPatch, PathPatch, Polygon
from matplotlib.path import Path as MPath
from matplotlib.transforms import Affine2D
import contextily as ctx
import contextily.tile as _ctxt
from shapely.geometry import shape

warnings.filterwarnings("ignore")
_ctxt.USER_AGENT = "tesla-robotaxi-geofence-map/4.4 (small research render; OSM tile policy followed; cached)"

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"
OUT = ROOT / "mockups"
OUT.mkdir(exist_ok=True)
FONT_CACHE = Path("/tmp/inter-inst-v44")
FONT_CACHE.mkdir(exist_ok=True)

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
CYBERCAB_LABEL = "Cybercab range (est.)"
CYBERCAB_LABEL_PT = 21.0  # 2× v4.3 (10.5)

# v4.2 gap was 0.80 mi; v4.3/v4.4 keep the +15% widening.
GAP_MI_V42 = 0.80
GAP_MI = GAP_MI_V42 * 1.15  # 0.92 mi

# Heat-scale accent (warm orange from the legend).
ACCENT = "#FD8D3C"
ACCENT_HI = "#FF9A4A"
INK = "#F4F1EA"
MUTED = "#C8C4BC"
DIM = "#9A968E"
RULE = "#3A342E"
CARD_BG = "#181818"
CARD_EDGE = "#3A3734"
PAGE = "#111111"

AUSTIN_PT = 48 * 1.6  # 76.8

INTER_VAR = Path("/usr/share/fonts/truetype/sand-box/google/Inter/Inter-VariableFont_opsz,wght.ttf")
FONTS: dict[int, fm.FontProperties] = {}


def setup_fonts() -> None:
    """Instantiate Inter static weights so matplotlib can pick Bold/ExtraBold."""
    from fontTools.ttLib import TTFont
    from fontTools.varLib.instancer import instantiateVariableFont

    wanted = {400: 14, 500: 14, 600: 14, 700: 18, 800: 32}
    for wght, opsz in wanted.items():
        out = FONT_CACHE / f"Inter-{wght}.ttf"
        if not out.exists():
            inst = instantiateVariableFont(
                TTFont(INTER_VAR), {"wght": float(wght), "opsz": float(opsz)}
            )
            inst.save(str(out))
        FONTS[wght] = fm.FontProperties(fname=str(out))
    plt.rcParams["font.family"] = "Inter"
    plt.rcParams["font.sans-serif"] = ["Inter"]
    # Default for anything that doesn't take fontproperties.
    fm.fontManager.addfont(str(FONT_CACHE / "Inter-400.ttf"))


def fp(weight: int = 400) -> fm.FontProperties:
    return FONTS[weight]


def miles_to_merc(miles: float, lat: float) -> float:
    """Web Mercator length that equals `miles` of true ground distance at latitude `lat`."""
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
        fontproperties=fp(500),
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


def _quarter_circle(cx, cy, rx, ry, start, k=0.5522847498):
    """Cubic verts for a quarter-ellipse. start: 0=right, 1=top, 2=left, 3=bottom, going CCW."""
    angs = [0, 90, 180, 270]
    a0 = math.radians(angs[start])
    a1 = math.radians(angs[(start + 1) % 4])
    x0, y0 = cx + rx * math.cos(a0), cy + ry * math.sin(a0)
    x1, y1 = cx + rx * math.cos(a1), cy + ry * math.sin(a1)
    # tangent handles
    tx0, ty0 = -math.sin(a0), math.cos(a0)
    tx1, ty1 = -math.sin(a1), math.cos(a1)
    return [
        (x0 + k * rx * tx0, y0 + k * ry * ty0),
        (x1 - k * rx * tx1, y1 - k * ry * ty1),
        (x1, y1),
    ]


def fig_rounded_box(fig, rect, radius_px, facecolor, edgecolor, lw, zorder=1):
    """Rounded rect in figure fractions with a circular radius in pixels."""
    x, y, w, h = rect
    fw = fig.get_figwidth() * fig.dpi
    fh = fig.get_figheight() * fig.dpi
    rx = min(radius_px / fw, w / 2)
    ry = min(radius_px / fh, h / 2)
    verts = [
        (x + rx, y),
        (x + w - rx, y),
    ]
    codes = [MPath.MOVETO, MPath.LINETO]
    # bottom-right → right
    c1, c2, p = _quarter_circle(x + w - rx, y + ry, rx, ry, 3)
    verts += [c1, c2, p]; codes += [MPath.CURVE4, MPath.CURVE4, MPath.CURVE4]
    verts.append((x + w, y + h - ry)); codes.append(MPath.LINETO)
    # top-right → top
    c1, c2, p = _quarter_circle(x + w - rx, y + h - ry, rx, ry, 0)
    verts += [c1, c2, p]; codes += [MPath.CURVE4, MPath.CURVE4, MPath.CURVE4]
    verts.append((x + rx, y + h)); codes.append(MPath.LINETO)
    # top-left → left
    c1, c2, p = _quarter_circle(x + rx, y + h - ry, rx, ry, 1)
    verts += [c1, c2, p]; codes += [MPath.CURVE4, MPath.CURVE4, MPath.CURVE4]
    verts.append((x, y + ry)); codes.append(MPath.LINETO)
    # bottom-left → bottom
    c1, c2, p = _quarter_circle(x + rx, y + ry, rx, ry, 2)
    verts += [c1, c2, p]; codes += [MPath.CURVE4, MPath.CURVE4, MPath.CURVE4]
    verts.append((x + rx, y)); codes.append(MPath.LINETO)
    codes.append(MPath.CLOSEPOLY)
    verts.append((x + rx, y))
    patch = PathPatch(
        MPath(verts, codes),
        facecolor=facecolor, edgecolor=edgecolor, lw=lw,
        transform=fig.transFigure, zorder=zorder, clip_on=False,
    )
    fig.add_artist(patch)
    return patch


def draw_cybercab(ax, x, y, angle_deg, length_merc):
    """Stylised two-door wedge coupe (side view) at (x, y), pointing along angle_deg
    (0 = +x). Original design — not a Tesla trademark logo. Length is in Mercator
    metres, about one serpentine-lane width."""
    # Local body in unit length, origin at visual centre, +x = forward, +y = roof.
    # Angular cybertruck-like coupe: one long sloped nose, flat roof, chopped rear,
    # two wheels, a thin light bar in the nose.
    body = np.array([
        [-0.48, -0.05],   # rear bumper, rocker
        [-0.50,  0.04],   # rear panel
        [-0.42,  0.16],   # rear roofline (short cab)
        [ 0.08,  0.20],   # roof, almost flat
        [ 0.26,  0.18],   # start of windshield slope
        [ 0.46,  0.04],   # hood / nose top
        [ 0.50, -0.02],   # nose tip
        [ 0.46, -0.08],   # lower nose
        [ 0.28, -0.10],   # front wheel arch front
        [ 0.22, -0.04],   # front arch top
        [ 0.14, -0.10],   # front arch rear
        [-0.22, -0.10],   # rear arch front
        [-0.30, -0.04],   # rear arch top
        [-0.38, -0.10],   # rear arch rear
    ])
    # Light bar on the nose slope.
    light = np.array([
        [0.34,  0.10],
        [0.46,  0.035],
        [0.45,  0.01],
        [0.33,  0.075],
    ])
    # Cabin glass (angular window).
    glass = np.array([
        [-0.28,  0.06],
        [-0.32,  0.14],
        [ 0.08,  0.17],
        [ 0.22,  0.155],
        [ 0.10,  0.06],
    ])
    wheels = [(-0.30, -0.12), (0.22, -0.12)]  # centres; radius 0.10
    wheel_r = 0.10

    tr = Affine2D().scale(length_merc).rotate_deg(angle_deg).translate(x, y)

    def xf(pts):
        return tr.transform(pts)

    # Soft dark shadow so the pale body reads on the basemap.
    shadow = Polygon(xf(body * 1.04), closed=True, facecolor="black", edgecolor="none",
                     alpha=0.45, zorder=18.1, lw=0)
    ax.add_patch(shadow)
    ax.add_patch(Polygon(xf(body), closed=True, facecolor="#F4F1EA", edgecolor="#0A0A0A",
                         lw=1.35, zorder=18.2, joinstyle="miter"))
    ax.add_patch(Polygon(xf(glass), closed=True, facecolor="#2A2E33", edgecolor="#0A0A0A",
                         lw=0.7, zorder=18.3, joinstyle="miter"))
    ax.add_patch(Polygon(xf(light), closed=True, facecolor="#FFF6D0", edgecolor=ACCENT,
                         lw=0.7, zorder=18.4, joinstyle="miter"))
    for wx, wy in wheels:
        c = xf(np.array([[wx, wy]]))[0]
        r = wheel_r * length_merc
        ax.add_patch(Circle(c, r, facecolor="#1A1A1A", edgecolor="#0A0A0A", lw=0.8, zorder=18.5))
        ax.add_patch(Circle(c, r * 0.42, facecolor="#E8E4DC", edgecolor="none", zorder=18.6))


def draw_serpentine(ax, fence_bounds, lat, ext):
    """True-scale 279 mi range. Gap from the geofence is the v4.3 15% widening.
    Label is 21 pt (2× v4.3). A stylised Cybercab sits at the path start.
    """
    total = miles_to_merc(CYBERCAB_RANGE_MI, lat)
    gap = miles_to_merc(GAP_MI, lat)
    x0 = fence_bounds[2] + gap
    right_limit = ext[2] - miles_to_merc(0.50, lat)
    max_width = max(right_limit - x0, miles_to_merc(4.0, lat))
    # Room above for the 21 pt label and the cab sitting on the start cap.
    label_room = miles_to_merc(2.05, lat)
    y_lo = ext[1] + miles_to_merc(1.35, lat)
    max_height = (ext[3] - label_room) - y_lo
    xs, ys, length, n, H_mi, pitch_mi = serpentine_path(
        x0, y_lo, total, max_width, max_height, lat
    )
    # Subtle warm glow, then the v4.2/v4.3 stroke (halo 8.0 / line 4.3).
    ax.plot(xs, ys, color=ACCENT, lw=15.0, solid_capstyle="butt", solid_joinstyle="miter",
            zorder=14.6, alpha=0.16)
    ax.plot(xs, ys, color="#f4f1ea", lw=11.0, solid_capstyle="butt", solid_joinstyle="miter",
            zorder=14.7, alpha=0.10)
    ax.plot(xs, ys, color="black", lw=8.0, solid_capstyle="butt", solid_joinstyle="miter", zorder=15, alpha=0.85)
    ax.plot(xs, ys, color="#f4f1ea", lw=4.3, solid_capstyle="butt", solid_joinstyle="miter", zorder=16)
    # End cap only — the start is marked by the cab.
    ax.scatter([xs[-1]], [ys[-1]], s=42, c="#f4f1ea", edgecolors="black", linewidths=1.2, zorder=17)

    # Heading of the first leg (start → first vertex).
    angle = math.degrees(math.atan2(ys[1] - ys[0], xs[1] - xs[0]))
    cab_len = miles_to_merc(max(pitch_mi * 1.35, 1.20), lat)
    draw_cybercab(ax, xs[0], ys[0], angle, cab_len)

    ax.text(
        (xs[0] + xs[-1]) / 2, ys.max() + miles_to_merc(0.55, lat),
        CYBERCAB_LABEL, ha="center", va="bottom", fontsize=CYBERCAB_LABEL_PT, color="white", zorder=18,
        fontproperties=fp(500),
        bbox=dict(fc="black", ec="none", alpha=0.55, pad=3.0),
    )
    return dict(
        n=n, H_mi=H_mi, pitch_mi=pitch_mi,
        length_mi=merc_to_miles(length, lat), length_merc=length,
        gap_mi=GAP_MI, gap_mi_v42=GAP_MI_V42,
        x0=x0, fence_right=fence_bounds[2], cab_len_mi=merc_to_miles(cab_len, lat),
    )


def draw_card(fig, rect, row):
    """Stats card on the left. City name lives above the canvas, not in the card.
    Order unchanged: VMT % (largest) on top, then population % + rank, then
    the rest, titles above numbers. More air between the three groups.
    """
    # Rounded background drawn in figure space so the corner radius is circular.
    fig_rounded_box(fig, rect, radius_px=18, facecolor=CARD_BG, edgecolor=CARD_EDGE, lw=1.0, zorder=2)
    ax = fig.add_axes(rect, facecolor="none", zorder=3)
    for sp in ax.spines.values():
        sp.set_visible(False)
    ax.set_xticks([])
    ax.set_yticks([])
    ax.set_xlim(0, 1)
    ax.set_ylim(0, 1)
    ax.set_zorder(3)
    ax.patch.set_alpha(0)

    x = 0.10
    xr = 0.90

    def rule(y, x0=0.10, x1=0.90):
        ax.plot([x0, x1], [y, y], color=RULE, lw=0.7, solid_capstyle="butt", zorder=4,
                transform=ax.transAxes, clip_on=False)

    # 1. % of US annual VMT — largest number, accent colour.
    ax.text(x, 0.955, "% of US annual VMT", fontsize=15, color=MUTED, va="top", ha="left",
            fontproperties=fp(500))
    ax.text(x, 0.910, f"{row.vmt_pct_us:.3f}%", fontsize=54, color=ACCENT_HI, va="top", ha="left",
            fontproperties=fp(800))

    # 2. Population % of US, with city rank beside the number.
    ax.text(x, 0.735, "Population, % of US", fontsize=14.5, color=MUTED, va="top", ha="left",
            fontproperties=fp(500))
    ax.text(x, 0.688, f"{row.pop_pct_us:.3f}%", fontsize=26, color="white", va="top", ha="left",
            fontproperties=fp(700))
    ax.text(xr, 0.688, "#12 US city", fontsize=14, color=INK, va="top", ha="right",
            fontproperties=fp(500))

    rule(0.605)

    # 3–4. Vehicle counts: placeholders.
    ax.text(x, 0.575, "Robotaxis in geofence", fontsize=14, color=MUTED, va="top", ha="left",
            fontproperties=fp(500))
    ax.text(x, 0.528, "— (placeholder)", fontsize=20, color="#8A8A8A", va="top", ha="left",
            fontproperties=fp(700))
    ax.text(x, 0.445, "Teslas in geofence", fontsize=14, color=MUTED, va="top", ha="left",
            fontproperties=fp(500))
    ax.text(x, 0.398, "— (placeholder)", fontsize=20, color="#8A8A8A", va="top", ha="left",
            fontproperties=fp(700))

    rule(0.345)

    # 5–7. Area, road, annual miles.
    items = [
        (0.320, "Area, % of US land", f"{row.area_pct_us_land:.4f}%", f"{row.area_sq_mi:,.0f} sq mi"),
        (0.200, "Road miles, % of US", f"{row.road_pct_us:.3f}%", f"{row.road_mi_hpms:,.0f} mi"),
        (0.080, "Annual miles", f"{row.vmt_annual / 1e9:.2f} B", None),
    ]
    for y, title, num, extra in items:
        ax.text(x, y, title, fontsize=14, color=MUTED, va="top", ha="left", fontproperties=fp(500))
        ax.text(x, y - 0.040, num, fontsize=18, color="white", va="top", ha="left", fontproperties=fp(700))
        if extra:
            ax.text(x, y - 0.078, extra, fontsize=11, color=DIM, va="top", ha="left", fontproperties=fp(400))


def render():
    setup_fonts()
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

    # Wider/taller canvas for the larger title and more air around the
    # title, map, card and legend. Map axes stay 1314×978 px — the same
    # as v4.2/v4.3 — so the ground scale (and the 279 mi serpentine) is unchanged.
    fig_w, fig_h = 18.4, 14.3
    fig = plt.figure(figsize=(fig_w, fig_h), dpi=100, facecolor=PAGE)
    px_w_fig = fig_w * 100
    px_h_fig = fig_h * 100

    MARGIN = 32 / px_w_fig
    GUTTER = 36 / px_w_fig
    CARD_W = 426 / px_w_fig
    MAP_W = 1314 / px_w_fig
    CONTENT_Y = 252 / px_h_fig
    CONTENT_H = 978 / px_h_fig
    card_x = MARGIN
    map_x = MARGIN + CARD_W + GUTTER

    ax = fig.add_axes([map_x, CONTENT_Y, MAP_W, CONTENT_H], facecolor=PAGE)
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
    mi_per_px = m_per_px_true / 1609.344
    gap_px = GAP_MI / mi_per_px
    print(
        f"scale: {m_per_px_true:.3f} true m/px  ({mi_per_px:.5f} mi/px); "
        f"merc {m_per_px_merc:.3f} m/px; axes {px_w:.0f}x{px_h:.0f} px"
    )
    print(
        f"serpentine: {info['n']} legs, H={info['H_mi']:.2f} mi, pitch={info['pitch_mi']:.3f} mi, "
        f"length={info['length_mi']:.3f} mi (target {CYBERCAB_RANGE_MI}); "
        f"cab={info['cab_len_mi']:.2f} mi"
    )
    print(
        f"gap: {GAP_MI:.2f} mi (v4.2 {GAP_MI_V42:.2f} ×1.15); at this scale ≈ {gap_px:.1f} px"
    )
    print(f"map width {merc_to_miles(ext[2]-ext[0], lat):.2f} mi  (range would be {CYBERCAB_RANGE_MI / merc_to_miles(ext[2]-ext[0], lat):.2f}× a straight bar)")

    draw_card(fig, [card_x, CONTENT_Y, CARD_W, CONTENT_H], card)

    # City name centered on the full canvas, in the band above the card and map.
    content_top = CONTENT_Y + CONTENT_H
    title_band_mid = content_top + (1.0 - content_top) * 0.55
    fig.text(
        0.5, title_band_mid, "Austin",
        fontsize=AUSTIN_PT, color="white",
        ha="center", va="center",
        fontproperties=fp(800),
    )
    # Short accent rule under the title, in figure pixels → fractions.
    # "Austin" at 76.8 pt is roughly 320 px wide; a 120 px rule sits under it.
    rule_w = 120 / px_w_fig
    rule_y = title_band_mid - (AUSTIN_PT * (100 / 72) / 2 + 14) / px_h_fig
    fig.add_artist(
        plt.Line2D(
            [0.5 - rule_w / 2, 0.5 + rule_w / 2], [rule_y, rule_y],
            transform=fig.transFigure, color=ACCENT, lw=3.0, solid_capstyle="butt",
            zorder=5, clip_on=False,
        )
    )

    # Legend under the map panel, evenly inset, with more air above and below.
    cbar_inset = 0.10
    cax = fig.add_axes([
        map_x + MAP_W * cbar_inset,
        168 / px_h_fig,
        MAP_W * (1.0 - 2 * cbar_inset),
        16 / px_h_fig,
    ])
    sm = plt.cm.ScalarMappable(norm=NORM, cmap=CMAP)
    cb = fig.colorbar(sm, cax=cax, orientation="horizontal")
    ticks = [0.001, 0.003, 0.01, 0.03, 0.1, 0.3]
    cb.set_ticks(ticks)
    cb.set_ticklabels(["0.001%", "0.003%", "0.01%", "0.03%", "0.1%", "0.3%"])
    cb.ax.tick_params(labelsize=9.5, colors="white", pad=3)
    for lab in cb.ax.get_xticklabels():
        lab.set_fontproperties(fp(400))
    cb.ax.xaxis.set_label_position("top")
    cb.set_label(
        "Section annual VMT as a share of all counted-road VMT inside the Austin geofence  (log scale)",
        fontsize=9.5, color="white", labelpad=8, fontproperties=fp(500),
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
    fig.text(
        MARGIN, 110 / px_h_fig,
        "\n".join(textwrap.wrap(foot, 190)),
        fontsize=6.7, color="#c8c8c8", va="top", linespacing=1.28,
        fontproperties=fp(400),
    )

    path = OUT / "austin-geofence-v4.4.png"
    fig.savefig(path, dpi=100, facecolor=fig.get_facecolor())
    plt.close(fig)
    print("wrote", path, path.stat().st_size)
    for prev in (
        "austin-geofence-v4.png",
        "austin-geofence-v4.1.png",
        "austin-geofence-v4.2.png",
        "austin-geofence-v4.3.png",
    ):
        q = OUT / prev
        print(prev, "still present", q.exists(), q.stat().st_size if q.exists() else 0)


if __name__ == "__main__":
    render()
