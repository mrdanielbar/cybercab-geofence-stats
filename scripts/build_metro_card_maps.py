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
    if hasattr(g, "geoms"):
        return sum(nverts(p) for p in g.geoms)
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


def ring_d(coords, sx, sy, minx, maxy):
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
    if parts:
        parts.append("Z")
    return " ".join(parts)


def geom_d(geom, sx, sy, minx, maxy):
    if geom is None or geom.is_empty:
        return ""
    g = mapping(geom)
    t = g["type"]
    chunks = []
    if t == "Polygon":
        for ring in g["coordinates"]:
            chunks.append(ring_d(ring, sx, sy, minx, maxy))
    elif t == "MultiPolygon":
        for poly in g["coordinates"]:
            for ring in poly:
                chunks.append(ring_d(ring, sx, sy, minx, maxy))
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


def main():
    cbsa = gpd.read_file(CBSA_PATH)
    places = {k: gpd.read_file(v) for k, v in PLACE.items()}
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

        # Viewport: never crop metro, and don't crop a geofence that sticks out
        layers = [metro_d, fence_d]
        if city_d is not None:
            layers.append(city_d)
        bounds_g = unary_union(layers)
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
            },
        }
        cities[slug] = rec
        print(
            f"{slug:12} city={rec['coverage']['pct_city']} metro={rec['coverage']['pct_metro']} "
            f"aland {rec['coverage']['pct_city_aland']}/{rec['coverage']['pct_metro_aland']} "
            f"vb={rec['viewBox']} verts={rec['verts']}"
        )

    israel = timezone(timedelta(hours=2))
    payload = {
        "generated_at": datetime.now(israel).strftime("%Y-%m-%d %H:%M %Z"),
        "projection": CRS,
        "square_mile": "international, 1 sq mi = 2,589,988.110336 m²",
        "pad": PAD,
        "cities": cities,
    }
    OUT.write_text(json.dumps(payload, separators=(",", ":")))
    print("wrote", OUT, OUT.stat().st_size, "bytes")


if __name__ == "__main__":
    main()
