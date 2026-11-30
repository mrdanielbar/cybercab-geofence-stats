#!/usr/bin/env python3
"""Build simplified metro/city/geofence SVG paths + land-area coverage for the city card.

Reads Census cartographic boundaries and Tesla geofence polygons (not committed).
Writes geofences/data/metro-card-maps.json.

Areas are computed in EPSG:5070 (NAD83 / Conus Albers, equal-area).
Square miles are international (1 sq mi = 2,589,988.110336 m²).
"""
from __future__ import annotations

import json
from datetime import datetime, timezone, timedelta
from pathlib import Path

import geopandas as gpd
from shapely.geometry import mapping, Polygon, MultiPolygon
from shapely.ops import unary_union, orient
from shapely.validation import make_valid

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "geofences" / "data" / "metro-card-maps.json"
CBSA_PATH = Path("/workspace/cybercab-preview/mockups-card-metro/raw/cb_2025_us_cbsa_500k.zip")
PLACE = {
    "tx": ROOT / "raw/census/cb_2020_48_place_500k.zip",
    "fl": ROOT / "raw/census/cb_2020_12_place_500k.zip",
    "ca": ROOT / "raw/census/cb_2020_06_place_500k.zip",
}

CRS = "EPSG:5070"
SQM_TO_SQMI = 1 / 2_589_988.110336
PAD = 0.10
VIEW_W = 1000
RANGE_MI = 10
MI_M = 1609.344  # international mile in meters
TRACKER_BASE = ROOT / "raw/other-fleets"
TRACKER_URL = "https://github.com/Robotaxi-Tracker/robotaxi-service-areas"
TRACKER_ATTR = "Service areas: Robotaxi Tracker"
COUNTY_PATH = ROOT / "raw/census/cb_2020_us_county_500k.zip"
STATE_PATHS = [
    ROOT / "raw/census/cb_2025_us_state_500k.zip",
    ROOT / "raw/census/cb_2024_us_state_500k.zip",
    ROOT / "raw/census/cb_2020_us_state_500k.zip",
]
OUTLINE_PATH = ROOT / "geofences/data/us-outline.geojson"
STAGE_PATH = ROOT / "geofences/data/robotaxi_stage.json"

# Tracker file slugs for card cities (published GeoJSON only).
FLEET_FILES = {
    "austin": [("Waymo", "waymo/austin-waymo")],
    "dallas": [("Waymo", "waymo/dallas")],
    "houston": [("Waymo", "waymo/houston")],
    "miami": [("Waymo", "waymo/miami")],
    "orlando": [("Waymo", "waymo/orlando")],
    "san-antonio": [("Waymo", "waymo/san-antonio")],
    "tampa": [("Waymo", "waymo/tampa")],
    "bay-area": [("Waymo", "waymo/bay-area-waymo"), ("Zoox", "zoox/bay-area-zoox")],
    "fort-worth": [],
}

SPECS = [
    dict(slug="austin", fence="data/austin-2026-11-09_current.geojson",
         place_geoid="4805000", place_state="tx", cbsa=["12420"], label="Austin"),
    dict(slug="dallas", fence="data/dallas_current.geojson",
         place_geoid="4819000", place_state="tx", cbsa=["19100"], label="Dallas"),
    dict(slug="fort-worth", fence="data/fort-worth_current.geojson",
         place_geoid="4827000", place_state="tx", cbsa=["19100"], label="Fort Worth"),
    dict(slug="houston", fence="data/houston_current.geojson",
         place_geoid="4835000", place_state="tx", cbsa=["26420"], label="Houston"),
    dict(slug="san-antonio", fence="data/san-antonio_current.geojson",
         place_geoid="4865000", place_state="tx", cbsa=["41700"], label="San Antonio"),
    dict(slug="miami", fence="data/miami_current.geojson",
         place_geoid="1245000", place_state="fl", cbsa=["33100"], label="Miami"),
    dict(slug="tampa", fence="data/tampa_current.geojson",
         place_geoid="1271000", place_state="fl", cbsa=["45300"], label="Tampa"),
    dict(slug="orlando", fence="data/orlando_current.geojson",
         place_geoid="1253000", place_state="fl", cbsa=["36740"], label="Orlando"),
    dict(slug="bay-area", fence="data/bay-area_current.geojson",
         place_geoid=None, place_state=None, cbsa=["41860", "41940"], label=None,
         city_na=True,
         metro_note="Union of San Francisco-Oakland-Fremont, CA and San Jose-Sunnyvale-Santa Clara, CA Metro Areas (both CBSAs the geofence covers). City share is n/a because this geofence is not a single city."),
]


def area_sqmi(g):
    return float(g.area) * SQM_TO_SQMI


def nverts(g):
    if g is None or g.is_empty:
        return 0
    if g.geom_type == "Polygon":
        n = len(g.exterior.coords)
        n += sum(len(r.coords) for r in g.interiors)
        return n
    if g.geom_type == "MultiPolygon":
        return sum(nverts(p) for p in g.geoms)
    if g.geom_type == "LineString":
        return len(g.coords)
    if g.geom_type == "MultiLineString":
        return sum(len(p.coords) for p in g.geoms)
    if hasattr(g, "geoms"):
        return sum(nverts(p) for p in g.geoms)
    if hasattr(g, "coords"):
        return len(g.coords)
    return 0


def as_solid(geom):
    """Filled silhouette for the card map: drop interior rings (enclaves
    collapse to triangle artifacts when simplified) and keep only exteriors."""
    if geom is None or geom.is_empty:
        return geom
    g = make_valid(geom)
    parts = []
    geoms = list(g.geoms) if g.geom_type == "MultiPolygon" else ([g] if g.geom_type == "Polygon" else [])
    for p in geoms:
        if p.is_empty or p.area <= 0:
            continue
        parts.append(Polygon(p.exterior))
    if not parts:
        return g
    out = unary_union(parts)
    if out.is_empty:
        return g
    return make_valid(out)


def simplify_to(geom, max_verts, start_tol, min_verts=40):
    g = geom
    if nverts(g) <= max_verts:
        return g
    tol = start_tol
    best = g
    under = None
    for _ in range(20):
        s = g.simplify(tol, preserve_topology=True)
        if s is None or s.is_empty or s.area <= 0:
            break
        nv = nverts(s)
        if nv >= min_verts:
            best = s
        if nv <= max_verts and nv >= min_verts:
            under = s
            break
        if nv < min_verts:
            break
        tol *= 1.25
    return under if under is not None else best


def ring_d(coords, sx, sy, minx, maxy, close=True):
    parts = []
    prev = None
    for x, y in coords:
        px = round((x - minx) * sx, 2)
        py = round((maxy - y) * sy, 2)
        pt = (px, py)
        if pt == prev:
            continue
        prev = pt
        cmd = "M" if not parts else "L"
        parts.append(f"{cmd}{px:.2f},{py:.2f}")
    if close and parts:
        parts.append("Z")
    return " ".join(parts)


def geom_d(geom, sx, sy, minx, maxy, close=None):
    if geom is None or geom.is_empty:
        return ""
    g = mapping(geom)
    t = g["type"]
    chunks = []
    if t == "Polygon":
        for ring in g["coordinates"]:
            chunks.append(ring_d(ring, sx, sy, minx, maxy, True if close is None else close))
    elif t == "MultiPolygon":
        for poly in g["coordinates"]:
            for ring in poly:
                chunks.append(ring_d(ring, sx, sy, minx, maxy, True if close is None else close))
    elif t == "LineString":
        chunks.append(ring_d(g["coordinates"], sx, sy, minx, maxy, False if close is None else close))
    elif t == "MultiLineString":
        for line in g["coordinates"]:
            chunks.append(ring_d(line, sx, sy, minx, maxy, False if close is None else close))
    elif t == "GeometryCollection":
        from shapely.geometry import shape as shp_shape
        for piece in g["geometries"]:
            chunks.append(geom_d(shp_shape(piece), sx, sy, minx, maxy, close))
    return " ".join(c for c in chunks if c)


def jsonable(v):
    if hasattr(v, "to_pydatetime"):
        try:
            return v.to_pydatetime().date().isoformat()
        except Exception:
            return str(v)
    if hasattr(v, "item"):
        try:
            return v.item()
        except Exception:
            pass
    if isinstance(v, float) and v != v:
        return None
    return v


def first_existing(paths):
    for p in paths:
        if p and Path(p).exists():
            return Path(p)
    return None


def other_operators(slug, stage):
    """Non-Tesla operators listed for this card city in robotaxi_stage.json."""
    names = []
    for row in (stage.get("cities") or []):
        if row.get("slug") != slug:
            continue
        blob = ((row.get("source") or "") + " " + (row.get("source_url") or "")).lower()
        if "waymo" in blob and "Waymo" not in names:
            names.append("Waymo")
        if "zoox" in blob and "Zoox" not in names:
            names.append("Zoox")
        for a in row.get("also") or []:
            op = (a or {}).get("operator")
            if op and op not in names and not str(op).lower().startswith("tesla"):
                names.append(str(op).strip())
    return names


def load_fleet_geom(rel):
    path = TRACKER_BASE / rel / "boundary.geojson"
    if not path.exists():
        return None, None
    gdf = gpd.read_file(path)
    if gdf.empty:
        return None, None
    geom = gdf.to_crs(CRS).geometry.union_all().buffer(0)
    meta_path = TRACKER_BASE / rel / "meta.json"
    meta = json.loads(meta_path.read_text()) if meta_path.exists() else {}
    return geom, meta


def as_lines(geom):
    if geom is None or geom.is_empty:
        return None
    g = make_valid(geom)
    if g.geom_type in ("LineString", "MultiLineString"):
        return g
    if g.geom_type in ("Polygon", "MultiPolygon"):
        return g.boundary
    if g.geom_type == "GeometryCollection":
        parts = [as_lines(p) for p in g.geoms]
        parts = [p for p in parts if p is not None and not p.is_empty]
        return unary_union(parts) if parts else None
    return None



def boundaries_in_view(gdf_or_geoms, clip, tol, max_verts=500):
    """County/state/CBSA outlines inside the viewport, minus the frame edge."""
    if gdf_or_geoms is None:
        return None
    geoms = list(gdf_or_geoms.geometry) if hasattr(gdf_or_geoms, "geometry") else list(gdf_or_geoms)
    span = max(clip.bounds[2] - clip.bounds[0], clip.bounds[3] - clip.bounds[1], 1.0)
    frame = clip.boundary.buffer(span * 0.002)
    parts = []
    for g in geoms:
        if g is None or g.is_empty:
            continue
        g = make_valid(g).simplify(max(tol, 1200), preserve_topology=True)
        ln = as_lines(g)
        if ln is None or ln.is_empty:
            continue
        c = ln.intersection(clip)
        if c is None or c.is_empty:
            continue
        try:
            c = c.difference(frame)
        except Exception:
            pass
        if c is not None and not c.is_empty:
            parts.append(c)
    if not parts:
        return None
    u = unary_union(parts)
    s = u.simplify(tol, preserve_topology=True)
    if s is None or s.is_empty:
        s = u
    if nverts(s) > max_verts:
        for mul in (2.5, 5, 10, 20, 40):
            s2 = u.simplify(tol * mul, preserve_topology=False)
            if s2 is not None and not s2.is_empty:
                s = s2
                if nverts(s) <= max_verts:
                    break
    return s


def clip_simplify_lines(geom, clip, tol, max_verts=500):
    if geom is None or geom.is_empty:
        return None
    g = make_valid(geom).intersection(clip)
    if g is None or g.is_empty:
        return None
    ln = as_lines(g)
    if ln is None or ln.is_empty:
        return None
    s = ln.simplify(tol, preserve_topology=True)
    if s is None or s.is_empty:
        s = ln
    # If still too heavy, bump tolerance.
    if nverts(s) > max_verts:
        s2 = ln.simplify(tol * 2.5, preserve_topology=True)
        if s2 is not None and not s2.is_empty:
            s = s2
    return s


def label_point_on_ring(geom, sx, sy, minx, maxy):
    """Pick a label spot on the east side of a contour."""
    if geom is None or geom.is_empty:
        return None
    g = geom
    if g.geom_type == "MultiPolygon":
        g = max(g.geoms, key=lambda p: p.area)
    if g.geom_type == "Polygon":
        coords = list(g.exterior.coords)
    elif g.geom_type == "MultiLineString":
        coords = list(max(g.geoms, key=lambda p: p.length).coords)
    elif g.geom_type == "LineString":
        coords = list(g.coords)
    else:
        c = g.centroid
        return {"x": round((c.x - minx) * sx, 1), "y": round((maxy - c.y) * sy, 1)}
    if not coords:
        return None
    # Prefer a point near the right (east) extreme, slightly inset.
    mid_y = (g.bounds[1] + g.bounds[3]) / 2
    best = max(coords, key=lambda xy: xy[0] - abs(xy[1] - mid_y) * 0.15)
    return {"x": round((best[0] - minx) * sx, 1), "y": round((maxy - best[1]) * sy, 1)}


def main():
    cbsa = gpd.read_file(CBSA_PATH)
    places = {k: gpd.read_file(v) for k, v in PLACE.items()}
    counties = gpd.read_file(COUNTY_PATH) if COUNTY_PATH.exists() else None
    state_path = first_existing(STATE_PATHS)
    states = gpd.read_file(state_path) if state_path else None
    outline = gpd.read_file(OUTLINE_PATH) if OUTLINE_PATH.exists() else None
    stage = json.loads(STAGE_PATH.read_text()) if STAGE_PATH.exists() else {"cities": []}
    if counties is not None:
        counties = counties.to_crs(CRS)
    if states is not None:
        states = states.to_crs(CRS)
    if outline is not None:
        outline = outline.to_crs(CRS)
        land = outline.geometry.union_all()
    else:
        land = None
    cities = {}

    for spec in SPECS:
        slug = spec["slug"]
        fence_gdf = gpd.read_file(ROOT / spec["fence"])
        fence_props = {k: jsonable(v) for k, v in fence_gdf.iloc[0].drop(labels=["geometry"]).to_dict().items()}
        fence = fence_gdf.to_crs(CRS).geometry.union_all().buffer(0)

        metro_rows = cbsa[cbsa["GEOID"].astype(str).isin(spec["cbsa"])]
        if len(metro_rows) != len(spec["cbsa"]):
            raise SystemExit(f"{slug}: expected {spec['cbsa']} CBSAs, got {list(metro_rows['GEOID'])}")
        metro = metro_rows.to_crs(CRS).geometry.union_all().buffer(0)
        metro_names = [str(n) for n in metro_rows["NAMELSAD"].tolist()]
        metro_aland = float(metro_rows["ALAND"].sum()) * SQM_TO_SQMI
        metro_awater = float(metro_rows["AWATER"].sum()) * SQM_TO_SQMI

        city = None
        city_name = None
        city_aland = city_awater = None
        if spec.get("place_geoid"):
            df = places[spec["place_state"]]
            row = df[df["GEOID"] == spec["place_geoid"]]
            if len(row) != 1:
                raise SystemExit(f"{slug}: place {spec['place_geoid']} not found")
            city = row.to_crs(CRS).geometry.union_all().buffer(0)
            city_name = str(row.iloc[0]["NAMELSAD"])
            city_aland = float(row.iloc[0]["ALAND"]) * SQM_TO_SQMI
            city_awater = float(row.iloc[0]["AWATER"]) * SQM_TO_SQMI

        fence_area = area_sqmi(fence)
        metro_area = area_sqmi(metro)
        fence_metro = fence.intersection(metro)
        fm_area = area_sqmi(fence_metro)
        pct_metro = 100.0 * fm_area / metro_area if metro_area else None
        pct_metro_aland = 100.0 * fm_area / metro_aland if metro_aland else None

        city_na = bool(spec.get("city_na")) or city is None
        if city_na:
            city_area = fc_area = pct_city = pct_city_aland = None
        else:
            city_area = area_sqmi(city)
            fc_area = area_sqmi(fence.intersection(city))
            pct_city = 100.0 * fc_area / city_area if city_area else None
            pct_city_aland = 100.0 * fc_area / city_aland if city_aland else None

        # Display silhouettes (coverage above used the raw polygons).
        metro_d = as_solid(metro)
        fence_d = as_solid(fence)
        city_d = as_solid(city) if city is not None else None

        # Other fleets: only real published polygons (Robotaxi Tracker, CC BY 4.0).
        expected = other_operators(slug, stage)
        fleet_geoms = []  # (name, solid_geom, meta)
        for name, rel in FLEET_FILES.get(slug, []):
            geom, meta = load_fleet_geom(rel)
            if geom is None or geom.is_empty:
                continue
            fleet_geoms.append((name, as_solid(geom), meta, rel))
        have_names = {n for n, *_ in fleet_geoms}
        fleets_na = [n for n in expected if n not in have_names]

        # Range contour: outward distance buffer of the city (metro if no city).
        # Public OSRM has no cheap isochrone, so this is a Euclidean buffer, labeled (est.).
        range_base = city if (city is not None and not city_na) else metro
        range_label = "10 mi from city edge (est.)" if (city is not None and not city_na) else "10 mi from metro edge (est.)"
        range_g = None
        if range_base is not None and not range_base.is_empty:
            rng = make_valid(as_solid(range_base)).buffer(RANGE_MI * MI_M)
            if rng is not None and not rng.is_empty:
                range_g = as_solid(rng)

        # Viewport: never crop metro, geofence, other fleets, or the range contour
        layers = [metro_d, fence_d]
        if city_d is not None:
            layers.append(city_d)
        for _, fg, *_ in fleet_geoms:
            if fg is not None:
                layers.append(fg)
        if range_g is not None:
            layers.append(range_g)
        bounds_g = unary_union([g for g in layers if g is not None and not g.is_empty])
        minx, miny, maxx, maxy = bounds_g.bounds
        bw, bh = maxx - minx, maxy - miny
        pad = PAD * max(bw, bh)
        minx -= pad
        miny -= pad
        maxx += pad
        maxy += pad
        bw, bh = maxx - minx, maxy - miny
        height = int(round(VIEW_W * (bh / bw)))
        sx = VIEW_W / bw
        sy = height / bh

        # Simplify for the web (budgets chosen so shapes stay recognizable)
        metro_s = as_solid(simplify_to(metro_d, 160, start_tol=300, min_verts=30))
        city_s = as_solid(simplify_to(city_d, 260, start_tol=80, min_verts=40)) if city_d is not None else None
        fence_s = as_solid(simplify_to(fence_d, 280, start_tol=40, min_verts=24))
        if metro_s is not None:
            metro_s = orient(metro_s, sign=1.0)
        if city_s is not None:
            city_s = orient(city_s, sign=1.0)
        if fence_s is not None:
            fence_s = orient(fence_s, sign=1.0)

        fleets_out = []
        for name, fg, meta, rel in fleet_geoms:
            fs = as_solid(simplify_to(fg, 260, start_tol=40, min_verts=12))
            if fs is not None and nverts(fs) > 280:
                fs = as_solid(fs.simplify(80, preserve_topology=True)) or fs
            if fs is not None:
                fs = orient(fs, sign=1.0)
            fleets_out.append({
                "name": name,
                "path": geom_d(fs, sx, sy, minx, maxy) if fs is not None else "",
                "verts": nverts(fs) if fs is not None else 0,
                "source": "Robotaxi Tracker service-area boundary (CC BY 4.0)",
                "source_url": TRACKER_URL,
                "attribution": TRACKER_ATTR,
                "tracker_slug": rel,
                "display_name": (meta or {}).get("name") or name,
            })

        range_s = None
        range_line = None
        if range_g is not None:
            range_s = as_solid(simplify_to(range_g, 240, start_tol=200, min_verts=24))
            if range_s is not None:
                range_s = orient(range_s, sign=1.0)
            range_line = as_lines(range_s) if range_s is not None else None

        # Ghosted surroundings: only the ring around the metro (the metro fill
        # is opaque, so interior linework would add weight and never be seen).
        from shapely.geometry import box as shp_box
        clip = shp_box(minx, miny, maxx, maxy)
        if metro_d is not None and not metro_d.is_empty:
            visible = clip.difference(make_valid(metro_d).buffer(0))
            if visible is None or visible.is_empty:
                visible = clip
        else:
            visible = clip
        ctx = {"counties": "", "cbsa": "", "states": "", "coast": "", "water": ""}
        ctx_verts = {}
        if counties is not None:
            hit = counties[counties.intersects(visible)]
            ln = boundaries_in_view(hit, visible, tol=500, max_verts=280)
            ctx["counties"] = geom_d(ln, sx, sy, minx, maxy)
            ctx_verts["counties"] = nverts(ln)
        if cbsa is not None:
            other = cbsa[~cbsa["GEOID"].astype(str).isin(spec["cbsa"])].to_crs(CRS)
            hit = other[other.intersects(visible)]
            ln = boundaries_in_view(hit, visible, tol=500, max_verts=200)
            ctx["cbsa"] = geom_d(ln, sx, sy, minx, maxy)
            ctx_verts["cbsa"] = nverts(ln)
        if states is not None:
            hit = states[states.intersects(visible)]
            ln = boundaries_in_view(hit, visible, tol=400, max_verts=180)
            ctx["states"] = geom_d(ln, sx, sy, minx, maxy)
            ctx_verts["states"] = nverts(ln)
        if land is not None:
            land_c = make_valid(land).intersection(visible)
            coast = clip_simplify_lines(land_c, visible, tol=400, max_verts=200)
            ctx["coast"] = geom_d(coast, sx, sy, minx, maxy)
            ctx_verts["coast"] = nverts(coast)
            water = visible.intersection(clip.difference(make_valid(land)))
            if water is not None and not water.is_empty:
                water_s = as_solid(simplify_to(as_solid(water), 160, start_tol=500, min_verts=6))
                ctx["water"] = geom_d(water_s, sx, sy, minx, maxy) if water_s is not None else ""
                ctx_verts["water"] = nverts(water_s)
        # Highways omitted: no small published interstate layer on hand (TIGER primary roads are too heavy).

        range_pt = label_point_on_ring(range_s, sx, sy, minx, maxy) if range_s is not None else None

        label = None
        if spec.get("label") and city is not None and not city.is_empty:
            pt = city.representative_point()
            label = {
                "text": spec["label"],
                "x": round((pt.x - minx) * sx, 1),
                "y": round((maxy - pt.y) * sy, 1),
            }

        rec = {
            "viewBox": f"0 0 {VIEW_W} {height}",
            "width": VIEW_W,
            "height": height,
            "label": label,
            "has_city": not city_na,
            "paths": {
                "metro": geom_d(metro_s, sx, sy, minx, maxy),
                "city": geom_d(city_s, sx, sy, minx, maxy) if city_s is not None else "",
                "geofence": geom_d(fence_s, sx, sy, minx, maxy),
                "range": geom_d(range_line, sx, sy, minx, maxy) if range_line is not None else "",
                "ctx_counties": ctx["counties"],
                "ctx_cbsa": ctx["cbsa"],
                "ctx_states": ctx["states"],
                "ctx_coast": ctx["coast"],
                "ctx_water": ctx["water"],
            },
            "fleets": fleets_out,
            "fleets_na": fleets_na,
            "range": {
                "label": range_label,
                "miles": RANGE_MI,
                "est": True,
                "method": "Euclidean outward buffer of the city boundary (metro boundary if there is no single city) in EPSG:5070. Not a drive-time isochrone: the public OSRM router has no cheap isochrone service.",
                "units": "international miles (1 mi = 1,609.344 m)",
                "label_x": None if not range_pt else range_pt["x"],
                "label_y": None if not range_pt else range_pt["y"],
            },
            "context_source": {
                "counties": "Census TIGER/Line cartographic boundary cb_2020_us_county_500k",
                "cbsa": "Census TIGER/Line cartographic boundary cb_2025_us_cbsa_500k (neighboring metros)",
                "states": "Census TIGER/Line cartographic boundary cb_2025_us_state_500k" if state_path and "2025" in state_path.name else (str(state_path.name) if state_path else None),
                "coast": "CONUS outline already used on the US map (us-outline.geojson)",
                "highways": None,
                "note": "Surroundings are clipped to the card viewport and drawn at ~12% opacity behind the metro, city, and geofence.",
            },
            "coverage": {
                "pct_city": None if pct_city is None else round(pct_city, 1),
                "pct_metro": None if pct_metro is None else round(pct_metro, 1),
                "pct_city_aland": None if pct_city_aland is None else round(pct_city_aland, 1),
                "pct_metro_aland": None if pct_metro_aland is None else round(pct_metro_aland, 1),
                "geofence_sq_mi": round(fence_area, 2),
                "city_sq_mi": None if city_area is None else round(city_area, 2),
                "metro_sq_mi": round(metro_area, 2),
                "geofence_intersect_city_sq_mi": None if fc_area is None else round(fc_area, 2),
                "geofence_intersect_metro_sq_mi": round(fm_area, 2),
                "city_aland_sq_mi": None if city_aland is None else round(city_aland, 2),
                "metro_aland_sq_mi": round(metro_aland, 2),
                "city_awater_sq_mi": None if city_awater is None else round(city_awater, 2),
                "metro_awater_sq_mi": round(metro_awater, 2),
                "city_name": city_name,
                "metro_names": metro_names,
                "city_na": city_na,
                "est": False,
                "note": spec.get("metro_note") or "",
                "units": "percent of land area; areas in international square miles",
                "projection": CRS,
                "geofence_source": {
                    "file": spec["fence"],
                    "valid_from": fence_props.get("valid_from"),
                    "area_mi2_source": fence_props.get("area_mi2"),
                    "source": fence_props.get("source"),
                },
                "city_source": None if city_na else "Census TIGER/Line cartographic boundary cb_2020_place_500k (2020 Census place)",
                "metro_source": "Census TIGER/Line cartographic boundary cb_2025_us_cbsa_500k",
            },
            "verts": {
                "metro": nverts(metro_s),
                "city": nverts(city_s) if city_s is not None else 0,
                "geofence": nverts(fence_s),
                "range": nverts(range_line) if range_line is not None else 0,
                **ctx_verts,
                "fleets": {f["name"]: f["verts"] for f in fleets_out},
            },
        }
        cities[slug] = rec
        print(
            f"{slug:12} city={rec['coverage']['pct_city']} metro={rec['coverage']['pct_metro']} "
            f"aland {rec['coverage']['pct_city_aland']}/{rec['coverage']['pct_metro_aland']} "
            f"vb={rec['viewBox']} verts={rec['verts']} fleets={[f['name'] for f in fleets_out]} na={fleets_na}"
        )

    israel = timezone(timedelta(hours=2))
    payload = {
        "generated_at": datetime.now(israel).strftime("%Y-%m-%d %H:%M %Z"),
        "projection": CRS,
        "square_mile": "international, 1 sq mi = 2,589,988.110336 m²",
        "pad": PAD,
        "range_miles": RANGE_MI,
        "fleet_source": {"name": "Robotaxi Tracker", "url": TRACKER_URL, "license": "CC BY 4.0", "attribution": TRACKER_ATTR},
        "cities": cities,
    }
    OUT.write_text(json.dumps(payload, separators=(",", ":")))
    print("wrote", OUT, OUT.stat().st_size, "bytes")


if __name__ == "__main__":
    main()
