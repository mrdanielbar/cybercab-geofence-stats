#!/usr/bin/env python3
"""Compute current Dallas geofence card stats the same way as the Austin v4 card.

Current polygon: EwoutH/robotaxi_stats tesla_service_areas.geojson,
Dallas valid_from 2026-11-25 (tesla_map, announced, not an exact app polygon).

Writes:
  data/dallas_card.csv
  data/dallas_city_coverage.csv
  data/dallas_current.geojson
  data/segments_dallas_current.gpkg
"""
from __future__ import annotations

import json, zipfile, time
from pathlib import Path

import pandas as pd
import geopandas as gpd
import openpyxl
from shapely.geometry import shape

ROOT = Path(__file__).resolve().parent
RAW = ROOT / "raw"
CENSUS = RAW / "census"
GDB = RAW / "hpms/HPMS2024.gdb"
GEOJSON = ROOT / "data/tesla_service_areas.geojson"
OUT = ROOT / "data"
OUT.mkdir(exist_ok=True)

US_LAND = 3_533_038.280
US_ROAD = 4_213_536
US_VMT = 3_318_485_319_230
US_POP = 331_449_281
M2 = 1609.344
ALBERS = "EPSG:5070"
COLS = [
    "route_id", "begin_point", "end_point", "f_system", "facility_type",
    "access_control", "aadt", "through_lanes", "routenumber", "routename",
    "routesigning", "ownership", "speed_limit",
]


def current_dallas():
    feats = [
        f for f in json.loads(GEOJSON.read_text())["features"]
        if f["properties"]["city"] == "Dallas" and not f["properties"].get("valid_to")
    ]
    if len(feats) != 1:
        raise SystemExit(f"expected one current Dallas fence, got {len(feats)}")
    return feats[0]


def block_pop_dallas() -> pd.DataFrame:
    """2020 PL 94-171 P1 counts for Dallas County (48113) blocks."""
    z = zipfile.ZipFile(CENSUS / "pl/tx2020.pl.zip")
    logrecnos = {}
    with z.open("txgeo2020.pl") as f:
        for raw in f:
            p = raw.decode("latin1").rstrip("\n").split("|")
            if p[2] == "750" and p[14] == "113":
                logrecnos[p[7].lstrip("0") or "0"] = p[9]  # GEOID20
    pops = {}
    with z.open("tx000012020.pl") as f:
        for raw in f:
            p = raw.decode("latin1").rstrip("\n").split("|")
            key = p[4].lstrip("0") or "0"
            if key in logrecnos:
                pops[logrecnos[key]] = int(p[5])
    df = pd.DataFrame({"GEOID20": list(pops), "POP20": list(pops.values())})
    print(f"PL blocks in Dallas County: {len(df):,}; pop {df.POP20.sum():,}", flush=True)
    return df


def vintage_ranks() -> pd.DataFrame:
    wb = openpyxl.load_workbook(CENSUS / "popest/SUB-IP-EST2025-ANNRNK.xlsx", data_only=True)
    ws = wb.active
    rows = []
    for row in ws.iter_rows(min_row=5, values_only=True):
        rank, name, base, *rest, pop2025 = row[:9]
        if not isinstance(rank, int) or not name:
            continue
        rows.append({
            "rank": int(rank),
            "name": str(name),
            "pop_2020_base": int(base) if base is not None else None,
            "pop_2025": int(pop2025) if pop2025 is not None else None,
        })
    return pd.DataFrame(rows)


def main():
    t0 = time.time()
    missing = []
    if not GDB.exists():
        missing.append(f"HPMS GDB not found at {GDB} — run scripts/download_raw.sh")
    if not GEOJSON.exists():
        missing.append(f"geofence polygons not found at {GEOJSON}")
    needed = [
        CENSUS / "pl/tx2020.pl.zip",
        CENSUS / "popest/SUB-IP-EST2025-ANNRNK.xlsx",
        CENSUS / "dallas_co/tl_2020_48113_tabblock20.shp",
        CENSUS / "places/tx/tl_2020_48_place.shp",
    ]
    for path in needed:
        if not path.exists():
            missing.append(f"Census extract not found at {path} — run scripts/download_raw.sh")
    if missing:
        raise SystemExit("Missing raw inputs needed to rebuild the Dallas card:\n  - " + "\n  - ".join(missing))
    feat = current_dallas()
    pr = feat["properties"]
    fence = gpd.GeoDataFrame([{**pr, "geometry": shape(feat["geometry"])}], crs=4326)
    OUT.joinpath("dallas_current.geojson").write_text(json.dumps({"type": "FeatureCollection", "features": [feat]}))
    utm = fence.estimate_utm_crs()
    print("utm", utm.to_epsg(), "valid_from", pr["valid_from"], "exact", pr["exact"], "source", pr["source"], flush=True)

    poly_m = fence.to_crs(utm).iloc[0].geometry
    area_sqmi = float(poly_m.area / M2**2)
    print(f"area {area_sqmi:.4f} sq mi", flush=True)

    pop = block_pop_dallas()
    blocks = gpd.read_file(CENSUS / "dallas_co/tl_2020_48113_tabblock20.shp")
    blocks = blocks.merge(pop, on="GEOID20", how="left")
    blocks["POP20"] = blocks["POP20"].fillna(0).astype(int)
    blocks5070 = blocks.to_crs(ALBERS)
    blocks5070["block_area"] = blocks5070.geometry.area
    blocks5070 = blocks5070[blocks5070.block_area > 0].copy()
    fence5070 = fence.to_crs(ALBERS)
    minx, miny, maxx, maxy = fence5070.total_bounds
    cand = blocks5070.cx[minx:maxx, miny:maxy]
    inter = gpd.overlay(cand[["GEOID20", "POP20", "block_area", "geometry"]], fence5070[["geometry"]], how="intersection")
    inter["frac"] = (inter.geometry.area / inter.block_area).clip(0, 1)
    population = float((inter.POP20 * inter.frac).sum())
    print(f"geofence pop {population:,.1f}", flush=True)

    # Place coverage: incorporated places intersecting the fence
    places = gpd.read_file(CENSUS / "places/tx/tl_2020_48_place.shp")
    inc = places[places.CLASSFP.astype(str).str.startswith("C")].copy()
    inc5070 = inc.to_crs(ALBERS)
    inc5070["place_area"] = inc5070.geometry.area
    hit = inc5070[inc5070.intersects(fence5070.iloc[0].geometry)].copy()
    print("intersecting incorporated places", list(hit.NAME), flush=True)

    ranks = vintage_ranks()
    cov_rows = []
    for _, pl in hit.iterrows():
        pl_g = gpd.GeoDataFrame([{"geometry": pl.geometry}], crs=ALBERS)
        # 2020 city pop = area-weighted blocks in the full place
        cminx, cminy, cmaxx, cmaxy = pl_g.total_bounds
        pcand = blocks5070.cx[cminx:cmaxx, cminy:cmaxy]
        pin = gpd.overlay(pcand[["GEOID20", "POP20", "block_area", "geometry"]], pl_g, how="intersection")
        pin["frac"] = (pin.geometry.area / pin.block_area).clip(0, 1)
        pop_city = float((pin.POP20 * pin.frac).sum())
        # pop inside geofence ∩ place
        both = gpd.GeoDataFrame(
            [{"geometry": pl.geometry.intersection(fence5070.iloc[0].geometry)}],
            crs=ALBERS,
        )
        both = both[~both.geometry.is_empty]
        if both.empty or pop_city <= 0:
            pop_in = 0.0
        else:
            bminx, bminy, bmaxx, bmaxy = both.total_bounds
            bcand = blocks5070.cx[bminx:bmaxx, bminy:bmaxy]
            bin_ = gpd.overlay(bcand[["GEOID20", "POP20", "block_area", "geometry"]], both, how="intersection")
            bin_["frac"] = (bin_.geometry.area / bin_.block_area).clip(0, 1)
            pop_in = float((bin_.POP20 * bin_.frac).sum())
        share = pop_in / pop_city if pop_city else 0.0
        label = f"{pl.NAME} city, Texas" if not str(pl.NAMELSAD).endswith("town") else f"{pl.NAME} town, Texas"
        # NAMELSAD is e.g. "Dallas city"
        namelsad = str(pl.NAMELSAD)
        rank_key = f"{namelsad}, Texas"
        r = ranks[ranks.name == rank_key]
        rank = int(r.iloc[0]["rank"]) if len(r) else None
        pop_2025 = int(r.iloc[0]["pop_2025"]) if len(r) else None
        cov_rows.append({
            "name": pl.NAME,
            "namelsad": namelsad,
            "classfp": pl.CLASSFP,
            "pop_2020_blocks": pop_city,
            "pop_in_geofence": pop_in,
            "share_of_city": share,
            "rank_2025": rank,
            "pop_2025": pop_2025,
            "major_50k": bool(pop_2025 is not None and pop_2025 >= 50_000 and share > 0.10),
            "covered_10pct": share > 0.10,
        })
        print(
            f"  {namelsad:28} 2020={pop_city:,.0f} in_fence={pop_in:,.0f} "
            f"share={share:.1%}  rank={rank}  2025={pop_2025}",
            flush=True,
        )

    cov = pd.DataFrame(cov_rows).sort_values(["major_50k", "pop_2025", "pop_in_geofence"], ascending=False)
    cov.to_csv(OUT / "dallas_city_coverage.csv", index=False)

    # HPMS clip
    bbox = tuple(fence.total_bounds)
    print("reading HPMS TX bbox", bbox, flush=True)
    hpms = gpd.read_file(GDB, layer="HPMS_FULL_TX_2024", bbox=bbox, engine="pyogrio", columns=COLS)
    hpms = hpms[hpms.geometry.notna()].to_crs(utm)
    g = hpms[hpms.intersects(poly_m)].copy()
    g["geometry"] = g.geometry.intersection(poly_m)
    g = g.explode(index_parts=False, ignore_index=True)
    g = g[g.geometry.geom_type.eq("LineString") & ~g.geometry.is_empty].copy()
    g["len_mi"] = g.length / M2
    g["aadt"] = pd.to_numeric(g.aadt, errors="coerce").fillna(0)
    g["has_aadt"] = g.aadt > 0
    g["vmt_annual"] = g.aadt * g.len_mi * 365
    road_mi = float(g.len_mi.sum())
    vmt = float(g.loc[g.has_aadt, "vmt_annual"].sum())
    print(f"road {road_mi:,.2f} mi  vmt {vmt/1e9:.3f}B  counted segs {(g.has_aadt).sum():,}", flush=True)

    # save segments in WGS84 like Austin
    segs = g.to_crs(4326)
    segs_path = OUT / "segments_dallas_current.gpkg"
    if segs_path.exists():
        segs_path.unlink()
    segs.to_file(segs_path, driver="GPKG")

    colored = segs[segs.has_aadt & segs.vmt_annual.notna() & (segs.vmt_annual > 0)].copy()
    total = float(colored.vmt_annual.sum())
    pct = colored.vmt_annual / total * 100.0

    card = pd.DataFrame([{
        "city": "Dallas",
        "area_sq_mi": area_sqmi,
        "area_pct_us_land": area_sqmi / US_LAND * 100,
        "road_mi_hpms": road_mi,
        "road_pct_us": road_mi / US_ROAD * 100,
        "vmt_annual": vmt,
        "vmt_pct_us": vmt / US_VMT * 100,
        "pop_2020": population,
        "pop_pct_us": population / US_POP * 100,
        "n_segments_colored": int(len(colored)),
        "pct_min": float(pct.min()),
        "pct_p50": float(pct.median()),
        "pct_p99": float(pct.quantile(0.99)),
        "pct_max": float(pct.max()),
        "vmin_pct": 0.001,
        "vmax_pct": 0.3,
        "valid_from": pr["valid_from"],
        "valid_to": pr.get("valid_to") or "",
        "geofence_source": pr["source"],
        "geofence_exact": bool(pr["exact"]),
        "robotaxis_est": 252,
        "robotaxis_source": "Robotaxi Tracker, 28 Nov 2026",
    }])
    card.to_csv(OUT / "dallas_card.csv", index=False)
    print(card.T.to_string(), flush=True)
    print("elapsed", round(time.time() - t0, 1), "s", flush=True)


if __name__ == "__main__":
    main()
