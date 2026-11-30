#!/usr/bin/env python3
"""Add geofence-spill municipality outlines to metro-card-maps.json.

Uses the same EPSG:5070 viewport as build_metro_card_maps.py and only patches
spill_munis onto the existing file (other paths stay bit-identical).
Source: Census TIGER/Line cb_2020_place_500k (incorporated places and CDPs
the geofence intersects, excluding the card's primary city).
"""
from __future__ import annotations

import importlib.util
import json
from pathlib import Path

from shapely.geometry import box as shp_box
from shapely.validation import make_valid

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("bcm", ROOT / "scripts" / "build_metro_card_maps.py")
bcm = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bcm)

MIN_INTERSECT_SQMI = 0.05
BAY_AREA_CAP = 16
MAX_VERTS = 90


def viewport_for(spec, places, cbsa):
    """Reproduce the card-map viewport from the official builder."""
    fence_gdf = bcm.gpd.read_file(bcm.ROOT / spec["fence"])
    fence = fence_gdf.to_crs(bcm.CRS).geometry.union_all().buffer(0)
    metro_rows = cbsa[cbsa["GEOID"].astype(str).isin(spec["cbsa"])]
    metro = metro_rows.to_crs(bcm.CRS).geometry.union_all().buffer(0)
    city_na = bool(spec.get("city_na"))
    city = None
    if spec.get("place_geoid"):
        df = places[spec["place_state"]]
        row = df[df["GEOID"] == spec["place_geoid"]]
        city = row.to_crs(bcm.CRS).geometry.union_all().buffer(0)
    metro_d = bcm.as_solid(metro)
    city_d = bcm.as_solid(city) if city is not None else None
    fence_d = bcm.as_solid(fence)

    fleet_geoms = []
    for name, rel in bcm.FLEET_FILES.get(spec["slug"], []):
        geom, meta = bcm.load_fleet_geom(rel)
        if geom is None or geom.is_empty:
            continue
        fleet_geoms.append(bcm.as_solid(geom))

    range_base = city if (city is not None and not city_na) else metro
    range_g = None
    if range_base is not None and not range_base.is_empty:
        rng = make_valid(bcm.as_solid(range_base)).buffer(bcm.RANGE_MI * bcm.MI_M)
        if rng is not None and not rng.is_empty:
            range_g = bcm.as_solid(rng)

    layers = [metro_d, fence_d]
    if city_d is not None:
        layers.append(city_d)
    layers.extend([g for g in fleet_geoms if g is not None])
    if range_g is not None:
        layers.append(range_g)
    bounds_g = bcm.unary_union([g for g in layers if g is not None and not g.is_empty])
    minx, miny, maxx, maxy = bounds_g.bounds
    bw, bh = maxx - minx, maxy - miny
    pad = bcm.PAD * max(bw, bh)
    minx -= pad
    miny -= pad
    maxx += pad
    maxy += pad
    bw, bh = maxx - minx, maxy - miny
    height = int(round(bcm.VIEW_W * (bh / bw)))
    sx = bcm.VIEW_W / bw
    sy = height / bh
    return {
        "fence": fence,
        "city": city,
        "minx": minx, "miny": miny, "maxx": maxx, "maxy": maxy,
        "sx": sx, "sy": sy, "height": height,
        "clip": shp_box(minx, miny, maxx, maxy),
        "range_g": range_g,
    }


def spill_for(spec, places, vp):
    state = spec.get("place_state") or ("ca" if spec["slug"] == "bay-area" else None)
    if not state:
        return []
    df = places[state].to_crs(bcm.CRS)
    fence = vp["fence"]
    hit = df[df.intersects(fence)]
    rows = []
    for _, row in hit.iterrows():
        geoid = str(row["GEOID"])
        if spec.get("place_geoid") and geoid == spec["place_geoid"]:
            continue
        geom = make_valid(row.geometry)
        if geom is None or geom.is_empty:
            continue
        inter = geom.intersection(fence)
        if inter is None or inter.is_empty:
            continue
        area = bcm.area_sqmi(inter)
        if area < MIN_INTERSECT_SQMI:
            continue
        name = str(row.get("NAME") or row.get("NAMELSAD") or "").strip()
        if not name:
            continue
        rows.append({
            "name": name,
            "geoid": geoid,
            "classfp": str(row.get("CLASSFP") or ""),
            "intersect_sq_mi": round(area, 3),
            "geom": geom,
            "inter": inter,
        })
    rows.sort(key=lambda r: (-r["intersect_sq_mi"], r["name"]))
    if spec["slug"] == "bay-area":
        rows = rows[:BAY_AREA_CAP]
    out = []
    for rec in rows:
        clipped = rec["geom"].intersection(vp["clip"])
        if clipped is None or clipped.is_empty:
            clipped = rec["geom"]
        solid = bcm.as_solid(clipped)
        simple = bcm.as_solid(bcm.simplify_to(solid, MAX_VERTS, start_tol=80, min_verts=8)) if solid is not None else None
        if simple is not None:
            simple = bcm.orient(simple, sign=1.0)
        path = bcm.geom_d(simple, vp["sx"], vp["sy"], vp["minx"], vp["maxy"]) if simple is not None else ""
        if not path:
            continue
        pt = rec["inter"].representative_point()
        # Keep the label inside the viewport.
        if not vp["clip"].contains(pt):
            pt = rec["inter"].intersection(vp["clip"]).representative_point() if rec["inter"].intersects(vp["clip"]) else pt
        out.append({
            "name": rec["name"],
            "geoid": rec["geoid"],
            "classfp": rec["classfp"],
            "intersect_sq_mi": rec["intersect_sq_mi"],
            "path": path,
            "label_x": round((pt.x - vp["minx"]) * vp["sx"], 1),
            "label_y": round((vp["maxy"] - pt.y) * vp["sy"], 1),
            "verts": bcm.nverts(simple) if simple is not None else 0,
        })
    return out


def main():
    print("loading places + cbsa...")
    places = {k: bcm.gpd.read_file(v) for k, v in bcm.PLACE.items()}
    cbsa = bcm.gpd.read_file(bcm.CBSA_PATH)
    existing = json.loads(bcm.OUT.read_text())
    for spec in bcm.SPECS:
        slug = spec["slug"]
        print(f"viewport {slug}...")
        vp = viewport_for(spec, places, cbsa)
        rec = existing["cities"][slug]
        # Sanity: height should match the baked viewBox.
        vb = (rec.get("viewBox") or "").split()
        baked_h = int(vb[3]) if len(vb) == 4 else None
        if baked_h and abs(baked_h - vp["height"]) > 1:
            raise SystemExit(f"{slug}: viewport height {vp['height']} != baked {baked_h}")
        munis = spill_for(spec, places, vp)
        rec["spill_munis"] = munis
        rec.setdefault("verts", {})["spill_munis"] = sum(m["verts"] for m in munis)
        rec["spill_muni_source"] = (
            "Census TIGER/Line cartographic boundary cb_2020_place_500k. "
            "Places (incorporated municipalities and CDPs) whose polygon intersects the geofence, "
            "excluding the card's primary city. Intersection area in international sq mi (EPSG:5070)."
        )
        print(f"  {slug}: {len(munis)} munis {[m['name'] for m in munis]}")
    existing["spill_muni_min_intersect_sq_mi"] = MIN_INTERSECT_SQMI
    existing["spill_muni_bay_area_cap"] = BAY_AREA_CAP
    bcm.OUT.write_text(json.dumps(existing, separators=(",", ":")))
    print("wrote", bcm.OUT, bcm.OUT.stat().st_size, "bytes")


if __name__ == "__main__":
    main()
