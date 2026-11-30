#!/usr/bin/env python3
"""Build estimated congestion routes for the city-card map.

Roads: Census TIGER/Line 2024 primary & secondary (PRISECROADS, MTFCC S1100/S1200).
Congestion weight (est.): road class × TTI 2025 delay hours per auto commuter,
min-max scaled across card cities. Not FHWA HPMS AADT or V/C (those segments
are not in this repo). Clipped to each card's existing viewport.
"""
from __future__ import annotations

import importlib.util
import json
from pathlib import Path

import geopandas as gpd
from shapely.ops import linemerge, unary_union

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "geofences" / "data" / "congestion_routes.json"
ROADS = {
    "tx": ROOT / "raw/census/roads/tl_2024_48_prisecroads.zip",
    "fl": ROOT / "raw/census/roads/tl_2024_12_prisecroads.zip",
    "ca": ROOT / "raw/census/roads/tl_2024_06_prisecroads.zip",
}
STATE_FOR = {
    "austin": "tx", "dallas": "tx", "fort-worth": "tx", "houston": "tx", "san-antonio": "tx",
    "miami": "fl", "tampa": "fl", "orlando": "fl",
    "bay-area": "ca",
}
CLASS_W = {"S1100": 1.0, "S1200": 0.55}

spec = importlib.util.spec_from_file_location("spill", ROOT / "scripts" / "build_spill_munis.py")
spill = importlib.util.module_from_spec(spec)
spec.loader.exec_module(spill)
bcm = spill.bcm


def delay_norm(hours, lo, hi):
    if hours is None or hi <= lo:
        return None
    t = (float(hours) - lo) / (hi - lo)
    t = max(0.0, min(1.0, t))
    return 0.35 + 0.65 * t


def line_d(geom, sx, sy, minx, maxy):
    return bcm.geom_d(geom, sx, sy, minx, maxy, close=False)


def pack_city(spec, roads, tti, lo, hi, places, cbsa):
    vp = spill.viewport_for(spec, places, cbsa)
    # Default card view is the operating cluster (range + fence), not the whole metro viewport.
    rng = vp.get("range_g") or vp["fence"].buffer(bcm.RANGE_MI * bcm.MI_M)
    clip = rng.intersection(vp["clip"]) if rng is not None else vp["clip"]
    if clip is None or clip.is_empty:
        clip = vp["clip"]
    hit = roads[roads.intersects(clip)].copy()
    if hit.empty:
        return {"routes": [], "delay_hours": None, "n": 0}
    rec_tti = (tti.get("cities") or {}).get(spec["slug"]) or {}
    hours = rec_tti.get("delay_hours_per_auto_commuter")
    dn = delay_norm(hours, lo, hi)
    routes = []
    for mtfcc, sub in hit.groupby("MTFCC"):
        if mtfcc not in CLASS_W:
            continue
        merged = linemerge(unary_union(sub.geometry.values))
        geoms = list(merged.geoms) if merged.geom_type == "MultiLineString" else [merged]
        w = CLASS_W[mtfcc]
        score = None if dn is None else round(w * dn, 3)
        for g in geoms:
            if g is None or g.is_empty:
                continue
            g = g.intersection(clip)
            if g is None or g.is_empty:
                continue
            # Simplify in meters (EPSG:5070)
            g = g.simplify(180, preserve_topology=False)
            if g.is_empty or g.length < 400:
                continue
            parts = list(g.geoms) if g.geom_type == "MultiLineString" else [g]
            for p in parts:
                if p.is_empty or p.length < 400:
                    continue
                d = line_d(p, vp["sx"], vp["sy"], vp["minx"], vp["maxy"])
                if not d:
                    continue
                routes.append({"d": d, "class": mtfcc, "score": score, "len_m": round(float(p.length), 1)})
    routes.sort(key=lambda r: (r["score"] or 0, r["len_m"]), reverse=True)
    return {
        "urban_area": rec_tti.get("urban_area"),
        "delay_hours": hours,
        "rank_of_101": rec_tti.get("rank_of_101"),
        "est": True,
        "routes": [{"d": r["d"], "class": r["class"], "score": r["score"]} for r in routes],
        "n": len(routes),
    }


def main():
    tti = json.loads((ROOT / "geofences/data/congestion_tti_2025.json").read_text())
    hours = [c["delay_hours_per_auto_commuter"] for c in (tti.get("cities") or {}).values() if c.get("delay_hours_per_auto_commuter") is not None]
    lo, hi = min(hours), max(hours)
    print("loading places + cbsa + roads...")
    places = {k: bcm.gpd.read_file(v) for k, v in bcm.PLACE.items()}
    cbsa = bcm.gpd.read_file(bcm.CBSA_PATH)
    roads = {}
    for st, path in ROADS.items():
        g = gpd.read_file(path).to_crs(bcm.CRS)
        roads[st] = g
        print(f"  {st} roads {len(g)}")
    cities = {}
    for spec in bcm.SPECS:
        slug = spec["slug"]
        st = STATE_FOR[slug]
        print(f"building {slug}...")
        cities[slug] = pack_city(spec, roads[st], tti, lo, hi, places, cbsa)
        print(f"  {slug}: {cities[slug]['n']} routes delay={cities[slug]['delay_hours']}")
    payload = {
        "source": "Census TIGER/Line 2024 Primary and Secondary Roads (PRISECROADS); congestion weight (est.) from Texas A&M Transportation Institute 2025 Urban Mobility Report, annual hours of delay per auto commuter.",
        "roads_url": "https://www2.census.gov/geo/tiger/TIGER2024/PRISECROADS/",
        "tti_url": tti.get("source_url"),
        "tti_year": tti.get("data_year"),
        "est": True,
        "method": "Roads are TIGER primary (S1100) and secondary (S1200) clipped to the card viewport and simplified. Score = class weight (1.0 interstate/primary, 0.55 secondary) × min-max scaled TTI delay for the matching urban area (0.35–1.0 across card cities). Not FHWA HPMS AADT or volume/capacity; labeled (est.).",
        "delay_scale": {"min": lo, "max": hi},
        "cities": cities,
    }
    OUT.write_text(json.dumps(payload, separators=(",", ":")))
    print("wrote", OUT, OUT.stat().st_size, "bytes")


if __name__ == "__main__":
    main()
