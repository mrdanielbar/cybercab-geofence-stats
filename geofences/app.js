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

  // Label offsets so tight Texas / Florida clusters stay readable.
  // Offsets in viewBox units. Left-side labels use text-anchor=end so
  // they stay clear of neighboring pins when the SVG scales (1280 and 375).
  // Texas cluster: San Antonio below-left, Austin right, Fort Worth left, Dallas right.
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

  for (const city of state.cities) {
    const [x, y] = project(city.lon, city.lat);
    const g = document.createElementNS(svgNS, "g");
    g.style.cursor = "pointer";
    g.setAttribute("class", "pin-group");
    const sel = city.slug === state.selected;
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
    g.setAttribute("tabindex", "0");
    g.setAttribute("role", "button");
    g.setAttribute("aria-label", city.name);
    g.appendChild(circ);
    g.appendChild(label);
    svg.appendChild(g);
  }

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
  const rankNum = $("#stat-rank");
  const rankMore = $("#stat-rank-more");
  const rankBadge = $("#rank-badge");
  const rawRank = (city.rank_label || "").trim();
  const rankMatch = rawRank.match(/^(#\d+)(?:\s+(.*))?$/);
  const primaryRank = rankMatch ? rankMatch[1] : (rawRank || "n/a");
  const extraRank = rankMatch ? (rankMatch[2] || "") : "";
  if (rankNum) rankNum.textContent = primaryRank;
  if (rankMore) {
    if (extraRank) {
      rankMore.hidden = false;
      rankMore.textContent = extraRank;
    } else {
      rankMore.hidden = true;
      rankMore.textContent = "";
    }
  }
  if (rankBadge) {
    rankBadge.setAttribute("aria-label", rawRank ? `rank ${rawRank}` : "rank n/a");
  }

  const pct = city.pct_of_goal;
  const headline = $("#stat-pct-goal");
  const barFill = $("#bar-fill");
  const barDot = $("#bar-dot");
  const satBar = $("#sat-bar");
  const market = $("#stat-market-text");
  const pctLabel = fmtPctWhole(pct);
  if (pct == null || !pctLabel) {
    headline.textContent = "n/a";
    headline.className = "headline-num na";
    barFill.style.width = "0%";
    if (barDot) {
      barDot.hidden = true;
      barDot.style.left = "0%";
    }
    if (market) market.textContent = "market saturation";
    if (satBar) satBar.setAttribute("aria-label", "Progress toward robotaxi saturation is not available, with a 50 percent marker");
  } else {
    headline.textContent = pctLabel;
    headline.className = "headline-num";
    const pos = barPosition(pct);
    barFill.style.width = `${pos}%`;
    if (barDot) {
      barDot.hidden = false;
      barDot.style.left = `${pos}%`;
    }
    if (market) market.textContent = "market saturation";
    if (satBar) satBar.setAttribute("aria-label", `Progress toward robotaxi saturation, ${pctLabel}, with a 50 percent marker`);
  }

  const bar50 = $("#bar-50-label");
  const halfGoal = city.douma_goal == null || Number.isNaN(Number(city.douma_goal))
    ? null
    : Math.round(Number(city.douma_goal) / 2);
  if (bar50) {
    bar50.textContent = halfGoal == null ? "50%" : `50% · ${fmtInt(halfGoal)} units`;
  }

  const el50 = $("#stat-50-date");
  if (el50) {
    if (city.projected_50pct_date) {
      el50.textContent = `50% saturation by ${city.projected_50pct_date} (est.)`;
      el50.className = "headline-50";
    } else {
      el50.textContent = "50% saturation date n/a";
      el50.className = "headline-50 na";
    }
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
    const note = document.createElement("span");
    note.className = "note sat-target";
    note.textContent = `Reaching ${satPer100k.toLocaleString("en-US")} per 100,000 (1 per ${ratio} people) means saturation.`;
    perEl.append(note);
  }
  const grow = city.weekly_fleet_growth;
  if (grow == null) {
    setStat("stat-growth", "n/a", true, "no weekly tracker history");
  } else {
    const gLabel = fmtPctWhole(grow * 100) || "n/a";
    setStat("stat-growth", `${gLabel}/wk (est.)`, false, city.weekly_fleet_growth_note || "");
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
  $("#lookup-form").addEventListener("submit", onSubmit);
  $("#btn-locate").addEventListener("click", onLocate);
  $("#status").addEventListener("click", (e) => {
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
