#!/usr/bin/env python3
"""Densest-90% people-per-sq-mi (est.) vs City of Chicago, same method.

Census 2020 block groups (cartographic 500k) + 2020 PL P1 total population.
Clip to each live geofence (and to Chicago city), take the densest 90% of
clipped area, density = kept pop / kept area. Very rough guess (est.).
"""
from __future__ import annotations

import json
import zipfile
from pathlib import Path

import geopandas as gpd
import pandas as pd
from shapely import make_valid
from shapely.geometry import shape

ROOT = Path(__file__).resolve().parents[2]
RAW = ROOT / "raw" / "census"
SHP = RAW / "shp"
PL = RAW / "pl"
CARDS = ROOT / "geofences" / "data" / "cards.json"
EXTRAS = ROOT / "geofences" / "data" / "fence_extras.json"
M2_PER_SQ_MI = 1609.344 ** 2

# Live card fences. Austin uses the 9 Nov 2026 snapshot (card_stem).
FENCES = {
    "austin": ("data/austin-2026-11-09_current.geojson", "48"),
    "dallas": ("data/dallas_current.geojson", "48"),
    "fort-worth": ("data/fort-worth_current.geojson", "48"),
    "houston": ("data/houston_current.geojson", "48"),
    "san-antonio": ("data/san-antonio_current.geojson", "48"),
    "tampa": ("data/tampa_current.geojson", "12"),
    "orlando": ("data/orlando_current.geojson", "12"),
    "miami": ("data/miami_current.geojson", "12"),
    "bay-area": ("data/bay-area_current.geojson", "06"),
}
ST_PL = {"48": "tx", "12": "fl", "06": "ca", "17": "il"}
RATIO = 250


def load_fence(rel: str) -> object:
    data = json.loads((ROOT / rel).read_text())
    geoms = [make_valid(shape(f["geometry"])) for f in data["features"] if f.get("geometry")]
    gdf = gpd.GeoDataFrame(geometry=geoms, crs="EPSG:4326").to_crs(5070)
    gdf["geometry"] = gdf.geometry.buffer(0)
    return make_valid(gdf.union_all())


def load_bg_pops(st: str) -> dict[str, float]:
    abbr = ST_PL[st]
    zpath = PL / f"{abbr}2020.pl.zip"
    pops: dict[str, float] = {}
    logrec: dict[str, str] = {}
    with zipfile.ZipFile(zpath) as z:
        with z.open(f"{abbr}geo2020.pl") as fh:
            for raw in fh:
                p = raw.decode("latin1").rstrip("\n").split("|")
                if p[2] != "150":
                    continue
                logrec[p[7]] = p[9]
        with z.open(f"{abbr}000012020.pl") as fh:
            for raw in fh:
                p = raw.decode("latin1").rstrip("\n").split("|")
                geoid = logrec.get(p[4])
                if geoid is None:
                    continue
                pops[geoid] = float(p[5] or 0)
    return pops


def densest_90(fence, bgs: gpd.GeoDataFrame) -> dict:
    hit = bgs[bgs.intersects(fence)].copy()
    if hit.empty:
        return {"ok": False}
    inter = hit.geometry.intersection(fence)
    bg_area = hit.geometry.area.to_numpy()
    inter_area = inter.area.to_numpy()
    pop = hit["pop"].to_numpy()
    frac = []
    for a, ia in zip(bg_area, inter_area):
        frac.append(0.0 if a <= 0 else max(0.0, min(1.0, ia / a)))
    rows = []
    for ia, po, fr in zip(inter_area, pop, frac):
        area_sq = ia / M2_PER_SQ_MI
        if area_sq <= 1e-8:
            continue
        rows.append((area_sq, po * fr, (po * fr) / area_sq))
    if not rows:
        return {"ok": False}
    rows.sort(key=lambda r: r[2], reverse=True)
    total_area = sum(r[0] for r in rows)
    total_pop = sum(r[1] for r in rows)
    target = 0.90 * total_area
    acc_a = 0.0
    acc_p = 0.0
    kept = 0
    for area, po, _dens in rows:
        if acc_a + area <= target + 1e-12:
            acc_a += area
            acc_p += po
            kept += 1
            continue
        need = max(0.0, target - acc_a)
        if area > 0 and need > 0:
            acc_p += po * (need / area)
            acc_a = target
            kept += 1
        break
    dens = acc_p / acc_a if acc_a else None
    return {
        "ok": dens is not None,
        "density_per_sq_mi": dens,
        "clip_area_sq_mi": total_area,
        "clip_pop": total_pop,
        "kept_area_sq_mi": acc_a,
        "kept_pop": acc_p,
        "block_groups_intersecting": len(rows),
        "block_groups_kept": kept,
    }


def main() -> None:
    cards = json.loads(CARDS.read_text())
    extras = json.loads(EXTRAS.read_text())
    city_cards = {c["slug"]: c for c in cards["cities"]}

    needed = sorted({st for _p, st in FENCES.values()} | {"17"})
    pop_by_st = {st: load_bg_pops(st) for st in needed}
    print("loaded pops", {st: len(p) for st, p in pop_by_st.items()}, flush=True)

    bg_by_st = {}
    for st in needed:
        gdf = gpd.read_file(SHP / f"cb_2020_{st}_bg_500k.shp").to_crs(5070)
        gdf["geometry"] = gdf.geometry.buffer(0)
        gdf["pop"] = gdf["GEOID"].map(pop_by_st[st]).fillna(0)
        bg_by_st[st] = gdf
        print(f"bgs {st}: {len(gdf)}", flush=True)

    places = gpd.read_file(SHP / "cb_2020_17_place_500k.shp").to_crs(5070)
    chi = places[places["GEOID"] == "1714000"]
    if chi.empty:
        raise SystemExit("Chicago city place not found")
    chicago_geom = make_valid(chi.geometry.buffer(0).union_all())
    chi_res = densest_90(chicago_geom, bg_by_st["17"])
    if not chi_res.get("ok"):
        raise SystemExit(f"Chicago density failed: {chi_res}")
    chicago_d = chi_res["density_per_sq_mi"]
    print(
        f"Chicago densest-90% density={chicago_d:.1f}/sq mi "
        f"clip_pop={chi_res['clip_pop']:.0f} clip_area={chi_res['clip_area_sq_mi']:.1f}",
        flush=True,
    )

    table = []
    method = (
        "People per sq mi over the densest 90% of clipped area, vs City of Chicago "
        "computed the same way (est.). 2020 Census block groups (cartographic) and "
        "2020 PL P1_001N, area-weighted on intersection in EPSG:5070."
    )
    for slug, (rel, st) in FENCES.items():
        fence = load_fence(rel)
        res = densest_90(fence, bg_by_st[st])
        card = city_cards[slug]
        pop = card.get("residents")
        k_std = card.get("douma_goal")
        row = {"slug": slug, "ok": res.get("ok", False)}
        extra = extras["cities"].setdefault(slug, {})
        if not res.get("ok"):
            for k in (
                "density_per_sq_mi",
                "density_ratio",
                "adjusted_goal",
                "adjusted_per_100k",
                "chicago_density_per_sq_mi",
            ):
                extra.pop(k, None)
            print(f"{slug}: n/a", flush=True)
            table.append(row)
            continue
        dens = res["density_per_sq_mi"]
        ratio = dens / chicago_d
        k_adj = (pop / RATIO) * ratio if pop else (k_std * ratio if k_std else None)
        k_adj_r = round(k_adj) if k_adj is not None else None
        per100k = (k_adj / pop * 100000) if (k_adj is not None and pop) else None
        extra["density_per_sq_mi"] = round(dens, 1)
        extra["chicago_density_per_sq_mi"] = round(chicago_d, 1)
        extra["density_ratio"] = round(ratio, 4)
        extra["adjusted_goal"] = k_adj_r
        extra["adjusted_per_100k"] = round(per100k, 1) if per100k is not None else None
        extra["density_method"] = method
        extra["density_source"] = (
            "U.S. Census Bureau, 2020 Census Redistricting Data (PL 94-171) "
            "block-group population (P1_001N) and 2020 cartographic block-group "
            "boundaries; City of Chicago Census place (GEOID 1714000)."
        )
        row.update(
            {
                "residents": pop,
                "k_std": k_std,
                "density_per_sq_mi": round(dens, 1),
                "chicago_density_per_sq_mi": round(chicago_d, 1),
                "density_ratio": round(ratio, 4),
                "adjusted_goal": k_adj_r,
                "adjusted_per_100k": round(per100k, 1) if per100k is not None else None,
                "clip_pop": round(res["clip_pop"]),
                "clip_area_sq_mi": round(res["clip_area_sq_mi"], 2),
            }
        )
        table.append(row)
        print(
            f"{slug}: dens={dens:.1f} ratio={ratio:.3f} K_adj={k_adj_r} "
            f"per100k={per100k:.1f} clip_pop={res['clip_pop']:.0f}",
            flush=True,
        )

    extras["chicago"] = {
        "density_per_sq_mi": round(chicago_d, 1),
        "clip_pop": round(chi_res["clip_pop"]),
        "clip_area_sq_mi": round(chi_res["clip_area_sq_mi"], 2),
        "kept_area_sq_mi": round(chi_res["kept_area_sq_mi"], 2),
        "density_method": method,
    }
    extras["density_as_of"] = "2020-04-01"
    EXTRAS.write_text(json.dumps(extras, indent=2) + "\n")
    out = ROOT / "geofences" / "data" / "density_cap_table.json"
    out.write_text(json.dumps({"chicago": extras["chicago"], "cities": table}, indent=2) + "\n")
    print("wrote", EXTRAS, "and", out)


if __name__ == "__main__":
    main()
