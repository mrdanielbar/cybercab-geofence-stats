#!/usr/bin/env python3
"""Compute v4.10 card stats for any current geofence in EwoutH/robotaxi_stats.

Usage: python3 geofences/scripts/compute_city_card.py <slug> <city-in-geojson> <STATE_ABBR>
Same method as compute_dallas_card.py (HPMS 2024 clip, Census 2020 PL blocks,
Vintage 2025 ranks). Writes data/<slug>_{card.csv,city_coverage.csv,current.geojson,meta.json}
and data/segments_<slug>_current.gpkg.
"""
from __future__ import annotations
import json, sys, time, zipfile
from pathlib import Path
import pandas as pd
import geopandas as gpd
import openpyxl
from shapely.geometry import shape

ROOT = Path(__file__).resolve().parents[2]
RAW = ROOT / "raw"
GDB = RAW / "hpms/HPMS2024.gdb"
GEOJSON = ROOT / "data/tesla_service_areas.geojson"
OUT = ROOT / "data"
CEN = RAW / "census"
US_LAND = 3_533_038.280
US_ROAD = 4_213_536
US_VMT = 3_318_485_319_230
US_POP = 331_449_281
M2 = 1609.344
ALBERS = "EPSG:5070"
COLS = ["route_id", "begin_point", "end_point", "f_system", "facility_type",
        "access_control", "aadt", "through_lanes", "routenumber", "routename",
        "routesigning", "ownership", "speed_limit"]
STATES = {"TX": ("48", "Texas", "tx"), "FL": ("12", "Florida", "fl"), "CA": ("06", "California", "ca")}
# Robotaxi Tracker home page, 29 Nov 2026 (city chips). None = no count listed.
COUNTS = {"Austin": 778, "Dallas": 252, "Houston": 163, "San Antonio": 64,
          "Fort Worth": 43, "Tampa": 26, "Miami": 17, "Orlando": 13, "Bay Area": None}


def read_blocks(st, bbox):
    fips = STATES[st][0]
    if st == "CA":
        zp = f"zip://{CEN}/ca_tabblock20.zip"
        return gpd.read_file(zp, bbox=bbox, engine="pyogrio", columns=["GEOID20"])
    parts = []
    for z in sorted((CEN / "blocks").glob(f"tl_2020_{fips}*_tabblock20.zip")):
        g = gpd.read_file(f"zip://{z}", bbox=bbox, engine="pyogrio", columns=["GEOID20"])
        if len(g):
            parts.append(g)
    return pd.concat(parts, ignore_index=True)


def block_pop(st, counties):
    abbr = STATES[st][2]
    z = zipfile.ZipFile(CEN / f"pl/{abbr}2020.pl.zip")
    lr = {}
    with z.open(f"{abbr}geo2020.pl") as f:
        for raw in f:
            p = raw.decode("latin1").rstrip("\n").split("|")
            if p[2] == "750" and p[14] in counties:
                lr[p[7].lstrip("0") or "0"] = p[9]
    pops = {}
    with z.open(f"{abbr}000012020.pl") as f:
        for raw in f:
            p = raw.decode("latin1").rstrip("\n").split("|")
            k = p[4].lstrip("0") or "0"
            if k in lr:
                pops[lr[k]] = int(p[5])
    return pd.DataFrame({"GEOID20": list(pops), "POP20": list(pops.values())})


def vintage_ranks():
    ws = openpyxl.load_workbook(CEN / "popest/SUB-IP-EST2025-ANNRNK.xlsx", data_only=True).active
    rows = []
    for row in ws.iter_rows(min_row=5, values_only=True):
        rank, name, base, *rest, p25 = row[:9]
        if isinstance(rank, int) and name:
            rows.append({"rank": int(rank), "name": str(name),
                         "pop_2020_base": int(base) if base is not None else None,
                         "pop_2025": int(p25) if p25 is not None else None})
    return pd.DataFrame(rows)


def pop_in(geom5070, blocks5070):
    g = gpd.GeoDataFrame([{"geometry": geom5070}], crs=ALBERS)
    if g.geometry.iloc[0].is_empty:
        return 0.0
    b = blocks5070.cx[tuple(g.total_bounds)[0]:tuple(g.total_bounds)[2], tuple(g.total_bounds)[1]:tuple(g.total_bounds)[3]]
    i = gpd.overlay(b[["GEOID20", "POP20", "block_area", "geometry"]], g, how="intersection")
    i["frac"] = (i.geometry.area / i.block_area).clip(0, 1)
    return float((i.POP20 * i.frac).sum())


def main(slug, city, st):
    t0 = time.time()
    missing = []
    if not GDB.exists():
        missing.append(f"HPMS GDB not found at {GDB} — see scripts/download_raw.sh and the README")
    if not GEOJSON.exists():
        missing.append(f"geofence polygons not found at {GEOJSON}")
    if not (CEN / "popest/SUB-IP-EST2025-ANNRNK.xlsx").exists():
        missing.append(f"Vintage 2025 place ranks not found under {CEN}/popest — see the README")
    if missing:
        raise SystemExit("Missing raw inputs needed to rebuild a city card:\n  - " + "\n  - ".join(missing))
    fips, sname, abbr = STATES[st]
    feats = [f for f in json.loads(GEOJSON.read_text())["features"]
             if f["properties"]["city"] == city and not f["properties"].get("valid_to")]
    assert len(feats) == 1, len(feats)
    feat = feats[0]; pr = feat["properties"]
    fence = gpd.GeoDataFrame([{**pr, "geometry": shape(feat["geometry"])}], crs=4326)
    OUT.joinpath(f"{slug}_current.geojson").write_text(json.dumps({"type": "FeatureCollection", "features": [feat]}))
    utm = fence.estimate_utm_crs()
    poly_m = fence.to_crs(utm).iloc[0].geometry
    area = float(poly_m.area / M2**2)
    print(slug, "valid_from", pr["valid_from"], "src", pr["source"], f"area {area:.2f} sq mi", flush=True)

    co = gpd.read_file(f"zip://{CEN}/cb_2020_us_county_500k.zip")
    counties = set(co[(co.STATEFP == fips) & co.intersects(fence.iloc[0].geometry)].COUNTYFP)
    blocks = read_blocks(st, tuple(fence.total_bounds))
    blocks = blocks.merge(block_pop(st, counties), on="GEOID20", how="left")
    blocks["POP20"] = blocks.POP20.fillna(0).astype(int)
    b5 = blocks.to_crs(ALBERS)
    b5["block_area"] = b5.geometry.area
    b5 = b5[b5.block_area > 0].copy()
    f5 = fence.to_crs(ALBERS).iloc[0].geometry
    population = pop_in(f5, b5)
    print(f"counties {sorted(counties)} blocks {len(b5):,} geofence pop {population:,.0f}", flush=True)

    pz = CEN / f"places/{abbr}/tl_2020_{fips}_place.zip"
    places = gpd.read_file(f"zip://{pz}" if pz.exists() else CEN / f"places/{abbr}/tl_2020_{fips}_place.shp")
    inc = places[places.CLASSFP.astype(str).str.startswith("C")].to_crs(ALBERS)
    hit = inc[inc.intersects(f5)]
    ranks = vintage_ranks()
    rows = []
    for _, pl in hit.iterrows():
        pin = pop_in(pl.geometry.intersection(f5), b5)
        r = ranks[ranks.name == f"{pl.NAMELSAD}, {sname}"]
        rank = int(r.iloc[0]["rank"]) if len(r) else None
        p25 = int(r.iloc[0]["pop_2025"]) if len(r) else None
        base = int(r.iloc[0]["pop_2020_base"]) if len(r) else None
        share = pin / base if base else 0.0
        rows.append({"name": pl.NAME, "namelsad": pl.NAMELSAD, "pop_in_geofence": pin,
                     "pop_2020_official": base, "share_of_city": share, "rank_2025": rank,
                     "pop_2025": p25,
                     "major_50k": bool(p25 and p25 >= 50_000 and share > 0.10)})
        print(f"  {pl.NAMELSAD:28} in_fence={pin:,.0f} share={share:.1%} rank={rank} 2025={p25}", flush=True)
    cov = pd.DataFrame(rows).sort_values(["major_50k", "pop_in_geofence"], ascending=False)
    cov.to_csv(OUT / f"{slug}_city_coverage.csv", index=False)
    majors = cov[cov.major_50k]
    meta = {"slug": slug, "city": city,
            "majors": [{"name": r.name, "rank": int(r.rank_2025), "share": float(r.share_of_city),
                        "pop_in_geofence": float(r.pop_in_geofence)} for r in majors.itertuples()],
            "robotaxis": COUNTS.get(city), "valid_from": pr["valid_from"], "source": pr["source"]}
    OUT.joinpath(f"{slug}_meta.json").write_text(json.dumps(meta, indent=1))

    hp = gpd.read_file(GDB, layer=f"HPMS_FULL_{st}_2024", bbox=tuple(fence.total_bounds), engine="pyogrio", columns=COLS)
    hp = hp[hp.geometry.notna()].to_crs(utm)
    g = hp[hp.intersects(poly_m)].copy()
    g["geometry"] = g.geometry.intersection(poly_m)
    g = g.explode(index_parts=False, ignore_index=True)
    g = g[g.geometry.geom_type.eq("LineString") & ~g.geometry.is_empty].copy()
    g["len_mi"] = g.length / M2
    g["aadt"] = pd.to_numeric(g.aadt, errors="coerce").fillna(0)
    g["has_aadt"] = g.aadt > 0
    g["vmt_annual"] = g.aadt * g.len_mi * 365
    road_mi = float(g.len_mi.sum()); vmt = float(g.loc[g.has_aadt, "vmt_annual"].sum())
    print(f"road {road_mi:,.1f} mi vmt {vmt/1e9:.3f}B", flush=True)
    segs = g.to_crs(4326)
    sp = OUT / f"segments_{slug}_current.gpkg"
    sp.unlink(missing_ok=True)
    segs.to_file(sp, driver="GPKG")
    col = segs[segs.has_aadt & (segs.vmt_annual > 0)]
    pct = col.vmt_annual / col.vmt_annual.sum() * 100
    pd.DataFrame([{
        "city": city, "area_sq_mi": area, "area_pct_us_land": area / US_LAND * 100,
        "road_mi_hpms": road_mi, "road_pct_us": road_mi / US_ROAD * 100,
        "vmt_annual": vmt, "vmt_pct_us": vmt / US_VMT * 100,
        "pop_2020": population, "pop_pct_us": population / US_POP * 100,
        "n_segments_colored": int(len(col)), "pct_min": float(pct.min()), "pct_p50": float(pct.median()),
        "pct_p99": float(pct.quantile(0.99)), "pct_max": float(pct.max()),
        "vmin_pct": 0.001, "vmax_pct": 0.3, "valid_from": pr["valid_from"],
        "valid_to": "", "geofence_source": pr["source"], "geofence_exact": bool(pr["exact"]),
        "robotaxis_est": COUNTS.get(city), "robotaxis_source": "Robotaxi Tracker, 28 Nov 2026"}]
    ).to_csv(OUT / f"{slug}_card.csv", index=False)
    print("done", slug, round(time.time() - t0), "s", flush=True)


if __name__ == "__main__":
    main(*sys.argv[1:4])
