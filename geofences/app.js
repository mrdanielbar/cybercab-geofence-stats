/* Cybercab Geofence Stats — static explorer.
 *
 * Card PNG version: cards.json `card_image_suffix` (and CARD_VERSION_OVERRIDE below).
 * Card suffix lives in cards.json (`card_image_suffix`).
 *
 * APP_VERSION is the public footer label (vX.XXX). Bump it on every push.
 * 75695cc / live was v1.003; this release is v1.004.
 */
"use strict";

if (history.scrollRestoration) history.scrollRestoration = "manual";

/* Snapshot inbound share before any later replaceState. ?city= is an
   inbound deep link only; after boot it is normalized to #slug. */
window.INBOUND_SHARE = {
  city: new URLSearchParams(location.search).get("city") || "",
  hash: decodeURIComponent((location.hash || "").replace(/^#/, "")),
};

const APP_VERSION = "v1.023.4d";
const SHOW_DENSITY_MODE = true; /* v1.023.3: Density stays in the Map dropdown (16:07). */
const SHOW_REGULATION_STATE_VIEW = false; /* hide Regulation "State" grain; default is city/metro. */
window.APP_VERSION = APP_VERSION;

function withAssetVersion(path) {
  if (!path) return path;
  const v = APP_VERSION.replace(/^v/, "");
  return path + (path.indexOf("?") >= 0 ? "&" : "?") + "v=" + encodeURIComponent(v);
}
window.withAssetVersion = withAssetVersion;

const CARD_VERSION_OVERRIDE = null; // e.g. "-geofence-v4.14.png"

const state = {
  data: null,
  cities: [],
  fences: new Map(), // slug -> GeoJSON Feature
  usOutline: null,
  selected: "austin",
  lookup: null, // {lon, lat, label, matchSlug, nearest}
  inflight: false,
  lastSubmit: 0,
};
window.state = state;

const $ = (sel) => document.querySelector(sel);

function themeColor(name, fallback) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

function resolvedTheme() {
  return document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
}

function applyTheme(pref, persist) {
  const allowed = pref === "light" || pref === "system" || pref === "dark" ? pref : "dark";
  const resolved = allowed === "system"
    ? (window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark")
    : allowed;
  document.documentElement.setAttribute("data-theme", resolved);
  document.documentElement.setAttribute("data-theme-pref", allowed);
  document.documentElement.style.colorScheme = resolved;
  if (persist !== false) {
    try { localStorage.setItem("geofence-theme", allowed); } catch (e) {}
  }
  const sel = document.getElementById("theme-select");
  if (sel && sel.value !== allowed) sel.value = allowed;
  window.dispatchEvent(new CustomEvent("themechange", { detail: { pref: allowed, theme: resolved } }));
}

function setupTheme() {
  if (setupTheme.bound) return;
  setupTheme.bound = true;
  const sel = document.getElementById("theme-select");
  let pref = document.documentElement.getAttribute("data-theme-pref") || "dark";
  try {
    const stored = localStorage.getItem("geofence-theme");
    if (stored === "light" || stored === "system" || stored === "dark") pref = stored;
  } catch (e) {}
  if (sel) sel.value = pref;
  applyTheme(pref, false);
  if (sel) {
    sel.addEventListener("change", () => applyTheme(sel.value, true));
  }
  const mq = window.matchMedia("(prefers-color-scheme: light)");
  const onSys = () => {
    const now = document.documentElement.getAttribute("data-theme-pref");
    if (now === "system") applyTheme("system", false);
  };
  if (mq.addEventListener) mq.addEventListener("change", onSys);
  else if (mq.addListener) mq.addListener(onSys);
  window.addEventListener("themechange", () => {
    const city = state.cities && state.cities.find((c) => c.slug === state.selected);
    if (city) renderSatSpark(city);
    if (city) renderFullCard();
    if (typeof buildAllUsMaps === "function") buildAllUsMaps();
  });
}


function cardSrc(city) {
  const suffix =
    CARD_VERSION_OVERRIDE ||
    (city && city.card_image_suffix) ||
    (state.data && state.data.card_image_suffix) ||
    "-geofence-v4.18.png";
  return `${city.card_stem}${suffix}`;
}

function mapViewFor(cityOrSlug) {
  /* Prefer the card image stem. Austin's file is austin-2026-11-09
     (1422×1058) while mapView.austin is the older 1272×1058 crop. */
  const views = state.mapView || {};
  const city = typeof cityOrSlug === "object" && cityOrSlug
    ? cityOrSlug
    : ((state.cities || []).find((c) => c.slug === cityOrSlug) || null);
  const stem = city && city.card_stem;
  if (stem && views[stem]) return views[stem];
  const slug = (city && city.slug) || (typeof cityOrSlug === "string" ? cityOrSlug : "");
  return views[slug] || {};
}

function fmtInt(n) {
  return Number(n).toLocaleString("en-US");
}


function niceCountEnding(n) {
  if (n == null || Number.isNaN(Number(n))) return null;
  const x = Math.max(0, Number(n));
  const base = Math.floor(x / 100) * 100;
  const cands = [];
  for (const b of [base - 100, base, base + 100, base + 200]) {
    for (const off of [0, 20, 50, 80]) {
      const c = b + off;
      if (c >= 0) cands.push(c);
    }
  }
  let best = cands[0], bestD = Math.abs(best - x);
  for (const c of cands) {
    const d = Math.abs(c - x);
    if (d < bestD || (d === bestD && c > best)) { best = c; bestD = d; }
  }
  return best;
}

function fmtNiceCount(n) {
  const r = niceCountEnding(n);
  if (r == null) return "n/a";
  return `~${fmtInt(r)} robotaxis`;
}

function fmtNicePct(n) {
  const s = fmtPctWhole(n);
  if (!s) return null;
  return s === "0%" ? "~0%" : (s.startsWith("<") ? s : `~${s}`);
}


function fmtPct(n, digits = 1) {
  if (n == null || Number.isNaN(n)) return null;
  return `${n.toFixed(digits)}%`;
}

/* Whole-number percentages, standard half-up. Values in (0, 1) show "<1%". */

function fmtVmtShare(frac) {
  if (frac == null || Number.isNaN(Number(frac))) return "n/a";
  return fmtPctWhole(Number(frac) * 100) || "n/a";
}

function metroVmtAnnual(city) {
  if (!city) return null;
  if (city.metro_vmt_annual != null && Number.isFinite(Number(city.metro_vmt_annual))) {
    return Number(city.metro_vmt_annual);
  }
  return null;
}

function robotaxiMilesAnnual(city) {
  if (!city) return null;
  const frac = city.robotaxi_share_of_local_vmt;
  const local = city.local_vmt_annual;
  if (frac != null && local != null && Number.isFinite(Number(frac)) && Number.isFinite(Number(local))) {
    return Number(frac) * Number(local);
  }
  const n = city.robotaxis;
  const mi = (state.data && state.data.avg_annual_mi_per_robotaxi) || null;
  if (n != null && mi != null && Number.isFinite(Number(n)) && Number.isFinite(Number(mi))) {
    return Number(n) * Number(mi);
  }
  return null;
}

/* Exact compact wording: "VMT - <1% of geofence , XX% of metro". (est.) when the share is derived; n/a when a published figure is missing. */
function fmtVmtLine(city) {
  const gf = fmtVmtShare(city && city.robotaxi_share_of_local_vmt);
  const rmi = robotaxiMilesAnnual(city);
  const metroAnnual = metroVmtAnnual(city);
  let metro = "n/a";
  if (rmi != null && metroAnnual) metro = fmtVmtShare(rmi / metroAnnual);
  const est = (gf !== "n/a" || metro !== "n/a") ? " (est.)" : "";
  return `VMT - ${gf} of geofence , ${metro} of metro${est}`;
}

function fillVmtInfo(city) {
  const uza = city && city.metro_vmt_uza_name;
  const body = "VMT = vehicle miles traveled: all miles driven by all vehicles in the area. "
    + "The geofence share is estimated robotaxi miles in the geofence divided by geofence VMT from FHWA HPMS 2024 / BTS NTAD (data as of 31 Dec 2024). "
    + "The metro share is the same estimated robotaxi miles divided by the matching urbanized-area annual VMT from FHWA Highway Statistics 2024 Table HM-71"
    + (uza ? ` (${uza}` + ", daily VMT × 365)" : " (daily VMT × 365)")
    + ". n/a where a published figure is missing.";
  for (const id of ["vmt-info-body", "full-vmt-info-body"]) {
    const el = document.getElementById(id);
    if (el) el.textContent = body;
  }
}

function fmtPctWhole(n) {
  if (n == null || Number.isNaN(Number(n))) return null;
  const v = Number(n);
  if (v === 0) return "0%";
  if (v > 0 && v < 1) return "<1%";
  return `${Math.round(v)}%`;
}

function barPosition(pct) {
  if (pct == null || Number.isNaN(Number(pct)) || Number(pct) <= 0) return 0;
  const v = Number(pct);
  if (v < 1) return Math.max(0, Math.min(100, v));
  return Math.max(0, Math.min(100, Math.round(v)));
}

function fmtSharePct(frac) {
  if (frac == null || Number.isNaN(frac)) return null;
  const pct = frac * 100;
  if (pct === 0) return "0%";
  const exp = Math.floor(Math.log10(Math.abs(pct)));
  const digits = Math.max(0, 1 - exp); // 2 significant digits
  return `${pct.toFixed(digits)}%`;
}

function fmtMiles(mi) {
  if (mi < 10) return `${mi.toFixed(1)} miles`;
  if (mi < 100) return `${mi.toFixed(0)} miles`;
  return `${Math.round(mi).toLocaleString("en-US")} miles`;
}

/* ---- point in polygon (ray casting, holes supported) ---- */
function pointInRing(lon, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1];
    const xj = ring[j][0], yj = ring[j][1];
    const denom = yj - yi || 1e-18;
    const intersect =
      yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / denom + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointInPolygonCoords(lon, lat, rings) {
  if (!pointInRing(lon, lat, rings[0])) return false;
  for (let i = 1; i < rings.length; i++) {
    if (pointInRing(lon, lat, rings[i])) return false;
  }
  return true;
}

function pointInGeom(lon, lat, geom) {
  if (!geom) return false;
  if (geom.type === "Polygon") return pointInPolygonCoords(lon, lat, geom.coordinates);
  if (geom.type === "MultiPolygon") {
    return geom.coordinates.some((poly) => pointInPolygonCoords(lon, lat, poly));
  }
  return false;
}

/* ---- distance to polygon, miles (local equirectangular on edges) ---- */
const MI_PER_DEG = 69.172;

function distPointToSegMiles(lon, lat, lon1, lat1, lon2, lat2) {
  const mid = ((lat1 + lat2 + lat) / 3) * Math.PI / 180;
  const kx = Math.cos(mid) * MI_PER_DEG;
  const ky = MI_PER_DEG;
  const ax = lon1 * kx, ay = lat1 * ky;
  const bx = lon2 * kx, by = lat2 * ky;
  const px = lon * kx, py = lat * ky;
  const abx = bx - ax, aby = by - ay;
  const len2 = abx * abx + aby * aby;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / len2));
  return Math.hypot(px - (ax + t * abx), py - (ay + t * aby));
}

function forEachEdge(geom, fn) {
  const polys = geom.type === "Polygon" ? [geom.coordinates] : geom.coordinates;
  for (const rings of polys) {
    for (const ring of rings) {
      for (let i = 1; i < ring.length; i++) {
        fn(ring[i - 1], ring[i]);
      }
    }
  }
}

function distanceToFenceMiles(lon, lat, geom) {
  if (pointInGeom(lon, lat, geom)) return 0;
  let best = Infinity;
  forEachEdge(geom, (a, b) => {
    const d = distPointToSegMiles(lon, lat, a[0], a[1], b[0], b[1]);
    if (d < best) best = d;
  });
  return best;
}

function locate(lon, lat) {
  let match = null;
  let nearest = null;
  for (const city of state.cities) {
    const feat = state.fences.get(city.slug);
    if (!feat) continue;
    const geom = feat.geometry;
    if (pointInGeom(lon, lat, geom)) {
      match = city;
      break;
    }
    const miles = distanceToFenceMiles(lon, lat, geom);
    if (!nearest || miles < nearest.miles) {
      nearest = { city, miles };
    }
  }
  return { match, nearest };
}

/* ---- Albers CONUS projection ---- */
function albers(lon, lat) {
  const rad = Math.PI / 180;
  const phi1 = 29.5 * rad, phi2 = 45.5 * rad;
  const phi0 = 37.5 * rad, lam0 = -96 * rad;
  const n = (Math.sin(phi1) + Math.sin(phi2)) / 2;
  const C = Math.cos(phi1) ** 2 + 2 * n * Math.sin(phi1);
  const rho0 = Math.sqrt(C - 2 * n * Math.sin(phi0)) / n;
  const lam = lon * rad, phi = lat * rad;
  const rho = Math.sqrt(Math.max(0, C - 2 * n * Math.sin(phi))) / n;
  const theta = n * (lam - lam0);
  return [rho * Math.sin(theta), rho0 - rho * Math.cos(theta)];
}

function pathFromGeom(geom, project) {
  const polys = geom.type === "Polygon" ? [geom.coordinates] : geom.coordinates;
  let d = "";
  for (const rings of polys) {
    for (const ring of rings) {
      ring.forEach((c, i) => {
        const [x, y] = project(c[0], c[1]);
        d += `${i ? "L" : "M"}${x.toFixed(2)},${y.toFixed(2)}`;
      });
      d += "Z";
    }
  }
  return d;
}


function pinRankText(city) {
  if (!city) return "";
  if (city.rankLine) return city.rankLine;
  if (typeof cityMetroParts === "function" && city.rank_label) {
    return cityMetroParts(city).visible;
  }
  if (city.city_rank != null || city.metro_rank != null) {
    const c = city.city_rank != null ? `City #${city.city_rank}` : "City n/a";
    const m = city.metro_rank != null ? `Metro #${city.metro_rank}` : "Metro n/a";
    return `${c} · ${m}`;
  }
  return "";
}

function pinPopulationText(city) {
  if (!city) return "";
  const fmt = (n) => `${Number(n).toLocaleString("en-US")} people`;
  if (city.city_pop != null && !Number.isNaN(Number(city.city_pop))) return fmt(city.city_pop);
  if (city.metro_pop != null && !Number.isNaN(Number(city.metro_pop))) return fmt(city.metro_pop);
  return "";
}

function pinHasMetro(pinOrCity) {
  const c = pinOrCity && pinOrCity.city ? pinOrCity.city : pinOrCity;
  if (!c) return false;
  if (c.metro_rank != null && c.metro_rank !== "") return true;
  return !!(c.metro_name && String(c.metro_name).trim());
}

function pinDisplayTitle(pinOrCity) {
  const c = pinOrCity && pinOrCity.city ? pinOrCity.city : pinOrCity;
  const base = (c && (c.short_name || c.name)) || "";
  return pinHasMetro(pinOrCity) ? (base + " metro") : base;
}

function hoverLabelSize(city) {
  const name = pinDisplayTitle(city);
  const nameW = name.length * 7.4;
  return { w: nameW + 8, h: 16, sat: "", rank: "", pop: "", third: "" };
}

function decodePolyline(str, precision) {
  const factor = Math.pow(10, precision == null ? 5 : precision);
  const coords = [];
  let index = 0, lat = 0, lng = 0;
  while (index < str.length) {
    let b, shift = 0, result = 0;
    do {
      b = str.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    const dlat = (result & 1) ? ~(result >> 1) : (result >> 1);
    lat += dlat;
    shift = 0;
    result = 0;
    do {
      b = str.charCodeAt(index++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    const dlng = (result & 1) ? ~(result >> 1) : (result >> 1);
    lng += dlng;
    coords.push([lng / factor, lat / factor]);
  }
  return coords;
}

function driveFocusSlugs() {
  const pack = state.driveRange;
  if (!pack || !pack.origins) return [];
  const hover = state.usMapHoverSlugs;
  if (Array.isArray(hover) && hover.length) {
    return hover.filter((s) => pack.origins[s]);
  }
  const one = state.usMapHoverSlug;
  if (one && pack.origins[one]) return [one];
  return [];
}

function driveFocusSlug() {
  const slugs = driveFocusSlugs();
  return slugs.length ? slugs[0] : null;
}

function circleHitsRect(cx, cy, r, x0, y0, x1, y1) {
  const qx = Math.max(x0, Math.min(cx, x1));
  const qy = Math.max(y0, Math.min(cy, y1));
  const dx = cx - qx, dy = cy - qy;
  return dx * dx + dy * dy < r * r;
}

function pickHoverPlacement(pin, pins, W, H) {
  const { w, h } = hoverLabelSize(pin.city);
  const gap = 4;
  const r = pin.r * 1.25; // hovered pin is slightly enlarged
  const candidates = [
    { side: "right",  cx: pin.x + r + gap + w / 2, cy: pin.y },
    { side: "left",   cx: pin.x - r - gap - w / 2, cy: pin.y },
    { side: "above",  cx: pin.x, cy: pin.y - r - gap - h / 2 },
    { side: "below",  cx: pin.x, cy: pin.y + r + gap + h / 2 },
  ];
  const margin = 6;
  const scored = candidates.map((c) => {
    const x0 = c.cx - w / 2, y0 = c.cy - h / 2, x1 = c.cx + w / 2, y1 = c.cy + h / 2;
    const inside = x0 >= margin && y0 >= margin && x1 <= W - margin && y1 <= H - margin;
    let overlap = 0;
    if (!inside) {
      overlap += Math.max(0, margin - x0) + Math.max(0, margin - y0)
        + Math.max(0, x1 - (W - margin)) + Math.max(0, y1 - (H - margin));
      overlap += 80; // prefer staying inside the viewport
    }
    for (const other of pins) {
      if (other.slug === pin.slug) continue;
      const hitR = other.r + 2;
      if (circleHitsRect(other.x, other.y, hitR, x0, y0, x1, y1)) {
        // Approximate overlap as the circle area that sits inside the box.
        overlap += Math.PI * hitR * hitR;
      }
    }
    return { ...c, w, h, x0, y0, x1, y1, inside, overlap };
  });
  const fit = scored.find((s) => s.inside && s.overlap === 0);
  if (fit) return fit;
  scored.sort((a, b) => a.overlap - b.overlap || (b.inside - a.inside));
  return scored[0];
}

/* Secondary overview dots: smaller, bluish. Bay Area keeps its city card
   and only the US-map pin uses this style. LA and Phoenix are map-only. */
const SECONDARY_DOTS = [
  { slug: "bay-area" },
  { slug: "los-angeles", short_name: "Los Angeles", name: "Los Angeles", lon: -118.2437, lat: 34.0522 },
  { slug: "phoenix", short_name: "Phoenix", name: "Phoenix", lon: -112.0740, lat: 33.4484 },
];
const SECONDARY_SLUGS = new Set(SECONDARY_DOTS.map((d) => d.slug));
/* Bay Area and San Francisco are one entry (Tracker Bay Area series).
   Do not add a second SF pin or a second data series. */
const ALIAS_DOTS = [];
const MERGED_MAP_NAMES = new Set(["san francisco"]);

function isMapOnlySlug(s) {
  /* LA and Phoenix are secondary dots with no geofence card. */
  return !!(s && SECONDARY_DOTS.some((d) => d.slug === s && d.lon != null));
}

function isViewSlug(s) {
  return isCitySlug(s) || isMapOnlySlug(s);
}

function canonicalSlug(s) {
  if (s === "san-francisco" || s === "sf") return "bay-area";
  return s;
}

const GEOFENCE_STATE_USPS = {
  austin: "TX", dallas: "TX", "fort-worth": "TX", houston: "TX", "san-antonio": "TX",
  miami: "FL", tampa: "FL", orlando: "FL", "bay-area": "CA",
};

function usStateUsps(city) {
  if (!city) return null;
  if (city.usps) return city.usps;
  if (city.slug && GEOFENCE_STATE_USPS[city.slug]) return GEOFENCE_STATE_USPS[city.slug];
  const pack = state.countyDensity;
  const name = city.state || city.stname || "";
  if (pack && pack.states) {
    const hit = pack.states.find((st) => st.name === name || st.usps === name);
    if (hit) return hit.usps;
  }
  return null;
}

function usRegAllowed(city) {
  return usRegClass(city) === "allow";
}

function usRegClass(cityOrUsps) {
  const usps = typeof cityOrUsps === "string" ? cityOrUsps : usStateUsps(cityOrUsps);
  if (!usps || !state.avLaws) return "na";
  if ((state.avLaws.allows || []).indexOf(usps) >= 0) return "allow";
  if ((state.avLaws.restrict || []).indexOf(usps) >= 0) return "restrict";
  return "na";
}

const POP_BUCKETS = [
  { key: "lt500k", label: "under 500,000 people", min: 0, max: 500000, r: 2.5 },
  { key: "500k-1m", label: "500,000–1 million people", min: 500000, max: 1000000, r: 4.5 },
  { key: "1-3m", label: "1–3 million people", min: 1000000, max: 3000000, r: 7 },
  { key: "gt3m", label: "over 3 million people", min: 3000000, max: Infinity, r: 10 },
];

function pinPopForSize(city) {
  if (city && city.metro_pop != null && !Number.isNaN(Number(city.metro_pop))) return Number(city.metro_pop);
  if (city && city.city_pop != null && !Number.isNaN(Number(city.city_pop))) return Number(city.city_pop);
  return null;
}

function popBucket(pop) {
  if (pop == null || Number.isNaN(Number(pop))) return POP_BUCKETS[0];
  const n = Number(pop);
  for (const b of POP_BUCKETS) {
    if (n < b.max) return b;
  }
  return POP_BUCKETS[POP_BUCKETS.length - 1];
}

function pinRadiusFor(city, sel) {
  return popBucket(pinPopForSize(city)).r;
}

function lookupStage(pinOrCity) {
  const pack = state.robotaxiStage;
  const city = pinOrCity && pinOrCity.city ? pinOrCity.city : pinOrCity;
  const slug = (pinOrCity && pinOrCity.slug) || (city && city.slug) || "";
  const opens = pinOrCity && pinOrCity.opens;
  const name = ((city && (city.short_name || city.name)) || "").toLowerCase();
  const list = (pack && pack.cities) || [];
  const hit = list.find((row) => {
    if (row.slug && (row.slug === slug || (opens && row.slug === opens))) return true;
    const names = [row.name].concat(row.names || []).map((n) => String(n).toLowerCase());
    return !!(name && names.indexOf(name) >= 0);
  });
  if (hit) return hit;
  return { stage: "nothing_yet", name: (city && (city.short_name || city.name)) || slug };
}

function stageClass(stage) {
  if (stage === "tesla_live") return "stage-tesla";
  if (stage === "other_companies") return "stage-other";
  if (stage === "prep") return "stage-prep";
  return "stage-none";
}

function stageTitle(stage) {
  if (stage === "tesla_live") return "Tesla Robotaxi live";
  if (stage === "other_companies") return "Other companies operating";
  if (stage === "prep") return "Rumors or prep";
  return "Nothing yet";
}

const STAGE_RANK = { tesla_live: 3, other_companies: 2, prep: 1, nothing_yet: 0 };

function shortMetroName(metroName) {
  if (!metroName) return "Metro";
  const s = String(metroName).replace(/,\s*[A-Z]{2}(-[A-Z]{2})?$/, "").trim();
  const parts = s.split("-").map((p) => p.trim()).filter(Boolean);
  if (parts.length >= 2) return parts[0] + "–" + parts[1];
  return s;
}

function operatorNamesFromRow(row) {
  if (!row || row.stage === "nothing_yet" || row.stage === "prep") return [];
  const names = [];
  if (row.stage === "tesla_live") names.push("Tesla Robotaxi");
  const blob = ((row.source || "") + " " + (row.source_url || "")).toLowerCase();
  if (blob.indexOf("waymo") >= 0 && names.indexOf("Waymo") < 0) names.push("Waymo");
  if (blob.indexOf("zoox") >= 0 && names.indexOf("Zoox") < 0) names.push("Zoox");
  for (const a of row.also || []) {
    const op = a && a.operator ? String(a.operator).trim() : "";
    if (op && names.indexOf(op) < 0) names.push(op);
  }
  return names;
}

function fleetNamesForPin(pin) {
  const rows = [];
  if (pin && pin.members && pin.members.length) {
    for (const m of pin.members) if (m.stageRow) rows.push(m.stageRow);
  } else if (pin && pin.stageRow) {
    rows.push(pin.stageRow);
  }
  const names = [];
  for (const row of rows) {
    for (const n of operatorNamesFromRow(row)) {
      if (names.indexOf(n) < 0) names.push(n);
    }
  }
  return names;
}

function driveOriginSlugsForPin(pin) {
  const pack = state.driveRange;
  if (!pin || !pack || !pack.origins) return [];
  const out = [];
  const cands = (pin.members && pin.members.length) ? pin.members : [pin];
  for (const p of cands) {
    const s = p.opens || p.slug;
    if (s && pack.origins[s] && out.indexOf(s) < 0) out.push(s);
  }
  return out;
}

function metroKeyOf(pin) {
  const n = pin && pin.city && pin.city.metro_name;
  return n ? String(n).trim().toLowerCase() : "";
}

function makeMetroPin(members) {
  const metroName = (members[0].city && members[0].city.metro_name) || "";
  const short = shortMetroName(metroName);
  let sx = 0, sy = 0, wsum = 0;
  for (const m of members) {
    const w = Math.max(1, Number(m.city && m.city.city_pop) || 1);
    sx += m.x * w; sy += m.y * w; wsum += w;
  }
  const x = sx / wsum, y = sy / wsum;
  let best = members[0];
  for (const m of members) {
    const rb = STAGE_RANK[best.stage] || 0, rm = STAGE_RANK[m.stage] || 0;
    if (rm > rb || (rm === rb && (Number(m.city && m.city.city_pop) || 0) > (Number(best.city && best.city.city_pop) || 0))) best = m;
  }
  const carded = members.filter((m) => m.hasCard).sort((a, b) => {
    return (STAGE_RANK[b.stage] || 0) - (STAGE_RANK[a.stage] || 0)
      || (Number(b.city && b.city.city_pop) || 0) - (Number(a.city && a.city.city_pop) || 0);
  });
  const primary = carded[0] || best;
  const sel = members.some((m) => m.sel);
  const city = {
    slug: "metro:" + short.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
    short_name: short,
    name: short,
    metro_name: metroName,
    metro_pop: members[0].city && members[0].city.metro_pop,
    metro_rank: members[0].city && members[0].city.metro_rank,
    city_rank: null,
    state: members[0].city && members[0].city.state,
    censusOnly: members.every((m) => m.city && m.city.censusOnly),
    secondaryOnly: members.every((m) => m.city && m.city.secondaryOnly),
    pct_of_goal: null,
  };
  const band = members.some((m) => m.hasCard || m.band === "service") ? "service"
    : (members.some((m) => m.band === "top50") ? "top50" : "next50");
  return {
    city,
    slug: city.slug,
    x, y,
    sel,
    hasCard: carded.length > 0,
    secondary: members.every((m) => m.secondary),
    opens: primary && (primary.opens || primary.slug),
    primarySlug: primary && (primary.hasCard ? primary.slug : (primary.opens || primary.slug)),
    members,
    metroMerged: true,
    shape: "square",
    stage: best.stage,
    stageRow: best.stageRow,
    band,
    r: pinRadiusFor(city, false),
  };
}

function clusterDisplayPins(atomics, k) {
  k = k || 1;
  const n = atomics.length;
  const parent = atomics.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const unite = (i, j) => { i = find(i); j = find(j); if (i !== j) parent[j] = i; };
  const pad = 3;
  for (let i = 0; i < n; i++) {
    const ki = metroKeyOf(atomics[i]);
    if (!ki) continue;
    for (let j = i + 1; j < n; j++) {
      if (metroKeyOf(atomics[j]) !== ki) continue;
      const a = atomics[i], b = atomics[j];
      const vis = Math.hypot(a.x - b.x, a.y - b.y) * k;
      if (vis < a.r + b.r + pad) unite(i, j);
    }
  }
  const groups = new Map();
  atomics.forEach((p, i) => {
    const r = find(i);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(p);
  });
  const out = [];
  for (const g of groups.values()) {
    if (g.length === 1) {
      const p = g[0];
      p.shape = pinHasMetro(p) ? "square" : "circle";
      p.members = null;
      p.metroMerged = false;
      out.push(p);
    } else {
      out.push(makeMetroPin(g));
    }
  }
  return out;
}

function densityFill(d) {
  /* Mid and darker tones only: deep navy → muted teal → mid green.
     No yellow and no near-white, so the ramp never competes with pins or labels.
     Scale is urban (city/metro) density, people/sq mi: ~800 to ~20,000. */
  if (d == null || Number.isNaN(Number(d))) return "var(--map-land)";
  const dMin = 800, dMax = 20000;
  const t = Math.max(0, Math.min(1,
    (Math.log10(Math.max(Number(d), 1)) - Math.log10(dMin)) / (Math.log10(dMax) - Math.log10(dMin))
  ));
  const light = document.documentElement.getAttribute("data-theme") === "light";
  const stops = light
    ? [[222, 34, 30], [192, 32, 34], [152, 34, 36]]
    : [[222, 42, 13], [192, 36, 20], [152, 38, 26]];
  const mid = t < 0.5;
  const u = mid ? t / 0.5 : (t - 0.5) / 0.5;
  const a = mid ? stops[0] : stops[1];
  const b = mid ? stops[1] : stops[2];
  const h = a[0] + (b[0] - a[0]) * u;
  const sat = a[1] + (b[1] - a[1]) * u;
  const l = a[2] + (b[2] - a[2]) * u;
  return "hsl(" + h.toFixed(1) + " " + sat.toFixed(1) + "% " + l.toFixed(1) + "%)";
}

function ringsToPath(rings, project) {
  let d = "";
  for (const ring of rings || []) {
    ring.forEach((c, i) => {
      const [x, y] = project(c[0], c[1]);
      d += (i ? "L" : "M") + x.toFixed(1) + " " + y.toFixed(1);
    });
    d += "Z";
  }
  return d;
}

function usMapRegion(lon, lat) {
  if (lon == null || lat == null) return "conus";
  if (lat > 50 || (lon < -129 && lat > 45)) return "ak";
  if (lon < -154 && lat < 24) return "hi";
  return "conus";
}

function urbanHeatKey(pt) {
  if (pt && pt.opens) return String(pt.opens).toLowerCase();
  if (pt && pt.merged_into) return String(pt.merged_into).toLowerCase();
  const metro = pt && pt.metro_name ? String(pt.metro_name).trim().toLowerCase() : "";
  return metro || (pt && pt.id ? "place:" + pt.id : "");
}

function urbanHeatGroups() {
  const pts = (state.urbanDensity && state.urbanDensity.points) || [];
  const groups = new Map();
  for (const pt of pts) {
    if (pt.lon == null || pt.lat == null) continue;
    if (usMapRegion(pt.lon, pt.lat) !== "conus") continue;
    const key = urbanHeatKey(pt);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(pt);
  }
  const out = [];
  for (const members of groups.values()) {
    let pop = 0, area = 0, sx = 0, sy = 0, wsum = 0;
    let named = members[0];
    for (const m of members) {
      const p = Number(m.city_pop);
      const a = Number(m.area_sq_mi);
      if (Number.isFinite(p) && p > 0) {
        pop += p;
        const lon = Number(m.lon), lat = Number(m.lat);
        if (Number.isFinite(lon) && Number.isFinite(lat)) {
          sx += lon * p; sy += lat * p; wsum += p;
        }
      }
      if (Number.isFinite(a) && a > 0) area += a;
      if ((m.city_pop || 0) > (named.city_pop || 0)) named = m;
    }
    const density = (pop > 0 && area > 0) ? pop / area : null;
    if (density == null || wsum <= 0) continue;
    out.push({
      name: named && named.name, members,
      lon: sx / wsum, lat: sy / wsum,
      pop, area, density,
    });
  }
  out.sort((a, b) => b.area - a.area);
  return out;
}

function buildAllUsMaps() {
  buildMiniMap(document.getElementById("minimap"), { expanded: false });
  const exp = document.getElementById("us-map-expand");
  if (exp && document.body.classList.contains("us-map-expand-open")) {
    buildMiniMap(exp, { expanded: true });
  }
}

function buildMiniMap(host, opts) {
  host = host || $("#minimap");
  if (!host) return;
  opts = opts || {};
  const expanded = !!opts.expanded;
  if (host._hitRO) { host._hitRO.disconnect(); host._hitRO = null; }
  host.innerHTML = "";
  if (!state.usOutline) return;

  const pad = 8;
  const W = expanded ? 960 : 640, H = expanded ? 744 : 480;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const bump = (x, y) => {
    if (x < minX) minX = x; if (y < minY) minY = y;
    if (x > maxX) maxX = x; if (y > maxY) maxY = y;
  };
  const walk = (geom) => {
    const polys = geom.type === "Polygon" ? [geom.coordinates] : geom.coordinates;
    for (const rings of polys) for (const ring of rings) for (const c of ring) {
      const [x, y] = albers(c[0], c[1]);
      bump(x, y);
    }
  };
  walk(state.usOutline.geometry);
  for (const c of state.cities) {
    const [x, y] = albers(c.lon, c.lat);
    bump(x, y);
  }
  for (const d of [...SECONDARY_DOTS, ...ALIAS_DOTS]) {
    const city = (state.cities || []).find((c) => c.slug === d.slug);
    const lon = city ? city.lon : d.lon;
    const lat = city ? city.lat : d.lat;
    if (lon == null || lat == null) continue;
    const [x, y] = albers(lon, lat);
    bump(x, y);
  }
  const dx = maxX - minX || 1, dy = maxY - minY || 1;
  const scale = Math.min((W - pad * 2) / dx, (H - pad * 2) / dy);
  const projectConus = (lon, lat) => {
    const [x, y] = albers(lon, lat);
    return [pad + (x - minX) * scale, pad + (maxY - y) * scale];
  };
  const conusSvg = [];
  const walkConus = (geom) => {
    const polys = geom.type === "Polygon" ? [geom.coordinates] : geom.coordinates;
    for (const rings of polys) for (const ring of rings) for (const c of ring) {
      conusSvg.push(projectConus(c[0], c[1]));
    }
  };
  walkConus(state.usOutline.geometry);
  const censusPts = (state.censusPoints || []);
  const project = (lon, lat) => projectConus(lon, lat);
  const mainlandRings = (rings) => {
    const pt = rings && rings[0] && rings[0][0];
    return !!(pt && usMapRegion(pt[0], pt[1]) === "conus");
  };

  const svgNS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "Map of current Tesla Robotaxi geofences in the United States");
  const geoG = document.createElementNS(svgNS, "g");
  geoG.setAttribute("class", "us-map-geo");
  const marksG = document.createElementNS(svgNS, "g");
  marksG.setAttribute("class", "us-map-marks");
  svg.appendChild(geoG);
  svg.appendChild(marksG);

  const land = document.createElementNS(svgNS, "path");
  land.setAttribute("class", "land");
  const mode = state.usMapMode || "blank";
  host.setAttribute("data-us-map-mode", mode);
  const modeFrame = host.closest(".us-map-frame");
  if (modeFrame) modeFrame.setAttribute("data-us-map-mode", mode);
  const grain = state.usMapGrain || "city";
  const showDensity = (mode === "heatmap" || mode === "layered") && state.urbanDensity && state.urbanDensity.points;
  land.setAttribute("d", pathFromGeom(state.usOutline.geometry, projectConus));
  geoG.appendChild(land);
  if (showDensity) {
    const heat = document.createElementNS(svgNS, "g");
    heat.setAttribute("class", "us-heatmap");
    const heatDefs = document.createElementNS(svgNS, "defs");
    heat.appendChild(heatDefs);
    const hid = (host && host.id) ? host.id : "map";
    let gi = 0;
    for (const g of urbanHeatGroups()) {
      const [cx, cy] = project(g.lon, g.lat);
      const [nx, ny] = project(g.lon, g.lat + 0.05);
      const pxPerDeg = Math.hypot(nx - cx, ny - cy) || 1e-6;
      const rMiles = Math.sqrt(g.area / Math.PI);
      /* True land-area circles are a few pixels on a national map; enlarge
         proportionally so urban extent stays readable, with a small floor. */
      const r = Math.max(8, rMiles * (pxPerDeg / 69) * 10);
      const col = densityFill(g.density);
      const id = "us-urban-heat-" + hid + "-" + (gi++);
      const grad = document.createElementNS(svgNS, "radialGradient");
      grad.setAttribute("id", id);
      [[ "0%", "0.92" ], [ "55%", "0.5" ], [ "100%", "0" ]].forEach((pair) => {
        const st = document.createElementNS(svgNS, "stop");
        st.setAttribute("offset", pair[0]);
        st.setAttribute("stop-color", col);
        st.setAttribute("stop-opacity", pair[1]);
        grad.appendChild(st);
      });
      heatDefs.appendChild(grad);
      const c = document.createElementNS(svgNS, "circle");
      c.setAttribute("class", "us-urban-heat");
      c.setAttribute("cx", cx.toFixed(1));
      c.setAttribute("cy", cy.toFixed(1));
      c.setAttribute("r", r.toFixed(1));
      c.setAttribute("fill", "url(#" + id + ")");
      heat.appendChild(c);
    }
    geoG.appendChild(heat);
  }
  if (!svg.querySelector("defs.us-map-defs")) {
    const defs = document.createElementNS(svgNS, "defs");
    defs.setAttribute("class", "us-map-defs");
    const mkHatch = (id, color) => {
      const pat = document.createElementNS(svgNS, "pattern");
      pat.setAttribute("id", id);
      pat.setAttribute("patternUnits", "userSpaceOnUse");
      pat.setAttribute("width", "7");
      pat.setAttribute("height", "7");
      pat.setAttribute("patternTransform", "rotate(45)");
      const ln = document.createElementNS(svgNS, "line");
      ln.setAttribute("x1", "0"); ln.setAttribute("y1", "0");
      ln.setAttribute("x2", "0"); ln.setAttribute("y2", "7");
      ln.setAttribute("stroke", color);
      ln.setAttribute("stroke-width", "2.2");
      ln.setAttribute("stroke-opacity", "0.85");
      pat.appendChild(ln);
      defs.appendChild(pat);
    };
    const hid = (host && host.id) ? host.id : "map";
    mkHatch("us-hatch-allow-"+hid, "#3d8f62");
    mkHatch("us-hatch-restrict-"+hid, "#a45a5a");
    mkHatch("us-hatch-na-"+hid, "#6a7078");
    svg.appendChild(defs);
  }
  if (mode !== "blank" && state.countyDensity && state.countyDensity.states) {
    const borders = document.createElementNS(svgNS, "g");
    borders.setAttribute("class", "us-state-borders");
    for (const st of state.countyDensity.states) {
      if (st.usps === "AK" || st.usps === "HI" || !mainlandRings(st.r)) continue;
      const p = document.createElementNS(svgNS, "path");
      p.setAttribute("class", "us-state-stroke");
      p.setAttribute("d", ringsToPath(st.r, project));
      borders.appendChild(p);
    }
    geoG.appendChild(borders);
  }
  const useStateRegFills = (mode === "layered") || (mode === "regulation" && grain === "state" && SHOW_REGULATION_STATE_VIEW);
  if (useStateRegFills && state.countyDensity && state.avLaws) {
    const layer = document.createElementNS(svgNS, "g");
    layer.setAttribute("class", "us-reg-layer" + (mode === "layered" ? " hatched" : ""));
    for (const st of state.countyDensity.states || []) {
      if (st.usps === "AK" || st.usps === "HI" || !mainlandRings(st.r)) continue;
      const cls = usRegClass(st.usps);
      const p = document.createElementNS(svgNS, "path");
      p.setAttribute("class", "us-reg-" + cls + (mode === "layered" ? " hatch" : ""));
      p.setAttribute("d", ringsToPath(st.r, project));
      if (mode === "layered") p.setAttribute("fill", "url(#us-hatch-" + cls + "-" + ((host && host.id) ? host.id : "map") + ")");
      layer.appendChild(p);
    }
    geoG.appendChild(layer);
  }
  let pins = state.cities.map((city) => {
    const [x, y] = project(city.lon, city.lat);
    const sel = city.slug === state.selected;
    const secondary = SECONDARY_SLUGS.has(city.slug);
    return {
      city, slug: city.slug, x, y, sel, secondary, hasCard: true,
      r: secondary ? (sel ? 4 : 3) : (sel ? 7 : 5),
    };
  });
  for (const d of SECONDARY_DOTS) {
    if (pins.some((p) => p.slug === d.slug)) continue;
    if (d.lon == null || d.lat == null) continue;
    const [x, y] = project(d.lon, d.lat);
    const sel = d.slug === state.selected;
    pins.push({
      city: { ...d, pct_of_goal: null, secondaryOnly: true },
      slug: d.slug, x, y, r: sel ? 4 : 3, sel, secondary: true, hasCard: false,
    });
  }
  for (const d of ALIAS_DOTS) {
    if (d.lon == null || d.lat == null) continue;
    const [x, y] = project(d.lon, d.lat);
    const opens = d.opens || d.slug;
    const sel = opens === state.selected;
    pins.push({
      city: { ...d, pct_of_goal: null, secondaryOnly: true },
      slug: opens, x, y, r: sel ? 4 : 3, sel, secondary: true, hasCard: true, opens,
    });
  }

  const stashByOpens = new Map();
  const stashOpened = (slug, pt) => {
    if (!slug || !pt) return;
    if (!stashByOpens.has(slug)) stashByOpens.set(slug, []);
    const [sx, sy] = (pt.lon != null && pt.lat != null) ? project(pt.lon, pt.lat) : [0, 0];
    const city = {
      slug: "census-" + pt.id,
      short_name: pt.name,
      name: pt.name,
      state: pt.state,
      city_rank: pt.city_rank,
      metro_rank: pt.metro_rank,
      city_pop: pt.city_pop,
      metro_pop: pt.metro_pop,
      metro_name: pt.metro_name,
      censusOnly: true,
      secondaryOnly: true,
      pct_of_goal: null,
    };
    const member = {
      city, slug: city.slug, x: sx, y: sy, sel: false,
      secondary: true, hasCard: false, opens: slug,
      band: pt.band === "top50" ? "top50" : "next50",
    };
    member.stageRow = lookupStage(member);
    member.stage = member.stageRow.stage || "nothing_yet";
    stashByOpens.get(slug).push(member);
  };

  const taken = new Set(pins.map((p) => p.slug));
  const takenName = new Set(pins.map((p) => (p.city.short_name || p.city.name || "").toLowerCase()));
  for (const pt of censusPts) {
    if (pt.lon == null || pt.lat == null) continue;
    if (usMapRegion(pt.lon, pt.lat) !== "conus") continue;
    const opens = pt.opens || null;
    const key = (pt.name || "").toLowerCase();
    if (MERGED_MAP_NAMES.has(key)) {
      stashOpened(pt.merged_into || "bay-area", pt);
      continue;
    }
    if (pt.merged_into && taken.has(pt.merged_into)) {
      stashOpened(pt.merged_into, pt);
      continue;
    }
    /* Census cities that open an already-plotted geofence (Oakland and
       San Jose both open Bay Area) must not get a second overlapping pin. */
    if (opens && taken.has(opens)) {
      stashOpened(opens, pt);
      continue;
    }
    if (!opens && key && takenName.has(key)) continue;
    const [x, y] = project(pt.lon, pt.lat);
    const service = false;
    const cardCity = null;
    const sel = false;
    const slug = "census-" + pt.id;
    const city = {
      slug,
      short_name: pt.name,
      name: pt.name,
      state: pt.state,
      city_rank: pt.city_rank,
      metro_rank: pt.metro_rank,
      city_pop: pt.city_pop,
      metro_pop: pt.metro_pop,
      metro_name: pt.metro_name,
      pct_of_goal: cardCity ? cardCity.pct_of_goal : null,
      censusOnly: !service,
      secondaryOnly: !service,
    };
    const band = pt.band === "top50" ? "top50" : "next50";
    pins.push({
      city, slug, x, y, sel,
      secondary: !service,
      hasCard: service,
      opens: opens || null,
      band: service ? "service" : band,
      r: service ? (sel ? 7 : 5) : (band === "top50" ? 3 : 2.2),
    });
    taken.add(slug);
    if (key) takenName.add(key);
  }
  for (const pin of pins) {
    if (!pin.band) pin.band = pin.hasCard ? "service" : "top50";
    const cname = (pin.city.short_name || pin.city.name || "").toLowerCase();
    const hit = censusPts.find((pt) => (pt.name || "").toLowerCase() === cname);
    if (hit) {
      if (pin.city.city_rank == null) pin.city.city_rank = hit.city_rank;
      if (pin.city.metro_rank == null) pin.city.metro_rank = hit.metro_rank;
      if (pin.city.city_pop == null) pin.city.city_pop = hit.city_pop;
      if (pin.city.metro_pop == null) pin.city.metro_pop = hit.metro_pop;
      if (!pin.city.metro_name) pin.city.metro_name = hit.metro_name;
      if (!pin.city.state && hit.state) pin.city.state = hit.state;
    }
  }
  for (const pin of pins) {
    pin.stageRow = lookupStage(pin);
    pin.stage = pin.stageRow.stage || "nothing_yet";
    pin.r = pinRadiusFor(pin.city, pin.sel);
  }
  const atomicPins = pins.slice();
  const zoomK0 = (state.usMapZoom && state.usMapZoom.k) || 1;
  pins = clusterDisplayPins(atomicPins, zoomK0);
  const nameKey = (p) => ((p.city && (p.city.short_name || p.city.name)) || p.slug || "").toLowerCase();
  for (const pin of pins) {
    const keys = new Set([pin.slug, pin.opens, pin.primarySlug].filter(Boolean));
    if (pin.members) {
      for (const m of pin.members) {
        if (m.slug) keys.add(m.slug);
        if (m.opens) keys.add(m.opens);
      }
    }
    const extra = [];
    for (const k of keys) {
      for (const m of (stashByOpens.get(k) || [])) extra.push(m);
    }
    if (!extra.length) continue;
    const have = new Set((pin.members || []).map(nameKey));
    have.add(nameKey(pin));
    const add = extra.filter((m) => !have.has(nameKey(m)));
    if (!add.length) continue;
    pin.members = (pin.members && pin.members.length ? pin.members : []).concat(add);
    if (!pin.metroMerged) {
      pin.metroMerged = true;
      pin.shape = "square";
    }
  }
  for (const pin of pins) {
    if (pinHasMetro(pin)) pin.shape = "square";
  }

  // Every city uses the same boxed label: name, rank, and sat share a center
  // x (text-anchor middle). Selected / hover is emphasis only (weight +
  // stroke), not a different alignment or a second overlay box.
  function rectsOverlap(a, b, pad) {
    pad = pad || 0;
    return a.x0 < b.x1 + pad && a.x1 > b.x0 - pad && a.y0 < b.y1 + pad && a.y1 > b.y0 - pad;
  }

  function edgeDistToBox(px, py, box) {
    const qx = Math.max(box.x0, Math.min(px, box.x1));
    const qy = Math.max(box.y0, Math.min(py, box.y1));
    return Math.hypot(px - qx, py - qy);
  }
  const LABEL_DIRS = [
    ["N", 0, -1], ["NE", 1, -1], ["E", 1, 0], ["SE", 1, 1],
    ["S", 0, 1], ["SW", -1, 1], ["W", -1, 0], ["NW", -1, -1],
  ];
  function overlapArea(a, b, pad) {
    pad = pad || 0;
    const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) + pad;
    const h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) + pad;
    return (w > 0 && h > 0) ? w * h : 0;
  }
  function pinMarkBox(pin, pad) {
    pad = pad == null ? 2 : pad;
    const r = (pin.r || 4) + pad;
    return { x0: pin.x - r, y0: pin.y - r, x1: pin.x + r, y1: pin.y + r };
  }
  function boxAtDir(cx, cy, r, w, h, dir, extra) {
    const dx = dir[1], dy = dir[2];
    extra = extra || 0;
    const gap = 3 + extra;
    let x0, y0;
    if (dx === 0) x0 = cx - w / 2;
    else if (dx > 0) x0 = cx + r + gap;
    else x0 = cx - r - gap - w;
    if (dy === 0) y0 = cy - h / 2;
    else if (dy > 0) y0 = cy + r + gap;
    else y0 = cy - r - gap - h;
    return {
      side: dir[0], pref: extra,
      x0, y0, x1: x0 + w, y1: y0 + h, cx: x0 + w / 2, cy: y0 + h / 2, w, h,
    };
  }
  function pathDBox(d) {
    if (!d) return null;
    const nums = d.match(/[-+]?\d*\.?\d+(?:e[-+]?\d+)?/gi);
    if (!nums || nums.length < 2) return null;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i + 1 < nums.length; i += 2) {
      const x = +nums[i], y = +nums[i + 1];
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      if (x < x0) x0 = x; if (y < y0) y0 = y;
      if (x > x1) x1 = x; if (y > y1) y1 = y;
    }
    if (!Number.isFinite(x0)) return null;
    return { x0, y0, x1, y1 };
  }
  function collectRouteBoxes() {
    const out = [];
    svg.querySelectorAll(".us-drive-route").forEach((el) => {
      const box = pathDBox(el.getAttribute("d") || "");
      if (box) out.push(box);
    });
    return out;
  }
  function pickAvoidingBox(cx, cy, r, w, h, obstacles, opts) {
    opts = opts || {};
    const cands = [];
    for (const d of LABEL_DIRS) cands.push(boxAtDir(cx, cy, r, w, h, d, 0));
    for (const extra of [4, 8, 12, 16, 22]) {
      for (const d of LABEL_DIRS) cands.push(boxAtDir(cx, cy, r, w, h, d, extra));
    }
    for (const n of [-6, 6, -12, 12]) {
      for (const d of LABEL_DIRS) {
        const b = boxAtDir(cx, cy, r, w, h, d, 2);
        if (d[1] === 0) { b.x0 += n; b.x1 += n; b.cx += n; }
        else if (d[2] === 0) { b.y0 += n; b.y1 += n; b.cy += n; }
        else {
          b.x0 += n * 0.5; b.x1 += n * 0.5; b.cx += n * 0.5;
          b.y0 += n * 0.5; b.y1 += n * 0.5; b.cy += n * 0.5;
        }
        b.pref = 8;
        cands.push(b);
      }
    }
    let best = null;
    for (const box of cands) {
      if (opts.inFrame && !opts.inFrame(box)) {
        box.overlap = 1e9;
        box.hits = 99;
        box.score = 2e9;
      } else {
        let ov = 0, hits = 0;
        for (const ob of obstacles) {
          const a = overlapArea(box, ob, 2);
          if (a > 0) { ov += a; hits += 1; }
        }
        box.overlap = ov;
        box.hits = hits;
        const edge = edgeDistToBox(cx, cy, box);
        box.score = (hits ? 1e6 : 0) + ov + (box.pref || 0) * 8 + edge * 2;
        if (hits === 0) return box;
      }
      if (!best || box.score < best.score) best = box;
    }
    return best;
  }
  function labelAnchor(side) {
    if (side === "E" || side === "NE" || side === "SE" || side === "right") return "start";
    if (side === "W" || side === "NW" || side === "SW" || side === "left") return "end";
    return "middle";
  }
  function clearHoverName(exceptPin) {
    svg.querySelectorAll(".us-hover-name").forEach((el) => el.remove());
    for (const p of pins) {
      if (p !== exceptPin) p.hoverNameBox = null;
    }
  }
  function labelObstacles(exceptPin, extra) {
    const out = [];
    for (const pin of pins) out.push(pinMarkBox(pin, 2.2));
    for (const other of pins) {
      if (other === exceptPin || !other.labelBox) continue;
      const on = other.sel || (other.labelGroup && other.labelGroup.classList.contains("is-hover"));
      if (on) out.push(other.labelBox);
    }
    for (const p of pins) {
      if (p !== exceptPin && p.hoverNameBox) out.push(p.hoverNameBox);
    }
    for (const b of collectRouteBoxes()) out.push(b);
    for (const b of mapChromeBoxes()) out.push(b);
    if (extra) for (const b of extra) if (b) out.push(b);
    return out;
  }
  function mapChromeBoxes() {
    const out = [];
    const frame = host.parentElement;
    const root = frame || host;
    if (!svg.createSVGPoint || !svg.getScreenCTM) return out;
    const ctm = svg.getScreenCTM();
    if (!ctm) return out;
    const toSvg = (x, y) => {
      const pt = svg.createSVGPoint();
      pt.x = x; pt.y = y;
      const p = pt.matrixTransform(ctm.inverse());
      return { x: p.x, y: p.y };
    };
    root.querySelectorAll(".us-map-toolbar, .overview-map-info-btn, .us-map-zoom-btns").forEach((el) => {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return;
      /* Extra gutter so a label never sits under the Map/Blank control. */
      const a = toSvg(r.left - 8, r.top - 8);
      const b = toSvg(r.right + 8, r.bottom + 8);
      if (!a || !b) return;
      out.push({
        x0: Math.min(a.x, b.x), y0: Math.min(a.y, b.y),
        x1: Math.max(a.x, b.x), y1: Math.max(a.y, b.y),
      });
    });
    return out;
  }
  function applyPinLabelBox(pin) {
    const box = pin.labelBox;
    const lg = pin.labelGroup;
    if (!box || !lg) return;
    const bg = lg.querySelector(".pin-label-bg");
    if (bg) {
      bg.setAttribute("x", box.x0.toFixed(1));
      bg.setAttribute("y", box.y0.toFixed(1));
      bg.setAttribute("width", box.w.toFixed(1));
      bg.setAttribute("height", box.h.toFixed(1));
    }
    const anchor = labelAnchor(box.side || "E");
    const tx = anchor === "start" ? box.x0 + 2 : anchor === "end" ? box.x1 - 2 : box.cx;
    const third = box.sat || box.third || "";
    const nameY = box.cy - (third ? 6 : -4);
    const textEl = lg.querySelector("text");
    if (textEl) textEl.setAttribute("text-anchor", anchor);
    lg.querySelectorAll("tspan").forEach((el) => {
      el.setAttribute("text-anchor", anchor);
      el.setAttribute("x", tx.toFixed(1));
    });
    const nameEl = lg.querySelector(".pin-name");
    if (nameEl) {
      nameEl.setAttribute("x", tx.toFixed(1));
      nameEl.setAttribute("y", nameY.toFixed(1));
    }
  }
  function raiseFocusPins(origin) {
    const sel = pins.find((p) => p.sel);
    if (sel && sel.group) marksG.appendChild(sel.group);
    if (origin && origin.group) marksG.appendChild(origin.group);
  }
  function placeHoverName(pin) {
    clearHoverName(pin);
    if (pin) pin.hoverNameBox = null;
    if (!pin || pin.labelGroup) return;
    const nm = pinDisplayTitle(pin);
    if (!nm) return;
    const { w, h } = hoverLabelSize(pin);
    const box = pickAvoidingBox(pin.x, pin.y, pin.r, w, h, labelObstacles(pin), {})
      || boxAtDir(pin.x, pin.y, pin.r, w, h, LABEL_DIRS[2], 0);
    pin.hoverNameBox = box;
    hn = document.createElementNS(svgNS, "text");
    hn.setAttribute("class", "pin-label pin-name us-hover-name");
    const anchor = labelAnchor(box.side || "E");
    const tx = anchor === "start" ? box.x0 + 2 : anchor === "end" ? box.x1 - 2 : box.cx;
    const ty = box.cy + 4;
    hn.setAttribute("text-anchor", anchor);
    hn.setAttribute("x", tx.toFixed(1));
    hn.setAttribute("y", ty.toFixed(1));
    hn.setAttribute("data-ax", pin.x.toFixed(1));
    hn.setAttribute("data-ay", pin.y.toFixed(1));
    hn.textContent = nm;
    marksG.appendChild(hn);
    if (typeof applyMapTransform === "function") applyMapTransform();
  }
  function relayoutFocusLabel(pin) {
    if (!pin) {
      clearHoverName();
      return;
    }
    if (pin.labelGroup) {
      clearHoverName();
      const { w, h, sat, rank, pop, third } = hoverLabelSize(pin);
      const saved = pin.labelBox;
      pin.labelBox = null;
      const box = pickAvoidingBox(pin.x, pin.y, pin.r, w, h, labelObstacles(pin), {});
      pin.labelBox = box || saved;
      if (box) {
        box.sat = sat; box.rank = rank; box.pop = pop; box.third = third; box.w = w; box.h = h;
        applyPinLabelBox(pin);
      }
    } else {
      placeHoverName(pin);
    }
  }
  function placeAllPinLabels(pinList) {
    const gap = 2.5;
    const maxEdge = 34;
    const placed = [];
    const servicePins = pins.filter((p) => p.hasCard && !p.city.censusOnly);
    const ordered = [...pinList].sort((a, b) => {
      const near = (p) => pinList.filter((o) => o !== p && Math.hypot(o.x - p.x, o.y - p.y) < 90).length;
      return (b.sel - a.sel) || (near(b) - near(a));
    });
    for (const pin of ordered) {
      const { w, h, sat, rank, pop, third } = hoverLabelSize(pin);
      const obstacles = [pinMarkBox(pin, 2)];
      for (const other of pins) {
        if (other === pin) continue;
        obstacles.push(pinMarkBox(other, 2.5));
      }
      for (const other of placed) obstacles.push(other);
      for (const ch of mapChromeBoxes()) obstacles.push(ch);
      const ok = pickAvoidingBox(pin.x, pin.y, pin.r, w, h, obstacles) || boxAtDir(pin.x, pin.y, pin.r, w, h, LABEL_DIRS[2], 0);
      ok.sat = sat; ok.rank = rank; ok.pop = pop; ok.third = third; ok.w = w; ok.h = h;
      pin.labelBox = ok;
      placed.push(ok);
    }
  }

  const serviceSlugs = new Set((state.cities || []).map((c) => c.slug));
  const labeledPins = pins.filter((p) => p.metroMerged || (p.hasCard && serviceSlugs.has(p.slug) && !(p.city && p.city.censusOnly)));
  placeAllPinLabels(labeledPins);

  /* Tight viewBox around land, pins, and labels so the projection fills
     the frame with thin uniform margins. Never crop labels. */
  let vx0 = Infinity, vy0 = Infinity, vx1 = -Infinity, vy1 = -Infinity;
  const bumpV = (x, y) => {
    if (x < vx0) vx0 = x; if (y < vy0) vy0 = y;
    if (x > vx1) vx1 = x; if (y > vy1) vy1 = y;
  };
  const walkProjected = (geom) => {
    const polys = geom.type === "Polygon" ? [geom.coordinates] : geom.coordinates;
    for (const rings of polys) for (const ring of rings) for (const c of ring) {
      const [x, y] = project(c[0], c[1]);
      bumpV(x, y);
    }
  };
  walkProjected(state.usOutline.geometry);
  for (const pin of pins) {
    bumpV(pin.x - pin.r, pin.y - pin.r);
    bumpV(pin.x + pin.r, pin.y + pin.r);
    const b = pin.labelBox;
    if (b) {
      bumpV(b.x0, b.y0);
      bumpV(b.x1, b.y1);
    }
  }
  const vbPad = 16;
  const US_MAP_HEIGHT_SCALE = 1.2;
  const applyViewBox = () => {
    if (svg.dataset.vbLocked) return;
    const baseW = vx1 - vx0 + vbPad * 2;
    const baseH = vy1 - vy0 + vbPad * 2;
    const targetH = baseH * US_MAP_HEIGHT_SCALE;
    const extraY = (targetH - baseH) / 2;
    svg.setAttribute("viewBox", `${vx0 - vbPad} ${vy0 - vbPad - extraY} ${baseW} ${targetH}`);
  };
  applyViewBox();
  svg.dataset.vbLocked = "1";

  function inViewBox(box, pad) {
    pad = pad == null ? 4 : pad;
    const raw = (svg.getAttribute("viewBox") || "").trim().split(/[\s,]+/).map(Number);
    if (raw.length !== 4 || raw.some((n) => !Number.isFinite(n))) return true;
    const [vx, vy, vw, vh] = raw;
    return box.x0 >= vx + pad && box.y0 >= vy + pad && box.x1 <= vx + vw - pad && box.y1 <= vy + vh - pad;
  }
  function relayoutLabeledPins() {
    const labeled = pins.filter((p) => p.labelGroup && p.labelBox);
    for (const pin of labeled) {
      const w = pin.labelBox.w, h = pin.labelBox.h;
      const saved = pin.labelBox;
      pin.labelBox = null;
      const box = pickAvoidingBox(pin.x, pin.y, pin.r, w, h, labelObstacles(pin), { inFrame: inViewBox });
      pin.labelBox = box || saved;
      if (box) {
        box.sat = saved.sat; box.rank = saved.rank; box.pop = saved.pop; box.third = saved.third;
        box.w = w; box.h = h;
        applyPinLabelBox(pin);
      }
    }
  }
  /* After the tight viewBox, re-pick labels so SE cities (Miami) miss the Map/Blank gutter. */
  requestAnimationFrame(() => {
    relayoutLabeledPins();
    requestAnimationFrame(relayoutLabeledPins);
  });


  function setPinEmphasis(pin, on) {
    if (pin && pin.group) pin.group.classList.toggle("is-hover", !!on);
    if (pin && pin.labelGroup) pin.labelGroup.classList.toggle("is-hover", !!on);
    if (pin) {
      const vis = !!(on || pin.sel);
      svg.querySelectorAll('.pin-leader[data-slug="' + pin.slug + '"]').forEach((el) => {
        el.style.visibility = vis ? "visible" : "hidden";
        el.classList.toggle("is-on", vis);
      });
    }
  }
  let pinnedHover = null;
  function showHover(pin) {
    for (const other of pins) setPinEmphasis(other, other === pin);
  }
  function hideHover(pin, force) {
    if (!force && pinnedHover && (!pin || pinnedHover === pin)) return;
    if (force) pinnedHover = null;
    if (pin) setPinEmphasis(pin, false);
    else for (const other of pins) setPinEmphasis(other, false);
  }
  function pinHoverLabel(pin) {
    if (pinnedHover && pinnedHover !== pin) setPinEmphasis(pinnedHover, false);
    pinnedHover = pin;
    showHover(pin);
  }


  for (const pin of pins) {
    const { city, x, y, sel } = pin;
    const g = document.createElementNS(svgNS, "g");
    const square = pin.shape === "square" || pin.metroMerged;
    g.style.cursor = pin.hasCard ? "pointer" : "default";
    g.setAttribute("class", "pin-group" + (sel ? " selected" : "") + (pin.hasCard ? "" : " no-card") + (square ? " metro" : ""));
    pin.group = g;
    const regCity = mode === "regulation" && grain === "city";
    if (regCity) pin.reg = usRegClass(pin.city);
    const quiet = (pin.stage === "nothing_yet" || pin.stage === "prep") && !sel;
    const pinClass = [
      "pin",
      stageClass(pin.stage),
      sel ? "selected" : "",
      pin.secondary ? "secondary" : "",
      quiet && pin.band === "next50" ? "faint" : "",
      quiet && pin.band !== "next50" ? "ghost" : "",
      square ? "pin-metro" : "",
      regCity && pin.reg ? "reg-ring-" + pin.reg : "",
    ].filter(Boolean).join(" ");
    let shape;
    if (square) {
      shape = document.createElementNS(svgNS, "rect");
      shape.setAttribute("class", pinClass);
      const s = pin.r * 2;
      shape.setAttribute("x", (x - pin.r).toFixed(1));
      shape.setAttribute("y", (y - pin.r).toFixed(1));
      shape.setAttribute("width", s.toFixed(1));
      shape.setAttribute("height", s.toFixed(1));
      const rx = Math.max(2.2, pin.r * 0.28);
      shape.setAttribute("rx", rx.toFixed(1));
      shape.setAttribute("ry", rx.toFixed(1));
    } else {
      shape = document.createElementNS(svgNS, "circle");
      shape.setAttribute("class", pinClass);
      shape.setAttribute("cx", x.toFixed(1));
      shape.setAttribute("cy", y.toFixed(1));
      shape.setAttribute("r", String(pin.r));
    }
    shape.setAttribute("data-slug", city.slug);
    shape.setAttribute("data-stage", pin.stage || "nothing_yet");
    if (regCity && pin.reg) {
      const halo = document.createElementNS(svgNS, square ? "rect" : "circle");
      halo.setAttribute("class", "pin-reg-halo " + pin.reg);
      if (square) {
        const hr = pin.r + 2.4;
        halo.setAttribute("x", (x - hr).toFixed(1));
        halo.setAttribute("y", (y - hr).toFixed(1));
        halo.setAttribute("width", (hr * 2).toFixed(1));
        halo.setAttribute("height", (hr * 2).toFixed(1));
        halo.setAttribute("rx", Math.max(2.4, hr * 0.28).toFixed(1));
        halo.setAttribute("ry", Math.max(2.4, hr * 0.28).toFixed(1));
      } else {
        halo.setAttribute("cx", x.toFixed(1));
        halo.setAttribute("cy", y.toFixed(1));
        halo.setAttribute("r", String(pin.r + 2.4));
      }
      g.appendChild(halo);
    }
    if (sel) {
      const ring = document.createElementNS(svgNS, square ? "rect" : "circle");
      ring.setAttribute("class", "pin-sel-ring");
      const rr = pin.r + 2.8;
      if (square) {
        ring.setAttribute("x", (x - rr).toFixed(1));
        ring.setAttribute("y", (y - rr).toFixed(1));
        ring.setAttribute("width", (rr * 2).toFixed(1));
        ring.setAttribute("height", (rr * 2).toFixed(1));
        ring.setAttribute("rx", Math.max(2.6, rr * 0.28).toFixed(1));
        ring.setAttribute("ry", Math.max(2.6, rr * 0.28).toFixed(1));
      } else {
        ring.setAttribute("cx", x.toFixed(1));
        ring.setAttribute("cy", y.toFixed(1));
        ring.setAttribute("r", String(rr));
      }
      g.appendChild(ring);
    }
    const hit = document.createElementNS(svgNS, "circle");
    hit.setAttribute("class", "pin-hit");
    hit.setAttribute("cx", x.toFixed(1));
    hit.setAttribute("cy", y.toFixed(1));
    hit.setAttribute("r", "22");
    hit.setAttribute("fill", "transparent");
    pin.hit = hit;
    const activate = () => {
      if (!pin.hasCard) return;
      const slug = pin.primarySlug || pin.opens || city.slug;
      selectCity(slug, { fromPicker: true, scrollToCard: true });
    };
    g.style.touchAction = "none";
    g.style.cursor = pin.hasCard ? "pointer" : "default";
    g.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); activate(); }
    });
    g.addEventListener("pointerenter", () => showHover(pin));
    g.addEventListener("pointerleave", (e) => {
      const to = e.relatedTarget;
      if (to && pin.labelGroup && (pin.labelGroup === to || pin.labelGroup.contains(to))) return;
      hideHover(pin);
    });
    g.addEventListener("focus", () => showHover(pin));
    g.addEventListener("blur", () => hideHover(pin));
    if (pin.hasCard) {
      g.setAttribute("tabindex", "0");
      g.setAttribute("role", "button");
    } else {
      g.setAttribute("role", "img");
    }
    const rankTxt = pinRankText(city);
    const memberTxt = pin.members && pin.members.length
      ? pin.members.map((m) => (m.city && (m.city.short_name || m.city.name)) || "").filter(Boolean).join(", ")
      : "";
    g.setAttribute("aria-label", [city.name || city.short_name, rankTxt, memberTxt].filter(Boolean).join(", "));
    g.appendChild(hit);
    g.appendChild(shape);
    marksG.appendChild(g);
  }

  /* Selected pin last so it sits above every other pin. */
  const selectedPin = pins.find((p) => p.sel);
  if (selectedPin && selectedPin.group) marksG.appendChild(selectedPin.group);

  /* Labels in one layer above pins: name + sat only. Rank lives in the hover card. */
  const leadersG = document.createElementNS(svgNS, "g");
  leadersG.setAttribute("class", "pin-leaders");
  for (const pin of labeledPins) {
    const box = pin.labelBox;
    if (!box) continue;
    const qx = Math.max(box.x0, Math.min(pin.x, box.x1));
    const qy = Math.max(box.y0, Math.min(pin.y, box.y1));
    const dx = qx - pin.x, dy = qy - pin.y;
    const len = Math.hypot(dx, dy);
    if (len < pin.r + 5) continue;
    const s0 = (pin.r + 1) / len;
    const line = document.createElementNS(svgNS, "line");
    line.setAttribute("class", "pin-leader" + (pin.sel ? " is-on" : ""));
    line.setAttribute("data-slug", pin.slug);
    line.setAttribute("x1", (pin.x + dx * s0).toFixed(1));
    line.setAttribute("y1", (pin.y + dy * s0).toFixed(1));
    line.setAttribute("x2", qx.toFixed(1));
    line.setAttribute("y2", qy.toFixed(1));
    if (!pin.sel) line.style.visibility = "hidden";
    leadersG.appendChild(line);
  }
  marksG.appendChild(leadersG);
  const labelsG = document.createElementNS(svgNS, "g");
  labelsG.setAttribute("class", "pin-labels-layer");
  for (const pin of labeledPins) {
    const box = pin.labelBox;
    if (!box) continue;
    const lg = document.createElementNS(svgNS, "g");
    lg.setAttribute("class", "pin-label-group" + (pin.sel ? " selected" : "") + (pin.hasCard ? "" : " no-card"));
    lg.style.cursor = pin.hasCard ? "pointer" : "default";
    const bg = document.createElementNS(svgNS, "rect");
    bg.setAttribute("class", "pin-label-bg");
    bg.setAttribute("x", box.x0.toFixed(1));
    bg.setAttribute("y", box.y0.toFixed(1));
    bg.setAttribute("width", box.w.toFixed(1));
    bg.setAttribute("height", box.h.toFixed(1));
    bg.setAttribute("rx", "5");
    bg.setAttribute("ry", "5");
    const label = document.createElementNS(svgNS, "text");
    label.setAttribute("class", pin.sel ? "pin-label selected" : "pin-label");
    const side = box.side || "E";
    const anchor = labelAnchor(side);
    const tx = anchor === "start" ? box.x0 + 2 : anchor === "end" ? box.x1 - 2 : box.cx;
    label.setAttribute("text-anchor", anchor);
    const third = box.sat || box.third || "";
    const nameY = box.cy - (third ? 6 : -4);
    const nameEl = document.createElementNS(svgNS, "tspan");
    nameEl.setAttribute("class", "pin-name");
    nameEl.setAttribute("x", tx.toFixed(1));
    nameEl.setAttribute("y", nameY.toFixed(1));
    nameEl.setAttribute("text-anchor", anchor);
    nameEl.textContent = pinDisplayTitle(pin);
    label.appendChild(nameEl);
    if (third) {
      const satEl = document.createElementNS(svgNS, "tspan");
      satEl.setAttribute("class", box.sat ? "pin-sat" : "pin-pop");
      satEl.setAttribute("x", tx.toFixed(1));
      satEl.setAttribute("dy", "1.2em");
      satEl.setAttribute("text-anchor", anchor);
      satEl.textContent = third;
      label.appendChild(satEl);
    }
    lg.appendChild(bg);
    lg.appendChild(label);
    lg.addEventListener("pointerenter", () => showHover(pin));
    lg.addEventListener("pointerleave", (e) => {
      const to = e.relatedTarget;
      if (to && (pin.group === to || (pin.group && pin.group.contains(to)))) return;
      hideHover(pin);
    });
    lg.addEventListener("pointerdown", (e) => {
      if (e.button != null && e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const touch = e.pointerType === "touch" || e.pointerType === "pen";
      if (touch || !pin.hasCard) {
        pinHoverLabel(pin);
        return;
      }
      selectCity(pin.slug, { fromPicker: true, scrollToCard: true });
    });
    pin.labelGroup = lg;
    labelsG.appendChild(lg);
  }
  if (selectedPin && selectedPin.labelGroup) labelsG.appendChild(selectedPin.labelGroup);
  marksG.appendChild(labelsG);
  raiseFocusPins(selectedPin);

  // Lookup marker, if any
  if (state.lookup) {
    const [x, y] = project(state.lookup.lon, state.lookup.lat);
    const m = document.createElementNS(svgNS, "circle");
    m.setAttribute("class", "us-lookup-mark");
    m.setAttribute("cx", x.toFixed(1));
    m.setAttribute("cy", y.toFixed(1));
    m.setAttribute("r", "4");
    m.setAttribute("fill", "none");
    m.setAttribute("stroke", "#fff");
    m.setAttribute("stroke-width", "2");
    m.setAttribute("pointer-events", "none");
    marksG.appendChild(m);
  }

  if (!state.usMapZoom) state.usMapZoom = { k: 1, tx: 0, ty: 0 };
  const ptrs = new Map();
  function viewBoxNums() {
    const vb = (svg.getAttribute("viewBox") || ("0 0 " + W + " " + H)).trim().split(/[\s,]+/).map(Number);
    return vb;
  }
  function zoomedPt(x, y) {
    const z = state.usMapZoom || { k: 1, tx: 0, ty: 0 };
    const vb = viewBoxNums();
    const cx = vb[0] + vb[2] / 2, cy = vb[1] + vb[3] / 2;
    return [(x - cx) * z.k + cx + z.tx, (y - cy) * z.k + cy + z.ty];
  }
  function applyMapTransform() {
    const z = state.usMapZoom || { k: 1, tx: 0, ty: 0 };
    const vb = viewBoxNums();
    const cx = vb[0] + vb[2] / 2, cy = vb[1] + vb[3] / 2;
    geoG.setAttribute("transform", "translate(" + z.tx + " " + z.ty + ") translate(" + cx + " " + cy + ") scale(" + z.k + ") translate(" + (-cx) + " " + (-cy) + ")");
    const shift = (x, y) => {
      const pt = zoomedPt(x, y);
      return "translate(" + (pt[0] - x) + " " + (pt[1] - y) + ")";
    };
    for (const pin of pins) {
      const t = shift(pin.x, pin.y);
      if (pin.group) pin.group.setAttribute("transform", t);
      if (pin.labelGroup) pin.labelGroup.setAttribute("transform", t);
    }
    svg.querySelectorAll(".pin-leader").forEach((ln) => {
      const slug = ln.getAttribute("data-slug");
      const pin = pins.find((pp) => pp.slug === slug);
      if (pin) ln.setAttribute("transform", shift(pin.x, pin.y));
    });
    svg.querySelectorAll("[data-ax]").forEach((el) => {
      el.setAttribute("transform", shift(+el.getAttribute("data-ax"), +el.getAttribute("data-ay")));
    });
    const lu = svg.querySelector(".us-lookup-mark");
    if (lu) {
      lu.setAttribute("transform", shift(+lu.getAttribute("cx"), +lu.getAttribute("cy")));
    }
  }
  function zoomAt(vbX, vbY, newK) {
    const z = state.usMapZoom || (state.usMapZoom = { k: 1, tx: 0, ty: 0 });
    const k = z.k || 1;
    const clamped = Math.min(12, Math.max(1, newK));
    const vb = viewBoxNums();
    const cx = vb[0] + vb[2] / 2, cy = vb[1] + vb[3] / 2;
    z.tx = vbX - cx - (vbX - cx - z.tx) * (clamped / k);
    z.ty = vbY - cy - (vbY - cy - z.ty) * (clamped / k);
    z.k = clamped;
    applyMapTransform();
  }
  function resetZoom() {
    state.usMapZoom = { k: 1, tx: 0, ty: 0 };
    applyMapTransform();
  }
  function clientToSvg(cx, cy) {
    const r = svg.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    const vb = viewBoxNums();
    const [vx, vy, vw, vh] = vb;
    return [vx + (cx - r.left) * (vw / r.width), vy + (cy - r.top) * (vh / r.height)];
  }
  function hitRadiusSvg() {
    const w = svg.getBoundingClientRect().width || W;
    return Math.max(10, (14 * W) / w);
  }
  function pinSlugAt(cx, cy) {
    const pt = clientToSvg(cx, cy);
    if (!pt) return null;
    const [sx, sy] = pt;
    const hitR = hitRadiusSvg();
    let best = null, bestD = Infinity;
    for (const pin of pins) {
      const zp = zoomedPt(pin.x, pin.y);
      const d = Math.hypot(zp[0] - sx, zp[1] - sy);
      if (d <= hitR && d < bestD) { best = pin; bestD = d; }
      if (pin.labelGroup && pin.labelGroup.style.visibility !== "hidden") {
        const br = pin.labelGroup.getBoundingClientRect();
        if (br.width && cx >= br.left && cx <= br.right && cy >= br.top && cy <= br.bottom) {
          const vis = pin.sel || pin.labelGroup.classList.contains("is-hover") || pin.labelGroup.classList.contains("selected");
          if (vis) { best = pin; bestD = 0; }
        }
      }
    }
    return best ? best.slug : null;
  }

  svg.style.touchAction = "none";
  svg.style.overflow = "hidden";
  svg.addEventListener("pointerdown", (e) => {
    if (e.button != null && e.button !== 0) return;
    const pt = clientToSvg(e.clientX, e.clientY);
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY, vb: pt });
    const z = state.usMapZoom || (state.usMapZoom = { k: 1, tx: 0, ty: 0 });
    if (ptrs.size === 2) {
      const arr = Array.from(ptrs.values());
      const dx = arr[0].x - arr[1].x, dy = arr[0].y - arr[1].y;
      const mid = clientToSvg((arr[0].x + arr[1].x) / 2, (arr[0].y + arr[1].y) / 2);
      svg._pinch = { dist: Math.hypot(dx, dy) || 1, mid: mid, k: z.k, tx: z.tx, ty: z.ty };
      svg._armedSlug = null;
      svg._panned = true;
      return;
    }
    svg._panned = false;
    svg._pan = pt ? { id: e.pointerId, x: pt[0], y: pt[1], tx: z.tx, ty: z.ty } : null;
    try { svg.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    const slug = pinSlugAt(e.clientX, e.clientY);
    if (!slug) {
      if (pinnedHover) hideHover(pinnedHover, true);
      return;
    }
    svg._armedSlug = slug;
    svg._armedPtr = e.pointerId;
  });
  svg.addEventListener("pointermove", (e) => {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY, vb: clientToSvg(e.clientX, e.clientY) });
    if (svg._pinch && ptrs.size >= 2) {
      const arr = Array.from(ptrs.values());
      const dist = Math.hypot(arr[0].x - arr[1].x, arr[0].y - arr[1].y) || 1;
      const mid = svg._pinch.mid;
      if (mid) zoomAt(mid[0], mid[1], svg._pinch.k * (dist / svg._pinch.dist));
      e.preventDefault();
      return;
    }
    const pan = svg._pan;
    if (!pan || pan.id !== e.pointerId) return;
    const pt = clientToSvg(e.clientX, e.clientY);
    if (!pt) return;
    const dx = pt[0] - pan.x, dy = pt[1] - pan.y;
    if (!svg._panned && Math.hypot(dx, dy) < 3) return;
    svg._panned = true;
    svg._armedSlug = null;
    const z = state.usMapZoom || (state.usMapZoom = { k: 1, tx: 0, ty: 0 });
    z.tx = pan.tx + dx;
    z.ty = pan.ty + dy;
    applyMapTransform();
    e.preventDefault();
  });
  svg.addEventListener("pointerup", (e) => {
    ptrs.delete(e.pointerId);
    if (ptrs.size < 2) svg._pinch = null;
    const panned = svg._panned;
    const slug = svg._armedSlug;
    const ptr = svg._armedPtr;
    if (svg._pan && svg._pan.id === e.pointerId) svg._pan = null;
    svg._armedSlug = null;
    svg._armedPtr = null;
    svg._panned = false;
    try {
      if (svg.hasPointerCapture && svg.hasPointerCapture(e.pointerId)) svg.releasePointerCapture(e.pointerId);
    } catch (err) { /* ignore */ }
    if (panned) return;
    if (!slug || (ptr != null && e.pointerId !== ptr)) return;
    const up = pinSlugAt(e.clientX, e.clientY) || slug;
    const pin = pins.find((pp) => pp.slug === up);
    if (!pin) return;
    const touch = e.pointerType === "touch" || e.pointerType === "pen";
    if (touch || !pin.hasCard) {
      pinHoverLabel(pin);
      return;
    }
    const go = pin.primarySlug || pin.opens || up;
    selectCity(go, { fromPicker: true, scrollToCard: true });
  });
  svg.addEventListener("pointercancel", () => {
    ptrs.clear();
    svg._pinch = null;
    svg._pan = null;
    svg._panned = false;
    svg._armedSlug = null;
    svg._armedPtr = null;
  });
  svg.addEventListener("wheel", (e) => {
    e.preventDefault();
    const pt = clientToSvg(e.clientX, e.clientY);
    if (!pt) return;
    const z = state.usMapZoom || (state.usMapZoom = { k: 1, tx: 0, ty: 0 });
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
    zoomAt(pt[0], pt[1], z.k * factor);
  }, { passive: false });
  host._mapZoom = { zoomAt, resetZoom, applyMapTransform, viewBoxNums };
  const frame = host.parentElement;
  if (frame && !frame._zoomBound) {
    frame._zoomBound = true;
    frame.addEventListener("click", (ev) => {
      const btn = ev.target.closest("[data-zoom]");
      if (!btn || !frame.contains(btn)) return;
      ev.preventDefault();
      ev.stopPropagation();
      const mapHost = frame.querySelector(".minimap");
      const api = mapHost && mapHost._mapZoom;
      if (!api) return;
      const z = state.usMapZoom || (state.usMapZoom = { k: 1, tx: 0, ty: 0 });
      const vb = api.viewBoxNums();
      const cx = vb[0] + vb[2] / 2, cy = vb[1] + vb[3] / 2;
      const act = btn.getAttribute("data-zoom");
      if (act === "in") api.zoomAt(cx, cy, z.k * 1.35);
      else if (act === "out") api.zoomAt(cx, cy, z.k / 1.35);
      else if (act === "reset") api.resetZoom();
    });
  }
  applyMapTransform();

  host.appendChild(svg);
  const hover = document.createElement("div");
  hover.className = "us-map-hover";
  hover.hidden = true;
  host.appendChild(hover);
  const placeHover = (pin) => {
    if (!pin) {
      hover.hidden = true;
      hover.innerHTML = "";
      hover.classList.remove("us-map-hover-dock");
      if (host._hoverOverflow != null) {
        host.style.overflow = host._hoverOverflow;
        delete host._hoverOverflow;
      }
      return;
    }
    const name = pinDisplayTitle(pin);
    const isMetro = pinHasMetro(pin);
    const metroRank = pin.city && pin.city.metro_rank;
    const cityRank = pin.city && pin.city.city_rank;
    const rank = isMetro
      ? (metroRank != null && metroRank !== "" ? ("Metro #" + metroRank) : "")
      : (cityRank != null && cityRank !== "" ? ("City #" + cityRank) : "");
    const isTeslaFleet = (f) => /^tesla(\b|\s|$)/i.test(String(f || ""));
    hover.innerHTML = "";
    const n = document.createElement("div");
    n.className = "us-map-hover-name";
    n.textContent = name;
    hover.appendChild(n);
    if (rank) {
      const rln = document.createElement("div");
      rln.className = "us-map-hover-rank";
      rln.textContent = rank;
      hover.appendChild(rln);
    }
    const rawFleets = fleetNamesForPin(pin);
    const teslaFleets = rawFleets.filter(isTeslaFleet);
    const otherFleets = rawFleets.filter((f) => !isTeslaFleet(f));
    const fleets = teslaFleets.concat(otherFleets);
    if (fleets.length) {
      const fl = document.createElement("div");
      fl.className = "us-map-hover-fleets";
      const flh = document.createElement("div");
      flh.className = "us-map-hover-fleets-label";
      flh.textContent = "Robotaxi fleets";
      fl.appendChild(flh);
      for (const f of fleets) {
        const one = document.createElement("div");
        one.className = "us-map-hover-fleet" + (isTeslaFleet(f) ? " tesla" : "");
        one.textContent = f;
        fl.appendChild(one);
      }
      hover.appendChild(fl);
    }
    if (pin.members && pin.members.length) {
      const ml = document.createElement("div");
      ml.className = "us-map-hover-members";
      const mh = document.createElement("div");
      mh.className = "us-map-hover-members-label";
      mh.textContent = "Cities";
      ml.appendChild(mh);
      const seen = new Set();
      for (const m of pin.members) {
        const nm = (m.city && (m.city.short_name || m.city.name)) || "";
        if (!nm || seen.has(nm)) continue;
        seen.add(nm);
        const one = document.createElement("div");
        one.className = "us-map-hover-member";
        one.textContent = nm;
        ml.appendChild(one);
      }
      hover.appendChild(ml);
    }
    hover.hidden = false;
    hover.classList.remove("us-map-hover-dock");
    hover.style.right = "auto";
    hover.style.bottom = "auto";
    hover.style.width = "";
    const hr = host.getBoundingClientRect();
    const boxOverlap = (a, b, pad) => {
      pad = pad || 0;
      return a.left < b.right + pad && a.right > b.left - pad && a.top < b.bottom + pad && a.bottom > b.top - pad;
    };
    const inflate = (r, pad) => ({ left: r.left - pad, right: r.right + pad, top: r.top - pad, bottom: r.bottom + pad });
    const obstacles = [];
    const addEl = (el, pad) => {
      if (!el) return;
      const r = el.getBoundingClientRect();
      if (!r.width && !r.height) return;
      obstacles.push(inflate(r, pad || 0));
    };
    addEl(pin.group, 8);
    addEl(pin.labelGroup, 6);
    host.querySelectorAll(".pin.in-range, .pin-range-ring").forEach((el) => addEl(el, 6));
    host.querySelectorAll(".us-drive-hours, .us-drive-hours-bg, .us-drive-hours-leader, .us-drive-hours-stack-bg").forEach((el) => addEl(el, 4));
    const frame = host.parentElement;
    (frame || host).querySelectorAll(".us-map-toolbar, .overview-map-info-btn, .us-map-zoom-btns").forEach((el) => addEl(el, 6));
    const routes = [...host.querySelectorAll(".us-drive-route")];
    const pathHits = (pathEl, rect) => {
      if (!pathEl.getTotalLength || !svg.createSVGPoint) return false;
      const len = pathEl.getTotalLength();
      if (!len) return false;
      const ctm = pathEl.getScreenCTM && pathEl.getScreenCTM();
      if (!ctm) return false;
      const step = Math.max(6, len / 50);
      const pt = svg.createSVGPoint();
      for (let d = 0; d <= len; d += step) {
        const p = pathEl.getPointAtLength(d);
        pt.x = p.x; pt.y = p.y;
        const sp = pt.matrixTransform(ctm);
        if (sp.x >= rect.left && sp.x <= rect.right && sp.y >= rect.top && sp.y <= rect.bottom) return true;
      }
      return false;
    };
    const cardHits = () => {
      const hb = hover.getBoundingClientRect();
      if (hb.left < hr.left + 4 || hb.top < hr.top + 4 || hb.right > hr.right - 4 || hb.bottom > hr.bottom - 4) return true;
      if (obstacles.some((o) => boxOverlap(hb, o, 2))) return true;
      for (const path of routes) {
        if (pathHits(path, inflate(hb, 2))) return true;
      }
      return false;
    };
    const pinEl = pin.group || svg;
    const pr = pinEl.getBoundingClientRect();
    const pinCx = pr.left - hr.left + pr.width / 2;
    const pinCy = pr.top - hr.top + pr.height / 2;
    const dests = [...host.querySelectorAll(".pin.in-range")];
    let sx = 0, sy = 0, nC = 0;
    dests.forEach((el) => {
      const r = el.getBoundingClientRect();
      sx += r.left + r.width / 2; sy += r.top + r.height / 2; nC += 1;
    });
    host.querySelectorAll(".us-drive-hours").forEach((el) => {
      const r = el.getBoundingClientRect();
      sx += r.left + r.width / 2; sy += r.top + r.height / 2; nC += 1;
    });
    if (nC) { sx /= nC; sy /= nC; }
    const destEast = nC ? sx >= (pr.left + pr.width / 2) : true;
    const destSouth = nC ? sy >= (pr.top + pr.height / 2) : false;
    const narrow = (hr.width <= 430) || (window.innerWidth <= 430);
    const apply = (left, top, transform) => {
      hover.style.left = left + "px";
      hover.style.top = top + "px";
      hover.style.right = "auto";
      hover.style.bottom = "auto";
      hover.style.transform = transform || "none";
    };
    if (narrow) {
      hover.classList.add("us-map-hover-dock");
      hover.style.transform = "none";
      hover.style.width = "auto";
      hover.style.marginTop = "";
      const half = Math.round(hr.width * 0.45) + "px";
      const docks = [
        { left: "8px", right: "8px", bottom: "8px", top: "auto" },
        { left: "8px", right: half, bottom: "8px", top: "auto" },
        { left: half, right: "8px", bottom: "8px", top: "auto" },
        { left: "8px", right: "8px", bottom: "auto", top: "8px" },
        { left: "8px", right: half, bottom: "auto", top: "8px" },
        { left: half, right: "8px", bottom: "auto", top: "8px" },
      ];
      const applyDock = (d) => {
        hover.style.left = d.left;
        hover.style.right = d.right;
        hover.style.top = d.top;
        hover.style.bottom = d.bottom;
        hover.style.marginTop = "";
      };
      let placed = false;
      for (const d of docks) {
        applyDock(d);
        if (!cardHits()) { placed = true; break; }
      }
      if (!placed) {
        /* Sit just under the map so Texas/Florida features stay visible. */
        if (host._hoverOverflow == null) host._hoverOverflow = host.style.overflow || "";
        host.style.overflow = "visible";
        hover.style.left = "8px";
        hover.style.right = "8px";
        hover.style.top = "100%";
        hover.style.bottom = "auto";
        hover.style.marginTop = "8px";
      }
    } else {
      const gap = 12;
      const around = [];
      const pushSide = (dx, dy, tf) => around.push({ left: pinCx + dx, top: pinCy + dy, tf: tf });
      if (destEast && destSouth) {
        pushSide(-gap, -gap, "translate(-100%, -100%)");
        pushSide(-gap, 0, "translate(-100%, -50%)");
        pushSide(0, -gap, "translate(-50%, -100%)");
      } else if (destEast && !destSouth) {
        pushSide(-gap, gap, "translate(-100%, 0)");
        pushSide(-gap, 0, "translate(-100%, -50%)");
        pushSide(0, gap, "translate(-50%, 0)");
      } else if (!destEast && destSouth) {
        pushSide(gap, -gap, "translate(0, -100%)");
        pushSide(gap, 0, "translate(0, -50%)");
        pushSide(0, -gap, "translate(-50%, -100%)");
      } else {
        pushSide(gap, gap, "translate(0, 0)");
        pushSide(gap, 0, "translate(0, -50%)");
        pushSide(0, gap, "translate(-50%, 0)");
      }
      pushSide(-gap, -gap, "translate(-100%, -100%)");
      pushSide(gap, -gap, "translate(0, -100%)");
      pushSide(-gap, gap, "translate(-100%, 0)");
      pushSide(gap, gap, "translate(0, 0)");
      pushSide(-gap, 0, "translate(-100%, -50%)");
      pushSide(gap, 0, "translate(0, -50%)");
      const corners = [
        { left: 10, top: 10, tf: "none" },
        { left: hr.width - 10, top: 10, tf: "translate(-100%, 0)" },
        { left: 10, top: hr.height - 10, tf: "translate(0, -100%)" },
        { left: hr.width - 10, top: hr.height - 10, tf: "translate(-100%, -100%)" },
      ];
      let placed = false;
      for (const c of around.concat(corners)) {
        apply(c.left, c.top, c.tf);
        if (!cardHits()) { placed = true; break; }
      }
      if (!placed) apply(10, 10, "none");
    }
  };

  let hoverTimer = null;
  let hoverArmPin = null;
  const _showHover = showHover;
  showHover = (pin) => {
    _showHover(pin);
    hoverArmPin = pin;
    if (hoverTimer) clearTimeout(hoverTimer);
    placeHover(null);
    hoverTimer = setTimeout(() => {
      hoverTimer = null;
      if (hoverArmPin === pin) placeHover(pin);
    }, 1500);
  };
  const _hideHover = hideHover;
  hideHover = (pin, force) => {
    if (hoverTimer) clearTimeout(hoverTimer);
    hoverTimer = null;
    if (hoverArmPin === pin) hoverArmPin = null;
    _hideHover(pin, force);
    if (force || !pinnedHover) placeHover(null);
  };
  const _pinHoverLabel = pinHoverLabel;
  pinHoverLabel = (pin) => {
    _pinHoverLabel(pin);
    if (hoverTimer) clearTimeout(hoverTimer);
    hoverTimer = null;
    placeHover(pin);
  };

  function pinInDriveSet(pin, ids) {
    if (!ids || !ids.size) return false;
    const cands = (pin.members && pin.members.length) ? pin.members.concat([pin]) : [pin];
    for (const p of cands) {
      if (ids.has(p.slug) || (p.opens && ids.has(p.opens))) return true;
      if (p.slug && p.slug.indexOf("census-") === 0 && ids.has(p.slug.slice(7))) return true;
      const name = (p.city && (p.city.short_name || p.city.name) || "").toLowerCase();
      if (name && ids.has(name)) return true;
    }
    return false;
  }
  function drawDriveLayer() {
    state.driveHiddenPills = [];
    state.drivePlacedPills = [];
    state.drivePillApi = null;
    const old = svg.querySelector(".us-drive-layer");
    if (old) old.remove();
    const oldH = svg.querySelector(".us-drive-hours-layer");
    if (oldH) oldH.remove();
    const pack = state.driveRange;
    const layer = document.createElementNS(svgNS, "g");
    layer.setAttribute("class", "us-drive-layer");
    const hoursG = document.createElementNS(svgNS, "g");
    hoursG.setAttribute("class", "us-drive-hours-layer");
    const highlight = new Set();
    if (pack && pack.origins) {
      const used = driveFocusSlugs();
      const hoverPin = pins.find((p) => driveOriginSlugsForPin(p).some((sl) => used.indexOf(sl) >= 0)) || null;
      const skip = new Set();
      if (hoverPin) {
        const cands = (hoverPin.members && hoverPin.members.length) ? hoverPin.members : [hoverPin];
        for (const p of cands) {
          if (p.slug) skip.add(p.slug);
          if (p.opens) skip.add(p.opens);
          const nm = (p.city && (p.city.short_name || p.city.name) || "").toLowerCase();
          if (nm) skip.add(nm);
        }
      }
      const routeSkipped = (rt) => {
        if (rt.slug && skip.has(rt.slug)) return true;
        if (rt.id && skip.has("census-" + rt.id)) return true;
        if (rt.name && skip.has(String(rt.name).toLowerCase())) return true;
        return false;
      };
      const labelByDest = new Map();
      const bestGeom = new Map();
      for (const slug of used) {
        const rec = pack.origins[slug];
        if (!rec) continue;
        for (const rt of rec.routes || []) {
          if (routeSkipped(rt)) continue;
          highlight.add(rt.id);
          if (rt.slug) highlight.add(rt.slug);
          if (rt.name) highlight.add(String(rt.name).toLowerCase());
          const hrNum = rt.hr != null ? Number(rt.hr) : (rt.sec / 3600);
          const destKey = rt.slug || rt.id || String(rt.name || "");
          const prevL = labelByDest.get(destKey);
          if (!prevL || (Number.isFinite(hrNum) && (!Number.isFinite(prevL.hr) || hrNum < prevL.hr))) {
            labelByDest.set(destKey, { hr: hrNum, rt });
          }
          if (!rt.geometry) continue;
          const prev = bestGeom.get(destKey);
          if (prev && Number.isFinite(prev.hr) && Number.isFinite(hrNum) && prev.hr <= hrNum) continue;
          const coords = decodePolyline(rt.geometry);
          if (coords.length < 2) continue;
          const pts = [];
          for (let i = 0; i < coords.length; i++) {
            const rgn = usMapRegion(coords[i][0], coords[i][1]);
            if (rgn !== "conus") continue;
            pts.push(project(coords[i][0], coords[i][1]));
          }
          if (pts.length < 2) continue;
          bestGeom.set(destKey, { hr: hrNum, pts, rt });
        }
      }
      for (const rec of bestGeom.values()) {
        let pts = rec.pts;
        const dest = pins.find((pin) => {
          const rt = rec.rt;
          if (rt.slug && (pin.slug === rt.slug || pin.opens === rt.slug || pin.primarySlug === rt.slug)) return true;
          if (pin.members && pin.members.some((m) => rt.slug && (m.slug === rt.slug || m.opens === rt.slug))) return true;
          return false;
        });
        if (dest && pts.length) {
          const last = pts[pts.length - 1];
          if (Math.hypot(last[0] - dest.x, last[1] - dest.y) > 4) pts = pts.concat([[dest.x, dest.y]]);
        }
        let d = "";
        for (let i = 0; i < pts.length; i++) d += (i ? "L" : "M") + pts[i][0].toFixed(1) + " " + pts[i][1].toFixed(1);
        const path = document.createElementNS(svgNS, "path");
        path.setAttribute("class", "us-drive-route");
        path.setAttribute("d", d);
        layer.appendChild(path);
      }

      if (layer.parentNode !== geoG) geoG.appendChild(layer);
      const routeBoxes = [];
      layer.querySelectorAll(".us-drive-route").forEach((el) => {
        const box = pathDBox(el.getAttribute("d") || "");
        if (box) routeBoxes.push(box);
      });
      relayoutFocusLabel(hoverPin);
      const labelRoutes = [...labelByDest.values()].map((v) => v.rt);
      const placedHours = [];
      const MAX_PILL_DIST = 26;
      const PILL_FONT_PX = 11;
      const uPx = (px) => {
        const raw = (svg.getAttribute("viewBox") || ("0 0 " + W + " " + H)).trim().split(/[\s,]+/).map(Number);
        const vw = (raw.length === 4 && raw.every(Number.isFinite)) ? raw[2] : W;
        const r = svg.getBoundingClientRect();
        const per = (r.width > 1 && vw > 0) ? (r.width / vw) : 1;
        return px / Math.max(per, 0.01);
      };
      const pillMetrics = (name, stat) => {
        const n = String(name || "");
        const s = String(stat || "");
        const fs = uPx(PILL_FONT_PX);
        const w = Math.max(n.length * fs * 0.72, s.length * fs * 0.68) + uPx(12);
        const h = uPx(PILL_FONT_PX * 2 + 9);
        return { w, h, name: n, stat: s, fs, padY: uPx(4), gap: uPx(3) };
      };
      const pillBox = (cx, cy, name, stat) => {
        // Back-compat: a single string is treated as the name line.
        if (stat == null && name && name.stat) {
          stat = name.stat;
          name = name.name;
        } else if (stat == null && typeof name === "string" && name.indexOf(" · ") >= 0 && name.indexOf(" hr") >= 0) {
          /* legacy combined text — shouldn't be used */
        }
        const m = pillMetrics(name, stat);
        return { x0: cx - m.w / 2, y0: cy - m.h / 2, x1: cx + m.w / 2, y1: cy + m.h / 2, w: m.w, h: m.h, cx, cy, name: m.name, stat: m.stat };
      };
      const vbRect = () => {
        const raw = (svg.getAttribute("viewBox") || ("0 0 " + W + " " + H)).trim().split(/[\s,]+/).map(Number);
        return (raw.length === 4 && raw.every(Number.isFinite)) ? raw : [0, 0, W, H];
      };
      const screenToSvg = (x, y) => {
        if (!svg.createSVGPoint || !svg.getScreenCTM) return null;
        const ctm = svg.getScreenCTM();
        if (!ctm) return null;
        const pt = svg.createSVGPoint();
        pt.x = x; pt.y = y;
        const p = pt.matrixTransform(ctm.inverse());
        return { x: p.x, y: p.y };
      };
      const chromeBoxes = () => {
        const out = [];
        const frame = host.parentElement;
        const root = frame || host;
        root.querySelectorAll(".us-map-toolbar, .overview-map-info-btn, .us-map-zoom-btns").forEach((el) => {
          const r = el.getBoundingClientRect();
          if (!r.width || !r.height) return;
          const a = screenToSvg(r.left - 2, r.top - 2);
          const b = screenToSvg(r.right + 2, r.bottom + 2);
          if (!a || !b) return;
          out.push({
            x0: Math.min(a.x, b.x), y0: Math.min(a.y, b.y),
            x1: Math.max(a.x, b.x), y1: Math.max(a.y, b.y),
          });
        });
        return out;
      };
      const inFrame = (box, pad) => {
        pad = pad == null ? 6 : pad;
        const [vx, vy, vw, vh] = vbRect();
        return box.x0 >= vx + pad && box.y0 >= vy + pad && box.x1 <= vx + vw - pad && box.y1 <= vy + vh - pad;
      };
      const visibleLabels = () => {
        const out = [];
        for (const pin of pins) {
          if (!pin.labelBox) continue;
          const on = pin.sel || (pin.labelGroup && pin.labelGroup.classList.contains("is-hover"));
          if (on) out.push(pin.labelBox);
        }
        return out;
      };
      const pillOverlap = (box) => {
        if (!inFrame(box)) return 1e9;
        let ov = 0;
        for (const other of placedHours) ov += overlapArea(box, other, 3);
        for (const pin of pins) {
          if (circleHitsRect(pin.x, pin.y, pin.r + 2.4, box.x0, box.y0, box.x1, box.y1)) {
            ov += overlapArea(box, pinMarkBox(pin, 2.4), 0) || 40;
          }
        }
        for (const lb of visibleLabels()) ov += overlapArea(box, lb, 4);
        const hn = svg.querySelector(".us-hover-name");
        if (hoverPin && hoverPin.hoverNameBox) ov += overlapArea(box, hoverPin.hoverNameBox, 4);
        else if (hoverPin && hoverPin.labelBox && (hoverPin.sel || (hoverPin.labelGroup && hoverPin.labelGroup.classList.contains("is-hover")))) {
          ov += overlapArea(box, hoverPin.labelBox, 4);
        }
        for (const ch of chromeBoxes()) ov += overlapArea(box, ch, 2);
        for (const rb of routeBoxes) ov += overlapArea(box, rb, 2);
        return ov;
      };
      const pillBlocked = (box) => pillOverlap(box) > 0;
      const routeHitsPin = (rt, pin) => {
        if (rt.slug && (pin.slug === rt.slug || pin.opens === rt.slug || pin.primarySlug === rt.slug)) return true;
        if (rt.id && pin.slug === "census-" + rt.id) return true;
        const name = (pin.city && (pin.city.short_name || pin.city.name) || "").toLowerCase();
        if (name && name === String(rt.name || "").toLowerCase()) return true;
        return false;
      };
      const pinForRoute = (rt) => {
        for (const pin of pins) {
          if (routeHitsPin(rt, pin)) return pin;
          if (pin.members && pin.members.some((m) => routeHitsPin(rt, m))) return pin;
        }
        return null;
      };
      const destName = (rt, dest) => {
        if (rt && rt.name) return String(rt.name);
        if (dest && dest.city) return dest.city.short_name || dest.city.name || "";
        return "";
      };
      const driveStat = (rt) => {
        const hrNum = rt.hr != null ? Number(rt.hr) : (rt.sec / 3600);
        const miNum = rt.mi != null ? Number(rt.mi) : (rt.km != null ? Number(rt.km) / 1.609344 : NaN);
        const hrS = Number.isFinite(hrNum) ? hrNum.toFixed(1) + " hr" : "";
        const miS = Number.isFinite(miNum) ? Math.round(miNum) + " mi" : "";
        if (hrS && miS) return hrS + " · " + miS;
        return hrS || miS;
      };
      const nearEnough = (box, dest) => {
        if (!dest) return true;
        return edgeDistToBox(dest.x, dest.y, box) <= MAX_PILL_DIST;
      };
      const drawLeader = (dest, box, rowY) => {
        if (!dest) return;
        const dist = edgeDistToBox(dest.x, dest.y, box);
        if (dist <= dest.r + 5) return; /* no leader when the pill sits against the marker */
        const y = rowY != null ? rowY : Math.max(box.y0, Math.min(dest.y, box.y1));
        const qx = dest.x < box.x0 ? box.x0 : (dest.x > box.x1 ? box.x1 : Math.max(box.x0, Math.min(dest.x, box.x1)));
        const qy = dest.x < box.x0 || dest.x > box.x1 ? Math.max(box.y0, Math.min(y, box.y1)) : Math.max(box.y0, Math.min(dest.y, box.y1));
        const dx = qx - dest.x, dy = qy - dest.y;
        const len = Math.hypot(dx, dy);
        if (len <= dest.r + 6) return;
        const s0 = (dest.r + 1) / len;
        const line = document.createElementNS(svgNS, "line");
        line.setAttribute("class", "us-drive-hours-leader");
        line.setAttribute("x1", (dest.x + dx * s0).toFixed(1));
        line.setAttribute("y1", (dest.y + dy * s0).toFixed(1));
        line.setAttribute("x2", qx.toFixed(1));
        line.setAttribute("y2", qy.toFixed(1));
        line.setAttribute("data-ax", dest.x.toFixed(1));
        line.setAttribute("data-ay", dest.y.toFixed(1));
        hoursG.appendChild(line);
      };
      const drawPill = (box, item, destKey, dest) => {
        const name = (item && item.name) || box.name || "";
        const stat = (item && item.stat) || box.stat || "";
        const bg = document.createElementNS(svgNS, "rect");
        bg.setAttribute("class", "us-drive-hours-bg");
        bg.setAttribute("x", box.x0.toFixed(1));
        bg.setAttribute("y", box.y0.toFixed(1));
        bg.setAttribute("width", box.w.toFixed(1));
        bg.setAttribute("height", box.h.toFixed(1));
        bg.setAttribute("rx", "3");
        const tName = document.createElementNS(svgNS, "text");
        const fs = (box.fs != null) ? box.fs : uPx(PILL_FONT_PX);
        const padY = (box.padY != null) ? box.padY : uPx(4);
        const gap = (box.gap != null) ? box.gap : uPx(3);
        tName.setAttribute("class", "us-drive-hours us-drive-hours-name");
        tName.setAttribute("x", box.cx.toFixed(1));
        tName.setAttribute("y", (box.y0 + padY + fs * 0.82).toFixed(1));
        tName.setAttribute("text-anchor", "middle");
        tName.setAttribute("font-size", fs.toFixed(2));
        tName.setAttribute("data-dest", destKey || "");
        tName.textContent = name;
        const tStat = document.createElementNS(svgNS, "text");
        tStat.setAttribute("class", "us-drive-hours us-drive-hours-stat");
        tStat.setAttribute("x", box.cx.toFixed(1));
        tStat.setAttribute("y", (box.y0 + padY + fs * 0.82 + gap + fs * 0.95).toFixed(1));
        tStat.setAttribute("text-anchor", "middle");
        tStat.setAttribute("font-size", fs.toFixed(2));
        tStat.textContent = stat;
        if (dest) {
          bg.setAttribute("data-ax", dest.x.toFixed(1));
          bg.setAttribute("data-ay", dest.y.toFixed(1));
          tName.setAttribute("data-ax", dest.x.toFixed(1));
          tName.setAttribute("data-ay", dest.y.toFixed(1));
        }
        hoursG.appendChild(bg);
        hoursG.appendChild(tName);
        hoursG.appendChild(tStat);
      };
      const hardOverlap = (box) => {
        if (!inFrame(box)) return true;
        for (const other of placedHours) {
          if (overlapArea(box, other, 1) > 0) return true;
        }
        for (const ch of chromeBoxes()) {
          if (overlapArea(box, ch, 1) > 0) return true;
        }
        return false;
      };
      const placeSingle = (item) => {
        const { dest, name, stat, rt } = item;
        const m = pillMetrics(name, stat);
        if (!dest) return false;
        const obstacles = labelObstacles(null, placedHours.concat(routeBoxes));
        for (const ch of chromeBoxes()) obstacles.push(ch);
        const box = pickAvoidingBox(dest.x, dest.y, dest.r, m.w, m.h, obstacles, { inFrame });
        if (!box || hardOverlap(box)) return false;
        box.name = m.name; box.stat = m.stat; box.w = m.w; box.h = m.h; box.fs = m.fs; box.padY = m.padY; box.gap = m.gap;
        placedHours.push(box);
        bumpV(box.x0, box.y0);
        bumpV(box.x1, box.y1);
        drawLeader(dest, box);
        item.placed = true;
        item.box = box;
        drawPill(box, item, (rt && (rt.slug || rt.id || rt.name)) || "", dest);
        return true;
      };
      const placeColumn = (group, opts) => {
        const rows = group.filter((it) => it.dest).sort((a, b) => a.dest.y - b.dest.y || a.dest.x - b.dest.x);
        if (!rows.length) return false;
        const lineH = uPx(PILL_FONT_PX + 4), padX = uPx(6), padY = uPx(4);
        const fs = uPx(PILL_FONT_PX);
        const w = Math.max.apply(null, rows.map((it) => {
          const t = it.text || ((it.name || "") + " " + (it.stat || ""));
          return t.length * fs * 0.72 + padX * 2;
        }));
        const h = padY * 2 + rows.length * lineH;
        let gx0 = Infinity, gy0 = Infinity, gx1 = -Infinity, gy1 = -Infinity;
        rows.forEach((it) => {
          const d = it.dest;
          gx0 = Math.min(gx0, d.x - d.r); gy0 = Math.min(gy0, d.y - d.r);
          gx1 = Math.max(gx1, d.x + d.r); gy1 = Math.max(gy1, d.y + d.r);
        });
        const gcx = (gx0 + gx1) / 2, gcy = (gy0 + gy1) / 2;
        const [vx, vy, vw, vh] = vbRect();
        const cands = [];
        const addTL = (x, y, pref, side) => {
          let y0 = y;
          const m = 6;
          if (y0 < vy + m) y0 = vy + m;
          if (y0 + h > vy + vh - m) y0 = vy + vh - m - h;
          const box = { x0: x, y0, x1: x + w, y1: y0 + h, w, h, cx: x + w / 2, cy: y0 + h / 2, pref, side };
          if (!inFrame(box)) return;
          cands.push(box);
        };
        for (const gap of [8, 12, 16, 22, 30, 40, 52, 70]) {
          addTL(gx1 + gap, gcy - h / 2, gap, "east");
          addTL(gx0 - gap - w, gcy - h / 2, gap + 2, "west");
          addTL(gcx - w / 2, gy0 - gap - h, gap + 10, "north");
          addTL(gcx - w / 2, gy1 + gap, gap + 10, "south");
        }
        addTL(vx + vw - 8 - w, gcy - h / 2, 90, "east");
        addTL(vx + 8, gcy - h / 2, 95, "west");
        if (opts && opts.scan) {
          const step = 8;
          for (let x = vx + 8; x + w <= vx + vw - 8; x += step) {
            for (let y = vy + 8; y + h <= vy + vh - 8; y += step) {
              const side = (x + w / 2 >= gcx) ? "east" : "west";
              addTL(x, y, Math.hypot(x + w / 2 - gcx, y + h / 2 - gcy), side);
            }
          }
        }
        const destsOnSide = (box, side) => {
          if (side === "east") return rows.every((it) => it.dest.x <= box.x0 + 1);
          if (side === "west") return rows.every((it) => it.dest.x >= box.x1 - 1);
          if (side === "north") return rows.every((it) => it.dest.y >= box.y1 - 1);
          if (side === "south") return rows.every((it) => it.dest.y <= box.y0 + 1);
          return false;
        };
        const scored = cands.map((box) => {
          const blocked = pillBlocked(box);
          const sameSide = destsOnSide(box, box.side);
          const lead = rows.reduce((sum, it) => sum + edgeDistToBox(it.dest.x, it.dest.y, box), 0);
          return { ...box, blocked, score: (blocked ? 1e6 : 0) + (sameSide ? 0 : 250) + lead + box.pref };
        });
        scored.sort((a, b) => a.score - b.score);
        const pick = scored.find((c) => !c.blocked);
        if (!pick) return false;
        rows.forEach((it, i) => {
          const cy = pick.y0 + padY + i * lineH + lineH / 2;
          const box = pillBox(pick.x0 + w / 2, cy, it.text);
          box.x0 = pick.x0; box.x1 = pick.x0 + w; box.w = w; box.cx = pick.x0 + w / 2;
          placedHours.push(box);
          bumpV(box.x0, box.y0);
          bumpV(box.x1, box.y1);
          drawLeader(it.dest, box, box.cy);
          it.placed = true;
          drawPill(box, it.text, (it.rt && (it.rt.slug || it.rt.id || it.rt.name)) || "", it.dest);
        });
        return true;
      };
      const itemsRaw = [];
      for (const rt of labelRoutes) {
        const dest = pinForRoute(rt);
        const hrNum = rt.hr != null ? Number(rt.hr) : (rt.sec / 3600);
        if (!Number.isFinite(hrNum)) continue;
        itemsRaw.push({ rt, dest, hr: hrNum });
      }
      const byPin = new Map();
      for (const it of itemsRaw) {
        const key = it.dest ? "pin:" + it.dest.slug : ("rt:" + (it.rt.slug || it.rt.id || it.rt.name));
        const prev = byPin.get(key);
        if (!prev || it.hr < prev.hr) byPin.set(key, it);
      }
      const items = [];
      byPin.forEach((it) => {
        const name = (it.dest && it.dest.city)
          ? (it.dest.city.short_name || it.dest.city.name || destName(it.rt, it.dest))
          : destName(it.rt, it.dest);
        it.name = name || destName(it.rt, it.dest) || "";
        it.stat = driveStat(it.rt);
        it.text = it.name;
        it.placed = false;
        items.push(it);
      });
      /* Closer dests first. If a pill cannot sit with zero pill/chrome overlap, hide it
         (route and marker stay). Hovering that dest reveals its pill. */
      items.sort((a, b) => (a.hr - b.hr) || ((a.name || "").localeCompare(b.name || "")));
      const hiddenPills = [];
      for (const it of items) {
        if (!placeSingle(it)) hiddenPills.push(it);
      }
      state.driveHiddenPills = hiddenPills;
      state.drivePlacedPills = items.filter((it) => it.placed);
      state.drivePillApi = {
        pillMetrics, pickAvoidingBox, drawLeader, drawPill,
        routeHitsPin, chromeBoxes, labelObstacles, inFrame, hardOverlap,
        placedHours, hiddenPills,
      };

    }
    if (layer.parentNode !== geoG) geoG.appendChild(layer);
    marksG.appendChild(hoursG);
    for (const pin of pins) {
      const circ = pin.group && pin.group.querySelector(".pin");
      const on = pinInDriveSet(pin, highlight);
      if (circ) circ.classList.toggle("in-range", on);
      if (pin.group) {
        let ring = pin.group.querySelector(".pin-range-ring");
        if (on && !ring) {
          const square = pin.shape === "square" || pin.metroMerged;
          ring = document.createElementNS(svgNS, square ? "rect" : "circle");
          ring.setAttribute("class", "pin-range-ring");
          const rr = pin.r + 2.6;
          if (square) {
            ring.setAttribute("x", (pin.x - rr).toFixed(1));
            ring.setAttribute("y", (pin.y - rr).toFixed(1));
            ring.setAttribute("width", (rr * 2).toFixed(1));
            ring.setAttribute("height", (rr * 2).toFixed(1));
            ring.setAttribute("rx", Math.max(2.4, rr * 0.28).toFixed(1));
            ring.setAttribute("ry", Math.max(2.4, rr * 0.28).toFixed(1));
          } else {
            ring.setAttribute("cx", pin.x.toFixed(1));
            ring.setAttribute("cy", pin.y.toFixed(1));
            ring.setAttribute("r", String(rr));
          }
          pin.group.insertBefore(ring, pin.group.firstChild);
        } else if (ring && !on) {
          ring.remove();
        }
      }
    }
    if (typeof applyMapTransform === "function") applyMapTransform();
    const origin = pins.find((p) => driveOriginSlugsForPin(p).some((sl) => (state.usMapHoverSlugs || []).indexOf(sl) >= 0))
      || pins.find((p) => p.sel);
    raiseFocusPins(origin);
  }
  drawDriveLayer();

  const clearRevealedPill = () => {
    svg.querySelectorAll(".us-drive-hours-reveal").forEach((el) => el.remove());
  };
  const destItemForPin = (pin) => {
    const api = state.drivePillApi;
    const hit = (it) => {
      if (!it || !it.dest || !pin) return false;
      if (it.dest === pin) return true;
      return !!(api && api.routeHitsPin && api.routeHitsPin(it.rt, pin));
    };
    return (state.driveHiddenPills || []).find(hit) || (state.drivePlacedPills || []).find(hit) || null;
  };
  const isCurrentDriveDest = (pin) => {
    if (!state.usMapHoverSlug || !pin) return false;
    /* A pin that is itself an origin is never "just a dest" of the current hover. */
    if (driveOriginSlugsForPin(pin).length) return false;
    return !!destItemForPin(pin);
  };
  const revealHiddenPill = (pin) => {
    clearRevealedPill();
    const api = state.drivePillApi;
    if (!api) return;
    const item = (state.driveHiddenPills || []).find((it) => destItemForPin(pin) === it) || destItemForPin(pin);
    if (!item || !item.dest || item.placed) return;
    const m = api.pillMetrics(item.name, item.stat);
    const obstacles = api.labelObstacles(null, (state.drivePlacedPills || []).map((it) => it.box).filter(Boolean));
    let box = api.pickAvoidingBox(item.dest.x, item.dest.y, item.dest.r, m.w, m.h, obstacles, { inFrame: api.inFrame });
    if (!box) box = {
      x0: item.dest.x + item.dest.r + 4, y0: item.dest.y - m.h / 2,
      x1: item.dest.x + item.dest.r + 4 + m.w, y1: item.dest.y + m.h / 2,
      w: m.w, h: m.h, cx: item.dest.x + item.dest.r + 4 + m.w / 2, cy: item.dest.y,
    };
    box.name = m.name; box.stat = m.stat; box.w = m.w; box.h = m.h; box.fs = m.fs; box.padY = m.padY; box.gap = m.gap;
    const hoursG = svg.querySelector(".us-drive-hours-layer");
    const before = hoursG ? hoursG.childElementCount : 0;
    api.drawLeader(item.dest, box);
    api.drawPill(box, item, (item.rt && (item.rt.slug || item.rt.id || item.rt.name)) || "", item.dest);
    if (hoursG) {
      [...hoursG.children].slice(before).forEach((el) => el.classList.add("us-drive-hours-reveal"));
    }
  };
  const _showHoverDrive = showHover;
  showHover = (pin) => {
    if (state._driveHideTimer) { clearTimeout(state._driveHideTimer); state._driveHideTimer = null; }
    const slugs = driveOriginSlugsForPin(pin);
    const key = slugs.join(",");
    /* A new origin always resets to that origin's dests (Tampa, then Orlando). */
    if (key) {
      clearRevealedPill();
      _showHoverDrive(pin);
      if (state.usMapHoverSlug !== key) {
        state.usMapHoverSlug = key;
        state.usMapHoverSlugs = slugs;
        drawDriveLayer();
      } else {
        relayoutFocusLabel(pin);
        raiseFocusPins(pin);
      }
      return;
    }
    if (isCurrentDriveDest(pin)) {
      revealHiddenPill(pin);
      return;
    }
    clearRevealedPill();
    _showHoverDrive(pin);
    if (state.usMapHoverSlug) {
      state.usMapHoverSlug = null;
      state.usMapHoverSlugs = null;
      drawDriveLayer();
    }
    relayoutFocusLabel(pin);
    raiseFocusPins(pin);
  };
  const _hideHoverDrive = hideHover;
  hideHover = (pin, force) => {
    _hideHoverDrive(pin, force);
    clearRevealedPill();
    if (force) {
      if (state._driveHideTimer) { clearTimeout(state._driveHideTimer); state._driveHideTimer = null; }
      clearHoverName();
      if (state.usMapHoverSlug) {
        state.usMapHoverSlug = null;
        state.usMapHoverSlugs = null;
        drawDriveLayer();
      }
      return;
    }
    if (pinnedHover) return;
    if (state._driveHideTimer) clearTimeout(state._driveHideTimer);
    state._driveHideTimer = setTimeout(() => {
      state._driveHideTimer = null;
      clearHoverName();
      if (state.usMapHoverSlug) {
        state.usMapHoverSlug = null;
        state.usMapHoverSlugs = null;
        drawDriveLayer();
      }
    }, 180);
  };

  /* Color meaning lives in the hover card and the (i) note, not a map legend. */
  const sizeHits = () => {
    const w = svg.getBoundingClientRect().width || W;
    const r = Math.max(10, (14 * W) / w);
    for (const pin of pins) {
      if (pin.hit) pin.hit.setAttribute("r", r.toFixed(2));
    }
  };
  sizeHits();
  if (typeof ResizeObserver === "function") {
    if (host._hitRO) host._hitRO.disconnect();
    const ro = new ResizeObserver(sizeHits);
    ro.observe(svg);
    host._hitRO = ro;
  }
}

function buildChips() {
  const host = $("#chips");
  host.innerHTML = "";
  for (const city of state.cities) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "chip" + (city.slug === state.selected ? " selected" : "");
    b.setAttribute("aria-pressed", city.slug === state.selected ? "true" : "false");
    b.textContent = city.short_name;
    b.addEventListener("click", () => selectCity(city.slug, { fromPicker: true }));
    host.appendChild(b);
  }
}

function pendingOr(value, formatted) {
  if (value == null || value === "") return { text: "pending", cls: "pending" };
  return { text: formatted, cls: "" };
}


const STAGE_BANDS = [
  { key: "innovators", from: 0, to: 0.025, title: "Innovators stage", color: "var(--stage-innovators)" },
  { key: "early-adopters", from: 0.025, to: 0.16, title: "Early adopters stage", color: "var(--stage-early-adopters)" },
  { key: "early-majority", from: 0.16, to: 0.50, title: "Early majority stage", color: "var(--stage-early-majority)" },
  { key: "late-majority", from: 0.50, to: 0.84, title: "Late majority stage", color: "var(--stage-late-majority)" },
  { key: "laggards", from: 0.84, to: 1, title: "Laggards stage", color: "var(--stage-laggards)" },
];

const COUNT_MARKS = [
  { p: 0.025, title: "innovators" },
  { p: 0.135, title: "early adopters" },
  { p: 0.16,  title: "chasm" },
  { p: 0.34,  title: "early majority" },
  { p: 0.50,  title: "early mass adoption" },
  { p: 0.84,  title: "late majority" },
  { p: 0.99,  title: "laggards (99%)" },
];

const RANK_SOURCE = "Source: Census Vintage 2025 population estimates, 1 July 2025. City ranks are incorporated places. Metro ranks are metropolitan area population.";
const RANK_SOURCE_URL = "https://www.census.gov/data/datasets/time-series/demo/popest/2020s-total-metro-and-micro-statistical-areas.html";
const PLACE_POP = {"Alameda": 76876, "Albany": 19195, "Austin": 1002632, "Belmont": 28752, "Benbrook": 24279, "Berkeley": 121911, "Burlingame": 31929, "Campbell": 42490, "Carrollton": 134562, "Coral Gables": 49578, "Cupertino": 58333, "Dallas": 1329491, "Daly City": 101261, "Doral": 81634, "East Palo Alto": 28872, "El Cerrito": 26121, "Farmers Branch": 38320, "Fort Worth": 1028117, "Foster City": 32411, "Fremont": 226442, "Haltom City": 45542, "Hayward": 157113, "Hialeah": 230968, "Houston": 2397315, "Irving": 257076, "Los Altos": 30965, "Los Gatos": 32576, "Manor": 23070, "Menlo Park": 32713, "Miami": 489812, "Millbrae": 22869, "Milpitas": 78596, "Mountain View": 85438, "Newark": 47895, "North Richland Hills": 70843, "Oakland": 440838, "Orlando": 333888, "Pacifica": 36890, "Palo Alto": 67609, "Pflugerville": 68316, "Redwood City": 82178, "Richardson": 118542, "Richmond": 114861, "Saginaw": 26706, "San Antonio": 1548422, "San Bruno": 42305, "San Carlos": 29261, "San Francisco": 826079, "San Jose": 989814, "San Leandro": 85353, "San Mateo": 103337, "Santa Clara": 133446, "Saratoga": 30418, "South San Francisco": 64941, "Sunnyvale": 156577, "Sweetwater": 20828, "Tampa": 413554, "Union City": 65282, "University Park": 25323, "Watauga": 22981};

function stageColorAt(p) {
  for (const b of STAGE_BANDS) {
    if (p < b.to || b.to === 1) return b.color;
  }
  return STAGE_BANDS[STAGE_BANDS.length - 1].color;
}

function stageAtPct(pct) {
  if (pct == null || Number.isNaN(Number(pct))) return null;
  const p = Number(pct) / 100;
  for (const b of STAGE_BANDS) {
    if (p < b.to || b.to === 1) return b;
  }
  return STAGE_BANDS[STAGE_BANDS.length - 1];
}

function svgEl(tag, attrs) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v != null && v !== false) el.setAttribute(k, String(v));
  }
  return el;
}

function renderStageCounts(city) {
  const host = document.getElementById("sat-info-counts");
  if (!host) return;
  host.innerHTML = "";
  const goal = city && city.douma_goal != null && !Number.isNaN(Number(city.douma_goal))
    ? Number(city.douma_goal) : null;
  for (const mk of COUNT_MARKS) {
    const li = document.createElement("li");
    const t = document.createElement("span");
    t.className = "c-title";
    t.textContent = mk.title;
    const c = document.createElement("span");
    c.className = "c-count";
    c.textContent = goal == null ? "n/a" : `${fmtInt(Math.round(goal * mk.p))} robotaxis`;
    li.appendChild(t);
    li.appendChild(c);
    host.appendChild(li);
  }
}

function renderSatSpark(city) {
  /* Mini card S-curve removed (16:52). Keep the stage name only. */
  const st = stageAtPct(city && city.pct_of_goal);
  for (const id of ["sat-spark-stage", "full-sat-stage"]) {
    const stageEl = document.getElementById(id);
    if (!stageEl) continue;
    if (!st) {
      stageEl.textContent = "stage n/a";
      stageEl.className = "sat-stage-label na";
      stageEl.style.color = "";
    } else {
      stageEl.textContent = st.title;
      stageEl.className = "sat-stage-label";
      stageEl.style.color = st.color;
    }
  }
}

function ordinal(n) {
  const v = Math.abs(Number(n));
  const m100 = v % 100, m10 = v % 10;
  const suf = (m100 >= 11 && m100 <= 13) ? "th" : m10 === 1 ? "st" : m10 === 2 ? "nd" : m10 === 3 ? "rd" : "th";
  return `${Number(n)}${suf}`;
}

function parseRankLabel(raw) {
  const text = (raw || "").trim();
  const extraM = text.match(/\+(\d+)\s*$/);
  const extra = extraM ? Number(extraM[1]) : 0;
  const body = extraM ? text.slice(0, extraM.index).trim() : text;
  const parts = [];
  const re = /#(\d+)(?:\s+([^/#]+?))?(?=\s*\/|$)/g;
  let m;
  while ((m = re.exec(body))) {
    parts.push({ rank: Number(m[1]), name: (m[2] || "").trim() || null });
  }
  return { parts, extra };
}

function setRankExplainerText(expEl, text) {
  /* Keep the (i) button glued to the last word so it never wraps alone. */
  if (!expEl) return;
  const parent = expEl.parentElement;
  if (!parent) {
    expEl.textContent = text || "";
    return;
  }
  let keep = parent.querySelector(":scope > .rank-keep");
  const btn = parent.querySelector(":scope > .sat-info-btn")
    || (keep && keep.querySelector(":scope > .sat-info-btn"));
  const pop = parent.querySelector(":scope > .sat-info-pop")
    || (keep && keep.querySelector(":scope > .sat-info-pop"));
  if (!keep) {
    keep = document.createElement("span");
    keep.className = "rank-keep";
    const last = document.createElement("span");
    last.className = "rank-last";
    keep.appendChild(last);
    if (btn) keep.appendChild(btn);
    if (pop) keep.appendChild(pop);
    parent.appendChild(keep);
  }
  const lastEl = keep.querySelector(".rank-last");
  const raw = String(text || "").trim();
  if (!raw) {
    expEl.textContent = "";
    if (lastEl) lastEl.textContent = "";
    return;
  }
  /* A trailing "(San Jose)" stays with the (i), not just the last token. */
  const paren = raw.match(/^(.*?)(\s+)(\([^)]*\))$/);
  let lead, last;
  if (paren) {
    lead = paren[1].trim();
    last = paren[3];
  } else {
    const words = raw.split(/\s+/);
    last = words.pop();
    lead = words.join(" ");
  }
  expEl.textContent = lead;
  if (lastEl) lastEl.textContent = last;
}

function metroFor(city) {
  if (!city || city.metro_rank == null || Number.isNaN(Number(city.metro_rank))) return null;
  const pop = city.metro_pop == null ? null : Number(city.metro_pop);
  return {
    rank: Number(city.metro_rank),
    name: city.metro_name || "",
    pop: (pop != null && !Number.isNaN(pop)) ? pop : null,
    note: city.metro_note || "",
  };
}

function cityMetroParts(city) {
  const parsed = parseRankLabel(city && city.rank_label);
  const metro = metroFor(city);
  const cityPart = parsed.parts.length ? `City #${parsed.parts[0].rank}` : "City n/a";
  const metroPart = metro ? `Metro #${metro.rank}` : "Metro n/a";
  return {
    parsed,
    metro,
    cityPart,
    metroPart,
    visible: `${cityPart} · ${metroPart}`,
  };
}

function rankTipText(city, parsed) {
  const size = rankSizeLine(city, parsed);
  const metro = metroFor(city);
  let metroLine = "Metro rank n/a.";
  if (metro) {
    const popBit = metro.pop != null ? `, population ${metro.pop.toLocaleString("en-US")}` : "";
    const nameBit = metro.name ? `${metro.name} ` : "";
    metroLine = `Metro rank is the ${nameBit}metro (#${metro.rank}${popBit}).`;
    if (metro.note) metroLine += ` ${metro.note}`;
  }
  return `${size} ${metroLine} ${RANK_SOURCE} ${RANK_SOURCE_URL}`.replace(/\s+/g, " ").trim();
}

function applyRankLine(city, ids) {
  const line = document.getElementById(ids.lineId);
  const ordEl = document.getElementById(ids.ordId);
  const expEl = document.getElementById(ids.expId);
  const info = document.getElementById(ids.infoId);
  if (!ordEl || !expEl) return;
  const parts = cityMetroParts(city);
  const tip = rankTipText(city, parts.parsed);
  if (!parts.parsed.parts.length && !parts.metro) {
    ordEl.textContent = "n/a";
    setRankExplainerText(expEl, "");
    if (line) {
      line.removeAttribute("title");
      line.setAttribute("aria-label", "City rank n/a");
    }
    if (info) info.textContent = `${RANK_SOURCE} ${RANK_SOURCE_URL}`;
    return;
  }
  ordEl.textContent = `${parts.cityPart} ·`;
  setRankExplainerText(expEl, parts.metroPart);
  if (line) {
    line.setAttribute("title", tip);
    line.setAttribute("aria-label", `${parts.visible}. ${tip}`);
  }
  if (info) info.textContent = tip;
}

function renderRankLine(city) {
  applyRankLine(city, {
    lineId: "rank-line",
    ordId: "stat-rank",
    expId: "rank-explainer",
    infoId: "rank-info-text",
  });
}

function rankSizeLine(city, parsed) {
  const parts = (parsed && parsed.parts) || [];
  if (parts.length > 1) {
    const bits = parts.map((p) => `${p.name || city.short_name} #${p.rank}`);
    return bits.join(", ") + ".";
  }
  const who = (parts[0] && parts[0].name) || city.short_name || city.name;
  const pop = PLACE_POP[who];
  if (pop != null) {
    return `Population ${pop.toLocaleString("en-US")}.`;
  }
  if (parts[0]) {
    return `${who} is the ${ordinal(parts[0].rank)}-largest U.S. incorporated place.`;
  }
  return "";
}



const infoPops = [];

function closeAllInfoPops(except) {
  for (const item of infoPops) {
    if (item === except) continue;
    item.pinned = false;
    item.sync(false);
  }
}

const INFO_POP_BUFFER_PX = 14;
const INFO_POP_CLOSE_MS = 300;

function pointInInflated(x, y, el, buffer) {
  if (!el || el.hidden) return false;
  const r = el.getBoundingClientRect();
  return x >= r.left - buffer && x <= r.right + buffer && y >= r.top - buffer && y <= r.bottom + buffer;
}

function pointerInInfoItem(x, y, item) {
  if (pointInInflated(x, y, item.btn, INFO_POP_BUFFER_PX)) return true;
  if (item.btn.getAttribute("aria-expanded") === "true" && pointInInflated(x, y, item.pop, INFO_POP_BUFFER_PX)) return true;
  return false;
}

function bindInfoPopovers() {
  if (bindInfoPopovers.bound) return;
  bindInfoPopovers.bound = true;
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    const popOpen = typeof infoPops !== "undefined" && infoPops.some((item) => item.btn && item.btn.getAttribute("aria-expanded") === "true");
    if (popOpen) {
      closeAllInfoPops();
      e.preventDefault();
      return;
    }
    if (document.body.classList.contains("map-expand-open")) {
      closeMapExpand();
      e.preventDefault();
    }
  });
  document.addEventListener("pointerdown", (e) => {
    const hit = infoPops.some((item) => item.btn.contains(e.target) || item.pop.contains(e.target));
    if (!hit) closeAllInfoPops();
  });
  document.addEventListener("pointermove", (e) => {
    for (const item of infoPops) {
      if (typeof item.onPointerMove === "function") item.onPointerMove(e);
    }
  });
}

function clearInfoPopoverClamp(pop) {
  if (!pop) return;
  if (pop._noconcealHome) {
    restoreNoconcealPop(pop);
    requestAnimationFrame(syncCompactMapHeight);
    return;
  }
  pop.style.position = "";
  pop.style.left = "";
  pop.style.right = "";
  pop.style.top = "";
  pop.style.bottom = "";
  pop.style.maxWidth = "";
  pop.style.width = "";
  pop.style.transform = "";
  pop.style.zIndex = "";
  pop.style.whiteSpace = "";
  pop.style.overflowWrap = "";
  pop.style.wordWrap = "";
  pop.style.maxHeight = "";
  pop.style.overflowY = "";
}

function infoPopoverEdges(btn) {
  const pad = 8;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let minL = pad, minT = pad, maxR = vw - pad, maxB = vh - pad;
  const box = btn.closest(".panel, .card-pane, .full-card-view, .us-map-frame, .map-expand-frame, .growth-wrap, .wrap");
  if (box) {
    const r = box.getBoundingClientRect();
    minL = Math.max(minL, r.left + pad);
    minT = Math.max(minT, r.top + pad);
    maxR = Math.min(maxR, r.right - pad);
    maxB = Math.min(maxB, r.bottom - pad);
  }
  if (maxR - minL < 120) {
    minL = pad;
    maxR = vw - pad;
  }
  if (maxB - minT < 80) {
    minT = pad;
    maxB = vh - pad;
  }
  return { minL, minT, maxR, maxB };
}

function restoreNoconcealPop(pop) {
  if (!pop || !pop._noconcealHome) return;
  const home = pop._noconcealHome;
  if (home.next && home.next.parentNode === home.parent) {
    home.parent.insertBefore(pop, home.next);
  } else if (home.parent) {
    home.parent.appendChild(pop);
  }
  pop._noconcealHome = null;
  pop.style.position = "";
  pop.style.left = "";
  pop.style.right = "";
  pop.style.top = "";
  pop.style.width = "";
  pop.style.maxWidth = "";
  pop.style.maxHeight = "";
  pop.style.margin = "";
  pop.style.zIndex = "";
  pop.style.boxShadow = "";
}

function closeInfoPop(pop) {
  const item = (infoPops || []).find((it) => it.pop === pop);
  if (!item) return;
  item.pinned = false;
  if (item.sync) item.sync(false);
}

function ensureInfoPopClose(pop) {
  let btn = pop.querySelector(":scope > .sat-info-pop-close");
  if (!btn) {
    btn = document.createElement("button");
    btn.type = "button";
    btn.className = "sat-info-pop-close";
    btn.setAttribute("aria-label", "Close");
    btn.textContent = "×";
    pop.insertBefore(btn, pop.firstChild);
  }
  btn.onclick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    closeInfoPop(pop);
  };
}

function showNoconcealPop(btn, pop) {
  ensureInfoPopClose(pop);
  const compact = btn.closest("#compact-card");
  const pane = compact && compact.querySelector(":scope > .card-pane");
  const desktop = window.innerWidth > 800;
  /* Desktop compact card: overlay the map pane, never the stats, Expand,
     the city tiles, or the S-curve. 390 keeps in-flow growth (panel can
     stretch while open; closed sizes stay locked and equal). */
  if (compact && pane && desktop) {
    if (!pop._noconcealHome) {
      pop._noconcealHome = { parent: pop.parentElement, next: pop.nextSibling };
    }
    if (pop.parentElement !== pane) pane.appendChild(pop);
    pop.style.position = "absolute";
    pop.style.left = "12px";
    pop.style.right = "auto";
    pop.style.top = "64px"; /* below the map camera buttons */
    pop.style.bottom = "auto";
    pop.style.transform = "none";
    pop.style.width = "min(340px, calc(100% - 24px))";
    pop.style.maxWidth = "min(340px, calc(100% - 24px))";
    pop.style.maxHeight = "calc(100% - 76px)";
    pop.style.overflowY = "auto";
    pop.style.margin = "0";
    pop.style.zIndex = "40";
    pop.style.boxShadow = "0 8px 24px rgba(0,0,0,0.35)";
    return;
  }
  const chartWrap = btn.closest(".growth-chart-wrap, .growth-chart-frame, .growth-chart-stack");
  if (chartWrap) {
    if (!pop._noconcealHome) {
      pop._noconcealHome = { parent: pop.parentElement, next: pop.nextSibling };
    }
    const host = (chartWrap.classList.contains("growth-chart-stack") && chartWrap)
      || chartWrap.querySelector(".growth-chart-stack")
      || chartWrap;
    if (pop.parentElement !== host) host.appendChild(pop);
    pop.style.position = "static";
    pop.style.left = "auto";
    pop.style.right = "auto";
    pop.style.top = "auto";
    pop.style.bottom = "auto";
    pop.style.transform = "none";
    pop.style.width = "auto";
    pop.style.maxWidth = "100%";
    pop.style.maxHeight = "none";
    pop.style.overflowY = "";
    pop.style.margin = "10px 8px 8px";
    pop.style.zIndex = "4";
    pop.style.boxShadow = "none";
    return;
  }
  const panel = btn.closest(".panel");
  if (panel && pop.parentElement !== panel) {
    if (!pop._noconcealHome) {
      pop._noconcealHome = { parent: pop.parentElement, next: pop.nextSibling };
    }
    panel.appendChild(pop);
  }
  pop.style.position = "static";
  pop.style.left = "auto";
  pop.style.right = "auto";
  pop.style.top = "auto";
  pop.style.bottom = "auto";
  pop.style.transform = "none";
  pop.style.width = "100%";
  pop.style.maxWidth = "100%";
  pop.style.maxHeight = "none";
  pop.style.overflowY = "";
  pop.style.margin = "10px 0 0";
  pop.style.zIndex = "1";
  pop.style.boxShadow = "none";
  requestAnimationFrame(syncCompactMapHeight);
}

function clampInfoPopover(btn, pop) {
  if (!btn || !pop || pop.hidden) return;
  /* The map (i) is laid out in CSS so it fits with no inner scroll.
     Do not clamp it to the generic 320px scrolling popover. */
  if (pop.id === "overview-info-pop") {
    if (typeof clearInfoPopoverClamp === "function") clearInfoPopoverClamp(pop);
    return;
  }
  if (pop.getAttribute("data-noconceal") === "1") {
    showNoconcealPop(btn, pop);
    return;
  }
  /* 390 compact stats: same in-flow placement as noconceal pops, so the
     panel can grow. 1024/1280 keep the existing fixed pop near the button. */
  if (window.innerWidth <= 800 && btn.closest("#compact-card") && btn.closest(".panel")) {
    showNoconcealPop(btn, pop);
    return;
  }
  pop.style.position = "fixed";
  pop.style.right = "auto";
  pop.style.bottom = "auto";
  pop.style.transform = "none";
  pop.style.zIndex = "80";
  pop.style.whiteSpace = "normal";
  pop.style.overflowWrap = "anywhere";
  pop.style.wordWrap = "break-word";
  pop.style.boxSizing = "border-box";
  const edge = infoPopoverEdges(btn);
  const maxW = Math.max(160, Math.min(320, edge.maxR - edge.minL));
  pop.style.maxWidth = `${Math.round(maxW)}px`;
  pop.style.width = `${Math.round(maxW)}px`;
  pop.style.left = "0px";
  pop.style.top = "0px";
  const br = btn.getBoundingClientRect();
  const pr = pop.getBoundingClientRect();
  const width = Math.min(pr.width, maxW);
  let left = br.left;
  if (left + width > edge.maxR) left = edge.maxR - width;
  if (left < edge.minL) left = edge.minL;
  let top = br.bottom + 8;
  let height = pop.getBoundingClientRect().height;
  const room = Math.max(80, edge.maxB - edge.minT);
  if (height > room) {
    pop.style.maxHeight = `${Math.round(room)}px`;
    pop.style.overflowY = "auto";
    height = Math.min(height, room);
  } else {
    pop.style.maxHeight = "";
    pop.style.overflowY = "";
  }
  if (top + height > edge.maxB) {
    const above = br.top - 8 - height;
    top = above >= edge.minT ? above : Math.max(edge.minT, edge.maxB - height);
  }
  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(top)}px`;
}

function reclampOpenInfoPops() {
  if (!Array.isArray(infoPops)) return;
  for (const item of infoPops) {
    if (item && item.pop && !item.pop.hidden) clampInfoPopover(item.btn, item.pop);
  }
}
if (!window.__infoPopClampBound) {
  window.__infoPopClampBound = true;
  window.addEventListener("resize", reclampOpenInfoPops);
  window.addEventListener("scroll", reclampOpenInfoPops, true);
}

function setupInfoButton(btnId, popId) {
  const btn = document.getElementById(btnId);
  const pop = document.getElementById(popId);
  if (!btn || !pop || btn.dataset.bound) return;
  btn.dataset.bound = "1";
  bindInfoPopovers();
  const item = { btn, pop, pinned: false, sync: null, lastPtr: null, onPointerMove: null };
  const desktopHover = () => window.matchMedia("(hover: hover) and (pointer: fine)").matches;
  let closeTimer = null;
  const sync = (open) => {
    btn.setAttribute("aria-expanded", open ? "true" : "false");
    pop.hidden = !open;
    if (open) {
      requestAnimationFrame(() => {
        clampInfoPopover(btn, pop);
        syncCompactMapHeight();
      });
    } else {
      clearInfoPopoverClamp(pop);
      requestAnimationFrame(syncCompactMapHeight);
    }
  };
  item.sync = sync;
  infoPops.push(item);
  const cancelClose = () => { if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; } };
  const openNow = () => {
    cancelClose();
    closeAllInfoPops(item);
    sync(true);
  };
  const scheduleClose = () => {
    if (item.pinned || closeTimer) return;
    closeTimer = setTimeout(() => {
      closeTimer = null;
      if (item.pinned) return;
      const pt = item.lastPtr;
      if (pt && pointerInInfoItem(pt.x, pt.y, item)) return;
      const active = document.activeElement;
      if (active === btn || pop.contains(active)) return;
      sync(false);
    }, INFO_POP_CLOSE_MS);
  };
  item.onPointerMove = (e) => {
    item.lastPtr = { x: e.clientX, y: e.clientY };
    if (pop.hidden || item.pinned || !desktopHover()) return;
    if (pointerInInfoItem(e.clientX, e.clientY, item)) cancelClose();
    else scheduleClose();
  };
  const togglePinned = (e) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    if (item.pinned) { item.pinned = false; sync(false); }
    else { item.pinned = true; openNow(); }
  };
  let openedByPointer = false;
  btn.addEventListener("pointerdown", (e) => {
    /* Keep document-level close from racing the toggle, and mark the gesture. */
    e.stopPropagation();
  });
  btn.addEventListener("pointerup", (e) => {
    if (e.button != null && e.button !== 0) return;
    openedByPointer = true;
    togglePinned(e);
    setTimeout(() => { openedByPointer = false; }, 50);
  });
  btn.addEventListener("click", (e) => {
    if (openedByPointer) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    togglePinned(e);
  });
  btn.addEventListener("focus", () => { if (desktopHover()) openNow(); });
  btn.addEventListener("blur", () => { if (!item.pinned) scheduleClose(); });
  btn.addEventListener("pointerenter", () => { if (desktopHover()) openNow(); });
}

function setupSatInfo() {
  setupInfoButton("btn-sat-info", "sat-info-pop");
}


const AS_OF = new Date(2026, 10, 29);

function firstSpottedDate(city) {
  if (window.growthModel && typeof window.growthModel.paramsFor === "function") {
    const p = window.growthModel.paramsFor(city.slug);
    const pts = ((p && p.points) || []).filter((x) => x.in_service != null && x.date);
    pts.sort((a, b) => String(a.date).localeCompare(String(b.date)));
    if (pts[0]) {
      const d = new Date(pts[0].date + "T00:00:00");
      if (!Number.isNaN(d.getTime())) return d;
    }
  }
  return null;
}


function trioClass(na) {
  return "headline-num trio-num" + (na ? " na" : "");
}

function isNaGrowthText(text) {
  const s = String(text || "").trim();
  return !s || s === "n/a" || s.startsWith("growth n/a") || /^n\/a\b/i.test(s);
}

function setTrioGrowth(el, text, flag) {
  if (!el) return;
  const na = isNaGrowthText(text);
  el.className = trioClass(na);
  el.textContent = "";
  const attachRateInfo = (parent, flag, withMark) => {
    const why = typeof flag === "string" ? flag : (flag.reason || flag.title || "About this growth rate");
    const flagEl = document.createElement("span");
    flagEl.className = "trio-rate-flag";
    flagEl.title = why;
    if (withMark) {
      const mark = document.createElement("span");
      mark.className = "trio-rate-flag-mark";
      mark.setAttribute("aria-hidden", "true");
      mark.textContent = "▲";
      flagEl.appendChild(mark);
    }
    const info = document.createElement("button");
    info.type = "button";
    info.className = "sat-info-btn trio-rate-info";
    info.textContent = "i";
    info.title = why;
    info.setAttribute("aria-label", why);
    const isFull = !!(el.id && el.id.startsWith("full-"));
    const popId = isFull ? "full-growth-info-pop" : "growth-info-pop";
    const btnId = isFull ? "full-btn-growth-info" : "btn-growth-info";
    info.setAttribute("aria-controls", popId);
    info.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const src = document.getElementById(btnId);
      if (src) src.click();
    });
    flagEl.appendChild(info);
    parent.appendChild(flagEl);
  };
  if (na) {
    const label = (text && String(text).startsWith("growth n/a")) ? text : (text === "n/a" || !text ? "n/a" : String(text));
    el.textContent = label;
    return;
  }
  const m = String(text).match(/^(\d+(?:\.\d+)?)(%?)(\/wk)(.*)$/);
  if (!m) {
    el.textContent = text;
    return;
  }
  const core = document.createElement("span");
  core.className = "trio-rate-core";
  core.appendChild(document.createTextNode(m[1] + (m[2] || "%")));
  const unit = document.createElement("span");
  unit.className = "trio-unit";
  const extra = (m[4] || "").trim();
  const useEst = !!(flag && (flag.est || flag === true)) || /\best\.?\b/i.test(extra);
  unit.textContent = useEst ? "/wk est." : "/wk";
  core.appendChild(unit);
  /* The tile already has one (i) in the top-right; do not add a second
     (i) or ▲ on the value (that would throw the number off-center). */
  el.appendChild(core);
}

function setTrioWeek(el, wk) {
  if (!el) return;
  const na = wk == null;
  el.className = trioClass(na);
  el.textContent = "";
  if (na) {
    el.textContent = "n/a";
    return;
  }
  el.appendChild(document.createTextNode(String(wk)));
  const unit = document.createElement("span");
  unit.className = "trio-unit";
  unit.textContent = "wk";
  el.appendChild(unit);
}

function weekSinceSpotted(city) {
  const d0 = firstSpottedDate(city);
  if (!d0) return null;
  const days = (AS_OF - d0) / 86400000;
  if (days < 0 || !Number.isFinite(days)) return null;
  return Math.floor(days / 7) + 1;
}

function naGrowthText(city) {
  if (window.growthModel && typeof window.growthModel.growthNaLabel === "function") {
    const rec = window.growthModel.rec && window.growthModel.rec(city && city.slug);
    return window.growthModel.growthNaLabel(rec || city);
  }
  const n = ((city && city.points) || []).filter((p) => p.in_service != null).length;
  if (!city || city.robotaxis == null || n === 0) return "growth n/a: no published in-service count";
  return "growth n/a: not enough weekly counts";
}

function observedWeeklyLabel(city) {
  if (window.growthModel && typeof window.growthModel.cardGrowthDisplay === "function") {
    return window.growthModel.cardGrowthDisplay(city);
  }
  const pts = ((city && city.points) || []).filter((p) => p.in_service != null);
  const n = pts.length;
  let span = 0;
  if (n >= 2 && pts[0].date && pts[n - 1].date) {
    const a = new Date(pts[0].date), b = new Date(pts[n - 1].date);
    if (!Number.isNaN(a) && !Number.isNaN(b)) span = Math.abs(b - a) / 86400000;
  }
  if (city.weekly_fleet_growth == null || n < 2 || span < 6.5) {
    const why = !city || city.robotaxis == null || n === 0
      ? "Growth rate n/a: no published in-service count."
      : "Growth rate n/a: not enough weekly counts. A rate needs at least two published in-service counts about a week apart.";
    return { text: "n/a", na: true, observed: false, weekly: null, flag: { reason: why, mark: false } };
  }
  const pct = city.weekly_fleet_growth * 100;
  const text = `${pct.toFixed(1)}%/wk`;
  return { text, na: false, observed: true, weekly: city.weekly_fleet_growth, flag: null };
}

function rankLineText(city) {
  const parts = cityMetroParts(city);
  if (!parts.parsed.parts.length && !parts.metro) {
    return { ordinal: "n/a", explainer: "", tip: "City rank n/a", line: "City n/a · Metro n/a" };
  }
  return {
    ordinal: parts.cityPart,
    explainer: parts.metroPart,
    tip: rankTipText(city, parts.parsed),
    primary: parts.parsed.parts[0] || null,
    line: parts.visible,
  };
}

function tileGrowthLabel(city) {
  const rec = observedWeeklyLabel(city);
  return { text: rec.na ? "n/a" : rec.text, na: !!rec.na };
}

function renderCityTiles() {
  const host = document.getElementById("city-tiles");
  if (!host || !state.cities) return;
  host.innerHTML = "";
  const cities = state.cities.slice().sort((a, b) => {
    const av = a.pct_of_goal, bv = b.pct_of_goal;
    if (av == null && bv == null) return 0;
    if (av == null) return 1;
    if (bv == null) return -1;
    return bv - av;
  });
  for (const city of cities) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "city-tile" + (city.slug === state.selected ? " is-selected" : "");
    b.setAttribute("aria-pressed", city.slug === state.selected ? "true" : "false");
    const left = document.createElement("div");
    left.className = "t-left";
    const name = document.createElement("div");
    name.className = "t-name";
    name.textContent = city.short_name || city.name;
    const rank = document.createElement("div");
    rank.className = "t-rank";
    const rl = rankLineText(city);
    rank.textContent = rl.line;
    rank.title = rl.tip;
    left.append(name, rank);
    const right = document.createElement("div");
    right.className = "t-right";
    const sat = document.createElement("div");
    sat.className = "t-sat";
    sat.textContent = fmtPctWhole(city.pct_of_goal) || "n/a";
    const rate = document.createElement("div");
    const g = tileGrowthLabel(city);
    rate.className = "t-rate" + (g.na ? " na" : "");
    rate.textContent = g.text;
    right.append(sat, rate);
    b.append(left, right);
    b.addEventListener("click", () => {
      selectCity(city.slug, { fromPicker: true, scrollToCard: true });
    });
    host.appendChild(b);
  }
}





function setupExplainerLink() {
  const a = document.getElementById("stage-explainer-link");
  if (!a || a.dataset.bound) return;
  a.dataset.bound = "1";
  a.addEventListener("click", (e) => {
    const slug = state.selected;
    const url = new URL(location.href);
    url.searchParams.delete("city");
    url.hash = "growth-explainers";
    history.pushState({}, "", url);
    if (window.growthModel && typeof window.growthModel.focusCity === "function") {
      e.preventDefault();
      window.growthModel.focusCity(slug, { scrollTo: "growth-explainers" });
    }
  });
}



const MAP_AXES = { w: 1272, h: 1058 };
const MAP_RANGE_MI = 279;
const MAP_GAP_MI = 1.38;

function lonLatToMerc(lon, lat) {
  const x = lon * 20037508.342789244 / 180;
  const s = Math.log(Math.tan((90 + lat) * Math.PI / 360)) / (Math.PI / 180);
  return [x, s * 20037508.342789244 / 180];
}

function milesToMerc(miles, lat) {
  return miles * 1609.344 / Math.cos((lat * Math.PI) / 180);
}

function fenceBoundsMerc(geom) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const bump = (lon, lat) => {
    const [x, y] = lonLatToMerc(lon, lat);
    if (x < minX) minX = x; if (y < minY) minY = y;
    if (x > maxX) maxX = x; if (y > maxY) maxY = y;
  };
  const walkRing = (ring) => { for (const c of ring) bump(c[0], c[1]); };
  const walk = (g) => {
    if (!g) return;
    if (g.type === "Polygon") g.coordinates.forEach(walkRing);
    else if (g.type === "MultiPolygon") g.coordinates.forEach((p) => p.forEach(walkRing));
    else if (g.type === "GeometryCollection") (g.geometries || []).forEach(walk);
    else if (g.type === "Feature") walk(g.geometry);
    else if (g.type === "FeatureCollection") (g.features || []).forEach(walk);
  };
  walk(geom);
  if (!Number.isFinite(minX)) return null;
  return [minX, minY, maxX, maxY];
}

function mapExtentForFence(geom, lat) {
  const fb = fenceBoundsMerc(geom);
  if (!fb || lat == null) return null;
  const pad = 0.08;
  const dx = (fb[2] - fb[0]) * pad, dy = (fb[3] - fb[1]) * pad;
  let ext = [fb[0] - dx, fb[1] - dy, fb[2] + dx, fb[3] + dy];
  const ar = MAP_AXES.w / MAP_AXES.h;
  let w = ext[2] - ext[0], h = ext[3] - ext[1];
  const cx = (ext[0] + ext[2]) / 2, cy0 = (ext[1] + ext[3]) / 2;
  if (w / h < ar) w = h * ar;
  else h = w / ar;
  ext = [cx - w / 2, cy0 - h / 2, cx + w / 2, cy0 + h / 2];
  const left = fb[0] - milesToMerc(1.24, lat);
  ext = [left, ext[1], left + (ext[2] - ext[0]), ext[3]];
  const pxW = MAP_AXES.w;
  const ext0 = ext.slice();
  const cy = (ext0[1] + ext0[3]) / 2;
  let z = 1, e = ext0;
  while (z < 6) {
    const w0 = (ext0[2] - ext0[0]) * z, h0 = (ext0[3] - ext0[1]) * z;
    e = [ext0[0], cy - h0 / 2, ext0[0] + w0, cy + h0 / 2];
    const mpp = (e[2] - e[0]) / pxW;
    const x0 = fb[2] + milesToMerc(MAP_GAP_MI, lat);
    const wid = (e[2] - Math.max(milesToMerc(0.50, lat), 22 * mpp)) - x0;
    const hgt = (e[3] - 106 * mpp) - (e[1] + milesToMerc(1.35, lat));
    if (wid > 0 && hgt > 0) {
      const total = milesToMerc(MAP_RANGE_MI, lat);
      const width = Math.min(wid, total * 0.5);
      let remain = total - width;
      let n = Math.max(2, Math.ceil(remain / hgt - 1e-12));
      let H = remain / n;
      if (H > hgt) { n += 1; H = remain / n; }
      const pitch = width / (n - 1);
      if (pitch / mpp >= 17) break;
    }
    z += 0.02;
  }
  return e;
}


function resetPanelBodyFlex(panel) {
  if (!panel) return;
  const body = panel.querySelector(":scope > .panel-body");
  if (!body) return;
  body.style.flex = "";
  body.style.minHeight = "";
  body.style.justifyContent = "";
  body.querySelectorAll(":scope > .card-sec").forEach((sec) => {
    sec.style.flex = "";
    sec.style.minHeight = "";
    sec.style.justifyContent = "";
  });
}

function freezePanelBodyForPop(panel) {
  if (!panel) return;
  const body = panel.querySelector(":scope > .panel-body");
  if (!body) return;
  /* card-sec is flex:1 1 0 / min-height:0, so height:auto on the panel
     collapses the stats to ~12px each and the 448 min-height still wins. */
  body.style.flex = "0 0 auto";
  body.style.minHeight = "auto";
  body.style.justifyContent = "flex-start";
  body.querySelectorAll(":scope > .card-sec").forEach((sec) => {
    sec.style.flex = "0 0 auto";
    sec.style.minHeight = "auto";
    sec.style.justifyContent = "flex-start";
  });
}

function clearCompactMapSizing(stage) {
  if (!stage) return;
  stage.style.width = "";
  stage.style.gridTemplateColumns = "";
  stage.style.gridTemplateRows = "";
  const pane = stage.querySelector(":scope > .card-pane");
  const crop = stage.querySelector(".card-crop");
  const host = stage.querySelector(".card-map");
  const inner = stage.querySelector(".card-map-inner");
  const panel = stage.querySelector(":scope > .panel");
  if (inner) {
    inner.classList.remove("map-fill-frame");
    inner.classList.remove("map-contain-frame");
  }
  if (host) host.classList.remove("map-contain-host");
  if (pane) pane.style.height = "";
  if (panel) {
    panel.style.height = "";
    panel.style.minHeight = "";
    panel.style.overflow = "";
    resetPanelBodyFlex(panel);
  }
  for (const el of [crop, host, inner]) {
    if (!el) continue;
    el.style.width = "";
    el.style.height = "";
    el.style.maxWidth = "";
    el.style.maxHeight = "";
    el.style.aspectRatio = "";
    el.style.position = "";
    el.style.left = "";
    el.style.right = "";
    el.style.top = "";
    el.style.bottom = "";
    el.style.transform = "";
    el.style.padding = "";
  }
}

function syncCompactMapHeight() {
  const stage = document.getElementById("compact-card");
  if (!stage) return;
  sizeCompactMapInner();
}

/* Locked compact-card size so every city uses the same box.
   Values are the max natural stats/map needs across the 9 cities,
   filled in after typography (17:34) and tightened after verify. */
/* Shared map-frame inner aspect (754×532 at 1280, 12px inset). Every
   city uses this frame so the map and stats panes are the same height
   and the card height is the same in all nine cities. */
const FRAME_INNER_ASPECT = 754 / 532;
const COMPACT_LOCK = {
  /* Tallest compact-stack stats pane at 390 (Bay Area title wrap + n/a). */
  mobilePanelH: 448,
};
/* Thin uniform margin around the contained map. Crop height follows the
   shared frame aspect at every width so the 12px pad is equal on all
   four sides and the PNG fills the frame. */
const MAP_PAD = { top: 12, right: 12, bottom: 12, left: 12 };

function mapAspectFor(slug) {
  return FRAME_INNER_ASPECT;
}

function cropHeightForAspect(cropW, aspect) {
  const pad = MAP_PAD;
  const innerW = Math.max(40, cropW - pad.left - pad.right);
  const innerH = innerW / Math.max(0.5, aspect);
  return Math.round(innerH + pad.top + pad.bottom);
}

function maxCropHeightForWidth(cropW) {
  const slugs = (state.cities || []).map((c) => c.slug).filter(Boolean);
  const keys = slugs.length ? slugs : ["houston", "austin", "miami", "orlando", "dallas", "tampa", "fort-worth", "san-antonio", "bay-area"];
  let maxH = 0;
  for (const slug of keys) {
    maxH = Math.max(maxH, cropHeightForAspect(cropW, mapAspectFor(slug)));
  }
  return Math.max(maxH, cropHeightForAspect(cropW, 1));
}

function fitContainedMap(inner, host, mapW, mapH, availW, availH) {
  /* Keep a little inner pad so a tall metro (Miami) is never edge-cropped. */
  const boxW = Math.max(40, availW * 0.94);
  const boxH = Math.max(40, availH * 0.94);
  const ar = (mapW > 0 && mapH > 0) ? (mapW / mapH) : 1.2;
  let w = boxW, h = w / ar;
  if (h > boxH) { h = boxH; w = h * ar; }
  inner.style.width = `${Math.round(w)}px`;
  inner.style.height = `${Math.round(h)}px`;
  inner.style.maxWidth = "none";
  inner.style.maxHeight = "none";
  inner.style.aspectRatio = `${mapW} / ${mapH}`;
  inner.style.position = "relative";
  inner.style.left = "auto";
  inner.style.right = "auto";
  inner.style.top = "auto";
  inner.classList.add("map-contain-frame");
  host.classList.add("map-contain-host");
}

function sizeCompactMapInner() {
  const stage = document.getElementById("compact-card");
  if (!stage) return;
  const inner = stage.querySelector(".card-map-inner");
  const crop = stage.querySelector(".card-crop");
  const host = stage.querySelector(".card-map") || (inner && inner.parentElement);
  const pane = stage.querySelector(":scope > .card-pane");
  const panel = stage.querySelector(":scope > .panel");
  if (!inner || !host || !crop || !pane || !panel) return;
  const slug = state.selected;
  const view = mapViewFor(slug);
  const metro = metroRecFor(slug);
  const mapW = metro ? Number(metro.width) : (Number(view.map_w) || Number(getComputedStyle(inner).getPropertyValue("--map-w")) || 1272);
  const mapH = metro ? Number(metro.height) : (Number(view.map_h) || Number(getComputedStyle(inner).getPropertyValue("--map-h")) || 1058);
  const mapY0 = view.map_y == null ? 0 : Number(view.map_y);
  const mapX = view.map_x == null ? 0 : Number(view.map_x);
  const figW = Number(view.fig_w) || mapW;
  const figH = Number(view.fig_h) || mapH;
  for (const el of [inner, crop].filter(Boolean)) {
    el.style.setProperty("--fig-w", figW);
    el.style.setProperty("--fig-h", figH);
    el.style.setProperty("--map-x", mapX);
    el.style.setProperty("--map-y", mapY0);
    el.style.setProperty("--map-w", mapW);
    el.style.setProperty("--map-h", mapH);
  }

  /* Reset JS sizing, then size every city into the same wrap-width box. */
  clearCompactMapSizing(stage);
  if (stage.hidden) return;

  const desktop = window.innerWidth > 800;
  const pad = MAP_PAD;

  const aspect = FRAME_INNER_ASPECT;

  if (!desktop) {
    /* Any open stats-panel (i) at 390: drop the 448px height lock so the
       panel can grow around an in-flow popover. Restore the lock on close.
       Desktop (1024/1280) is unchanged — pops still overlay the map pane. */
    stage.style.width = "100%";
    /* Always size to content so coverage + fleets never collide with rows above.
       The 448px lock is a floor, not a ceiling. */
    freezePanelBodyForPop(panel);
    panel.style.minHeight = `${COMPACT_LOCK.mobilePanelH}px`;
    panel.style.height = "auto";
    panel.style.overflow = "visible";
    void panel.offsetHeight;
    const grown = Math.max(Math.round(panel.scrollHeight) + 12, COMPACT_LOCK.mobilePanelH);
    panel.style.height = `${grown}px`;
    crop.style.width = "100%";
    const cropW = Math.round(crop.getBoundingClientRect().width) || Math.round(stage.getBoundingClientRect().width);
    const mapBoxH = cropHeightForAspect(cropW, FRAME_INNER_ASPECT);
    crop.style.height = `${mapBoxH}px`;
    pane.style.minHeight = `${mapBoxH}px`;
    host.style.width = "100%";
    host.style.height = "100%";
    host.style.position = "relative";
    host.style.overflow = "hidden";
    host.style.padding = `${pad.top}px ${pad.right}px ${pad.bottom}px ${pad.left}px`;
    const availW = Math.max(40, cropW - pad.left - pad.right);
    const availH = Math.max(40, mapBoxH - pad.top - pad.bottom);
    fitContainedMap(inner, host, mapW, mapH, availW, availH);
    requestAnimationFrame(() => {
    fitProdWeeksLine();
    relayoutAllPlaceLabels();
    const navHost = stage.querySelector(".card-map");
    if (navHost && navHost._cardNav && !navHost._cardNav.st.userMoved) navHost._cardNav.reset();
  });
    return;
  }

  stage.style.width = "100%";
  void stage.offsetWidth;
  const rowW = Math.round(stage.getBoundingClientRect().width);
  if (rowW < 200) return;
  const gap = 20;
  /* Stats pane must fit the 3-up trio + tile (i) at 66vw; 30% was 242px and overflowed. */
  let statsW = Math.max(328, Math.round(rowW * 0.44));
  let cropW = rowW - gap - statsW;
  if (cropW < 280 && rowW > 620) {
    cropW = 280;
    statsW = rowW - gap - cropW;
  } else if (cropW < 200) {
    statsW = Math.round(rowW * 0.44);
    cropW = rowW - gap - statsW;
  }
  stage.style.gridTemplateColumns = `${statsW}px ${cropW}px`;

  const cropH = cropHeightForAspect(cropW, FRAME_INNER_ASPECT);
  let paneH = cropH;

  /* Don't let a fixed map height crush the stats (coverage + fleets). */
  freezePanelBodyForPop(panel);
  panel.style.height = "auto";
  panel.style.minHeight = `${cropH}px`;
  panel.style.overflow = "visible";
  void panel.offsetHeight;
  paneH = Math.max(cropH, Math.round(panel.scrollHeight));

  panel.style.height = `${paneH}px`;
  pane.style.height = `${paneH}px`;
  pane.style.minHeight = `${paneH}px`;
  crop.style.width = `${cropW}px`;
  crop.style.height = `${paneH}px`;
  host.style.width = "100%";
  host.style.height = "100%";
  host.style.position = "relative";
  host.style.overflow = "hidden";
  host.style.padding = `${pad.top}px ${pad.right}px ${pad.bottom}px ${pad.left}px`;

  const availW = Math.max(40, cropW - pad.left - pad.right);
  const availH = Math.max(40, paneH - pad.top - pad.bottom);
  fitContainedMap(inner, host, mapW, mapH, availW, availH);
  requestAnimationFrame(() => {
    fitProdWeeksLine();
    relayoutAllPlaceLabels();
    const navHost = stage.querySelector(".card-map");
    if (navHost && navHost._cardNav && !navHost._cardNav.st.userMoved) navHost._cardNav.reset();
  });
}

function bindCompactMapHeight() {
  if (bindCompactMapHeight.bound) return;
  bindCompactMapHeight.bound = true;
  window.addEventListener("resize", () => {
    clearTimeout(bindCompactMapHeight.tid);
    bindCompactMapHeight.tid = setTimeout(syncCompactMapHeight, 50);
  });
}


function metroRecFor(slug) {
  const pack = state.metroMaps;
  if (!pack || !pack.cities || !slug) return null;
  return pack.cities[slug] || null;
}

function fmtCoveragePct(n) {
  if (n == null || Number.isNaN(Number(n))) return "n/a";
  const v = Number(n);
  if (v === 0) return "0%";
  if (v > 0 && v < 1) return "<1%";
  return `${v.toFixed(1)}%`;
}

function fmtSqMi(n) {
  if (n == null || Number.isNaN(Number(n))) return "n/a";
  const v = Number(n);
  const digits = Math.abs(v) >= 100 ? 0 : 1;
  return `${v.toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: digits })} sq mi`;
}

function svgEl(name, attrs) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", name);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v != null) el.setAttribute(k, String(v));
    }
  }
  return el;
}


function layoutSpillMuniLabels(svg) {
  if (!svg) return;
  const labels = [...svg.querySelectorAll(".spill-muni-label")];
  if (!labels.length) return;
  const vb = (svg.getAttribute("viewBox") || "0 0 1000 1000").trim().split(/[\s,]+/).map(Number);
  const vw = (vb.length === 4 && vb[2]) ? vb[2] : 1000;
  const sr = svg.getBoundingClientRect();
  const screenW = sr.width || 1;
  const fontU = Math.max(12, 11 * (vw / screenW));
  const haloU = Math.max(2.5, fontU * 0.22);
  labels.forEach((el) => {
    el.setAttribute("font-size", fontU.toFixed(2));
    el.setAttribute("stroke-width", haloU.toFixed(2));
  });
  const boxes = labels.map((el) => {
    try { return { el, b: el.getBBox() }; } catch (err) { return { el, b: null }; }
  });
  const placed = [];
  svg.querySelectorAll(".metro-label").forEach((el) => {
    try { const b = el.getBBox(); if (b && b.width) placed.push(b); } catch (err) { /* not ready */ }
  });
  /* Outline stroke stays ~1.15 screen px under the card-map CSS zoom. */
  const inner = svg.closest(".card-map-inner");
  const m = inner && /scale\(([\d.]+)\)/.exec(inner.style.transform || "");
  const z = m ? Math.max(1, Number(m[1]) || 1) : 1;
  svg.style.setProperty("--card-z", String(z));
  const overlaps = (a) => placed.some((p) => !(a.x + a.width + 2 <= p.x || p.x + p.width + 2 <= a.x || a.y + a.height + 2 <= p.y || p.y + p.height + 2 <= a.y));
  for (const item of boxes) {
    const el = item.el;
    if (el.dataset.x0 == null) { el.dataset.x0 = el.getAttribute("x"); el.dataset.y0 = el.getAttribute("y"); }
    const x0 = Number(el.dataset.x0), y0 = Number(el.dataset.y0);
    el.setAttribute("x", x0); el.setAttribute("y", y0);
    let b0 = null;
    try { b0 = el.getBBox(); } catch (err) { b0 = null; }
    if (!b0) { el.setAttribute("visibility", "hidden"); continue; }
    /* Try the anchor, then nudge above/below/left/right before hiding. */
    const dy = b0.height * 1.1, dx = b0.width * 0.6;
    const tries = [[0, 0], [0, -dy], [0, dy], [dx, 0], [-dx, 0], [dx, -dy], [-dx, -dy], [dx, dy], [-dx, dy]];
    let ok = null;
    for (const [ox, oy] of tries) {
      const a = { x: b0.x + ox, y: b0.y + oy, width: b0.width, height: b0.height };
      if (!overlaps(a)) { ok = { a, ox, oy }; break; }
    }
    if (!ok) { el.setAttribute("visibility", "hidden"); continue; }
    el.setAttribute("x", x0 + ok.ox); el.setAttribute("y", y0 + ok.oy);
    el.removeAttribute("visibility");
    placed.push(ok.a);
  }
}


function congestionMode() {
  return state.cardCongMode === "routes" ? "routes" : "congested";
}

function congSegStyle(score, z) {
  const plain = congestionMode() === "routes";
  const t = (score == null || !Number.isFinite(Number(score))) ? 0.45 : Math.max(0, Math.min(1, Number(score)));
  const zSafe = Math.max(1, z || 1);
  if (plain) {
    return { stroke: "rgba(176,180,186,0.72)", width: (1.15 / zSafe).toFixed(2) + "px" };
  }
  const r = Math.round(90 + t * 165);
  const g = Math.round(94 + t * 161);
  const b = Math.round(100 + t * 155);
  return { stroke: "rgb(" + r + "," + g + "," + b + ")", width: ((1.05 + t * 3.4) / zSafe).toFixed(2) + "px" };
}

function cardZoom(svg) {
  const inner = svg && svg.closest(".card-map-inner");
  const m = inner && /scale\(([\d.]+)\)/.exec(inner.style.transform || "");
  return m ? Math.max(1, Number(m[1]) || 1) : 1;
}

function applyCongestionStyles(svg) {
  if (!svg) return;
  const z = cardZoom(svg);
  svg.querySelectorAll(".cong-seg").forEach((el) => {
    const st = congSegStyle(Number(el.getAttribute("data-score")), z);
    el.setAttribute("stroke", st.stroke);
    el.setAttribute("stroke-width", st.width);
  });
}

function renderCongestionRoutes(svg, slug) {
  if (!svg) return;
  svg.querySelectorAll(".cong-routes").forEach((el) => el.remove());
  const pack = (state.congestionRoutes && state.congestionRoutes.cities) || {};
  const rec = pack[slug];
  const routes = rec && rec.routes;
  if (!routes || !routes.length) return;
  const g = svgEl("g", { class: "cong-routes", "aria-hidden": "true" });
  for (const rt of routes) {
    if (!rt || !rt.d) continue;
    const el = svgEl("path", { class: "cong-seg", d: rt.d, "data-score": rt.score == null ? "" : String(rt.score), "data-class": rt.class || "" });
    g.appendChild(el);
  }
  /* Under other fleets and the geofence so service areas stay readable. */
  const anchor = svg.querySelector(".fleet-area, .geofence-area, .range-line, .spill-muni, .metro-label");
  if (anchor) svg.insertBefore(g, anchor);
  else svg.appendChild(g);
  applyCongestionStyles(svg);
}

function syncCongToggles() {
  const mode = congestionMode();
  document.querySelectorAll(".cong-toggle button[data-cong]").forEach((btn) => {
    btn.setAttribute("aria-pressed", btn.getAttribute("data-cong") === mode ? "true" : "false");
  });
  document.querySelectorAll(".card-metro-svg").forEach((svg) => applyCongestionStyles(svg));
  document.querySelectorAll(".lg-cong").forEach((el) => {
    el.hidden = mode !== "congested";
  });
}

function placeLegendDock(host) {
  if (!host || !host.classList.contains("card-map")) return;
  let dock = host.nextElementSibling;
  if (!dock || !dock.classList.contains("legend-dock")) {
    dock = document.createElement("div");
    dock.className = "legend-dock";
    host.after(dock);
  }
  const legend = host.querySelector(":scope > .metro-map-legend") || dock.querySelector(".metro-map-legend");
  const tog = host.querySelector(":scope > .cong-toggle") || dock.querySelector(".cong-toggle");
  const narrow = window.matchMedia("(max-width: 600px)").matches;
  if (narrow) {
    if (legend) dock.appendChild(legend);
    if (tog) dock.appendChild(tog);
  } else {
    if (legend && legend.parentElement === dock) host.appendChild(legend);
    if (tog && tog.parentElement === dock) host.appendChild(tog);
  }
}
function setupLegendDockResize() {
  if (setupLegendDockResize._on) return;
  setupLegendDockResize._on = true;
  window.addEventListener("resize", () => {
    document.querySelectorAll(".card-map.has-metro-map").forEach(placeLegendDock);
  });
}

function setupCongToggles() {
  document.querySelectorAll(".cong-toggle").forEach((box) => {
    if (box.dataset.ready) return;
    box.dataset.ready = "1";
    box.addEventListener("click", (ev) => {
      const btn = ev.target.closest("button[data-cong]");
      if (!btn) return;
      state.cardCongMode = btn.getAttribute("data-cong") === "routes" ? "routes" : "congested";
      syncCongToggles();
    });
  });
  syncCongToggles();
}

function renderMetroCardMaps(city) {
  const rec = metroRecFor(city && city.slug);
  document.querySelectorAll(".card-map-inner").forEach((inner) => {
    const host = inner.closest(".card-map") || inner.parentElement || inner;
    const svg = inner.querySelector(".card-metro-svg");
    const legend = host.querySelector(".metro-map-legend")
      || (host.nextElementSibling && host.nextElementSibling.classList.contains("legend-dock") && host.nextElementSibling.querySelector(".metro-map-legend"))
      || inner.querySelector(".metro-map-legend");
    const has = !!(rec && rec.paths && rec.paths.metro && rec.paths.geofence);
    const noCity = !!(rec && rec.has_city === false);
    inner.classList.toggle("has-metro-map", has);
    inner.classList.toggle("no-city-layer", noCity);
    if (host !== inner) {
      host.classList.toggle("has-metro-map", has);
      host.classList.toggle("no-city-layer", noCity);
    }
    if (!svg) return;
    svg.replaceChildren();
    if (!rec || !rec.paths) return;
    svg.setAttribute("viewBox", rec.viewBox || "0 0 1000 1000");
    svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
    svg.setAttribute("role", "img");
    const defs = svgEl("defs");
    const pat = svgEl("pattern", {
      id: "fleet-hatch",
      patternUnits: "userSpaceOnUse",
      width: "8",
      height: "8",
    });
    pat.appendChild(svgEl("rect", { width: "8", height: "8", fill: "var(--fleet-fill)" }));
    pat.appendChild(svgEl("path", {
      d: "M-2 2 L2 -2 M0 8 L8 0 M6 10 L10 6",
      stroke: "var(--fleet-stroke)",
      "stroke-width": "2.4",
      "stroke-opacity": "1",
    }));
    defs.appendChild(pat);
    svg.appendChild(defs);
    const title = (city && (city.title || city.name)) || "Geofence";
    svg.setAttribute("aria-label", `${title}: Tesla geofence inside the city and metro`);
    svg.removeAttribute("aria-hidden");
    const addPath = (d, cls) => {
      if (!d) return null;
      const el = svgEl("path", { class: cls, d });
      svg.appendChild(el);
      return el;
    };
    const ctx = rec.paths;
    addPath(ctx.ctx_water, "ctx-water");
    addPath(ctx.ctx_coast, "ctx-coast");
    addPath(ctx.ctx_states, "ctx-states");
    addPath(ctx.ctx_counties, "ctx-counties");
    addPath(ctx.ctx_cbsa, "ctx-cbsa");
    addPath(ctx.metro, "metro-area");
    addPath(ctx.city, "city-area");
    for (const fl of rec.fleets || []) {
      if (!fl || !fl.path) continue;
      const el = addPath(fl.path, "fleet-area");
      if (el) el.setAttribute("data-fleet", fl.name);
    }
    addPath(ctx.geofence, "geofence-area");
    addPath(ctx.range, "range-line");
    const rng = rec.range;
    if (ctx.range && rng && rng.label && rng.label_x != null && rng.label_y != null) {
      const tx = svgEl("text", {
        class: "range-label",
        x: rng.label_x,
        y: rng.label_y,
        "text-anchor": "start",
        dy: "0.35em",
      });
      tx.textContent = rng.label;
      svg.appendChild(tx);
    }
    if (rec.label && rec.label.text) {
      const text = svgEl("text", {
        class: "metro-label",
        x: rec.label.x,
        y: rec.label.y,
        dy: "0.35em",
      });
      text.textContent = rec.label.text;
      svg.appendChild(text);
    }
    const munis = rec.spill_munis || [];
    for (const m of munis) {
      if (!m || !m.path) continue;
      const el = addPath(m.path, "spill-muni");
      if (el && m.name) el.setAttribute("data-muni", m.name);
    }
    for (const m of munis) {
      if (!m || !m.name || m.label_x == null || m.label_y == null) continue;
      const tx = svgEl("text", {
        class: "spill-muni-label",
        x: m.label_x,
        y: m.label_y,
        "text-anchor": "middle",
        dy: "0.35em",
        "data-muni": m.name,
      });
      tx.textContent = m.name;
      svg.appendChild(tx);
    }
    if (legend) {
      legend.hidden = false;
      legend.querySelectorAll(".lg-extra").forEach((el) => el.remove());
      const addRow = (cls, swClass, label) => {
        const row = document.createElement("div");
        row.className = "lg-row lg-extra" + (cls ? " " + cls : "");
        if (swClass) {
          const sw = document.createElement("span");
          sw.className = "sw " + swClass;
          row.appendChild(sw);
        }
        row.appendChild(document.createTextNode(label));
        legend.appendChild(row);
      };
      for (const fl of rec.fleets || []) {
        if (fl && fl.path) addRow("", "sw-other", fl.name);
      }
      for (const name of rec.fleets_na || []) {
        addRow("lg-na", "", name + " area: n/a");
      }
      if (ctx.range && rng && rng.label) addRow("", "sw-range", rng.label);
      if (munis.length) addRow("", "sw-spill", "Other municipalities");
      const congPack = ((state.congestionRoutes && state.congestionRoutes.cities) || {})[city && city.slug];
      if (congPack && congPack.routes && congPack.routes.length) {
        addRow("lg-cong", "sw-cong", "Congestion (est.)");
      }
    }
    renderCongestionRoutes(svg, city && city.slug);
    if (host !== inner) {
      let dock = host.nextElementSibling;
      if (!dock || !dock.classList.contains("legend-dock")) {
        dock = document.createElement("div");
        dock.className = "legend-dock";
        host.after(dock);
      }
      const legend = host.querySelector(":scope > .metro-map-legend");
      const tog = host.querySelector(":scope > .cong-toggle");
      const narrow = window.matchMedia("(max-width: 600px)").matches;
      if (narrow) {
        if (legend) dock.appendChild(legend);
        if (tog) dock.appendChild(tog);
      } else {
        if (legend && legend.parentElement === dock) host.appendChild(legend);
        if (tog && tog.parentElement === dock) host.appendChild(tog);
      }
      if (!host.querySelector(":scope > .legend-chip")) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "legend-chip";
        chip.textContent = "Legend";
        chip.setAttribute("aria-expanded", "false");
        chip.addEventListener("click", (ev) => {
          ev.stopPropagation();
          const open = host.classList.toggle("legend-open");
          chip.setAttribute("aria-expanded", open ? "true" : "false");
          chip.textContent = open ? "Hide legend" : "Legend";
        });
        host.appendChild(chip);
      }
    }
    setupCardMapNav(host);
    if (host._cardNav) host._cardNav.reset();
    requestAnimationFrame(() => { layoutSpillMuniLabels(svg); applyCongestionStyles(svg); });
    setupCongToggles();
    setupLegendDockResize();
  });
}

function cardMapContentBox(svg) {
  if (!svg) return null;
  const unionOf = (sels) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    svg.querySelectorAll(sels.join(", ")).forEach((el) => {
      try {
        const b = el.getBBox();
        if (!b || (!b.width && !b.height)) return;
        x0 = Math.min(x0, b.x);
        y0 = Math.min(y0, b.y);
        x1 = Math.max(x1, b.x + b.width);
        y1 = Math.max(y1, b.y + b.height);
      } catch (err) { /* path not ready */ }
    });
    if (!Number.isFinite(x0) || x1 <= x0 || y1 <= y0) return null;
    return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0 };
  };
  const operating = unionOf([".range-line", ".fleet-area", ".city-area", ".geofence-area"]);
  const metro = unionOf([".metro-area"]);
  const raw = (svg.getAttribute("viewBox") || "").trim().split(/[\s,]+/).map(Number);
  const vw = (raw.length === 4 && raw.every(Number.isFinite)) ? raw[2] : 0;
  const vh = (raw.length === 4 && raw.every(Number.isFinite)) ? raw[3] : 0;
  /* Miami's CBSA runs most of the baked peninsula; fitting that path barely zooms.
     When the viewBox is much taller/wider than the range+fleets cluster, frame that
     cluster. Other cities keep metro + range + fleets. Zoom out still shows the rest. */
  if (operating && vw && vh) {
    const longVb = Math.max(vw, vh);
    const longOp = Math.max(operating.w, operating.h);
    if (longOp > 0 && longVb / longOp > 2.4) return operating;
  }
  if (operating && metro) {
    const x0 = Math.min(operating.x0, metro.x0), y0 = Math.min(operating.y0, metro.y0);
    const x1 = Math.max(operating.x1, metro.x1), y1 = Math.max(operating.y1, metro.y1);
    return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0 };
  }
  return operating || metro;
}

function fitCardMapToContent(host, st, apply) {
  const inner = host && host.querySelector(".card-map-inner");
  const svg = inner && inner.querySelector(".card-metro-svg");
  if (!inner || !st || !apply) return;
  const box = cardMapContentBox(svg);
  if (!box) { st.z = 1; st.tx = 0; st.ty = 0; apply(); return; }
  const raw = (svg.getAttribute("viewBox") || "0 0 1000 1000").trim().split(/[\s,]+/).map(Number);
  const [vx, vy, vw, vh] = (raw.length === 4 && raw.every(Number.isFinite)) ? raw : [0, 0, 1000, 1000];
  const iw = inner.clientWidth || inner.getBoundingClientRect().width;
  const ih = inner.clientHeight || inner.getBoundingClientRect().height;
  if (iw < 8 || ih < 8 || vw <= 0 || vh <= 0) { st.z = 1; st.tx = 0; st.ty = 0; apply(); return; }
  const sx = iw / vw, sy = ih / vh;
  const padU = Math.max(box.w, box.h) * 0.10;
  const cx0 = (box.x0 - padU - vx) * sx;
  const cy0 = (box.y0 - padU - vy) * sy;
  const cw = (box.w + 2 * padU) * sx;
  const ch = (box.h + 2 * padU) * sy;
  const hr = host.getBoundingClientRect();
  const padPx = 18;
  let padL = padPx, padR = padPx, padT = padPx, padB = padPx;
  const legend = host.querySelector(".metro-map-legend");
  if (legend && legend.offsetParent !== null) {
    const lr = legend.getBoundingClientRect();
    /* Reserve the legend's height at the bottom so the range ring isn't
       covered; don't steal a full left column, which left a huge gap. */
    padB = Math.max(padB, (hr.bottom - lr.top) + 8);
  }
  const availW = Math.max(40, hr.width - padL - padR);
  const availH = Math.max(40, hr.height - padT - padB);
  const z = Math.min(8, Math.max(1, Math.min(availW / Math.max(cw, 1), availH / Math.max(ch, 1))));
  st.z = z;
  const midX = padL + availW / 2;
  const midY = padT + availH / 2;
  st.tx = midX - inner.offsetLeft - (cx0 + cw / 2) * z;
  st.ty = midY - inner.offsetTop - (cy0 + ch / 2) * z;
  apply();
}

function setupCardMapNav(host) {
  if (!host) return null;
  if (host._cardNav) return host._cardNav;
  const inner = host.querySelector(".card-map-inner");
  if (!inner) return null;
  const st = { z: 1, tx: 0, ty: 0 };
  let spillRaf = 0;
  const apply = () => {
    inner.style.transformOrigin = "0 0";
    inner.style.transform = "translate(" + st.tx + "px, " + st.ty + "px) scale(" + st.z + ")";
    const zsvg = inner.querySelector(".card-metro-svg");
    if (zsvg) zsvg.style.setProperty("--card-z", String(Math.max(1, st.z || 1)));
    if (!spillRaf) {
      spillRaf = requestAnimationFrame(() => {
        spillRaf = 0;
        const _svg = inner.querySelector(".card-metro-svg");
        layoutSpillMuniLabels(_svg);
        applyCongestionStyles(_svg);
      });
    }
  };
  const reset = () => { st.userMoved = false; fitCardMapToContent(host, st, apply); };
  const zoomAt = (factor, cx, cy) => {
    const z1 = Math.min(8, Math.max(1, st.z * factor));
    if (z1 === st.z) return;
    st.userMoved = true;
    const lx = (cx - inner.offsetLeft - st.tx) / st.z;
    const ly = (cy - inner.offsetTop - st.ty) / st.z;
    st.z = z1;
    st.tx = cx - inner.offsetLeft - lx * st.z;
    st.ty = cy - inner.offsetTop - ly * st.z;
    apply();
  };
  const localPt = (ev) => {
    const r = host.getBoundingClientRect();
    return { x: ev.clientX - r.left, y: ev.clientY - r.top };
  };
  host.addEventListener("wheel", (ev) => {
    ev.preventDefault();
    const p = localPt(ev);
    zoomAt(ev.deltaY < 0 ? 1.12 : 1 / 1.12, p.x, p.y);
  }, { passive: false });

  let drag = null;
  host.addEventListener("pointerdown", (ev) => {
    if (ev.target.closest("button, select, a, .sat-info-pop, .metro-map-legend, .card-map-zoom-btns")) return;
    if (ev.pointerType === "mouse" && ev.button !== 0) return;
    if (host._pinch) return;
    drag = { x: ev.clientX, y: ev.clientY, tx: st.tx, ty: st.ty, id: ev.pointerId };
    host.setPointerCapture(ev.pointerId);
  });
  host.addEventListener("pointermove", (ev) => {
    if (!drag || ev.pointerId !== drag.id) return;
    st.tx = drag.tx + (ev.clientX - drag.x);
    st.ty = drag.ty + (ev.clientY - drag.y);
    st.userMoved = true;
    apply();
  });
  const endDrag = (ev) => {
    if (drag && ev.pointerId === drag.id) drag = null;
  };
  host.addEventListener("pointerup", endDrag);
  host.addEventListener("pointercancel", endDrag);

  const pinch = { active: false, d0: 0, z0: 1, midX: 0, midY: 0 };
  host.addEventListener("touchstart", (ev) => {
    if (ev.touches.length === 2) {
      drag = null;
      const a = ev.touches[0], b = ev.touches[1];
      pinch.active = true;
      pinch.d0 = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1;
      pinch.z0 = st.z;
      const r = host.getBoundingClientRect();
      pinch.midX = (a.clientX + b.clientX) / 2 - r.left;
      pinch.midY = (a.clientY + b.clientY) / 2 - r.top;
      host._pinch = true;
    }
  }, { passive: true });
  host.addEventListener("touchmove", (ev) => {
    if (!pinch.active || ev.touches.length !== 2) return;
    ev.preventDefault();
    const a = ev.touches[0], b = ev.touches[1];
    const d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1;
    const r = host.getBoundingClientRect();
    const mx = (a.clientX + b.clientX) / 2 - r.left;
    const my = (a.clientY + b.clientY) / 2 - r.top;
    const target = Math.min(8, Math.max(1, pinch.z0 * (d / pinch.d0)));
    const factor = target / st.z;
    zoomAt(factor, mx, my);
  }, { passive: false });
  const endPinch = () => { pinch.active = false; host._pinch = false; };
  host.addEventListener("touchend", endPinch);
  host.addEventListener("touchcancel", endPinch);

  const btns = host.querySelector(".card-map-zoom-btns");
  if (btns && !btns._bound) {
    btns._bound = true;
    btns.addEventListener("click", (ev) => {
      const btn = ev.target.closest("button[data-zoom]");
      if (!btn) return;
      ev.preventDefault();
      const kind = btn.getAttribute("data-zoom");
      const r = host.getBoundingClientRect();
      const cx = r.width / 2, cy = r.height / 2;
      if (kind === "in") zoomAt(1.25, cx, cy);
      else if (kind === "out") zoomAt(1 / 1.25, cx, cy);
      else if (kind === "reset") reset();
    });
  }
  host._cardNav = { reset, zoomAt, apply, st };
  return host._cardNav;
}

function coverageTipHtml(city, cov) {
  const bits = [];
  bits.push("Share of land area inside the Tesla geofence (percent of land area).");
  if (cov.city_na || cov.pct_city == null) {
    bits.push(cov.note || "City share is n/a: this geofence is not a single city.");
  } else {
    bits.push(`City: ${fmtSqMi(cov.geofence_intersect_city_sq_mi).replace(" sq mi", "")} of ${fmtSqMi(cov.city_sq_mi)} (${fmtCoveragePct(cov.pct_city)}).`);
  }
  if (cov.pct_metro == null) {
    bits.push("Metro share: n/a.");
  } else {
    bits.push(`Metro: ${fmtSqMi(cov.geofence_intersect_metro_sq_mi).replace(" sq mi", "")} of ${fmtSqMi(cov.metro_sq_mi)} (${fmtCoveragePct(cov.pct_metro)}).`);
  }
  if (cov.note && !cov.city_na) bits.push(cov.note);
  bits.push("Computed from polygon intersection in EPSG:5070 (NAD83 / Conus Albers, equal-area). City: Census 2020 place cartographic boundary (500k). Metro: Census 2025 CBSA cartographic boundary (500k).");
  const xCity = cov.pct_city_aland != null ? fmtCoveragePct(cov.pct_city_aland) : "n/a";
  const xMetro = cov.pct_metro_aland != null ? fmtCoveragePct(cov.pct_metro_aland) : "n/a";
  bits.push(`Cross-check vs official Census ALAND: city ${xCity}, metro ${xMetro}.`);
  const when = cov.geofence_source && cov.geofence_source.valid_from;
  if (when) bits.push(`Geofence date: ${when}.`);
  const rec = metroRecFor(city && city.slug);
  if (rec && rec.fleets && rec.fleets.length) {
    const names = rec.fleets.map((f) => f.name).join(", ");
    bits.push("Other fleet service areas (" + names + "): Robotaxi Tracker (CC BY 4.0). " + (rec.fleets[0].attribution || "Service areas: Robotaxi Tracker"));
  }
  if (rec && rec.fleets_na && rec.fleets_na.length) {
    bits.push(rec.fleets_na.map((n) => n + " area: n/a (no published polygon).").join(" "));
  }
  if (rec && rec.range && rec.range.label) {
    bits.push(rec.range.label + " " + (rec.range.method || ""));
  }
  return bits.map((s) => `<p>${escapeHtml(s)}</p>`).join("");
}

function fillCoverageLine(city) {
  const rec = metroRecFor(city && city.slug);
  const cov = rec && rec.coverage;
  let line = "Geofence covers n/a of city · <span class=\"coverage-metro\">n/a of metro</span>";
  if (cov) {
    const x = cov.city_na || cov.pct_city == null ? "n/a" : fmtCoveragePct(cov.pct_city);
    const y = cov.pct_metro == null ? "n/a" : fmtCoveragePct(cov.pct_metro);
    const est = cov.est ? " (est.)" : "";
    line = `Geofence covers ${x} of city · <span class="coverage-metro">${y} of metro</span>`;
    line += ` <span class="coverage-units">(land area)</span>${est}`;
  }
  for (const id of ["stat-coverage", "full-stat-coverage"]) {
    const el = document.getElementById(id);
    if (el) el.innerHTML = line;
  }
  const tip = cov ? coverageTipHtml(city, cov) : "<p>n/a — no metro or city boundary for this geofence.</p>";
  for (const id of ["coverage-info-text", "full-coverage-info-text"]) {
    const el = document.getElementById(id);
    if (el) el.innerHTML = tip;
  }
}

function applyCardCrop(city) {
  const view = mapViewFor(city);
  const metro = metroRecFor(city && city.slug);
  const mapW = metro ? Number(metro.width) : (Number(view.map_w) || MAP_AXES.w);
  const mapH = metro ? Number(metro.height) : (Number(view.map_h) || MAP_AXES.h);
  const figW = Number(view.fig_w) || mapW;
  const figH = Number(view.fig_h) || mapH;
  const mapX = view.map_x == null ? 0 : Number(view.map_x);
  const mapY = view.map_y == null ? 0 : Number(view.map_y);
  document.querySelectorAll(".card-crop, .card-map-inner").forEach((el) => {
    el.style.setProperty("--fig-w", figW);
    el.style.setProperty("--fig-h", figH);
    el.style.setProperty("--map-x", mapX);
    el.style.setProperty("--map-y", mapY);
    el.style.setProperty("--map-w", mapW);
    el.style.setProperty("--map-h", mapH);
  });
  document.querySelectorAll(".card-map-inner").forEach((el) => {
    el.style.aspectRatio = `${mapW} / ${mapH}`;
  });
  bindCompactMapHeight();
  syncCompactMapHeight();
  requestAnimationFrame(syncCompactMapHeight);
}

function renderPlaceLabels(city, hostId) {
  const host = document.getElementById(hostId || "map-place-labels");
  if (!host) return;
  host.innerHTML = "";
  const fence = state.fences && state.fences.get(city.slug);
  if (!fence) return;
  const view = mapViewFor(city);
  const ext = (view && view.extent) || mapExtentForFence(fence, city.lat);
  if (!ext) return;
  const labels = [];
  const seen = new Set();
  const add = (name, lon, lat) => {
    if (!name || lon == null || lat == null) return;
    if (name === "Bay Area") return;
    const key = name.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    const [x, y] = lonLatToMerc(lon, lat);
    const box = view.fence_box;
    const fext = view.fence_extent;
    const W = Number(view.map_w || view.fig_w) || 1;
    const H = Number(view.map_h || view.fig_h) || 1;
    let left, top;
    if (box && fext && box[2] > 0 && box[3] > 0) {
      /* Project onto the fence rectangle in the composed card, not the
         full canvas (which includes the range strip / coil). Drop labels
         that fall off the basemap (e.g. Miami Doral in the left margin). */
      const px = box[0] + ((x - fext[0]) / (fext[2] - fext[0])) * box[2];
      const py = box[1] + ((fext[3] - y) / (fext[3] - fext[1])) * box[3];
      const pad = 8;
      if (px < box[0] + pad || px > box[0] + box[2] - pad ||
          py < box[1] + pad || py > box[1] + box[3] - pad) return;
      left = (px / W) * 100;
      top = (py / H) * 100;
    } else {
      left = ((x - ext[0]) / (ext[2] - ext[0])) * 100;
      top = ((ext[3] - y) / (ext[3] - ext[1])) * 100;
      /* Keep labels off the range-bar column, scale bar, and edges. */
      if (left < 3 || left > 86 || top < 5 || top > 90) return;
    }
    labels.push({ name, left, top });
  };
  const PRIORITY = { "bay-area": ["San Francisco", "Oakland", "San Jose", "Palo Alto"] };
  const fromView = (view && view.labels) || (state.placeLabels || {})[city.slug] || [];
  const allow = PRIORITY[city.slug];
  const recs = allow
    ? allow.map((name) => fromView.find((r) => r.name === name)).filter(Boolean)
    : fromView;
  for (const rec of recs) add(rec.name, rec.lon, rec.lat);
  if (!recs.length) {
    add(city.short_name || city.name, city.lon, city.lat);
  }
  for (const lab of labels.slice(0, 4)) {
    const el = document.createElement("span");
    el.className = "map-place-label";
    el.textContent = lab.name;
    el.style.left = `${lab.left.toFixed(2)}%`;
    el.style.top = `${lab.top.toFixed(2)}%`;
    host.appendChild(el);
  }
  requestAnimationFrame(() => relayoutPlaceLabels(host));
}

function boxesOverlap(a, b, pad) {
  pad = pad == null ? 2 : pad;
  return !(a.right + pad <= b.left || a.left >= b.right + pad || a.bottom + pad <= b.top || a.top >= b.bottom + pad);
}

function relayoutPlaceLabels(host) {
  if (!host) return;
  host.querySelectorAll(".map-place-leader").forEach((el) => el.remove());
  const labels = [...host.querySelectorAll(".map-place-label")];
  if (labels.length < 2) return;
  const hr = host.getBoundingClientRect();
  if (hr.width < 8 || hr.height < 8) return;
  const items = labels.map((el) => {
    const r = el.getBoundingClientRect();
    return {
      el,
      ax: r.left + r.width / 2 - hr.left,
      ay: r.top + r.height / 2 - hr.top,
      w: r.width,
      h: r.height,
      x: r.left - hr.left,
      y: r.top - hr.top,
    };
  });
  const obstacles = [];
  const frame = host.parentElement;
  if (frame) {
    frame.querySelectorAll(".map-expand-btn, .map-info-btn-inframe, .map-info-btn").forEach((btn) => {
      const r = btn.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return;
      obstacles.push({
        x: r.left - hr.left,
        y: r.top - hr.top,
        w: r.width,
        h: r.height,
      });
    });
  }
  const pad = 2;
  const inside = (x, y, w, h) => x >= 2 && y >= 2 && x + w <= hr.width - 2 && y + h <= hr.height - 2;
  const boxOf = (it) => ({ left: it.x, right: it.x + it.w, top: it.y, bottom: it.y + it.h });
  const hitsObstacle = (it) => obstacles.some((o) => boxesOverlap(
    boxOf(it),
    { left: o.x, right: o.x + o.w, top: o.y, bottom: o.y + o.h },
    pad
  ));
  const hits = (it, i) => items.some((o, j) => j !== i && boxesOverlap(boxOf(it), boxOf(o), pad)) || hitsObstacle(it);
  const tries = [];
  for (const d of [8, 12, 16, 22, 28, 36, 46, 58]) {
    tries.push([0, d], [0, -d], [d, 0], [-d, 0], [d, d], [d, -d], [-d, d], [-d, -d]);
  }
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (!hits(it, i)) continue;
    const ox = it.x, oy = it.y;
    let placed = false;
    for (const [dx, dy] of tries) {
      const nx = ox + dx, ny = oy + dy;
      if (!inside(nx, ny, it.w, it.h)) continue;
      it.x = nx; it.y = ny;
      if (!hits(it, i)) { placed = true; break; }
    }
    if (!placed) {
      it.x = ox;
      it.y = oy;
      for (let step = 0; step < 60; step++) {
        it.y += 4;
        if (it.y + it.h > hr.height - 2) {
          it.y = Math.max(2, hr.height - 2 - it.h);
          break;
        }
        if (!hits(it, i)) break;
      }
    }
  }
  for (const it of items) {
    it.el.style.left = `${it.x + it.w / 2}px`;
    it.el.style.top = `${it.y + it.h / 2}px`;
    const cx = it.x + it.w / 2, cy = it.y + it.h / 2;
    const dist = Math.hypot(cx - it.ax, cy - it.ay);
    if (dist > 10) {
      const line = document.createElement("span");
      line.className = "map-place-leader";
      line.style.left = `${it.ax}px`;
      line.style.top = `${it.ay}px`;
      line.style.width = `${dist}px`;
      line.style.transform = `rotate(${Math.atan2(cy - it.ay, cx - it.ax)}rad)`;
      host.appendChild(line);
    }
  }
}

function relayoutAllPlaceLabels() {
  for (const id of ["map-place-labels", "full-map-place-labels", "map-expand-place-labels"]) {
    relayoutPlaceLabels(document.getElementById(id));
  }
}

function renderPanel() {
  const city = state.cities.find((c) => c.slug === state.selected);
  const stage = document.getElementById("compact-card");
  let note = document.getElementById("map-only-note");
  if (!note) {
    note = document.createElement("p");
    note.id = "map-only-note";
    note.className = "map-only-note";
    note.hidden = true;
    if (stage && stage.parentNode) stage.parentNode.insertBefore(note, stage.nextSibling);
  }
  const mapOnly = !city && isMapOnlySlug(state.selected);
  document.body.classList.toggle("map-only-view", mapOnly);
  if (!city) {
    if (stage) {
      stage.hidden = true;
      clearCompactMapSizing(stage);
    }
    if (mapOnly) {
      const d = SECONDARY_DOTS.find((x) => x.slug === state.selected);
      note.hidden = false;
      note.textContent = `${(d && (d.name || d.short_name)) || state.selected} — no geofence card yet.`;
    } else {
      note.hidden = true;
    }
    return;
  }
  if (stage) stage.hidden = false;
  note.hidden = true;
  renderCityCard(city);
}

function setCardText(id, text, className) {
  const el = document.getElementById(id);
  if (!el) return;
  if (text !== undefined) el.textContent = text;
  if (className !== undefined) el.className = className;
}

function renderCityCard(city) {
  if (!city) return;
  const alt = `${city.title} geofence map, road traffic of all vehicles (not Tesla miles)`;
  applyCardCrop(city);
  for (const id of ["card-image", "full-card-image", "map-expand-image"]) {
    const img = document.getElementById(id);
    if (img) {
      img.src = cardSrc(city);
      img.alt = alt;
    }
  }
  setCardText("panel-title", city.title);
  setCardText("full-panel-title", city.title);

  const wk = weekSinceSpotted(city);
  for (const id of ["stat-week", "full-stat-week"]) setTrioWeek(document.getElementById(id), wk);

  renderRankLine(city);
  applyRankLine(city, {
    lineId: "full-rank-line",
    ordId: "full-stat-rank",
    expId: "full-rank-explainer",
    infoId: "full-rank-info-text",
  });
  const compactInfo = document.getElementById("rank-info-text");
  const infoEl = document.getElementById("full-rank-info-text");
  if (compactInfo && infoEl) compactInfo.textContent = infoEl.textContent;

  const pctLabel = fmtPctWhole(city.pct_of_goal);
  for (const id of ["stat-pct-goal", "full-stat-pct-goal"]) {
    setCardText(id, pctLabel || "n/a", trioClass(!pctLabel));
  }

  renderSatSpark(city);
  const date50 = city.projected_50pct_date || null;
  const naReason = !date50 && window.growthModel && typeof window.growthModel.growthNaReason === "function"
    ? window.growthModel.growthNaReason(city.slug)
    : "";
  const lowConf = !!(window.hasLowSampleConfidence && window.hasLowSampleConfidence(city));
  setGoal50Line(document.getElementById("stat-50-line"), date50, naReason, lowConf);
  setGoal50Line(document.getElementById("full-stat-50-line"), date50, naReason, lowConf);
  if (typeof window.syncLowConfTips === "function") window.syncLowConfTips(lowConf);
  setProdWeeksLine(document.getElementById("stat-prod-weeks"), city);
  setProdWeeksLine(document.getElementById("full-stat-prod-weeks"), city);

  const obs = observedWeeklyLabel(city);
  setTrioGrowth(document.getElementById("stat-growth"), obs.text, obs.flag);
  setTrioGrowth(document.getElementById("full-stat-growth"), obs.text, obs.flag);
  const growInfoText = obs.info || (obs.flag && obs.flag.reason) || "";
  if (growInfoText) {
    for (const id of ["growth-info-text", "full-growth-info-text"]) {
      const el = document.getElementById(id);
      if (el) el.textContent = growInfoText;
    }
  }

  let n = city.robotaxis;
  if (window.growthModel && typeof window.growthModel.paramsFor === "function") {
    const p = window.growthModel.paramsFor(city.slug);
    if (p && p.N0 != null) n = p.N0;
  }
  const taxiText = n == null || Number.isNaN(Number(n)) ? "n/a" : fmtInt(n);
  for (const id of ["stat-robotaxis", "full-stat-robotaxis"]) setCardText(id, taxiText);
  fillRobotaxiHistoryLists(city.slug);

  for (const id of ["stat-vmt", "full-stat-vmt"]) setCardText(id, fmtVmtLine(city));
  fillVmtInfo(city);
  renderMetroCardMaps(city);
  fillCoverageLine(city);

  const satPer100k = satPer100kGoal(city);
  const current = city.robotaxis_per_100k;
  const curText = current == null || Number.isNaN(Number(current)) ? "n/a" : String(Math.round(Number(current)));
  for (const id of ["stat-per100k-current", "full-stat-per100k-current"]) setCardText(id, curText);
  for (const id of ["stat-per100k-goal", "full-stat-per100k-goal"]) setCardText(id, String(satPer100k));
  const denEl = document.getElementById("full-stat-per100k-den");
  if (denEl) denEl.textContent = ` / ${satPer100k} robotaxis per 100k ppl`;

  setOtherFleets("stat-other", "other-info-text", city.slug);
  setOtherFleets("full-stat-other", "full-other-info-text", city.slug);

  renderPlaceLabels(city, "map-place-labels");
  renderPlaceLabels(city, "full-map-place-labels");
  renderPlaceLabels(city, "map-expand-place-labels");
  fillFullCardDetails(city);
  if (window.growthModel && typeof window.growthModel.applyToPanel === "function") {
    window.growthModel.applyToPanel(city);
  }
}

function renderFullCard() {
  const city = state.cities.find((c) => c.slug === state.selected);
  if (!city) return;
  renderCityCard(city);
}

const SAT_MEANING_TEXT =
  "Goal: 1 robotaxi per 250 people in the geofence.";
const SAT_CAVEAT_TEXT =
  "Very rough guess (est.). Free interpretation of James Douma’s old Chicago fleet modeling. Not affiliated with, sponsored or endorsed by James Douma.";

function setupSatDetail() {
  const btn = $("#btn-sat-detail");
  const detail = $("#sat-detail");
  if (!btn || !detail || btn.dataset.bound) return;
  btn.dataset.bound = "1";

  const meaning = $("#sat-meaning");
  const caveat = $("#sat-caveat");
  if (meaning) meaning.textContent = SAT_MEANING_TEXT;
  if (caveat) caveat.textContent = SAT_CAVEAT_TEXT;

  let pinned = false;
  let closeTimer = null;
  const CLOSE_DELAY_MS = 280;
  const desktopHover = () => window.matchMedia("(hover: hover) and (pointer: fine)").matches;

  const sync = (open) => {
    btn.setAttribute("aria-expanded", open ? "true" : "false");
    btn.setAttribute("aria-label", open ? "Hide saturation details" : "Show saturation details");
    detail.hidden = !open;
  };
  const cancelClose = () => {
    if (closeTimer) {
      clearTimeout(closeTimer);
      closeTimer = null;
    }
  };
  const openNow = () => {
    cancelClose();
    sync(true);
  };
  const scheduleClose = () => {
    if (pinned) return;
    cancelClose();
    closeTimer = setTimeout(() => {
      closeTimer = null;
      if (pinned) return;
      const active = document.activeElement;
      if (active === btn || detail.contains(active)) return;
      sync(false);
    }, CLOSE_DELAY_MS);
  };

  btn.addEventListener("click", () => {
    if (pinned) {
      pinned = false;
      sync(false);
    } else {
      pinned = true;
      openNow();
    }
  });
  btn.addEventListener("focus", openNow);
  btn.addEventListener("blur", () => {
    if (!pinned) scheduleClose();
  });
  btn.addEventListener("pointerenter", () => {
    if (desktopHover()) openNow();
  });
  btn.addEventListener("pointerleave", () => {
    if (desktopHover() && !pinned) scheduleClose();
  });
  detail.addEventListener("pointerenter", () => {
    if (desktopHover()) {
      cancelClose();
      if (btn.getAttribute("aria-expanded") === "true") openNow();
    }
  });
  detail.addEventListener("pointerleave", () => {
    if (desktopHover() && !pinned) scheduleClose();
  });
}

function setStat(id, text, muted, note) {
  const dd = document.getElementById(id);
  if (!dd) return;
  dd.textContent = text;
  dd.className = muted ? (text === "pending" ? "pending" : "na") : "";
  if (note) {
    const s = document.createElement("span");
    s.className = "note";
    s.textContent = note;
    dd.appendChild(s);
  }
}

function setStatus(html, kind) {
  const el = $("#status");
  el.className = "status" + (kind ? ` ${kind}` : "");
  el.innerHTML = html || "";
}


function isCitySlug(s) {
  return !!(s && state.cities && state.cities.some((c) => c.slug === s));
}

function parseViewHash() {
  const snap = window.INBOUND_SHARE || {};
  /* Until app boot consumes the inbound snapshot, ignore hashes written
     after load (growth.js can finish first and replaceState #austin). */
  const live = decodeURIComponent((location.hash || "").replace(/^#/, ""));
  const raw = !snap.appApplied ? (snap.hash || "") : live;
  const [hashPart, view] = (raw || "").split("/");
  const queryCity = snap.city
    || new URLSearchParams(location.search).get("city")
    || "";
  const slug = isViewSlug(hashPart) ? hashPart : (isViewSlug(queryCity) ? queryCity : "");
  /* Map-only cities have no full card; keep #los-angeles, not #los-angeles/full. */
  const full = isCitySlug(hashPart) && view === "full";
  return { slug, full };
}

function extrasFor(slug) {
  return (state.extras && state.extras[slug]) || {};
}

/* When true, each card’s per-100k goal and sat % use the density-adjusted
 * Douma cap (adjusted goal ÷ pop × 100k). Default stays on the standard
 * 1-per-250 / 400 robotaxis per 100k ppl figures. */
const USE_ADJUSTED_GOAL = false;

function standardSatPer100k() {
  const ratio = (state.data && state.data.douma_ratio) || 250;
  return Math.round(100000 / ratio);
}

function goalForCity(city) {
  const extra = extrasFor(city && city.slug);
  if (USE_ADJUSTED_GOAL && extra.adjusted_goal != null && !Number.isNaN(Number(extra.adjusted_goal))) {
    return Number(extra.adjusted_goal);
  }
  return city && city.douma_goal != null && !Number.isNaN(Number(city.douma_goal))
    ? Number(city.douma_goal) : null;
}

function satPer100kGoal(city) {
  const extra = extrasFor(city && city.slug);
  if (USE_ADJUSTED_GOAL && extra.adjusted_per_100k != null && !Number.isNaN(Number(extra.adjusted_per_100k))) {
    return Math.round(Number(extra.adjusted_per_100k));
  }
  return standardSatPer100k();
}

function setGoal50Line(el, dateLabel, naReason, lowConf) {
  if (!el) return;
  const ok = !!dateLabel;
  el.className = "goal-50" + (ok ? "" : " na");
  el.textContent = "";
  el.removeAttribute("title");
  const note = document.createElement("span");
  note.className = "goal-50-note";
  if (!ok) {
    /* Bay Area and other true n/a cases stay n/a; do not invent a date. */
    el.append("50% adoption: n/a");
    if (naReason) {
      note.textContent = naReason;
      el.appendChild(note);
    }
    return;
  }
  el.append("50% adoption: ");
  const span = document.createElement("span");
  span.className = "goal-50-when";
  span.textContent = `${dateLabel} (est.)`;
  el.appendChild(span);
  /* v1.012: low-confidence copy lives in the (i) tooltips, not on the card. */
}

function syncLowConfTips(on) {
  const show = !!on;
  document.querySelectorAll(".tip-low-conf").forEach((el) => {
    el.hidden = !show;
  });
}
window.syncLowConfTips = syncLowConfTips;

function fillAdjustedGoal(id, city) {
  const el = document.getElementById(id);
  if (!el) return;
  /* Display stays off while USE_ADJUSTED_GOAL is false; the helpers above remain for when it is turned on. */
  if (!USE_ADJUSTED_GOAL) {
    el.hidden = true;
    el.textContent = "";
    return;
  }
  const extra = extrasFor(city && city.slug);
  const kAdj = extra.adjusted_goal;
  if (kAdj == null || Number.isNaN(Number(kAdj))) {
    el.hidden = true;
    el.textContent = "";
    return;
  }
  el.hidden = false;
  el.textContent = `Density-adjusted goal: ${fmtInt(kAdj)} robotaxis (est.) very rough guess`;
}

function syncDensityCapDisplay() {
  /* Density (est.) card lines were removed in v1.003. Ranking still has
     the Density (people/sq mi) column. Adjusted-goal display stays off
     while USE_ADJUSTED_GOAL is false. */
  document.querySelectorAll(".density-cap-note").forEach((el) => {
    el.hidden = !USE_ADJUSTED_GOAL;
  });
}


window.fillDoumaNowCounts = function fillDoumaNowCounts(city) {
  let n = city && city.robotaxis;
  let dateText = "";
  if (window.growthModel && typeof window.growthModel.paramsFor === "function") {
    const p = window.growthModel.paramsFor(city && city.slug);
    if (p && p.N0 != null) n = p.N0;
    const pts = ((p && p.points) || []).filter((x) => x.in_service != null && x.date);
    pts.sort((a, b) => String(a.date).localeCompare(String(b.date)));
    const last = pts[pts.length - 1];
    if (last && last.date) {
      const d = new Date(last.date + "T00:00:00");
      if (!Number.isNaN(d.getTime())) {
        dateText = `${d.getDate()} ${d.toLocaleString("en-US", { month: "short" })} ${d.getFullYear()}`;
      }
    }
  }
  const text = (n == null || Number.isNaN(Number(n)))
    ? "In-service count n/a"
    : (dateText ? `${fmtInt(n)} robotaxis (${dateText})` : `${fmtInt(n)} robotaxis`);
  document.querySelectorAll(".douma-now-count").forEach((el) => { el.textContent = text; });
}

window.setGoal50Line = setGoal50Line;

const CYBERCAB_PROD_PER_WEEK = 106;

function fleetGoalForCity(city) {
  /* 100% fleet = the Douma goal already used as the card's 400-per-100k
     denominator (1 robotaxi per 250 residents). Not a VMT-derived fleet. */
  if (!city) return null;
  const raw = (typeof goalForCity === "function" ? goalForCity(city) : null)
    ?? city.douma_goal
    ?? city.K;
  const n = Number(raw);
  return (!Number.isNaN(n) && n > 0) ? n : null;
}

function weeksOfProductionTo50(city) {
  const fleet = fleetGoalForCity(city);
  if (fleet == null) return null;
  return Math.round((0.5 * fleet) / CYBERCAB_PROD_PER_WEEK);
}

function setProdWeeksLine(el, city) {
  if (!el) return;
  const n = weeksOfProductionTo50(city);
  el.classList.toggle("na", n == null);
  const num = el.querySelector(".prod-weeks-n");
  const units = el.querySelector(".prod-weeks-units");
  if (num) num.textContent = n == null ? "n/a" : String(n);
  if (units) units.hidden = false;
  requestAnimationFrame(fitProdWeeksLine);
}

function fitProdWeeksLine() {
  /* v1.015: size comes from CSS (match the 50% adoption line). Wrapping is
     allowed at every breakpoint; do not shrink the type to force one row. */
  document.querySelectorAll(".prod-weeks").forEach((el) => {
    el.style.fontSize = "";
  });
}

window.setProdWeeksLine = setProdWeeksLine;
window.USE_ADJUSTED_GOAL = USE_ADJUSTED_GOAL;

function setOtherFleets(id, infoId, slug) {
  const el = document.getElementById(id);
  const info = document.getElementById(infoId);
  if (!el) return;
  const city = (state.cities || []).find((c) => c.slug === slug);
  const row = lookupStage({ slug, city });
  const names = operatorNamesFromRow(row);
  const head = el.closest(".other-fleets") && el.closest(".other-fleets").querySelector("dt");
  if (head) head.textContent = "Vehicle count";
  if (!names.length) {
    el.textContent = "n/a";
    el.className = "other-fleets-value na";
    if (info) info.textContent = "No sourced robotaxi operator in this geofence.";
    return;
  }
  el.className = "other-fleets-value";
  el.replaceChildren();
  names.forEach((name, i) => {
    if (i) {
      const sep = document.createElement("span");
      sep.className = "fleet-sep";
      sep.textContent = "·";
      el.appendChild(sep);
    }
    const tesla = /^tesla(\b|\s|$)/i.test(name);
    const label = String(name || "").replace(/\s*Robotaxi\s*/gi, " ").replace(/\s+/g, " ").trim() || name;
    let count = "n/a";
    if (tesla && city && city.robotaxis != null && !Number.isNaN(Number(city.robotaxis))) {
      count = Number(city.robotaxis).toLocaleString("en-US");
    } else if (!tesla) {
      const also = ((row && row.also) || []).find((a) => a && String(a.operator || "").toLowerCase() === name.toLowerCase());
      if (also && also.count != null && !Number.isNaN(Number(also.count))) {
        count = Number(also.count).toLocaleString("en-US");
      }
    }
    let text = `${label} ${count}`;
    if (tesla) {
      const wk = weekSinceSpotted(city);
      if (wk != null && wk !== 0) text += ` · Week ${wk}`;
    }
    const span = document.createElement("span");
    span.className = tesla ? "fleet-name tesla" : "fleet-name other";
    span.textContent = text;
    el.appendChild(span);
  });
  if (info) {
    info.replaceChildren();
    const bits = [];
    if (row && row.source) bits.push(row.source);
    for (const a of (row && row.also) || []) {
      if (a && a.note) bits.push(`${a.operator}: ${a.note}`);
    }
    bits.push("Fleet counts are shown only when a per-operator count has been published; otherwise n/a.");
    bits.forEach((s) => {
      const p = document.createElement("p");
      p.textContent = s;
      info.appendChild(p);
    });
  }
}


function fmtIsoDay(iso) {
  if (!iso) return "n/a";
  const d = new Date(String(iso) + (String(iso).length <= 10 ? "T00:00:00" : ""));
  if (Number.isNaN(d.getTime())) return String(iso);
  const mon = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
  return `${d.getDate()} ${mon[d.getMonth()]} ${d.getFullYear()}`;
}

window.fmtCountDate = function fmtCountDate(iso) {
  if (!iso) return "n/a";
  const raw = String(iso);
  const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${Number(m[3])}/${Number(m[2])}/${m[1]}`;
  const d = new Date(raw + (raw.length <= 10 ? "T00:00:00" : ""));
  if (Number.isNaN(d.getTime())) return raw;
  return `${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`;
}

function pointSourceText(pt) {
  if (!pt) return "";
  const s = (pt.source || "").trim();
  return s;
}

window.fillRobotaxiHistoryLists = function fillRobotaxiHistoryLists(slug) {
  /* History is not shown on the compact or expanded card main views.
     Dated counts live only in the collapsed "Robotaxi counts" section
     (#full-sec-counts / #full-count-history), filled by fillFullCardDetails. */
  return slug;
}

function historyPointsFor(slug) {
  if (window.growthModel && typeof window.growthModel.paramsFor === "function") {
    const p = window.growthModel.paramsFor(slug);
    if (p && Array.isArray(p.points)) {
      return p.points.filter((pt) => pt && pt.date && pt.in_service != null);
    }
  }
  return [];
}

function drawCountHistorySpark(host, points) {
  if (!host) return;
  host.innerHTML = "";
  if (!points.length) {
    const p = document.createElement("p");
    p.className = "na";
    p.textContent = "No published in-service count.";
    host.appendChild(p);
    return;
  }
  if (points.length === 1) {
    const p = document.createElement("p");
    p.className = "vmt-method";
    p.textContent = "Only one published count — not enough points for a sparkline.";
    host.appendChild(p);
    return;
  }
  const W = 520, H = 88, m = { l: 8, r: 8, t: 10, b: 16 };
  const iw = W - m.l - m.r, ih = H - m.t - m.b;
  const xs = points.map((pt) => new Date(pt.date + "T00:00:00").getTime());
  const ys = points.map((pt) => Number(pt.in_service));
  const x0 = Math.min(...xs), x1 = Math.max(...xs);
  const y0 = 0, y1 = Math.max(...ys) * 1.08 || 1;
  const xOf = (t) => m.l + ((t - x0) / Math.max(1, x1 - x0)) * iw;
  const yOf = (v) => m.t + (1 - (v - y0) / (y1 - y0)) * ih;
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, "aria-hidden": "true" });
  const d = points.map((pt, i) => `${i ? "L" : "M"} ${xOf(xs[i]).toFixed(1)} ${yOf(ys[i]).toFixed(1)}`).join(" ");
  svg.appendChild(svgEl("path", { d, fill: "none", stroke: "var(--accent)", "stroke-width": 2, "stroke-linecap": "round", "stroke-linejoin": "round" }));
  for (let i = 0; i < points.length; i++) {
    svg.appendChild(svgEl("circle", { cx: xOf(xs[i]).toFixed(1), cy: yOf(ys[i]).toFixed(1), r: 2.4, fill: "var(--accent)" }));
  }
  host.appendChild(svg);
}

function setFact(id, text, na) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = text;
  el.classList.toggle("na", !!na);
}


function congestionFor(slug) {
  const pack = state.congestion || {};
  return (pack.cities && pack.cities[slug]) || null;
}

function fmtCongestionCell(rec) {
  if (!rec || rec.rank_of_101 == null || rec.delay_hours_per_auto_commuter == null) {
    return { rankText: "n/a", delayText: "n/a", sort: null, delay: null, title: "No TTI urban-area match." };
  }
  const rankText = `#${rec.rank_of_101}/101`;
  const delayText = String(rec.delay_hours_per_auto_commuter);
  let title = rec.urban_area ? `TTI urban area: ${rec.urban_area}` : "";
  if (rec.also && rec.also.length) {
    const bits = rec.also.map((a) =>
      `${a.urban_area}: #${a.rank_of_101}/101 · ${a.delay_hours_per_auto_commuter} hrs/commuter/yr`
    );
    title = (title ? `${title}. ` : "") + `Also ${bits.join("; ")}.`;
  }
  return { rankText, delayText, sort: rec.rank_of_101, delay: rec.delay_hours_per_auto_commuter, title };
}

function rankTableCities() {
  return (state.cities || []).filter((c) => c && c.in_picker !== false);
}

if (!state.rankSort) state.rankSort = { key: "popRank", dir: "asc" };

function rankTableRows() {
  const rows = rankTableCities().map((city) => {
    const extra = extrasFor(city.slug);
    const parsed = parseRankLabel(city.rank_label);
    const popRank = parsed.parts.length ? parsed.parts[0].rank : null;
    const metroRank = (city.metro_rank == null || Number.isNaN(Number(city.metro_rank))) ? null : Number(city.metro_rank);
    const rankLine = cityMetroParts(city).visible;
    const density = extra.density_per_sq_mi;
    const cong = fmtCongestionCell(congestionFor(city.slug));
    return {
      slug: city.slug,
      name: city.short_name || city.name || city.title || city.slug,
      popRank,
      metroRank,
      rankLine,
      density: (density == null || Number.isNaN(Number(density))) ? null : Number(density),
      congestion: cong.sort,
      congestionText: cong.rankText,
      delay: cong.delay,
      delayText: cong.delayText,
      congestionTitle: cong.title,
    };
  });
  const { key, dir } = state.rankSort || { key: "popRank", dir: "asc" };
  const sign = dir === "desc" ? -1 : 1;
  rows.sort((a, b) => {
    if (key === "name") return sign * String(a.name).localeCompare(String(b.name), "en-US");
    const av = a[key];
    const bv = b[key];
    if (av == null && bv == null) return String(a.name).localeCompare(String(b.name), "en-US");
    if (av == null) return 1;
    if (bv == null) return -1;
    if (av !== bv) return sign * (av - bv);
    return String(a.name).localeCompare(String(b.name), "en-US");
  });
  return rows;
}

function renderRankTable() {
  const body = document.getElementById("full-rank-table-body");
  if (!body) return;
  body.innerHTML = "";
  const current = state.selected;
  for (const row of rankTableRows()) {
    const tr = document.createElement("tr");
    if (row.slug === current) tr.classList.add("is-current");
    const nameTd = document.createElement("td");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "rank-city-btn";
    btn.textContent = row.name;
    btn.addEventListener("click", () => selectCity(row.slug));
    nameTd.appendChild(btn);
    const popTd = document.createElement("td");
    if (row.popRank == null && row.metroRank == null) {
      popTd.textContent = "n/a";
      popTd.className = "na";
    } else {
      const citySpan = document.createElement("span");
      citySpan.className = "rank-city-part";
      citySpan.textContent = row.popRank == null ? "City n/a" : `City #${row.popRank}`;
      const sep = document.createElement("span");
      sep.className = "rank-sep";
      sep.textContent = " · ";
      const metroSpan = document.createElement("span");
      metroSpan.className = "rank-metro-part";
      metroSpan.textContent = row.metroRank == null ? "Metro n/a" : `Metro #${row.metroRank}`;
      popTd.append(citySpan, sep, metroSpan);
    }
    const densTd = document.createElement("td");
    if (row.density == null) {
      densTd.textContent = "n/a";
      densTd.className = "na";
    } else {
      densTd.textContent = Math.round(row.density).toLocaleString("en-US");
    }
    nameTd.classList.add("rank-name");
    popTd.classList.add("num");
    densTd.classList.add("num");
    const congTd = document.createElement("td");
    congTd.className = "num" + (row.congestion == null ? " na" : "");
    congTd.textContent = row.congestionText;
    if (row.congestionTitle) congTd.title = row.congestionTitle;
    const delayTd = document.createElement("td");
    delayTd.className = "num" + (row.delay == null ? " na" : "");
    delayTd.textContent = row.delayText;
    if (row.congestionTitle) delayTd.title = row.congestionTitle;
    tr.append(nameTd, popTd, densTd, congTd, delayTd);
    body.appendChild(tr);
  }
  const sources = document.getElementById("full-rank-sources");
  if (sources) {
    const pack = state.congestion || {};
    const congNote = pack.source
      ? `Congestion: ${pack.source} (${pack.data_year} data) — ${pack.metric} (annual, not monthly), rank among ${pack.rank_universe}. Dallas and Fort Worth share the Dallas-Fort Worth-Arlington urban area. Bay Area uses San Francisco-Oakland; San Jose is #5/101 · 94 hrs/commuter/yr.`
      : "Congestion: n/a — no cited TTI or INRIX figure loaded.";
    sources.textContent = `City ranks are incorporated places; metro ranks are metropolitan area population (Census Vintage 2025, 1 July 2025). Dallas and Fort Worth share the Dallas-Fort Worth-Arlington metro. The Bay Area metro rank is San Francisco-Oakland-Fremont; San Jose is in a separate metro (#36). Density: people per square mile over the densest 90% of the geofence, 2020 Census block groups (1 April 2020). ${congNote}`;
  }
  document.querySelectorAll("#full-rank-table .rank-sort").forEach((btn) => {
    const key = btn.getAttribute("data-sort");
    const on = state.rankSort && state.rankSort.key === key;
    btn.setAttribute("aria-sort", on ? (state.rankSort.dir === "desc" ? "descending" : "ascending") : "none");
  });
}

function setupRankTable() {
  if (setupRankTable.bound) return;
  const table = document.getElementById("full-rank-table");
  if (!table) return;
  setupRankTable.bound = true;
  table.addEventListener("click", (ev) => {
    const btn = ev.target.closest(".rank-sort");
    if (!btn || !table.contains(btn)) return;
    const key = btn.getAttribute("data-sort");
    if (!key) return;
    const cur = state.rankSort || { key: "popRank", dir: "asc" };
    if (cur.key === key) {
      cur.dir = cur.dir === "asc" ? "desc" : "asc";
    } else {
      cur.key = key;
      cur.dir = (key === "name" || key === "popRank" || key === "congestion") ? "asc" : "desc";
    }
    state.rankSort = cur;
    renderRankTable();
  });
}

function fillFullCardDetails(city) {
  if (!city) return;
  const extra = extrasFor(city.slug);
  const areaEl = document.getElementById("full-stat-area");
  if (areaEl) {
    if (extra.area_sq_mi == null) {
      areaEl.textContent = "n/a";
    } else {
      const areaTxt = `${Math.round(extra.area_sq_mi).toLocaleString("en-US")} sq mi`;
      const dens = extra.density_per_sq_mi;
      areaEl.textContent = (USE_ADJUSTED_GOAL && dens != null && !Number.isNaN(Number(dens)))
        ? `${areaTxt} · ${Math.round(Number(dens)).toLocaleString("en-US")} people/sq mi (est.)`
        : areaTxt;
    }
    areaEl.classList.toggle("na", extra.area_sq_mi == null);
  }
  syncDensityCapDisplay();
  const roadEl = document.getElementById("full-stat-roads");
  if (roadEl) {
    roadEl.textContent = extra.road_mi == null ? "n/a" : `${Math.round(extra.road_mi).toLocaleString("en-US")} mi`;
    roadEl.classList.toggle("na", extra.road_mi == null);
  }

  const parsed = parseRankLabel(city.rank_label);
  const lead = document.getElementById("full-rank-lead");
  if (lead) {
    const parts = cityMetroParts(city);
    if (!parts.parsed.parts.length && !parts.metro) {
      lead.textContent = "n/a";
      lead.className = "na";
    } else {
      lead.textContent = parts.visible;
      lead.className = "";
      lead.title = rankTipText(city, parts.parsed);
    }
  }
  const rankHost = document.getElementById("full-city-ranks");
  const placesLabel = document.getElementById("full-rank-places-label");
  if (rankHost) {
    rankHost.innerHTML = "";
    const ranks = extra.ranks || [];
    if (placesLabel) placesLabel.hidden = !ranks.length;
    if (!ranks.length) {
      /* The comparable table above is the ranking; hide an empty places list. */
    } else {
      for (const r of ranks) {
        const li = document.createElement("li");
        li.textContent = r.name ? `#${r.rank} ${r.name}` : `#${r.rank}`;
        rankHost.appendChild(li);
      }
    }
  }
  renderRankTable();

  const pop = city.residents;
  const goal = city.douma_goal != null ? Number(city.douma_goal) : null;
  let n = city.robotaxis;
  if (window.growthModel && typeof window.growthModel.paramsFor === "function") {
    const gp = window.growthModel.paramsFor(city.slug);
    if (gp && gp.N0 != null) n = gp.N0;
    if (gp && gp.K != null) {
      /* K is the standard Douma goal; keep the card's published goal unless missing */
    }
  }
  const k = goal;
  setFact("full-douma-pop", pop == null ? "n/a" : `${fmtInt(pop)} people`, pop == null);
  const nowPctNice = fmtNicePct(city.pct_of_goal);
  const nowText = n == null
    ? "n/a"
    : (nowPctNice ? `${nowPctNice} · ${fmtNiceCount(n)}` : fmtNiceCount(n));
  setFact("full-douma-now", nowText, n == null);
  setFact("full-douma-goal", k == null ? "n/a" : fmtNiceCount(k), k == null);
  setFact("full-douma-50", k == null ? "n/a" : fmtNiceCount(Math.round(k * 0.5)), k == null);
  setFact("full-douma-84", k == null ? "n/a" : fmtNiceCount(Math.round(k * 0.84)), k == null);
  const fill = document.getElementById("full-douma-bar-fill");
  if (fill) {
    const pct = (k && n != null && k > 0) ? Math.max(0, Math.min(100, (Number(n) / k) * 100)) : 0;
    fill.style.width = `${pct}%`;
    fill.style.display = (k == null || n == null) ? "none" : "";
  }
  const nowMark = document.getElementById("full-douma-now-mark");
  if (nowMark && k && n != null && k > 0) {
    const pct = Math.max(0, Math.min(100, (Number(n) / k) * 100));
    if (pct < 18) {
      nowMark.style.left = "0";
      nowMark.style.right = "auto";
      nowMark.style.transform = "translateX(0)";
      nowMark.style.textAlign = "left";
    } else if (pct > 82) {
      nowMark.style.left = "auto";
      nowMark.style.right = `${100 - pct}%`;
      nowMark.style.transform = "translateX(0)";
      nowMark.style.textAlign = "right";
    } else {
      nowMark.style.left = `${pct}%`;
      nowMark.style.right = "auto";
      nowMark.style.transform = "translateX(-50%)";
      nowMark.style.textAlign = "center";
    }
  }

  const pts = historyPointsFor(city.slug);
  fillRobotaxiHistoryLists(city.slug);
  drawCountHistorySpark(document.getElementById("full-count-spark"), pts);
  const body = document.getElementById("full-count-history");
  if (body) {
    body.innerHTML = "";
    if (!pts.length) {
      const tr = document.createElement("tr");
      tr.innerHTML = '<td colspan="4" class="na">No published in-service count.</td>';
      body.appendChild(tr);
    } else {
      for (const pt of pts) {
        const tr = document.createElement("tr");
        const td1 = document.createElement("td");
        td1.textContent = fmtCountDate(pt.date);
        const td2 = document.createElement("td");
        td2.textContent = `${fmtInt(pt.in_service)} robotaxis`;
        const tdSrc = document.createElement("td");
        const src = pointSourceText(pt);
        tdSrc.textContent = src || "n/a";
        if (!src) tdSrc.className = "na";
        const td3 = document.createElement("td");
        td3.textContent = pt.note || "n/a";
        if (!pt.note) td3.className = "na";
        tr.append(td1, td2, tdSrc, td3);
        body.appendChild(tr);
      }
    }
  }
  setOtherFleets("full-stat-other", "full-other-info-text", city.slug);

  const vmtFrac = city.robotaxi_share_of_local_vmt;
  const vmt = vmtFrac == null ? "n/a" : (fmtPctWhole(vmtFrac * 100) || "n/a");
  setFact("full-vmt-share", vmt, vmt === "n/a");
  const annual = city.local_vmt_annual;
  const annualText = annual == null || Number.isNaN(Number(annual))
    ? "n/a"
    : `${fmtInt(Math.round(Number(annual)))} mi/yr`;
  setFact("full-vmt-annual", annualText, annualText === "n/a");
  const method = document.getElementById("full-vmt-method");
  if (method) {
    const mi = (state.data && state.data.avg_annual_mi_per_robotaxi) || 49626;
    method.textContent = vmt === "n/a"
      ? "n/a — no published robotaxi count or geofence VMT for this city."
      : `Share is estimated robotaxi miles in the geofence divided by all vehicle miles in the geofence (est.). Robotaxi miles use ${fmtInt(mi)} mi/yr per car, from the Tesla Robotaxi Safety Report, Austin week ending 18 Oct 2026 (437,800 driverless mi ÷ 7 ÷ ~460 cars × 365). Geofence VMT is annual miles (mi/yr) from FHWA HPMS 2024 / BTS NTAD (data as of 31 Dec 2024).`;
  }

  const src = document.getElementById("full-sources");
  if (src) {
    src.innerHTML = "";
    const lines = [
      "Robotaxi Tracker, retrieved 29 Nov 2026 — in-service counts.",
      "James Douma, Chicago ride-share model — saturation goal (1 per 250 people).",
      "Census 2020 blocks clipped to the current fence — residents. Census Vintage 2025 — city ranks and metro ranks.",
    ];
    if (USE_ADJUSTED_GOAL) {
      lines.push("Census 2020 block groups and PL 94-171, densest 90% of area vs City of Chicago — density-adjusted goal (est.).");
    }
    lines.push(
      "Tesla Robotaxi Safety Report, week ending 18 Oct 2026 — miles per car (est.).",
      "FHWA HPMS 2024 / BTS NTAD (data as of 31 Dec 2024) — geofence road miles and VMT (mi/yr).",
      "EwoutH/robotaxi_stats, CC BY 4.0 — geofence outlines.",
      "OpenStreetMap contributors — basemap.",
    );
    for (const line of lines) {
      const li = document.createElement("li");
      li.textContent = line;
      src.appendChild(li);
    }
  }
}

function setViewHash(slug, full) {
  const url = new URL(location.href);
  /* Canonical share URL is #slug or #slug/full. Never leave a stale ?city=. */
  url.searchParams.delete("city");
  url.hash = slug ? (full ? `${slug}/full` : slug) : "";
  const next = `${url.pathname}${url.search}${url.hash}`;
  const cur = `${location.pathname}${location.search}${location.hash}`;
  if (next !== cur) history.replaceState(null, "", url);
}

function normalizeShareUrl() {
  /* Do not run before cities are loaded — growth.js may finish first and
     would otherwise write #austin (the default) and drop ?city=. */
  if (!state.cities || !state.cities.length) return;
  const boot = parseViewHash();
  const slug = boot.slug || state.selected;
  const full = boot.full || document.body.classList.contains("full-card-open");
  if (slug) setViewHash(slug, full);
  else if (new URLSearchParams(location.search).has("city")) {
    const url = new URL(location.href);
    url.searchParams.delete("city");
    history.replaceState(null, "", url);
  }
  if (window.INBOUND_SHARE) window.INBOUND_SHARE.appApplied = true;
}

function setupChartSectionCollapse() {
  /* The in-page S-curve stays expanded by default at every width.
     At ≤800px the summary remains so a reader can collapse it. Do not
     force-close on the narrow breakpoint — that hid the chart on load. */
}


function cityAccent(slug) {
  if (slug && window.growthModel && typeof window.growthModel.cityColor === "function") {
    const c = window.growthModel.cityColor(slug);
    if (c) return c;
  }
  return getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#ff2d2d";
}

const JUMP_HIGHLIGHT_MS = 1100;

function revealJumpTarget(target, opts) {
  if (!target) return;
  opts = opts || {};
  /* Auto-expand any enclosing <details> so the target is actually visible. */
  let node = target;
  while (node && node !== document.body) {
    if (node.tagName === "DETAILS") node.open = true;
    node = node.parentElement;
  }
  const color = opts.color || cityAccent(opts.slug || state.selected);
  const pulse = (el) => {
    if (!el) return;
    el.style.setProperty("--jump-color", color);
    el.classList.remove("jump-highlight");
    void el.offsetWidth;
    el.classList.add("jump-highlight");
    const done = () => el.classList.remove("jump-highlight");
    el.addEventListener("animationend", done, { once: true });
    window.setTimeout(done, JUMP_HIGHLIGHT_MS + 150);
  };
  const scrollEl = opts.scrollEl || target;
  /* Start the highlight immediately so a slow smooth-scroll cannot eat it. */
  pulse(target);
  (opts.also || []).forEach(pulse);
  scrollEl.scrollIntoView({ behavior: "smooth", block: opts.block || "start" });
}

window.revealJumpTarget = revealJumpTarget;
window.cityAccent = cityAccent;
window.normalizeShareUrl = normalizeShareUrl;
window.setViewHash = setViewHash;

function openFullCard(opts) {
  opts = opts || {};
  closeMapExpand({ skipRestore: true });
  if (isMapOnlySlug(state.selected)) {
    const view = document.getElementById("full-card-view");
    if (view) view.hidden = true;
    document.body.classList.remove("full-card-open");
    if (!opts.skipHash) setViewHash(state.selected, false);
    return;
  }
  const city = state.cities && state.cities.find((c) => c.slug === state.selected);
  if (!city) return;
  renderCityCard(city);
  const view = document.getElementById("full-card-view");
  if (view) view.hidden = false;
  document.body.classList.add("full-card-open");
  document.body.classList.remove("map-expand-open");
  if (!opts.skipHash) setViewHash(city.slug, true);
  const back = document.getElementById("full-card-back");
  if (back && !opts.skipFocus) back.focus();
  window.scrollTo(0, 0);
}

function closeFullCard(opts) {
  opts = opts || {};
  const view = document.getElementById("full-card-view");
  if (view) view.hidden = true;
  document.body.classList.remove("full-card-open");
  if (!opts.skipHash) setViewHash(state.selected, false);
  if (!opts.skipScroll) {
    const el = document.getElementById("compact-card") || document.querySelector(".stage");
    if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
  }
}

function openMapExpand(opts) {
  opts = opts || {};
  const city = state.cities && state.cities.find((c) => c.slug === state.selected);
  if (city) renderCityCard(city);
  state.mapExpandFromFull = !!document.body.classList.contains("full-card-open");
  if (state.mapExpandFromFull) {
    const full = document.getElementById("full-card-view");
    if (full) full.hidden = true;
    document.body.classList.remove("full-card-open");
  }
  const view = document.getElementById("map-expand-view");
  if (view) view.hidden = false;
  document.body.classList.add("map-expand-open");
  const back = document.getElementById("map-expand-back");
  if (back && !opts.skipFocus) back.focus();
  window.scrollTo(0, 0);
}

function syncUsMapGrainVisibility() {
  const on = (state.usMapMode || "blank") === "regulation" && SHOW_REGULATION_STATE_VIEW;
  for (const id of ["us-map-grain-wrap", "us-map-grain-wrap-full"]) {
    const el = document.getElementById(id);
    if (el) el.hidden = !on;
  }
}

function setupUsMapToggles() {
  if (setupUsMapToggles.bound) return;
  setupUsMapToggles.bound = true;
  if (!state.usMapMode) state.usMapMode = "blank";
  if (!SHOW_DENSITY_MODE) {
    for (const id of ["us-map-mode", "us-map-mode-full"]) {
      const el = document.getElementById(id);
      const opt = el && el.querySelector('option[value="heatmap"]');
      if (opt) { opt.hidden = true; opt.disabled = true; }
    }
    if (state.usMapMode === "heatmap") state.usMapMode = "blank";
  }
  if (!state.usMapGrain) state.usMapGrain = "city";
  if (!SHOW_REGULATION_STATE_VIEW) {
    for (const id of ["us-map-grain", "us-map-grain-full"]) {
      const el = document.getElementById(id);
      const opt = el && el.querySelector('option[value="state"]');
      if (opt) { opt.hidden = true; opt.disabled = true; }
    }
    if (state.usMapGrain === "state") state.usMapGrain = "city";
  }
  if (!state.usMapLinks) state.usMapLinks = "auto";
  const pair = { "us-map-mode": "us-map-mode-full", "us-map-mode-full": "us-map-mode",
    "us-map-grain": "us-map-grain-full", "us-map-grain-full": "us-map-grain",
    "us-map-links": "us-map-links-full", "us-map-links-full": "us-map-links" };
  const bind = (id, key) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.value = state[key] || el.value;
    el.addEventListener("change", () => {
      let v = el.value;
      if (key === "usMapMode" && !SHOW_DENSITY_MODE && v === "heatmap") v = "blank";
      if (key === "usMapGrain" && !SHOW_REGULATION_STATE_VIEW && v === "state") v = "city";
      state[key] = v;
      el.value = v;
      const other = document.getElementById(pair[id]);
      if (other) other.value = v;
      syncUsMapGrainVisibility();
      buildAllUsMaps();
    });
  };
  bind("us-map-mode", "usMapMode");
  bind("us-map-mode-full", "usMapMode");
  bind("us-map-grain", "usMapGrain");
  bind("us-map-grain-full", "usMapGrain");
  bind("us-map-links", "usMapLinks");
  bind("us-map-links-full", "usMapLinks");
  syncUsMapGrainVisibility();
}

function openUsMapExpand(opts) {
  opts = opts || {};
  if (typeof closeAllInfoPops === "function") closeAllInfoPops();
  closeMapExpand({ skipRestore: true });
  const view = document.getElementById("us-map-expand-view");
  if (view) view.hidden = false;
  document.body.classList.add("us-map-expand-open");
  buildAllUsMaps();
  const back = document.getElementById("us-map-expand-back");
  if (back && !opts.skipFocus) back.focus();
  window.scrollTo(0, 0);
}

function closeUsMapExpand() {
  if (typeof closeAllInfoPops === "function") closeAllInfoPops();
  const view = document.getElementById("us-map-expand-view");
  if (view) view.hidden = true;
  document.body.classList.remove("us-map-expand-open");
  buildAllUsMaps();
}

function closeMapExpand(opts) {
  opts = opts || {};
  if (typeof closeAllInfoPops === "function") closeAllInfoPops();
  const view = document.getElementById("map-expand-view");
  if (view) view.hidden = true;
  document.body.classList.remove("map-expand-open");
  if (opts.skipRestore) return;
  if (state.mapExpandFromFull) {
    state.mapExpandFromFull = false;
    openFullCard({ skipHash: true, skipFocus: true });
  }
}

function setupFullCard() {
  if (setupFullCard.bound) return;
  setupFullCard.bound = true;
  setupChartSectionCollapse();
  const view = document.getElementById("full-card-view");
  if (view) view.hidden = true;
  const expandBtn = document.getElementById("btn-expand-card");
  if (expandBtn) expandBtn.addEventListener("click", () => openFullCard());
  const back = document.getElementById("full-card-back");
  if (back) back.addEventListener("click", () => closeFullCard());
  for (const id of ["btn-map-expand", "full-btn-map-expand"]) {
    const el = document.getElementById(id);
    if (el) el.addEventListener("click", () => openMapExpand());
  }
  const mapBack = document.getElementById("map-expand-back");
  if (mapBack) mapBack.addEventListener("click", () => closeMapExpand());
  const usExp = document.getElementById("btn-us-map-expand");
  if (usExp) usExp.addEventListener("click", () => openUsMapExpand());
  const usBack = document.getElementById("us-map-expand-back");
  if (usBack) usBack.addEventListener("click", () => closeUsMapExpand());
  setupUsMapToggles();
  const wireMoore = (id) => {
    const moore = document.getElementById(id);
    if (!moore || moore.dataset.bound) return;
    moore.dataset.bound = "1";
    moore.addEventListener("click", (e) => {
      e.preventDefault();
      const slug = state.selected;
      closeMapExpand({ skipRestore: true });
      closeFullCard({ skipScroll: true, skipHash: true });
      const url = new URL(location.href);
      url.searchParams.delete("city");
      url.hash = "growth-explainers";
      history.pushState({}, "", url);
      if (window.growthModel && typeof window.growthModel.focusCity === "function") {
        window.growthModel.focusCity(slug, { scrollTo: "growth-explainers" });
      } else {
        revealJumpTarget(document.getElementById("growth-explainers"), { slug });
      }
    });
  };
  wireMoore("full-moore-link");
  wireMoore("moore-link");
  [
    ["full-btn-rank-info", "full-rank-info-pop"],
    ["full-btn-week-info", "full-week-info-pop"],
    ["full-btn-douma-info", "full-douma-info-pop"],
    ["full-btn-sat-info", "full-sat-info-pop"],
    ["full-btn-growth-info", "full-growth-info-pop"],
    ["full-btn-per100k-info", "full-per100k-info-pop"],
    ["full-btn-vmt-info", "full-vmt-info-pop"],
    ["full-btn-map-info", "full-map-info-pop"],
    ["full-btn-other-info", "full-other-info-pop"],
    ["btn-rank-info", "rank-info-pop"],
    ["btn-week-info", "week-info-pop"],
    ["btn-douma-info", "douma-info-pop"],
    ["btn-sat-info", "sat-info-pop"],
    ["btn-growth-info", "growth-info-pop"],
    ["btn-per100k-info", "per100k-info-pop"],
    ["btn-other-info", "other-info-pop"],
    ["btn-map-info", "map-info-pop"],
    ["btn-vmt-info", "vmt-info-pop"],
    ["btn-coverage-info", "coverage-info-pop"],
    ["full-btn-coverage-info", "full-coverage-info-pop"],
    ["btn-prod-weeks-info", "prod-weeks-info-pop"],
    ["full-btn-prod-weeks-info", "full-prod-weeks-info-pop"],
    ["map-expand-btn-info", "map-expand-info-pop"],
    ["btn-chart-info", "chart-info-pop"],
  ].forEach(([b, pop]) => setupInfoButton(b, pop));
}

function selectCity(slug, opts = {}) {
  if (!isViewSlug(slug)) return;
  if (isMapOnlySlug(slug)) {
    state.selected = slug;
    if (opts.fromPicker && !opts.keepStatus) setStatus("");
    if (opts.statusHtml) setStatus(opts.statusHtml, opts.statusKind || "");
    if (!opts.skipHash) setViewHash(slug, false);
    if (document.body.classList.contains("full-card-open") && typeof closeFullCard === "function") {
      closeFullCard({ skipHash: true, skipScroll: true });
    }
    buildChips();
    buildAllUsMaps();
    renderPanel();
    renderCityTiles();
    return;
  }
  state.selected = slug;
  if (opts.fromPicker) {
    // Keep last lookup message if this is the named nearest fence; otherwise clear a stale "inside" note when picking manually.
    if (!opts.keepStatus) setStatus("");
  }
  if (opts.statusHtml) setStatus(opts.statusHtml, opts.statusKind || "");
  if (!opts.skipHash) setViewHash(slug);
  if (opts.fromPicker && window.growthModel && typeof window.growthModel.notePicked === "function") {
    window.growthModel.notePicked(slug);
  }
  buildChips();
  buildAllUsMaps();
  renderPanel();
  renderCityTiles();
  if (opts.scrollToCard) {
    const view = document.getElementById("compact-card") || document.querySelector(".stage:not(.full-stage)");
    const also = [];
    if (view) {
      const panel = view.querySelector(".panel");
      const pane = view.querySelector(".card-pane");
      if (panel) also.push(panel);
      if (pane) also.push(pane);
    }
    revealJumpTarget(view, { slug: slug, also, scrollEl: view, block: "start" });
  }
}

async function geocodeAddress(q) {
  const url = new URL("https://nominatim.openstreetmap.org/search");
  url.searchParams.set("format", "json");
  url.searchParams.set("countrycodes", "us");
  url.searchParams.set("limit", "1");
  url.searchParams.set("q", q);
  const res = await fetch(url.toString(), {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`Geocoding failed (${res.status})`);
  const rows = await res.json();
  if (!rows.length) return null;
  return {
    lon: parseFloat(rows[0].lon),
    lat: parseFloat(rows[0].lat),
    label: rows[0].display_name,
  };
}

function applyPoint(lon, lat, label) {
  const { match, nearest } = locate(lon, lat);
  state.lookup = { lon, lat, label, matchSlug: match && match.slug, nearest };
  if (match) {
    selectCity(match.slug, {
      statusHtml: `Inside the <strong>${escapeHtml(match.name)}</strong> geofence.`,
      statusKind: "in",
    });
    return match.slug;
  }
  const name = nearest ? nearest.city.name : "a current fence";
  const dist = nearest ? fmtMiles(nearest.miles) : "";
  const nearSlug = nearest ? nearest.city.slug : null;
  const link = nearSlug
    ? `<button type="button" class="linkish" data-go="${nearSlug}">${escapeHtml(name)}</button>`
    : escapeHtml(name);
  setStatus(
    `Not inside a current Tesla Robotaxi geofence. Nearest: ${link}${dist ? ` (${dist})` : ""}.`,
    "out"
  );
  buildAllUsMaps();
  return null;
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function onSubmit(ev) {
  ev.preventDefault();
  const now = Date.now();
  if (state.inflight || now - state.lastSubmit < 800) return; // debounce / only on submit
  const q = $("#address").value.trim();
  if (!q) {
    setStatus("Enter a US address to look up.");
    return;
  }
  state.lastSubmit = now;
  state.inflight = true;
  $("#btn-search").disabled = true;
  setStatus("Looking up address…");
  try {
    const hit = await geocodeAddress(q);
    if (!hit) {
      setStatus("No US geocoding result for that address.");
      return;
    }
    applyPoint(hit.lon, hit.lat, hit.label);
  } catch (err) {
    setStatus("Geocoding is unavailable right now. Try again in a moment.");
    console.warn(err);
  } finally {
    state.inflight = false;
    $("#btn-search").disabled = false;
  }
}

function onLocate() {
  if (!navigator.geolocation) {
    setStatus("This browser does not support location.");
    return;
  }
  setStatus("Getting your location…");
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      applyPoint(pos.coords.longitude, pos.coords.latitude, "Your location");
    },
    (err) => {
      if (err.code === 1) setStatus("Location permission denied. You can still paste an address.");
      else setStatus("Could not get your location. You can still paste an address.");
    },
    { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 }
  );
}

async function loadJSON(path) {
  const res = await fetch(withAssetVersion(path));
  if (!res.ok) throw new Error(`Failed to load ${path}`);
  return res.json();
}

function loadBuildStamp() {
  const el = document.getElementById("app-version") || document.getElementById("build-stamp");
  if (el) el.textContent = APP_VERSION;
}

async function init() {
  setupTheme();
  const data = await loadJSON("data/cards.json");
  const hm71 = await loadJSON("data/metro_vmt_hm71.json").catch(() => ({ cities: {} }));
  const hm71Cities = (hm71 && hm71.cities) || {};
  (data.cities || []).forEach((c) => {
    const row = hm71Cities[c.slug];
    if (!row) return;
    c.metro_vmt_annual = row.metro_vmt_annual;
    c.metro_vmt_uza_name = row.uza_name;
    c.metro_vmt_dvmt_thousands = row.dvmt_thousands;
    c.metro_vmt_derived = !!row.derived;
    c.metro_vmt_source = hm71.source || null;
  });
  state.hm71 = hm71;
  state.data = data;
  state.cities = data.cities.filter((c) => c.in_picker !== false);
  state.cities.sort((a, b) => {
    const av = a.pct_of_goal, bv = b.pct_of_goal;
    if (av == null && bv == null) return 0;
    if (av == null) return 1;
    if (bv == null) return -1;
    return bv - av;
  });
  const [outline, extras, mapView, placeLabels, congestion, censusPack, densityPack, avLaws, driveRange, stagePack, ...feats] = await Promise.all([
    loadJSON("data/us-outline.geojson"),
    loadJSON("data/fence_extras.json").catch(() => ({ cities: {} })),
    loadJSON("data/map_view.json").catch(() => ({})),
    loadJSON("data/place_label_points.json").catch(() => ({})),
    loadJSON("data/congestion_tti_2025.json").catch(() => ({ cities: {} })),
    loadJSON("data/us_census_points.json").catch(() => ({ points: [] })),
    loadJSON("data/us_county_density.json").catch(() => ({ counties: [], states: [] })),
    loadJSON("data/av_state_laws.json").catch(() => ({ allows: [], na: [], restrict: [] })),
    loadJSON("data/drive_range_4hr.json").catch(() => ({ origins: {} })),
    loadJSON("data/robotaxi_stage.json").catch(() => ({ cities: [] })),
    loadJSON("data/us_urban_density.json").catch(() => ({ points: [] })),
    loadJSON("data/metro-card-maps.json").catch(() => ({ cities: {} })),
    loadJSON("data/congestion_routes.json").catch(() => ({ cities: {} })),
    ...state.cities.map((c) => loadJSON(c.geojson)),
  ]);
  const urbanPack = feats.shift();
  const metroMaps = feats.shift();
  const congestionRoutes = feats.shift();
  state.usOutline = outline;
  state.censusPoints = (censusPack && censusPack.points) || [];
  state.censusMeta = censusPack || {};
  state.countyDensity = densityPack || { counties: [], states: [] };
  state.urbanDensity = urbanPack || { points: [] };
  state.metroMaps = metroMaps || { cities: {} };
  state.congestionRoutes = congestionRoutes || { cities: {} };
  state.avLaws = avLaws || { allows: [], na: [], restrict: [] };
  state.driveRange = driveRange || { origins: {} };
  (function ensureDriveMiles(pack) {
    const k = 1.609344;
    const origins = pack && pack.origins;
    if (!origins) return;
    for (const rec of Object.values(origins)) {
      for (const rt of (rec && rec.routes) || []) {
        if (rt.mi == null && rt.km != null && !Number.isNaN(Number(rt.km))) {
          rt.mi = Math.round((Number(rt.km) / k) * 10) / 10;
        }
      }
    }
  })(state.driveRange);

  state.robotaxiStage = stagePack || { cities: [] };
  state.extras = (extras && extras.cities) || extras || {};
  state.mapView = mapView || {};
  state.placeLabels = placeLabels || {};
  state.congestion = congestion || { cities: {} };
  state.cities.forEach((c, i) => state.fences.set(c.slug, feats[i]));

  const boot = parseViewHash();
  if (boot.slug && isViewSlug(canonicalSlug(boot.slug))) state.selected = canonicalSlug(boot.slug);

  setupSatDetail();
  setupSatInfo();
  setupRankTable();
  setupInfoButton("btn-rank-info", "rank-info-pop");
  setupInfoButton("btn-week-info", "week-info-pop");
  setupInfoButton("btn-douma-info", "douma-info-pop");
  setupInfoButton("btn-growth-info", "growth-info-pop");
  setupInfoButton("btn-per100k-info", "per100k-info-pop");
  setupInfoButton("btn-other-info", "other-info-pop");
  setupInfoButton("btn-overview-info", "overview-info-pop");
  setupExplainerLink();
  setupFullCard();
  if (boot.full && !isMapOnlySlug(boot.slug || state.selected)) openFullCard({ skipHash: true });
  loadBuildStamp();
  document.addEventListener("growthmodel:update", () => {
    const city = state.cities.find((c) => c.slug === state.selected);
    if (city) renderSatSpark(city);
    if (city) fillFullCardDetails(city);
    if (city) {
      /* Week since spotted comes from the growth model; refresh the fleet line once it loads. */
      setOtherFleets("stat-other", "other-info-text", city.slug);
      setOtherFleets("full-stat-other", "full-other-info-text", city.slug);
    }
    renderCityTiles();
  });
  const lookup = $("#lookup-form");
  const locate = $("#btn-locate");
  if (lookup) lookup.addEventListener("submit", onSubmit);
  if (locate) locate.addEventListener("click", onLocate);
  const status = $("#status");
  if (status) status.addEventListener("click", (e) => {
    const go = e.target.closest("[data-go]");
    if (go) selectCity(go.getAttribute("data-go"), { fromPicker: true, keepStatus: true });
  });
  window.addEventListener("hashchange", () => {
    const view = parseViewHash();
    const slug = canonicalSlug(view.slug);
    if (slug && slug !== state.selected) {
      selectCity(slug, { fromPicker: true, skipHash: true });
    }
    if (view.full && !isMapOnlySlug(slug || state.selected)) openFullCard({ skipHash: true });
    else if (document.body.classList.contains("full-card-open")) closeFullCard({ skipHash: true, skipScroll: true });
  });

  buildChips();
  buildAllUsMaps();
  renderPanel();
  renderCityTiles();
  bootScrollToTop();
  /* Inbound ?city= already applied; drop it so the bar is #slug / #slug/full.
     growth.js reads window.INBOUND_SHARE for a one-time explainer scroll. */
  normalizeShareUrl();
}

function bootScrollToTop() {
  if (history.scrollRestoration) history.scrollRestoration = "manual";
  const raw = decodeURIComponent((location.hash || "").replace(/^#/, ""));
  const id = raw.split("/")[0];
  const section = id && document.getElementById(id);
  const isCity = isViewSlug(id);
  /* City slugs and empty hash stay at the top. Only a real section id is a deep link. */
  if (!raw || isCity || raw.endsWith("/full") || !section) {
    window.scrollTo(0, 0);
  }
}

init().catch((err) => {
  setStatus("Could not load geofence data.");
  console.warn(err);
});
