#!/usr/bin/env python3
"""Build Austin geofence version history as CSV + SQLite (not drawn on the map).

Same methods as the v4 Austin card:
  area      — UTM (EPSG:32614) polygon area / 1609.344²
  population — 2020 Census PL 94-171 block counts, area-weighted (EPSG:5070)
  road_mi   — HPMS 2024 clipped centerline, including local streets with no AADT
  vmt_annual — AADT × clipped length × 365 on counted roads only

Source polygons: EwoutH/robotaxi_stats tesla_service_areas.geojson
(Robotaxi Tracker CC BY 4.0, AV Map MIT, traced Tesla maps).

Writes:
  data/austin_geofence_history.csv
  data/geofences.sqlite  — table geofence_versions
"""
from __future__ import annotations

import json, sqlite3, time
from pathlib import Path

import pandas as pd
import geopandas as gpd
from shapely.geometry import shape, mapping

ROOT = Path(__file__).resolve().parent
RAW = ROOT / "raw"
GDB = RAW / "hpms/HPMS2024.gdb"
GEOJSON = ROOT / "data/tesla_service_areas.geojson"
CENSUS = RAW / "census"
POP_CSV = ROOT / "data/austin_area_block_pop.csv"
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
SQL_COLS = [
    "city", "valid_from", "valid_to", "geometry", "area_sqmi", "area_pct_us_land",
    "population", "pop_pct_us", "road_mi", "road_pct_us", "vmt_annual",
    "vmt_pct_us", "source",
]


def main():
    t0 = time.time()
    missing = []
    if not GDB.exists():
        missing.append(f"HPMS GDB not found at {GDB} — run scripts/download_raw.sh")
    if not GEOJSON.exists():
        missing.append(f"geofence polygons not found at {GEOJSON}")
    if not POP_CSV.exists():
        missing.append(f"block population CSV not found at {POP_CSV}")
    for county in ("travis", "williamson", "bastrop", "hays"):
        if not (CENSUS / county).exists():
            missing.append(f"Census TIGER blocks not found at {CENSUS / county} — run scripts/download_raw.sh")
    if missing:
        raise SystemExit("Missing raw inputs needed to rebuild history:\n  - " + "\n  - ".join(missing))

    feats = [
        f for f in json.loads(GEOJSON.read_text())["features"]
        if f["properties"]["city"] == "Austin"
    ]
    fences = gpd.GeoDataFrame(
        [{**f["properties"], "geometry": shape(f["geometry"])} for f in feats],
        crs=4326,
    ).sort_values("valid_from").reset_index(drop=True)
    utm = fences.estimate_utm_crs()
    union = fences.union_all()
    bbox = tuple(fences.total_bounds)
    print("utm", utm, "versions", len(fences))

    pop = pd.read_csv(POP_CSV, dtype={"GEOID20": str, "POP20": int})
    blocks = pd.concat(
        [
            gpd.read_file(CENSUS / "travis"),
            gpd.read_file(CENSUS / "williamson"),
            gpd.read_file(CENSUS / "bastrop"),
            gpd.read_file(CENSUS / "hays"),
        ],
        ignore_index=True,
    )
    blocks = blocks.merge(pop, on="GEOID20", how="left")
    blocks["POP20"] = blocks["POP20"].fillna(0).astype(int)
    blocks5070 = blocks.to_crs(ALBERS)
    blocks5070["block_area"] = blocks5070.geometry.area
    blocks5070 = blocks5070[blocks5070.block_area > 0].copy()
    fences5070 = fences.to_crs(ALBERS)

    print("reading HPMS TX bbox", bbox, flush=True)
    hpms = gpd.read_file(GDB, layer="HPMS_FULL_TX_2024", bbox=bbox, engine="pyogrio", columns=COLS)
    hpms = hpms[hpms.geometry.notna()].to_crs(utm)
    union_m = gpd.GeoSeries([union], crs=4326).to_crs(utm).iloc[0]
    hpms = hpms[hpms.intersects(union_m)].copy()
    print("hpms intersecting union", len(hpms), flush=True)

    rows = []
    for i, fr in fences.iterrows():
        poly_m = gpd.GeoSeries([fr.geometry], crs=4326).to_crs(utm).iloc[0]
        area_sqmi = float(poly_m.area / M2**2)

        g = hpms[hpms.intersects(poly_m)].copy()
        g["geometry"] = g.geometry.intersection(poly_m)
        g = g.explode(index_parts=False)
        g = g[g.geometry.geom_type.eq("LineString") & ~g.geometry.is_empty].copy()
        g["len_mi"] = g.length / M2
        g["aadt"] = pd.to_numeric(g.aadt, errors="coerce").fillna(0)
        g["has_aadt"] = g.aadt > 0
        g["vmt_annual"] = g.aadt * g.len_mi * 365
        road_mi = float(g.len_mi.sum())
        vmt = float(g.loc[g.has_aadt, "vmt_annual"].sum())

        fence_a = gpd.GeoDataFrame([{"geometry": fences5070.loc[i, "geometry"]}], crs=ALBERS)
        minx, miny, maxx, maxy = fence_a.total_bounds
        cand = blocks5070.cx[minx:maxx, miny:maxy]
        inter = gpd.overlay(cand[["GEOID20", "POP20", "block_area", "geometry"]], fence_a, how="intersection")
        inter["frac"] = (inter.geometry.area / inter.block_area).clip(0, 1)
        population = float((inter.POP20 * inter.frac).sum())

        src_bits = [str(fr.source)]
        if fr.date_kind:
            src_bits.append(str(fr.date_kind))
        if bool(fr.exact):
            src_bits.append("exact app polygon")
        else:
            src_bits.append("traced / not exact")
        if pd.notna(fr.get("source_url")) and fr.source_url:
            src_bits.append(str(fr.source_url))
        source = " | ".join(src_bits)

        valid_to = "" if not pd.notna(fr.valid_to) else str(fr.valid_to)
        row = dict(
            city="Austin",
            valid_from=str(fr.valid_from),
            valid_to=valid_to,
            geometry=json.dumps(mapping(fr.geometry), separators=(",", ":")),
            area_sqmi=area_sqmi,
            area_pct_us_land=area_sqmi / US_LAND * 100,
            population=population,
            pop_pct_us=population / US_POP * 100,
            road_mi=road_mi,
            road_pct_us=road_mi / US_ROAD * 100,
            vmt_annual=vmt,
            vmt_pct_us=vmt / US_VMT * 100,
            source=source,
        )
        rows.append(row)
        print(
            f"{row['valid_from']}  area={area_sqmi:.2f}  road={road_mi:,.0f}  "
            f"vmt={vmt/1e9:.3f}B  pop={population:,.0f}",
            flush=True,
        )

    df = pd.DataFrame(rows)
    csv_path = OUT / "austin_geofence_history.csv"
    # CSV keeps geometry as GeoJSON text, same columns as the SQLite table
    df.to_csv(csv_path, index=False)
    print("wrote", csv_path)

    db_path = OUT / "geofences.sqlite"
    if db_path.exists():
        db_path.unlink()
    con = sqlite3.connect(db_path)
    cur = con.cursor()
    cur.execute(
        """
        CREATE TABLE geofence_versions (
            city TEXT NOT NULL,
            valid_from TEXT NOT NULL,
            valid_to TEXT,
            geometry TEXT NOT NULL,
            area_sqmi REAL NOT NULL,
            area_pct_us_land REAL NOT NULL,
            population REAL NOT NULL,
            pop_pct_us REAL NOT NULL,
            road_mi REAL NOT NULL,
            road_pct_us REAL NOT NULL,
            vmt_annual REAL NOT NULL,
            vmt_pct_us REAL NOT NULL,
            source TEXT NOT NULL,
            PRIMARY KEY (city, valid_from)
        )
        """
    )
    cur.executemany(
        f"INSERT INTO geofence_versions ({', '.join(SQL_COLS)}) VALUES ({', '.join('?' for _ in SQL_COLS)})",
        [tuple(r[c] for c in SQL_COLS) for r in rows],
    )
    con.commit()
    n = cur.execute("SELECT COUNT(*) FROM geofence_versions").fetchone()[0]
    con.close()
    print("wrote", db_path, "rows", n, "elapsed", f"{time.time()-t0:.1f}s")


if __name__ == "__main__":
    main()
