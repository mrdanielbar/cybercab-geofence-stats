#!/usr/bin/env python3
"""Build a cached 4-hour driving-range dataset from the public OSRM router."""
from __future__ import annotations

import json
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CARDS = ROOT / "data" / "cards.json"
POINTS = ROOT / "data" / "us_census_points.json"
OUT = ROOT / "data" / "drive_range_4hr.json"
PARTIAL = Path("/tmp/drive_range_4hr_partial.json")

ROUTER = "https://router.project-osrm.org"
MAX_SEC = 4 * 3600
UA = "CybercabGeofenceStats/1.021 (one-time cache of 4-hour drive routes; not a live client)"
CONUS = {"Alaska", "Hawaii", "Puerto Rico"}


def get(url, timeout=60, tries=5):
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return json.load(r)
        except (urllib.error.HTTPError, urllib.error.URLError, TimeoutError, json.JSONDecodeError) as e:
            last = e
            time.sleep(1.2 * (i + 1))
    raise RuntimeError(f"GET failed {url}: {last}")


def load_places():
    cards = json.load(CARDS.open())["cities"]
    origins = []
    for c in cards:
        origins.append({
            "slug": c["slug"],
            "name": c.get("short_name") or c.get("name"),
            "lon": float(c["lon"]),
            "lat": float(c["lat"]),
            "kind": "service",
        })
    pts = json.load(POINTS.open())["points"]
    dests = []
    seen = set()
    # Service cities first so they keep card coordinates.
    for o in origins:
        dests.append({
            "id": o["slug"],
            "name": o["name"],
            "lon": o["lon"],
            "lat": o["lat"],
            "kind": "service",
            "slug": o["slug"],
        })
        seen.add(o["name"].lower())
    for p in pts:
        if p.get("state") in CONUS:
            continue
        if p.get("merged_into"):
            continue
        key = (p.get("name") or "").lower()
        if key in seen:
            continue
        if p.get("lon") is None or p.get("lat") is None:
            continue
        dests.append({
            "id": str(p["id"]),
            "name": p["name"],
            "lon": float(p["lon"]),
            "lat": float(p["lat"]),
            "kind": "census",
            "city_rank": p.get("city_rank"),
            "metro_rank": p.get("metro_rank"),
            "metro_name": p.get("metro_name"),
            "band": p.get("band"),
        })
        seen.add(key)
    return origins, dests


def table_durations(origin, dests):
    coords = [f"{origin['lon']:.6f},{origin['lat']:.6f}"]
    idxs = []
    for i, d in enumerate(dests):
        if d["id"] == origin["slug"] or (abs(d["lon"] - origin["lon"]) < 1e-4 and abs(d["lat"] - origin["lat"]) < 1e-4):
            continue
        coords.append(f"{d['lon']:.6f},{d['lat']:.6f}")
        idxs.append(i)
    # batch if needed
    out = {}
    batch = 80
    for start in range(0, len(idxs), batch):
        chunk_i = idxs[start:start + batch]
        chunk_c = [coords[0]] + [f"{dests[i]['lon']:.6f},{dests[i]['lat']:.6f}" for i in chunk_i]
        url = (
            f"{ROUTER}/table/v1/driving/{';'.join(chunk_c)}"
            f"?sources=0&annotations=duration"
        )
        data = get(url, timeout=90)
        if data.get("code") != "Ok":
            raise RuntimeError(f"table {origin['slug']} {data}")
        row = data["durations"][0]
        for dest_i, sec in zip(chunk_i, row[1:] if len(row) == len(chunk_c) else row):
            # API returns durations[source][dest] aligned with the coordinate list.
            pass
        # durations[0] is aligned with all coordinates in the request, index 0 is self.
        durs = data["durations"][0]
        if len(durs) != len(chunk_c):
            raise RuntimeError(f"duration length mismatch {len(durs)} vs {len(chunk_c)}")
        for j, dest_i in enumerate(chunk_i):
            sec = durs[j + 1]
            if sec is None:
                continue
            out[dests[dest_i]["id"]] = float(sec)
        time.sleep(0.25)
    return out


def fetch_route(a, b):
    url = (
        f"{ROUTER}/route/v1/driving/{a['lon']:.6f},{a['lat']:.6f};{b['lon']:.6f},{b['lat']:.6f}"
        f"?overview=simplified&geometries=polyline&overview=simplified"
    )
    # one overview param is enough
    url = (
        f"{ROUTER}/route/v1/driving/{a['lon']:.6f},{a['lat']:.6f};{b['lon']:.6f},{b['lat']:.6f}"
        f"?overview=simplified&geometries=polyline"
    )
    data = get(url, timeout=60)
    if data.get("code") != "Ok" or not data.get("routes"):
        return None
    r = data["routes"][0]
    return {"sec": float(r["duration"]), "m": float(r.get("distance") or 0), "geometry": r["geometry"]}


def hours(sec):
    return round(sec / 3600, 1)


def main():
    origins, dests = load_places()
    print(f"origins {len(origins)} dests {len(dests)}", flush=True)
    dest_by_id = {d["id"]: d for d in dests}
    by_origin = {}
    if PARTIAL.exists():
        prev = json.loads(PARTIAL.read_text())
        by_origin = prev.get("origins") or {}
        print("resuming from partial", list(by_origin), flush=True)

    for o in origins:
        if o["slug"] in by_origin and by_origin[o["slug"]].get("routes"):
            print("skip cached", o["slug"], "n=", len(by_origin[o["slug"]]["routes"]), flush=True)
            continue
        print("table", o["slug"], flush=True)
        durs = table_durations(o, dests)
        in_range = [(did, sec) for did, sec in durs.items() if sec <= MAX_SEC and sec > 60]
        in_range.sort(key=lambda x: x[1])
        print(f"  in range {len(in_range)} / {len(durs)}", flush=True)
        routes = []
        for k, (did, table_sec) in enumerate(in_range):
            d = dest_by_id[did]
            rec = fetch_route(o, d)
            time.sleep(0.12)
            if not rec:
                print("  no route", o["slug"], "->", d["name"], flush=True)
                continue
            if rec["sec"] > MAX_SEC:
                print("  over 4hr on geometry", o["slug"], "->", d["name"], hours(rec["sec"]), flush=True)
                continue
            routes.append({
                "id": did,
                "name": d["name"],
                "kind": d["kind"],
                "slug": d.get("slug"),
                "sec": round(rec["sec"]),
                "hr": hours(rec["sec"]),
                "km": round(rec["m"] / 1000, 1),
                "geometry": rec["geometry"],
            })
            if (k + 1) % 10 == 0:
                print(f"  fetched {k+1}/{len(in_range)}", flush=True)
        by_origin[o["slug"]] = {
            "name": o["name"],
            "lon": o["lon"],
            "lat": o["lat"],
            "routes": routes,
        }
        PARTIAL.write_text(json.dumps({"origins": by_origin}))
        print(f"  saved {o['slug']} {len(routes)} routes", flush=True)

    out = {
        "source": "Open Source Routing Machine (OSRM) driving profile via the public demo server router.project-osrm.org, using OpenStreetMap road data.",
        "source_url": "https://router.project-osrm.org",
        "project_url": "https://project-osrm.org/",
        "as_of": "2026-11-30",
        "max_hours": 4,
        "scope": "Mainland United States only (Alaska and Hawaii excluded).",
        "origins": by_origin,
    }
    OUT.write_text(json.dumps(out, separators=(",", ":")))
    size = OUT.stat().st_size
    n = sum(len(v["routes"]) for v in by_origin.values())
    print(f"wrote {OUT} {size} bytes, {n} routes", flush=True)
    for slug, rec in by_origin.items():
        names = ", ".join(f"{r['name']} {r['hr']}h" for r in rec["routes"][:8])
        more = "" if len(rec["routes"]) <= 8 else f" … +{len(rec['routes'])-8}"
        print(f"  {slug}: {len(rec['routes'])}  {names}{more}", flush=True)


if __name__ == "__main__":
    main()
