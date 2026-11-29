/* Cybercab Geofence Stats — static explorer.
 *
 * Card PNG version: cards.json `card_image_suffix` (and CARD_VERSION_OVERRIDE below).
 * Card suffix lives in cards.json (`card_image_suffix`).
 */
"use strict";

const CARD_VERSION_OVERRIDE = null; // e.g. "-geofence-v4.13.png"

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
    const tiles = document.getElementById("city-tiles");
    const exp = document.querySelector("#tile-expand .exp-spark");
    const expCitySlug = tiles && tiles.dataset.expanded;
    if (exp && expCitySlug) {
      const c = state.cities.find((x) => x.slug === expCitySlug);
      if (c) {
        drawSCurve(exp, c, { mini: false });
        const mini = document.querySelector("#tile-expand .exp-sat-spark");
        if (mini) drawSCurve(mini, c, { mini: true });
      }
    }
  });
}


function cardSrc(city) {
  const suffix =
    CARD_VERSION_OVERRIDE ||
    (state.data && state.data.card_image_suffix) ||
    "-geofence-v4.12.png";
  return `${city.card_stem}${suffix}`;
}

function fmtInt(n) {
  return Number(n).toLocaleString("en-US");
}

function fmtPct(n, digits = 1) {
  if (n == null || Number.isNaN(n)) return null;
  return `${n.toFixed(digits)}%`;
}

/* Whole-number percentages, standard half-up. Values in (0, 1) show "<1%". */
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


function hoverLabelSize(city) {
  const satPct = fmtPctWhole(city.pct_of_goal);
  const sat = satPct ? `sat ${satPct}` : "sat n/a";
  const nameW = String(city.short_name || city.name).length * 8.4;
  const satW = sat.length * 5.4;
  return { w: Math.max(nameW, satW) + 18, h: 34, sat };
}

function circleHitsRect(cx, cy, r, x0, y0, x1, y1) {
  const qx = Math.max(x0, Math.min(cx, x1));
  const qy = Math.max(y0, Math.min(cy, y1));
  const dx = cx - qx, dy = cy - qy;
  return dx * dx + dy * dy < r * r;
}

function pickHoverPlacement(pin, pins, W, H) {
  const { w, h } = hoverLabelSize(pin.city);
  const gap = 11;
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

function buildMiniMap() {
  const host = $("#minimap");
  host.innerHTML = "";
  if (!state.usOutline) return;

  const pad = 8;
  const W = 640, H = 400;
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
  const dx = maxX - minX || 1, dy = maxY - minY || 1;
  const scale = Math.min((W - pad * 2) / dx, (H - pad * 2) / dy);
  const project = (lon, lat) => {
    const [x, y] = albers(lon, lat);
    return [pad + (x - minX) * scale, pad + (maxY - y) * scale];
  };

  const svgNS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "Map of current Tesla Robotaxi geofences in the United States");

  const land = document.createElementNS(svgNS, "path");
  land.setAttribute("class", "land");
  land.setAttribute("d", pathFromGeom(state.usOutline.geometry, project));
  svg.appendChild(land);

  // Static offsets for the always-on selected-city label. Hover/focus uses
  // pickHoverPlacement() instead, so this map is only for the selected pin.
  const labelOff = {
    austin:        { dx: 11, dy: 4,   anchor: "start" },
    "san-antonio": { dx: -11, dy: 16,  anchor: "end" },
    "fort-worth":  { dx: -11, dy: -14, anchor: "end" },
    dallas:        { dx: 11, dy: -14,  anchor: "start" },
    houston:       { dx: 11, dy: 16,   anchor: "start" },
    miami:         { dx: 11, dy: 14,   anchor: "start" },
    orlando:       { dx: 11, dy: -14,  anchor: "start" },
    tampa:         { dx: -11, dy: 14,  anchor: "end" },
    "bay-area":    { dx: 11, dy: 4,    anchor: "start" },
  };

  const pins = state.cities.map((city) => {
    const [x, y] = project(city.lon, city.lat);
    const sel = city.slug === state.selected;
    return { city, slug: city.slug, x, y, r: sel ? 7 : 5, sel };
  });

  // Hover label layer sits above pins. The sat line is always center-aligned
  // under the city name (shared center x, text-anchor middle).
  const hoverG = document.createElementNS(svgNS, "g");
  hoverG.setAttribute("class", "pin-hover");
  hoverG.setAttribute("pointer-events", "none");
  hoverG.setAttribute("hidden", "hidden");
  const hoverBg = document.createElementNS(svgNS, "rect");
  hoverBg.setAttribute("class", "pin-hover-bg");
  hoverBg.setAttribute("rx", "5");
  hoverBg.setAttribute("ry", "5");
  const hoverText = document.createElementNS(svgNS, "text");
  hoverText.setAttribute("class", "pin-hover-text");
  hoverText.setAttribute("text-anchor", "middle");
  const hoverName = document.createElementNS(svgNS, "tspan");
  hoverName.setAttribute("class", "pin-hover-name");
  hoverName.setAttribute("text-anchor", "middle");
  const hoverSat = document.createElementNS(svgNS, "tspan");
  hoverSat.setAttribute("class", "pin-hover-sat");
  hoverSat.setAttribute("text-anchor", "middle");
  hoverText.appendChild(hoverName);
  hoverText.appendChild(hoverSat);
  hoverG.appendChild(hoverBg);
  hoverG.appendChild(hoverText);

  function showHover(pin) {
    const place = pickHoverPlacement(pin, pins, W, H);
    const { w, h, sat } = { ...hoverLabelSize(pin.city), ...place };
    const cx = place.cx, cy = place.cy;
    hoverBg.setAttribute("x", (cx - w / 2).toFixed(1));
    hoverBg.setAttribute("y", (cy - h / 2).toFixed(1));
    hoverBg.setAttribute("width", w.toFixed(1));
    hoverBg.setAttribute("height", h.toFixed(1));
    // Shared center x: city name and sat X% are both middle-anchored.
    hoverName.setAttribute("x", cx.toFixed(1));
    hoverName.setAttribute("y", (cy - 5).toFixed(1));
    hoverName.textContent = pin.city.short_name;
    hoverSat.setAttribute("x", cx.toFixed(1));
    hoverSat.setAttribute("dy", "1.25em");
    hoverSat.textContent = sat || (fmtPctWhole(pin.city.pct_of_goal) ? `sat ${fmtPctWhole(pin.city.pct_of_goal)}` : "sat n/a");
    // Reset dy/x after first show: clear leftover dy by rewriting both tspans.
    hoverName.setAttribute("dy", "0");
    hoverG.removeAttribute("hidden");
    hoverG.style.display = "block";
    if (pin.group) pin.group.classList.add("is-hover");
    // Raise the hovered pin and the label to the top.
    if (pin.group) svg.appendChild(pin.group);
    svg.appendChild(hoverG);
  }

  function hideHover(pin) {
    if (pin && pin.group) pin.group.classList.remove("is-hover");
    hoverG.setAttribute("hidden", "hidden");
    hoverG.style.display = "none";
  }

  for (const pin of pins) {
    const { city, x, y, sel } = pin;
    const g = document.createElementNS(svgNS, "g");
    g.style.cursor = "pointer";
    g.setAttribute("class", "pin-group" + (sel ? " selected" : ""));
    pin.group = g;
    const circ = document.createElementNS(svgNS, "circle");
    circ.setAttribute("class", sel ? "pin selected" : "pin");
    circ.setAttribute("cx", x.toFixed(1));
    circ.setAttribute("cy", y.toFixed(1));
    circ.setAttribute("r", sel ? 7 : 5);
    circ.setAttribute("data-slug", city.slug);
    const label = document.createElementNS(svgNS, "text");
    const off = labelOff[city.slug] || { dx: 11, dy: 4, anchor: "start" };
    label.setAttribute("class", sel ? "pin-label selected" : "pin-label");
    label.setAttribute("text-anchor", off.anchor || "start");
    const nameEl = document.createElementNS(svgNS, "tspan");
    nameEl.setAttribute("class", "pin-name");
    nameEl.setAttribute("x", (x + off.dx).toFixed(1));
    nameEl.setAttribute("y", (y + off.dy).toFixed(1));
    nameEl.setAttribute("dominant-baseline", "middle");
    nameEl.textContent = city.short_name;
    const satEl = document.createElementNS(svgNS, "tspan");
    satEl.setAttribute("class", "pin-sat");
    satEl.setAttribute("x", (x + off.dx).toFixed(1));
    satEl.setAttribute("dy", "1.25em");
    const satPct = fmtPctWhole(city.pct_of_goal);
    satEl.textContent = satPct ? `sat ${satPct}` : "sat n/a";
    label.appendChild(nameEl);
    label.appendChild(satEl);
    const activate = () => selectCity(city.slug, { fromPicker: true });
    g.addEventListener("click", activate);
    g.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); activate(); }
    });
    g.addEventListener("pointerenter", () => showHover(pin));
    g.addEventListener("pointerleave", () => hideHover(pin));
    g.addEventListener("focus", () => showHover(pin));
    g.addEventListener("blur", () => hideHover(pin));
    g.setAttribute("tabindex", "0");
    g.setAttribute("role", "button");
    g.setAttribute("aria-label", city.name);
    g.appendChild(circ);
    g.appendChild(label);
    svg.appendChild(g);
  }

  svg.appendChild(hoverG);
  hideHover();

  // Lookup marker, if any
  if (state.lookup) {
    const [x, y] = project(state.lookup.lon, state.lookup.lat);
    const m = document.createElementNS(svgNS, "circle");
    m.setAttribute("cx", x.toFixed(1));
    m.setAttribute("cy", y.toFixed(1));
    m.setAttribute("r", "4");
    m.setAttribute("fill", "none");
    m.setAttribute("stroke", "#fff");
    m.setAttribute("stroke-width", "2");
    m.setAttribute("pointer-events", "none");
    svg.appendChild(m);
  }

  host.appendChild(svg);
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
  { key: "innovators", from: 0, to: 0.025, title: "innovators", color: "#FF5AD9" },
  { key: "early-adopters", from: 0.025, to: 0.16, title: "early adopters", color: "#00E0C0" },
  { key: "early-majority", from: 0.16, to: 0.50, title: "early majority", color: "#4D9FFF" },
  { key: "late-majority", from: 0.50, to: 0.84, title: "late majority", color: "#FFB020" },
  { key: "laggards", from: 0.84, to: 1, title: "laggards", color: "#C5CDD6" },
];

const SPARK_Y_MARKS = [
  { p: 0.025, label: "2.5%", kind: "boundary", title: "innovators", dy: 10 },
  { p: 0.135, label: "13.5%", kind: "mark", title: "early adopters", dy: -8 },
  { p: 0.16,  label: "16%", kind: "chasm", title: "chasm", dy: 3 },
  { p: 0.50,  label: "50%", kind: "fifty", title: "early mass adoption" },
  { p: 0.84,  label: "84%", kind: "boundary", title: "late majority" },
  { p: 0.99,  label: "99%", kind: "laggards", title: "laggards" },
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

const RANK_SOURCE =
  "Census Vintage 2025 incorporated-place estimates, 1 July 2025 (Census press release CB26-80, 14 May 2026, Table 5). Not the geofence population.";

const SPARK_T0 = new Date(2026, 10, 29);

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

function logisticN(t, N0, K, r) {
  if (!K || N0 == null || N0 <= 0 || r == null) return N0;
  return K / (1 + ((K - N0) / N0) * Math.exp(-r * t));
}

function rFromWeekly(weekly, N0, K) {
  if (weekly == null || !K || N0 == null || N0 <= 0 || N0 >= K) return null;
  const inst = (K - N0) / K;
  if (inst <= 0) return null;
  return Math.log(1 + weekly) * (365.25 / 7) / inst;
}

function sparkParams(city) {
  if (!city) return null;
  let N0 = city.robotaxis != null ? Number(city.robotaxis) : null;
  let K = city.douma_goal != null ? Number(city.douma_goal) : null;
  let weekly = city.weekly_fleet_growth != null ? Number(city.weekly_fleet_growth) : null;
  let source = weekly != null ? "card" : "none";
  let points = [];
  if (window.growthModel && typeof window.growthModel.paramsFor === "function") {
    const p = window.growthModel.paramsFor(city.slug);
    if (p) {
      if (p.N0 != null) N0 = p.N0;
      if (p.K != null) K = p.K;
      weekly = p.weekly;
      source = p.source || source;
      points = p.points || [];
    }
  }
  const r = rFromWeekly(weekly, N0, K);
  return { N0, K, weekly, r, source, points };
}

function yearsBetween(a, b) {
  return (b - a) / (365.25 * 24 * 3600 * 1000);
}

function svgEl(tag, attrs) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v != null && v !== false) el.setAttribute(k, String(v));
  }
  return el;
}

function drawSCurve(host, city, opts) {
  if (!host) return;
  host.innerHTML = "";
  const mini = !!(opts && opts.mini);
  const W = mini ? 360 : 520;
  const H = mini ? 108 : 158;
  const m = mini
    ? { l: 28, r: 6, t: 8, b: 14 }
    : { l: 38, r: 8, t: 10, b: 20 };
  const iw = W - m.l - m.r, ih = H - m.t - m.b;
  const tStart = new Date(2026, 5, 1);
  const tEnd = new Date(2033, 0, 1);
  const xOf = (d) => m.l + ((d - tStart) / (tEnd - tStart)) * iw;
  const yOf = (p) => m.t + (1 - Math.max(0, Math.min(1, p))) * ih;

  const svg = svgEl("svg", {
    viewBox: `0 0 ${W} ${H}`,
    role: "img",
    "aria-hidden": mini ? "true" : null,
  });

  const params = sparkParams(city);
  const goal = city && city.douma_goal != null ? Number(city.douma_goal) : null;

  for (const b of STAGE_BANDS) {
    const y1 = yOf(b.to), y0 = yOf(b.from);
    const rect = svgEl("rect", {
      x: m.l, y: y1, width: iw, height: Math.max(0.5, y0 - y1),
      fill: b.color, "fill-opacity": 0.10,
    });
    svg.appendChild(rect);
  }

  for (const mk of SPARK_Y_MARKS) {
    const y = yOf(mk.p);
    const isChasm = mk.kind === "chasm";
    const isFifty = mk.kind === "fifty";
    if (mk.kind !== "mark") {
      const line = svgEl("line", {
        x1: m.l, y1: y, x2: m.l + iw, y2: y,
        stroke: isChasm ? "#E6B84A" : isFifty ? themeColor("--chart-fifty", "#c5cad1") : themeColor("--chart-axis", "#8b949e"),
        "stroke-width": isChasm ? 1.15 : isFifty ? 1 : 0.6,
        "stroke-dasharray": isChasm ? "3 2" : null,
        "stroke-opacity": isChasm ? 0.85 : isFifty ? 0.7 : 0.35,
      });
      svg.appendChild(line);
    }
    const tip = goal != null
      ? `${mk.title} · ${fmtInt(Math.round(goal * mk.p))} robotaxis`
      : mk.title;
    const lab = svgEl("text", {
      x: m.l - 3,
      y: y + 3 + (mk.dy || 0),
      fill: isChasm ? "#E6B84A" : isFifty ? themeColor("--chart-fifty", "#c5cad1") : themeColor("--chart-axis", "#8b949e"),
      "font-size": mini ? 7 : 8,
      "text-anchor": "end",
      "font-weight": isChasm || isFifty ? 650 : 400,
    });
    lab.textContent = mk.label;
    lab.appendChild(document.createElementNS("http://www.w3.org/2000/svg", "title")).textContent = tip;
    svg.appendChild(lab);
  }

  if (!mini) {
    for (const [yr, anchor, x] of [[2026, "start", m.l], [2033, "end", m.l + iw]]) {
      const tx = svgEl("text", {
        x, y: H - 3, fill: themeColor("--chart-axis", "#6b7380"), "font-size": 8, "text-anchor": anchor,
      });
      tx.textContent = String(yr);
      svg.appendChild(tx);
    }
  }

  const canDraw = params && params.K && params.N0 != null && params.N0 > 0 && params.source !== "none";
  if (canDraw) {
    const { N0, K, r, points, source } = params;
    const hist = (points || []).filter((p) => p.in_service != null && p.date);
    const lastDate = hist.length
      ? new Date(hist[hist.length - 1].date + "T00:00:00")
      : SPARK_T0;

    const sampleProj = (from, to, steps) => {
      const segs = [];
      for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        const dt = new Date(from.getTime() + u * (to - from));
        const t = yearsBetween(SPARK_T0, dt);
        const N = logisticN(Math.max(0, t), N0, K, r);
        segs.push({ x: xOf(dt), y: yOf(N / K), p: N / K, u });
      }
      return segs;
    };

    if (hist.length) {
      for (let i = 0; i < hist.length - 1; i++) {
        const a = hist[i], b = hist[i + 1];
        const da = new Date(a.date + "T00:00:00");
        const db = new Date(b.date + "T00:00:00");
        const pa = a.in_service / K, pb = b.in_service / K;
        const mid = (pa + pb) / 2;
        const path = svgEl("line", {
          x1: xOf(da), y1: yOf(pa), x2: xOf(db), y2: yOf(pb),
          stroke: stageColorAt(mid), "stroke-width": mini ? 1.6 : 2.1,
          "stroke-linecap": "round", fill: "none",
        });
        svg.appendChild(path);
      }
    }

    if (r != null) {
      const segs = sampleProj(lastDate, tEnd, mini ? 40 : 70);
      for (let i = 0; i < segs.length - 1; i++) {
        const a = segs[i], b = segs[i + 1];
        const fade = 0.7 * (1 - a.u) + 0.10 * a.u;
        if (!mini) {
          const band = 2.4 + a.u * 4;
          svg.appendChild(svgEl("line", {
            x1: a.x, y1: a.y, x2: b.x, y2: b.y,
            stroke: stageColorAt(a.p), "stroke-width": band,
            "stroke-opacity": (fade * 0.18).toFixed(3),
            "stroke-linecap": "round",
          }));
        }
        svg.appendChild(svgEl("line", {
          x1: a.x, y1: a.y, x2: b.x, y2: b.y,
          stroke: stageColorAt(a.p), "stroke-width": mini ? 1.5 : 1.9,
          "stroke-opacity": fade.toFixed(3),
          "stroke-dasharray": "4 3",
          "stroke-linecap": "round",
        }));
      }
    }

    const nowShare = N0 / K;
    const nowX = xOf(lastDate > SPARK_T0 ? lastDate : SPARK_T0);
    const nowY = yOf(nowShare);
    svg.appendChild(svgEl("circle", {
      cx: nowX, cy: nowY, r: mini ? 3 : 3.6,
      fill: "var(--accent)", stroke: "#1a1010", "stroke-width": 1,
    }));
  } else if (!mini) {
    const msg = svgEl("text", {
      x: m.l + iw / 2, y: m.t + ih / 2,
      fill: themeColor("--chart-axis", "#6b7380"), "font-size": 9, "text-anchor": "middle",
    });
    msg.textContent = "no published in-service count";
    svg.appendChild(msg);
  }

  host.appendChild(svg);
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
  const host = document.getElementById("sat-spark");
  const mini = document.getElementById("sat-info-spark");
  const stageEl = document.getElementById("sat-spark-stage");
  const spark = document.getElementById("sat-spark");
  if (host) drawSCurve(host, city, { mini: false });
  if (mini) drawSCurve(mini, city, { mini: true });
  renderStageCounts(city);
  const st = stageAtPct(city && city.pct_of_goal);
  if (stageEl) {
    if (!st) {
      stageEl.textContent = "stage n/a";
      stageEl.className = "sat-spark-stage na";
    } else {
      stageEl.textContent = st.title;
      stageEl.className = "sat-spark-stage";
      stageEl.style.color = st.color;
    }
  }
  if (spark) {
    const pct = city ? fmtPctWhole(city.pct_of_goal) : null;
    const name = city ? (city.short_name || city.name) : "";
    spark.setAttribute(
      "aria-label",
      pct && st
        ? `Estimated adoption S-curve for ${name}, currently ${pct} (${st.title})`
        : `Estimated adoption S-curve for ${name || "this city"} is not available`
    );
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

function renderRankLine(city) {
  const line = document.getElementById("rank-line");
  const ordEl = document.getElementById("stat-rank");
  const expEl = document.getElementById("rank-explainer");
  if (!line || !ordEl || !expEl) return;
  const parsed = parseRankLabel(city && city.rank_label);
  if (!parsed.parts.length) {
    ordEl.textContent = "n/a";
    expEl.textContent = "";
    line.removeAttribute("title");
    line.setAttribute("aria-label", "City rank n/a");
    const empty = document.getElementById("rank-info-text");
    if (empty) empty.textContent = "City rank n/a.";
    return;
  }
  const primary = parsed.parts[0];
  const others = parsed.parts.slice(1);
  ordEl.textContent = ordinal(primary.rank);
  const primaryIsPanelCity = !primary.name
    || primary.name === city.short_name
    || primary.name === city.name
    || (city.short_name && primary.name.startsWith(city.short_name));
  if (city.slug === "bay-area" && primary.name) {
    expEl.textContent = `largest city in the U.S. (${primary.name})`;
  } else {
    expEl.textContent = "largest city in the U.S.";
  }
  const bits = parsed.parts.map((p) => {
    const who = p.name || city.short_name || "city";
    return `${who} is ${ordinal(p.rank)}`;
  });
  if (parsed.extra) bits.push(`and ${parsed.extra} other incorporated places in the geofence`);
  const tip = bits.join("; ") + ". " + RANK_SOURCE;
  line.setAttribute("title", tip);
  const info = document.getElementById("rank-info-text");
  if (info) info.textContent = tip;
  const aria = city.slug === "bay-area" && primary.name
    ? `${ordinal(primary.rank)} largest city in the U.S. (${primary.name}). ${tip}`
    : `${ordinal(primary.rank)} largest city in the U.S. ${tip}`;
  line.setAttribute("aria-label", aria);
}


function setupInfoButton(btnId, popId) {
  const btn = document.getElementById(btnId);
  const pop = document.getElementById(popId);
  if (!btn || !pop || btn.dataset.bound) return;
  btn.dataset.bound = "1";
  let pinned = false;
  let closeTimer = null;
  const desktopHover = () => window.matchMedia("(hover: hover) and (pointer: fine)").matches;
  const sync = (open) => {
    btn.setAttribute("aria-expanded", open ? "true" : "false");
    pop.hidden = !open;
  };
  const cancelClose = () => { if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; } };
  const openNow = () => { cancelClose(); sync(true); };
  const scheduleClose = () => {
    if (pinned) return;
    cancelClose();
    closeTimer = setTimeout(() => {
      closeTimer = null;
      if (pinned) return;
      const active = document.activeElement;
      if (active === btn || pop.contains(active)) return;
      sync(false);
    }, 280);
  };
  btn.addEventListener("click", () => {
    if (pinned) { pinned = false; sync(false); }
    else { pinned = true; openNow(); }
  });
  btn.addEventListener("focus", openNow);
  btn.addEventListener("blur", () => { if (!pinned) scheduleClose(); });
  btn.addEventListener("pointerenter", () => { if (desktopHover()) openNow(); });
  btn.addEventListener("pointerleave", () => { if (desktopHover() && !pinned) scheduleClose(); });
  pop.addEventListener("pointerenter", () => { if (desktopHover()) { cancelClose(); if (btn.getAttribute("aria-expanded") === "true") openNow(); } });
  pop.addEventListener("pointerleave", () => { if (desktopHover() && !pinned) scheduleClose(); });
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

function weekSinceSpotted(city) {
  const d0 = firstSpottedDate(city);
  if (!d0) return null;
  const days = (AS_OF - d0) / 86400000;
  if (days < 0 || !Number.isFinite(days)) return null;
  return Math.floor(days / 7) + 1;
}

function observedWeeklyLabel(city) {
  if (window.growthModel && typeof window.growthModel.paramsFor === "function") {
    const p = window.growthModel.paramsFor(city.slug);
    if (p && p.source === "fitted" && p.weekly != null) {
      return { text: `${(p.weekly * 100).toFixed(1)}%/wk`, observed: true, weekly: p.weekly };
    }
    if (p && (p.source === "none" || p.source === "assumed" || p.weekly == null)) {
      return { text: "n/a", observed: false, weekly: null };
    }
  }
  if (city.weekly_fleet_growth == null) return { text: "n/a", observed: false, weekly: null };
  /* Card figure is a measured window when a note is present; still a real rate. */
  const n = (city.weekly_fleet_growth * 100);
  const text = Math.abs(n - Math.round(n)) < 0.05 ? `${Math.round(n)}%/wk` : `${n.toFixed(1)}%/wk`;
  return { text, observed: true, weekly: city.weekly_fleet_growth };
}

function rankLineText(city) {
  const parsed = parseRankLabel(city && city.rank_label);
  if (!parsed.parts.length) return { ordinal: "n/a", explainer: "", tip: "City rank n/a" };
  const primary = parsed.parts[0];
  const explainer = (city.slug === "bay-area" && primary.name)
    ? `largest city in the U.S. (${primary.name})`
    : "largest city in the U.S.";
  const bits = parsed.parts.map((p) => {
    const who = p.name || city.short_name || "city";
    return `${who} is ${ordinal(p.rank)}`;
  });
  if (parsed.extra) bits.push(`and ${parsed.extra} other incorporated places in the geofence`);
  const tip = bits.join("; ") + ". " + RANK_SOURCE;
  return { ordinal: ordinal(primary.rank), explainer, tip, primary };
}

function tileGrowthLabel(city) {
  if (window.growthModel && typeof window.growthModel.paramsFor === "function") {
    const p = window.growthModel.paramsFor(city.slug);
    if (p && p.source === "none") return { text: "growth n/a", na: true };
    if (p && p.source === "fitted" && p.weekly != null) {
      return { text: `${(p.weekly * 100).toFixed(1)}%/wk (est.)`, na: false };
    }
    return { text: "growth n/a", na: true };
  }
  if (city.weekly_fleet_growth == null) return { text: "growth n/a", na: true };
  return { text: `${fmtPctWhole(city.weekly_fleet_growth * 100) || "n/a"}/wk (est.)`, na: city.weekly_fleet_growth == null };
}

function renderCityTiles() {
  const host = document.getElementById("city-tiles");
  if (!host || !state.cities) return;
  const expanded = host.dataset.expanded || "";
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
    b.className = "city-tile" + (city.slug === expanded ? " is-expanded" : "");
    b.setAttribute("aria-expanded", city.slug === expanded ? "true" : "false");
    const name = document.createElement("div");
    name.className = "t-name";
    name.textContent = city.short_name || city.name;
    const chev = document.createElement("span");
    chev.className = "t-chevron";
    chev.setAttribute("aria-hidden", "true");
    chev.textContent = "▸";
    const rank = document.createElement("div");
    rank.className = "t-rank";
    const rl = rankLineText(city);
    rank.textContent = rl.ordinal === "n/a" ? "U.S. city rank n/a" : `${rl.ordinal} ${rl.explainer}`;
    rank.title = rl.tip;
    const satRow = document.createElement("div");
    satRow.className = "t-sat-row";
    const sat = document.createElement("div");
    sat.className = "t-sat";
    const pct = fmtPctWhole(city.pct_of_goal);
    sat.textContent = pct || "n/a";
    const satLab = document.createElement("span");
    satLab.className = "t-sat-label";
    satLab.textContent = "market sat";
    satRow.append(sat, satLab);
    const rate = document.createElement("div");
    const g = tileGrowthLabel(city);
    rate.className = "t-rate" + (g.na ? " na" : "");
    rate.textContent = g.text;
    b.append(name, chev, rank, satRow, rate);
    b.addEventListener("click", () => {
      const cur = host.dataset.expanded || "";
      const next = cur === city.slug ? "" : city.slug;
      host.dataset.expanded = next;
      if (next) selectCity(next, { fromPicker: true });
      renderCityTiles();
      renderTileExpand(next);
    });
    host.appendChild(b);
  }
  if (expanded) renderTileExpand(expanded);
}

function renderTileExpand(slug) {
  const host = document.getElementById("tile-expand");
  if (!host) return;
  if (!slug) {
    host.hidden = true;
    host.innerHTML = "";
    return;
  }
  const city = state.cities.find((c) => c.slug === slug);
  if (!city) { host.hidden = true; host.innerHTML = ""; return; }
  host.hidden = false;
  host.innerHTML = "";
  const stage = document.createElement("div");
  stage.className = "stage";
  const pane = document.createElement("div");
  pane.className = "card-pane";
  const crop = document.createElement("div");
  crop.className = "card-crop";
  const img = document.createElement("img");
  img.alt = `${city.title || city.name} geofence map`;
  img.src = cardSrc(city);
  crop.appendChild(img);
  const cap = document.createElement("p");
  cap.className = "card-caption";
  const full = document.createElement("a");
  full.href = cardSrc(city);
  full.target = "_blank";
  full.rel = "noopener";
  full.textContent = "Full card";
  cap.appendChild(full);
  pane.append(crop, cap);
  const aside = document.createElement("aside");
  aside.className = "panel";
  const rl = rankLineText(city);
  const pct = fmtPctWhole(city.pct_of_goal) || "n/a";
  const obs = observedWeeklyLabel(city);
  const vmtFrac = city.robotaxi_share_of_local_vmt;
  const vmt = vmtFrac == null ? "n/a" : (fmtPctWhole(vmtFrac * 100) || "n/a");
  const wk = weekSinceSpotted(city);
  const weekLabel = wk == null ? "Week n/a" : `Week ${wk}`;
  const st = stageAtPct(city.pct_of_goal);
  const stageName = st ? st.title : "stage n/a";
  const stageColor = st ? st.color : "";
  let nTaxi = city.robotaxis;
  if (window.growthModel && typeof window.growthModel.paramsFor === "function") {
    const p = window.growthModel.paramsFor(city.slug);
    if (p && p.N0 != null) nTaxi = p.N0;
  }
  const taxiText = nTaxi == null || Number.isNaN(Number(nTaxi)) ? "n/a" : fmtInt(nTaxi);
  const ratio = (state.data && state.data.douma_ratio) || 250;
  const satPer100k = Math.round(100000 / ratio);
  const current = city.robotaxis_per_100k;
  const curText = current == null || Number.isNaN(Number(current)) ? "n/a" : String(Math.round(Number(current)));
  const d50 = city.projected_50pct_date ? `50% saturation by ${city.projected_50pct_date} (est.)` : "50% saturation date n/a";
  const d90 = city.projected_90pct_date ? `${city.projected_90pct_date} (est.)` : "n/a";
  aside.innerHTML = `
    <div class="panel-top">
      <h2></h2>
      <p class="meta"></p>
      <p class="week-line${wk == null ? " na" : ""}">${weekLabel}</p>
      <div class="rank-line">
        <span class="rank-ordinal"></span>
        <span class="rank-explainer"></span>
        <button type="button" class="sat-info-btn" id="exp-btn-rank" aria-expanded="false" aria-controls="exp-rank-pop" aria-label="About the city rank">i</button>
        <div class="sat-info-pop" id="exp-rank-pop" hidden><p class="exp-rank-text"></p></div>
      </div>
    </div>
    <div class="big-stat sat-stat">
      <div class="headline-row">
        <div class="headline-num${pct === "n/a" ? " na" : ""}">${pct}</div>
        <div class="sat-beside">
          <span>market saturation</span>
          <div class="stage-line">
            <span class="sat-spark-stage${st ? "" : " na"}" style="${stageColor ? `color:${stageColor}` : ""}">${stageName}</span>
            <button type="button" class="sat-info-btn" id="exp-btn-sat" aria-expanded="false" aria-controls="exp-sat-pop" aria-label="About adoption stages">i</button>
            <div class="sat-info-pop" id="exp-sat-pop" hidden>
              <div class="sat-info-spark exp-sat-spark" role="img" aria-label="Mini adoption S-curve"></div>
              <p class="stage-nonoverlap">The stages don’t overlap: for a given product, each adopter (and each city) is in exactly one stage at a time.</p>
            </div>
          </div>
        </div>
      </div>
    </div>
    <div class="big-stat growth-stat">
      <div class="stat-head">
        <dt>Weekly growth</dt>
        <button type="button" class="sat-info-btn" id="exp-btn-growth" aria-expanded="false" aria-controls="exp-growth-pop" aria-label="About weekly fleet growth">i</button>
      </div>
      <div class="headline-num${obs.text === "n/a" ? " na" : ""}">${obs.text}</div>
      <div class="sat-info-pop" id="exp-growth-pop" hidden>
        <p>${obs.observed ? "Observed weekly rate from published in-service counts." : "No published weekly tracker history for this city."}</p>
      </div>
    </div>
    <div class="sat-spark-wrap"><div class="sat-spark exp-spark" role="img" aria-label="Estimated adoption S-curve"></div></div>
    <div class="panel-metrics">
      <div class="metric"><span>${taxiText}</span> robotaxis</div>
      <div class="metric metric-muted">VMT <span>${vmt}</span></div>
      <div class="metric">
        <span>per 100k: </span><span>${curText} / ${satPer100k}</span>
        <button type="button" class="sat-info-btn" id="exp-btn-per100k" aria-expanded="false" aria-controls="exp-per100k-pop" aria-label="About robotaxis per 100,000 residents">i</button>
        <div class="sat-info-pop" id="exp-per100k-pop" hidden>
          <p>Reaching ${satPer100k.toLocaleString("en-US")} per 100,000 (1 per ${ratio} people) means saturation.</p>
        </div>
      </div>
      <div class="metric">
        <span>Douma ratio</span>
        <button type="button" class="sat-info-btn" id="exp-btn-douma" aria-expanded="false" aria-controls="exp-douma-pop" aria-label="About the Douma saturation model">i</button>
        <div class="sat-info-pop" id="exp-douma-pop" hidden>
          <p>according to James Douma’s Chicago model (1 robotaxi per ~250 people = saturation/equilibrium)</p>
          <p class="sat-detail-note">${d50}</p>
          <dl class="sat-detail-stats">
            <div class="stat"><dt>Current robotaxis</dt><dd>${taxiText}</dd></div>
            <div class="stat"><dt>Douma goal (1 per 250 residents)</dt><dd>${city.douma_goal == null ? "n/a" : fmtInt(city.douma_goal)}</dd></div>
            <div class="stat"><dt>Residents in fence</dt><dd>${city.residents == null ? "n/a" : fmtInt(city.residents)}</dd></div>
            <div class="stat"><dt>50% saturation</dt><dd>${city.projected_50pct_date ? city.projected_50pct_date + " (est.)" : "n/a"}</dd></div>
            <div class="stat"><dt>90% saturation</dt><dd>${d90}</dd></div>
          </dl>
          <p class="sat-detail-note">${SAT_MEANING_TEXT}</p>
          <p class="sat-detail-note">${SAT_CAVEAT_TEXT}</p>
        </div>
      </div>
    </div>
    <p class="panel-links">
      <a href="#history-table">Historical counts →</a>
      <a href="#growth-explainers">Full explainer →</a>
    </p>`;
  aside.querySelector("h2").textContent = city.title || city.name;
  aside.querySelector(".meta").textContent = city.fence_date_label || "";
  aside.querySelector(".rank-ordinal").textContent = rl.ordinal;
  aside.querySelector(".rank-explainer").textContent = rl.explainer;
  aside.querySelector(".exp-rank-text").textContent = rl.tip;
  stage.append(pane, aside);
  host.appendChild(stage);
  const sparkHost = host.querySelector(".exp-spark");
  if (sparkHost) drawSCurve(sparkHost, city, { mini: false });
  const miniSpark = host.querySelector(".exp-sat-spark");
  if (miniSpark) drawSCurve(miniSpark, city, { mini: true });
  ["exp-btn-rank", "exp-btn-sat", "exp-btn-growth", "exp-btn-per100k", "exp-btn-douma"].forEach((id) => {
    const btn = document.getElementById(id);
    if (btn) delete btn.dataset.bound;
  });
  setupInfoButton("exp-btn-rank", "exp-rank-pop");
  setupInfoButton("exp-btn-sat", "exp-sat-pop");
  setupInfoButton("exp-btn-growth", "exp-growth-pop");
  setupInfoButton("exp-btn-per100k", "exp-per100k-pop");
  setupInfoButton("exp-btn-douma", "exp-douma-pop");
  host.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

window.renderCityTiles = renderCityTiles;

function setupSatInfo() {
  const btn = document.getElementById("btn-sat-info");
  const pop = document.getElementById("sat-info-pop");
  if (!btn || !pop || btn.dataset.bound) return;
  btn.dataset.bound = "1";
  let pinned = false;
  let closeTimer = null;
  const desktopHover = () => window.matchMedia("(hover: hover) and (pointer: fine)").matches;
  const sync = (open) => {
    btn.setAttribute("aria-expanded", open ? "true" : "false");
    pop.hidden = !open;
  };
  const cancelClose = () => { if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; } };
  const openNow = () => { cancelClose(); sync(true); };
  const scheduleClose = () => {
    if (pinned) return;
    cancelClose();
    closeTimer = setTimeout(() => {
      closeTimer = null;
      if (pinned) return;
      const active = document.activeElement;
      if (active === btn || pop.contains(active)) return;
      sync(false);
    }, 280);
  };
  btn.addEventListener("click", () => {
    if (pinned) { pinned = false; sync(false); }
    else { pinned = true; openNow(); }
  });
  btn.addEventListener("focus", openNow);
  btn.addEventListener("blur", () => { if (!pinned) scheduleClose(); });
  btn.addEventListener("pointerenter", () => { if (desktopHover()) openNow(); });
  btn.addEventListener("pointerleave", () => { if (desktopHover() && !pinned) scheduleClose(); });
  pop.addEventListener("pointerenter", () => { if (desktopHover()) { cancelClose(); if (btn.getAttribute("aria-expanded") === "true") openNow(); } });
  pop.addEventListener("pointerleave", () => { if (desktopHover() && !pinned) scheduleClose(); });
}

function setupExplainerLink() {
  const a = document.getElementById("stage-explainer-link");
  if (!a || a.dataset.bound) return;
  a.dataset.bound = "1";
  a.addEventListener("click", (e) => {
    const slug = state.selected;
    const url = new URL(location.href);
    if (slug) url.searchParams.set("city", slug);
    url.hash = "growth-explainers";
    history.pushState({}, "", url);
    if (window.growthModel && typeof window.growthModel.focusCity === "function") {
      e.preventDefault();
      window.growthModel.focusCity(slug, { scrollTo: "growth-explainers" });
    }
  });
}


function renderPanel() {
  const city = state.cities.find((c) => c.slug === state.selected);
  if (!city) return;
  const img = $("#card-image");
  const src = cardSrc(city);
  img.src = src;
  img.alt = `${city.title} geofence map`;
  const full = $("#full-card");
  if (full) {
    full.href = src;
    full.textContent = "Full card";
  }
  $("#panel-title").textContent = city.title;
  $("#panel-meta").textContent = city.fence_date_label || "";
  const weekEl = document.getElementById("week-line");
  if (weekEl) {
    const wk = weekSinceSpotted(city);
    if (wk == null) {
      weekEl.textContent = "Week n/a";
      weekEl.className = "week-line na";
    } else {
      weekEl.textContent = `Week ${wk}`;
      weekEl.className = "week-line";
    }
  }
  renderRankLine(city);

  const pct = city.pct_of_goal;
  const headline = $("#stat-pct-goal");
  const market = $("#stat-market-text");
  const pctLabel = fmtPctWhole(pct);
  if (pct == null || !pctLabel) {
    headline.textContent = "n/a";
    headline.className = "headline-num na";
    if (market) market.textContent = "market saturation";
  } else {
    headline.textContent = pctLabel;
    headline.className = "headline-num";
    if (market) market.textContent = "market saturation";
  }

  renderSatSpark(city);

  const el50 = $("#stat-50-date");
  if (el50) {
    if (city.projected_50pct_date) {
      el50.textContent = `50% saturation by ${city.projected_50pct_date} (est.)`;
      el50.className = "sat-detail-note";
    } else {
      el50.textContent = "50% saturation date n/a";
      el50.className = "sat-detail-note na";
    }
  }

  const taxiEl = document.getElementById("stat-robotaxis");
  if (taxiEl) {
    let n = city.robotaxis;
    if (window.growthModel && typeof window.growthModel.paramsFor === "function") {
      const p = window.growthModel.paramsFor(city.slug);
      if (p && p.N0 != null) n = p.N0;
    }
    taxiEl.textContent = n == null || Number.isNaN(Number(n)) ? "n/a" : fmtInt(n);
  }
  const vmtFrac = city.robotaxi_share_of_local_vmt;
  const vmt = vmtFrac == null ? null : fmtPctWhole(vmtFrac * 100);
  setStat("stat-vmt", vmt ?? "n/a", !vmt);
  const ratio = (state.data && state.data.douma_ratio) || 250;
  const satPer100k = Math.round(100000 / ratio);
  const perEl = document.getElementById("stat-per100k");
  if (perEl) {
    perEl.replaceChildren();
    const current = city.robotaxis_per_100k;
    const curText = current == null || Number.isNaN(Number(current)) ? "n/a" : String(Math.round(Number(current)));
    perEl.append(document.createTextNode(curText));
    const muted = document.createElement("span");
    muted.className = "muted-part";
    muted.textContent = ` / ${satPer100k}`;
    perEl.append(muted);
    perEl.className = current == null || Number.isNaN(Number(current)) ? "na" : "";
    const perInfo = document.getElementById("per100k-info-text");
    if (perInfo) {
      perInfo.textContent = `Reaching ${satPer100k.toLocaleString("en-US")} per 100,000 (1 per ${ratio} people) means saturation.`;
    }
  }
  const growEl = document.getElementById("stat-growth");
  const obs = observedWeeklyLabel(city);
  if (growEl) {
    growEl.textContent = obs.text;
    growEl.className = "headline-num" + (obs.text === "n/a" ? " na" : "");
  }
  const growInfo = document.getElementById("growth-info-text");
  if (growInfo) {
    if (obs.observed && city.weekly_fleet_growth_note) {
      growInfo.textContent = city.weekly_fleet_growth_note.replace(/^est\.,\s*/i, "");
    } else if (obs.observed) {
      growInfo.textContent = "Observed weekly rate from published in-service counts.";
    } else {
      growInfo.textContent = "No published weekly tracker history for this city.";
    }
  }
  const sub = $("#douma-explainer");
  if (sub) {
    sub.textContent = "according to James Douma’s Chicago model (1 robotaxi per ~250 people = saturation/equilibrium)";
  }

  const setDetail = (id, text, muted) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = text;
    el.className = muted ? "na" : "";
  };
  setDetail("detail-robotaxis", city.robotaxis == null ? "n/a" : fmtInt(city.robotaxis), city.robotaxis == null);
  setDetail("detail-goal", city.douma_goal == null ? "n/a" : fmtInt(city.douma_goal), city.douma_goal == null);
  setDetail("detail-residents", city.residents == null ? "n/a" : fmtInt(city.residents), city.residents == null);
  setDetail(
    "detail-50",
    city.projected_50pct_date ? `${city.projected_50pct_date} (est.)` : "n/a",
    !city.projected_50pct_date
  );
  setDetail(
    "detail-90",
    city.projected_90pct_date ? `${city.projected_90pct_date} (est.)` : "n/a",
    !city.projected_90pct_date
  );

  if (window.growthModel && typeof window.growthModel.applyToPanel === "function") {
    window.growthModel.applyToPanel(city);
  }
}

const SAT_MEANING_TEXT =
  "What saturation means (James Douma’s Chicago model): at about 1 robotaxi per 250 residents, a rider waits about 30–60 seconds at any time of the week, including peak hours, with cars available around the clock.";
const SAT_CAVEAT_TEXT =
  "These are rough numbers: each city’s layout and geography differ from Chicago’s, so the real saturation point may be higher or lower.";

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

function selectCity(slug, opts = {}) {
  if (!state.cities.some((c) => c.slug === slug)) return;
  state.selected = slug;
  if (opts.fromPicker) {
    // Keep last lookup message if this is the named nearest fence; otherwise clear a stale "inside" note when picking manually.
    if (!opts.keepStatus) setStatus("");
  }
  if (opts.statusHtml) setStatus(opts.statusHtml, opts.statusKind || "");
  const url = new URL(location.href);
  url.hash = slug;
  history.replaceState(null, "", url);
  buildChips();
  buildMiniMap();
  renderPanel();
  renderCityTiles();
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
  buildMiniMap();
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
  const res = await fetch(path);
  if (!res.ok) throw new Error(`Failed to load ${path}`);
  return res.json();
}

async function init() {
  setupTheme();
  const data = await loadJSON("data/cards.json");
  state.data = data;
  state.cities = data.cities.filter((c) => c.in_picker !== false);
  state.cities.sort((a, b) => {
    const av = a.pct_of_goal, bv = b.pct_of_goal;
    if (av == null && bv == null) return 0;
    if (av == null) return 1;
    if (bv == null) return -1;
    return bv - av;
  });
  const [outline, ...feats] = await Promise.all([
    loadJSON("data/us-outline.geojson"),
    ...state.cities.map((c) => loadJSON(c.geojson)),
  ]);
  state.usOutline = outline;
  state.cities.forEach((c, i) => state.fences.set(c.slug, feats[i]));

  const hash = decodeURIComponent((location.hash || "").replace(/^#/, ""));
  if (hash && state.cities.some((c) => c.slug === hash)) state.selected = hash;

  setupSatDetail();
  setupSatInfo();
  setupInfoButton("btn-rank-info", "rank-info-pop");
  setupInfoButton("btn-douma-info", "douma-info-pop");
  setupInfoButton("btn-growth-info", "growth-info-pop");
  setupInfoButton("btn-per100k-info", "per100k-info-pop");
  setupExplainerLink();
  document.addEventListener("growthmodel:update", () => {
    const city = state.cities.find((c) => c.slug === state.selected);
    if (city) renderSatSpark(city);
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
    const s = decodeURIComponent((location.hash || "").replace(/^#/, ""));
    if (s && s !== state.selected) selectCity(s, { fromPicker: true });
  });

  buildChips();
  buildMiniMap();
  renderPanel();
}

init().catch((err) => {
  setStatus("Could not load geofence data.");
  console.warn(err);
});
