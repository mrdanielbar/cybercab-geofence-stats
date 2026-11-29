/* Per-city S-curve comparison. Sliders live only in this section.
 * Hook: window.growthModel.applyToPanel(city) — the main panel shows the
 * resulting 50% date (and real weekly growth). It does not host sliders. */
"use strict";

const COLORS = {
  austin: "#E6B84A",
  dallas: "#62B0E8",
  houston: "#E8834A",
  "san-antonio": "#3CCF8E",
  "fort-worth": "#A78BFA",
  tampa: "#2DD4C8",
  orlando: "#7DD3FC",
  miami: "#FB7185",
  "bay-area": "#9BA3AF",
};
const COLORS_LIGHT = {
  austin: "#8a6508",
  dallas: "#0b5f99",
  houston: "#a14a12",
  "san-antonio": "#0d6b45",
  "fort-worth": "#5b3dc4",
  tampa: "#0f7a74",
  orlando: "#0a6f99",
  miami: "#c4364c",
  "bay-area": "#4a525c",
};
function cityColor(slug) {
  const light = document.documentElement.getAttribute("data-theme") === "light";
  const table = light ? COLORS_LIGHT : COLORS;
  return table[slug] || COLORS[slug] || "#888";
}

const T0 = new Date(2026, 10, 29); // 29 Nov 2026
const WEEK = 7 / 365.25;
const SLIDER_MIN = 0.5;
const SLIDER_MAX = 40;
/* Default applied weekly rate is capped here when the measured rate is higher.
 * The user can still drag or type above the cap; Reset to data returns to it. */
const DEFAULT_WEEKLY_CAP = 0.12;
const DEFAULT_SELECTED = ["austin", "dallas", "houston"];
const MAX_SELECTED = Infinity;

/* Cumulative Rogers/Moore stage boundaries (share of K). */
const CHASM = [
  { p: 0.025, label: "innovators end", kind: "subtle" },
  { p: 0.10,  label: "10%", kind: "subtle" },
  { p: 0.16,  label: "chasm · early adopters end", kind: "chasm" },
  { p: 0.50,  label: "50% · early majority end", kind: "fifty" },
  { p: 0.84,  label: "late majority end", kind: "subtle" },
  { p: 0.99,  label: "99% · laggards end (100% is asymptotic)", kind: "subtle" },
];
const BANDS = [
  { mid: 0.0125, label: "innovators 2.5%" },
  { mid: 0.0925, label: "early adopters 13.5%" },
  { mid: 0.33,   label: "early majority 34%" },
  { mid: 0.67,   label: "late majority 34%" },
  { mid: 0.92,   label: "laggards 16%" },
];

const model = {
  cards: null,
  history: null,
  cities: [], // merged records
  selected: DEFAULT_SELECTED.slice(),
  globalWeekly: null,       // null until the user moves the global slider
  globalTouched: false,
  custom: {},               // slug -> weekly override
  ready: false,
  yScale: "linear",         // linear | log
  timeline: "absolute",     // absolute (shared calendar) | relative (weeks since first sighting)
  chartHoverSlug: null,
  lastPickedSlug: null,
};

function qs(sel, root) { return (root || document).querySelector(sel); }

function themeColor(name, fallback) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

function chartTheme() {
  return {
    grid: themeColor("--chart-grid", "#2a2f36"),
    axis: themeColor("--chart-axis", "#6b7380"),
    fifty: themeColor("--chart-fifty", "#c5cad1"),
    halo: themeColor("--chart-halo", "#0c0e11"),
  };
}

const VEHICLES_PER_100K = 400;

function rawGoalVehicles(city) {
  const residents = city && city.residents;
  if (residents == null || !Number.isFinite(residents) || residents <= 0) return null;
  return residents * VEHICLES_PER_100K / 100000;
}

function vehiclesAtShare(city, share) {
  const k = rawGoalVehicles(city);
  if (k == null || share == null || !Number.isFinite(share)) return null;
  return share * k;
}

function fmtVehicles(n, withUnit) {
  if (n == null || !Number.isFinite(n)) return "";
  const s = Math.round(n).toLocaleString("en-US");
  return withUnit === false ? s : `${s} robotaxis`;
}

function axisCountSlug() {
  return todayColorSlug();
}

function syncRightGoalCounts(svg) {
  if (!svg) return;
  const g = svg.querySelector(".right-goal-counts");
  if (!g) return;
  const slug = axisCountSlug();
  const city = rec(slug);
  const k = rawGoalVehicles(city);
  const color = slug ? cityColor(slug) : "";
  g.querySelectorAll("[data-share]").forEach((el) => {
    const share = Number(el.getAttribute("data-share"));
    if (k == null) {
      el.textContent = "";
      return;
    }
    el.setAttribute("fill", color);
    el.textContent = fmtVehicles(k * share);
  });
}


function yearsBetween(a, b) {
  return (b - a) / (365.25 * 24 * 3600 * 1000);
}

function addYears(d, t) {
  return new Date(d.getTime() + t * 365.25 * 24 * 3600 * 1000);
}

function fmtMonthYear(d) {
  if (!d || Number.isNaN(d.getTime())) return "n/a";
  if (d.getFullYear() > 2035) return "after 2035";
  return d.toLocaleString("en-US", { month: "short", year: "numeric" });
}

function fmtMonYY(d) {
  if (!d || Number.isNaN(d.getTime())) return "";
  const mon = d.toLocaleString("en-US", { month: "short" });
  const yy = String(d.getFullYear()).slice(-2);
  return `${mon} ${yy}`;
}

function fmtDayMonYear(d) {
  if (!d || Number.isNaN(d.getTime())) return "";
  const day = d.getDate();
  const mon = d.toLocaleString("en-US", { month: "short" });
  return `${day} ${mon} ${d.getFullYear()}`;
}

function lastPublishedDate(city) {
  const pts = ((city && city.points) || [])
    .filter((p) => p.in_service != null && p.date)
    .map((p) => ({ d: parseISO(p.date), n: p.in_service }))
    .filter((p) => p.d && !Number.isNaN(p.d.getTime()))
    .sort((a, b) => a.d - b.d);
  return pts.length ? pts[pts.length - 1].d : null;
}

function weeksFromT0(d) {
  return (d - T0) / (7 * 24 * 3600 * 1000);
}

const WEEK_MS = 7 * 24 * 3600 * 1000;
const Y_FLOOR = 0.002; // 0.2% — log(0) is undefined

function firstSighting(city) {
  const pts = ((city && city.points) || [])
    .filter((p) => p.in_service != null && p.date)
    .map((p) => parseISO(p.date))
    .filter((d) => d && !Number.isNaN(d.getTime()))
    .sort((a, b) => a - b);
  return pts[0] || null;
}

function selectedOrigin() {
  const dates = model.selected.map((s) => firstSighting(rec(s))).filter(Boolean);
  if (!dates.length) return T0;
  return new Date(Math.min(...dates.map((d) => d.getTime())));
}

function weeksBetween(a, b) {
  if (!a || !b) return null;
  return (b - a) / WEEK_MS;
}

function fmtWholePct(n) {
  if (n == null || Number.isNaN(Number(n))) return null;
  const v = Number(n);
  if (v === 0) return "0%";
  if (v > 0 && v < 1) return "<1%";
  return `${Math.round(v)}%`;
}

function fmtRate(weekly) {
  if (weekly == null || Number.isNaN(weekly)) return "n/a";
  return `${(weekly * 100).toFixed(1)}%/wk`;
}

function comma(n) {
  return Math.round(n).toLocaleString("en-US");
}

function logisticN(t, N0, K, r) {
  if (!(N0 > 0) || !(K > 0) || N0 >= K) return Math.min(N0 || 0, K || 0);
  return K / (1 + ((K - N0) / N0) * Math.exp(-r * t));
}

function timeToN(N, N0, K, r) {
  if (N <= N0) return 0;
  if (!(r > 0) || N >= K || !(N0 > 0)) return Infinity;
  return (1 / r) * Math.log((N / N0) * (K - N0) / (K - N));
}

/* Convert a current weekly rate into logistic r so the rate holds at N0. */
function rFromWeekly(weekly, N0, K) {
  if (!(weekly > -0.999) || !(N0 > 0) || !(K > N0)) return 0;
  const inst = (K - N0) / K;
  if (inst <= 0) return 0;
  return Math.log(1 + weekly) * (365.25 / 7) / inst;
}

function weeklyFromR(r, N0, K) {
  if (!(r > 0) || !(N0 > 0) || !(K > N0)) return 0;
  return Math.exp(r * ((K - N0) / K) * (7 / 365.25)) - 1;
}

function rec(slug) {
  return model.cities.find((c) => c.slug === slug);
}

function latestPoint(city) {
  const pts = (city.points || []).filter((p) => p.in_service != null);
  if (!pts.length) return null;
  return pts[pts.length - 1];
}

function measuredWeekly(city) {
  const fit = city.fit;
  if (fit && fit.kind === "fitted" && fit.weekly != null) {
    return {
      weekly: fit.weekly,
      note: fit.note,
      window: `${fmtShort(fit.window_start)}–${fmtShort(fit.window_end)}, ${fit.n0}→${fit.n1}`,
    };
  }
  return null;
}

function fmtShort(iso) {
  if (!iso) return "";
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return String(iso);
  return `${d}/${m}/${y}`;
}

function fmtCountDateSafe(value) {
  if (typeof window.fmtCountDate === "function") return window.fmtCountDate(value);
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return `${value.getDate()}/${value.getMonth() + 1}/${value.getFullYear()}`;
  }
  return fmtShort(String(value).slice(0, 10));
}

/* Real elapsed weeks between the first and last published in-service
 * counts. Not the display week number (floor(days/7)+1). */
const GROWTH_AS_OF = new Date(2026, 10, 29);
const LOW_SAMPLE_FLAG = "low confidence (<5 weeks of data)";

function sampleWeeks(city) {
  const first = firstSighting(city);
  const last = lastPublishedDate(city);
  if (!first || !last) return null;
  const w = weeksBetween(first, last);
  return w == null || Number.isNaN(w) ? null : w;
}

function displayWeekCount(city) {
  const d0 = firstSighting(city);
  if (!d0) return null;
  const days = (GROWTH_AS_OF - d0) / 86400000;
  if (days < 0 || !Number.isFinite(days)) return null;
  return Math.floor(days / 7) + 1;
}

window.LOW_SAMPLE_FLAG = LOW_SAMPLE_FLAG;
window.hasLowSampleConfidence = hasLowSampleConfidence;
function hasLowSampleConfidence(city) {
  /* Span of published in-service counts, not weeks since first sighting. */
  const w = sampleWeeks(city);
  if (w == null) return false;
  return w < 5;
}

function hasMeasuredRate(city) {
  return !!(city && measuredWeekly(city));
}

function isUserSetRate(city) {
  return !!(city && model.custom[city.slug] != null);
}

function measuredExceedsCap(city) {
  const meas = measuredWeekly(city);
  return !!(meas && meas.weekly > DEFAULT_WEEKLY_CAP);
}

function usingCappedDefault(city) {
  if (!city) return false;
  if (model.custom[city.slug] != null || model.globalTouched) return false;
  return measuredExceedsCap(city);
}


function publishedInServiceCount(city) {
  return ((city && city.points) || []).filter((p) => p.in_service != null).length;
}

function asGrowthCity(cityOrSlug) {
  if (!cityOrSlug) return null;
  if (typeof cityOrSlug === "string") return rec(cityOrSlug);
  if (cityOrSlug.slug) return rec(cityOrSlug.slug) || cityOrSlug;
  return cityOrSlug;
}

function growthNaReason(cityOrSlug) {
  const city = asGrowthCity(cityOrSlug);
  const n = publishedInServiceCount(city);
  if (!city || (city.fit && city.fit.kind === "none") || city.N0 == null || n === 0) {
    return "no published in-service count";
  }
  return "not enough weekly counts";
}

function growthNaLabel(cityOrSlug) {
  return `growth n/a: ${growthNaReason(cityOrSlug)}`;
}

function fmtAppliedRateLabel(city) {
  const applied = appliedWeekly(city);
  if (applied == null) return growthNaLabel(city);
  let s = fmtRate(applied);
  const meas = measuredWeekly(city);
  if (usingCappedDefault(city) && meas) {
    s += ` (capped; measured ${(meas.weekly * 100).toFixed(1)}%)`;
  }
  if (city.slug === "houston" && !isUserSetRate(city)) s += " (fence grew ~10×)";
  return s;
}

function defaultWeekly(city) {
  const meas = measuredWeekly(city);
  if (meas) {
    return meas.weekly > DEFAULT_WEEKLY_CAP ? DEFAULT_WEEKLY_CAP : meas.weekly;
  }
  return null;
}

function appliedWeekly(city) {
  if (!city || (city.fit && city.fit.kind === "none")) return null;
  if (model.custom[city.slug] != null) return model.custom[city.slug];
  // n/a cities: only this city's own slider or typed rate counts. The global
  // default slider never projects them.
  if (!hasMeasuredRate(city)) return null;
  if (model.globalTouched) return model.globalWeekly;
  return defaultWeekly(city);
}

function appliedSource(city) {
  if (!city || (city.fit && city.fit.kind === "none")) return "none";
  if (model.custom[city.slug] != null) return "custom";
  if (!hasMeasuredRate(city)) return "none";
  if (model.globalTouched) return "global";
  if (usingCappedDefault(city)) return "capped";
  if (city.fit && city.fit.kind === "fitted") return "fitted";
  return "none";
}

function rFor(city) {
  const w = appliedWeekly(city);
  if (w == null || city.N0 == null || !city.K) return null;
  return rFromWeekly(w, city.N0, city.K);
}

function dateForFrac(city, frac) {
  const r = rFor(city);
  if (r == null || city.N0 == null) return null;
  const t = timeToN(frac * city.K, city.N0, city.K, r);
  if (!Number.isFinite(t)) return null;
  return addYears(T0, t);
}

function fleetDateForFrac(frac) {
  const cities = model.cities.filter((c) => c.N0 != null && c.K && rFor(c) != null);
  if (!cities.length) return null;
  const target = frac * cities.reduce((s, c) => s + c.K, 0);
  const now = cities.reduce((s, c) => s + c.N0, 0);
  if (now >= target) return T0;
  let lo = 0, hi = 12;
  const total = (t) => cities.reduce((s, c) => s + logisticN(t, c.N0, c.K, rFor(c)), 0);
  if (total(hi) < target) {
    while (hi < 20 && total(hi) < target) hi += 4;
  }
  if (total(hi) < target) return null;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (total(mid) >= target) hi = mid; else lo = mid;
  }
  return addYears(T0, hi);
}

function mergeData(cards, history) {
  model.cards = cards;
  model.history = history;
  model.globalWeekly = (history.austin_reference && history.austin_reference.weekly != null)
    ? history.austin_reference.weekly
    : 0.035;
  const ratio = (cards && cards.douma_ratio) || 250;
  model.cities = (cards.cities || []).map((card) => {
    const h = history.cities[card.slug] || {};
    const pts = h.points || [];
    const last = pts.filter((p) => p.in_service != null).slice(-1)[0];
    const N0 = last ? last.in_service : (card.robotaxis != null ? card.robotaxis : null);
    const K = card.residents ? card.residents / ratio : (card.douma_goal || null);
    return {
      ...h,
      slug: card.slug,
      name: card.name,
      short_name: card.short_name || card.name,
      residents: card.residents,
      N0,
      K,
      pct_of_K: N0 != null && K ? (N0 / K) * 100 : null,
      card,
    };
  });
}

/* ---------------- UI ---------------- */

function ensureSection() {
  return qs("#growth");
}

function renderAll(opts = {}) {
  if (!ensureSection()) return;
  const live = !!opts.live;
  if (!live) {
    renderPicker();
    renderSliders();
    renderTiles();
    renderTable();
    renderStageExplainer();
  }
  renderChart();
  renderFleetLine();
  document.dispatchEvent(new CustomEvent("growthmodel:update"));
  const title = qs("#panel-title");
  if (title) {
    const city = model.cities.find((c) => c.name === title.textContent || c.short_name === title.textContent || (c.card && c.card.title === title.textContent));
    if (city) applyToPanel(city.card || city);
  }
}

function measuredGlobalWeekly() {
  const ref = model.history && model.history.austin_reference;
  if (ref && ref.weekly != null) return ref.weekly;
  return 0.035;
}

function ratesClose(a, b) {
  return a != null && b != null && Math.abs(a - b) < 1e-6;
}

function renderPicker() {
  const host = qs("#growth-picker");
  if (!host) return;
  host.innerHTML = "";
  const lab = document.createElement("span");
  lab.className = "growth-picker-label";
  lab.textContent = "Cities";
  host.appendChild(lab);
  const selectable = model.cities.filter((c) => !(c.fit && c.fit.kind === "none"));
  const allOn = selectable.length > 0 && selectable.every((c) => model.selected.includes(c.slug));
  const allBtn = document.createElement("button");
  allBtn.type = "button";
  allBtn.className = "growth-select-all";
  allBtn.textContent = allOn ? "Clear all" : "Select all";
  allBtn.setAttribute("aria-pressed", allOn ? "true" : "false");
  allBtn.addEventListener("click", () => {
    if (allOn) {
      const fallback = DEFAULT_SELECTED.filter((s) => selectable.some((c) => c.slug === s));
      model.selected = fallback.length ? fallback.slice() : [selectable[0].slug];
    } else {
      model.selected = selectable.map((c) => c.slug);
    }
    renderAll();
  });
  host.appendChild(allBtn);
  for (const c of model.cities) {
    if (c.fit && c.fit.kind === "none") continue;
    const b = document.createElement("button");
    b.type = "button";
    b.className = "growth-chip";
    b.setAttribute("aria-pressed", model.selected.includes(c.slug) ? "true" : "false");
    const sw = document.createElement("span");
    sw.className = "swatch";
    sw.style.background = cityColor(c.slug);
    b.appendChild(sw);
    b.appendChild(document.createTextNode(c.short_name));
    b.addEventListener("click", () => toggleCity(c.slug));
    host.appendChild(b);
  }
  const hint = document.createElement("span");
  hint.className = "growth-picker-hint";
  hint.textContent = "Pick cities to compare. Default: Austin, Dallas, Houston.";
  host.appendChild(hint);
}

function toggleCity(slug) {
  const i = model.selected.indexOf(slug);
  if (i >= 0) {
    if (model.selected.length === 1) return;
    model.selected.splice(i, 1);
  } else {
    if (model.selected.length >= MAX_SELECTED) return;
    model.selected.push(slug);
    notePicked(slug);
  }
  renderAll();
}

function renderFleetLine() {
  const el = qs("#growth-fleet-50");
  if (!el) return;
  const d = fleetDateForFrac(0.5);
  el.innerHTML = d
    ? `Overall counted fleet reaches 50% saturation in <strong>${fmtMonthYear(d)} (est.)</strong>`
    : `Overall counted fleet 50% saturation: <strong>n/a</strong>`;
}

function renderSliders() {
  const host = qs("#growth-sliders");
  if (!host) return;
  host.innerHTML = "";
  host.appendChild(sliderCard({
    kind: "global",
    title: "Default weekly growth",
    color: "#c8cdd3",
    weekly: model.globalWeekly,
    source: model.globalTouched ? "custom" : "default",
    date50: fleetDateForFrac(0.5),
    note: "Applies to fitted cities that do not have their own slider. It does not project cities with n/a growth.",
    oninput: (w) => {
      model.globalWeekly = w;
      model.globalTouched = true;
    },
  }));
  for (const slug of model.selected) {
    const c = rec(slug);
    if (!c || c.N0 == null) continue;
    const src = appliedSource(c);
    const w = appliedWeekly(c);
    const meas = measuredWeekly(c);
    let note;
    if (usingCappedDefault(c) && meas) {
      note = `Capped default ${fmtRate(DEFAULT_WEEKLY_CAP)}; measured ${fmtRate(meas.weekly)}.`;
    } else if (src === "fitted" && meas) note = meas.note || meas.window;
    else if (src === "global") note = "following the default slider.";
    else if (src === "custom") note = "custom rate for this city.";
    else if (!hasMeasuredRate(c)) note = "No fitted rate. Drag or type a weekly rate to add a projection.";
    else note = "";
    if (hasLowSampleConfidence(c)) {
      note = (note ? note + " " : "") + LOW_SAMPLE_FLAG + ".";
    }
    const card = sliderCard({
      kind: "city",
      slug,
      title: c.short_name,
      color: cityColor(slug),
      weekly: w,
      source: usingCappedDefault(c) ? "capped" : src,
      date50: dateForFrac(c, 0.5),
      rateLabel: fmtAppliedRateLabel(c),
      measuredWeekly: meas ? meas.weekly : null,
      cappedDefault: usingCappedDefault(c),
      note,
      oninput: (val) => {
        model.custom[slug] = val;
      },
      onreset: () => {
        delete model.custom[slug];
        renderAll();
      },
      unprojected: !hasMeasuredRate(c),
    });
    host.appendChild(card);
  }
}

function sliderValueFromPointer(input, ev) {
  const rect = input.getBoundingClientRect();
  if (!rect.width) return null;
  const min = parseFloat(input.min);
  const max = parseFloat(input.max);
  const step = parseFloat(input.step) || 0.1;
  let t = (ev.clientX - rect.left) / rect.width;
  if (getComputedStyle(input).direction === "rtl") t = 1 - t;
  t = Math.min(1, Math.max(0, t));
  let v = min + t * (max - min);
  const steps = Math.round((v - min) / step);
  v = min + steps * step;
  v = Math.min(max, Math.max(min, v));
  return Number(v.toFixed(1));
}

function bindRangeDrag(input, hooks) {
  input.style.touchAction = "none";
  input.setAttribute("draggable", "false");
  const apply = (ev) => {
    const v = sliderValueFromPointer(input, ev);
    if (v == null) return;
    input.value = v.toFixed(1);
    hooks.onlive(v / 100);
  };
  input.addEventListener("pointerdown", (ev) => {
    if (ev.button != null && ev.button !== 0) return;
    ev.preventDefault();
    ev.stopPropagation();
    input._dragPointerId = ev.pointerId;
    try { input.setPointerCapture(ev.pointerId); } catch (err) { /* ignore */ }
    apply(ev);
  });
  input.addEventListener("pointermove", (ev) => {
    if (input._dragPointerId !== ev.pointerId) return;
    ev.preventDefault();
    apply(ev);
  });
  const end = (ev) => {
    if (input._dragPointerId != null && ev.pointerId !== input._dragPointerId) return;
    const had = input._dragPointerId != null;
    input._dragPointerId = null;
    try {
      if (input.hasPointerCapture && input.hasPointerCapture(ev.pointerId)) {
        input.releasePointerCapture(ev.pointerId);
      }
    } catch (err) { /* ignore */ }
    if (had && hooks.onend) hooks.onend();
  };
  input.addEventListener("pointerup", end);
  input.addEventListener("pointercancel", end);
  input.addEventListener("lostpointercapture", () => {
    if (input._dragPointerId == null) return;
    input._dragPointerId = null;
    if (hooks.onend) hooks.onend();
  });
}

function syncSliderReadouts(activeInput) {
  const host = qs("#growth-sliders");
  if (!host) return;
  for (const card of host.querySelectorAll(".growth-slider-card")) {
    const slug = card.dataset.slug;
    const input = card.querySelector('input[type="range"]');
    const valEl = card.querySelector(".value");
    const meta = card.querySelector(".growth-slider-meta");
    if (!input) continue;
    let weekly, date50;
    if (slug === "global") {
      weekly = model.globalWeekly != null ? model.globalWeekly : measuredGlobalWeekly();
      date50 = fleetDateForFrac(0.5);
    } else {
      const c = rec(slug);
      if (!c) continue;
      weekly = appliedWeekly(c);
      date50 = dateForFrac(c, 0.5);
    }
    if (input !== activeInput && weekly != null) input.value = (weekly * 100).toFixed(1);
    if (valEl && !valEl.matches(".value-edit") && weekly != null) {
      const recCity = slug && slug !== "global" ? rec(slug) : null;
      valEl.textContent = recCity ? fmtAppliedRateLabel(recCity) : fmtRate(weekly);
    }
    if (meta) {
      const dateSpan = meta.querySelector(".date");
      if (dateSpan) {
        dateSpan.textContent = date50
          ? `50% by ${fmtMonthYear(date50)} (est.)`
          : "50% of adoption goal: n/a";
      }
    }
  }
}

function sliderCard(opts) {
  const wrap = document.createElement("div");
  wrap.className = "growth-slider-card" + (opts.kind === "global" ? " global" : "");
  wrap.dataset.kind = opts.kind || "";
  if (opts.slug) wrap.dataset.slug = opts.slug;
  else if (opts.kind === "global") wrap.dataset.slug = "global";
  const head = document.createElement("div");
  head.className = "growth-slider-head";
  const who = document.createElement("span");
  who.className = "who";
  const sw = document.createElement("span");
  sw.className = "swatch";
  sw.style.background = opts.color;
  who.appendChild(sw);
  who.appendChild(document.createTextNode(opts.title));
  if (opts.source && opts.source !== "default" && opts.source !== "none" && opts.source !== "global") {
    const tag = document.createElement("span");
    tag.className = "tag " + opts.source;
    const srcLabel = { fitted: "Fitted", custom: "Custom", capped: "Capped" };
    tag.textContent = srcLabel[opts.source] || opts.source;

    who.appendChild(tag);
  }
  const val = document.createElement("button");
  val.type = "button";
  val.className = "value";
  val.textContent = opts.rateLabel || (opts.weekly != null ? fmtRate(opts.weekly) : "growth n/a");
  val.setAttribute("aria-label", opts.title + " weekly growth rate, click to type");
  val.title = "Click to type a rate";
  head.appendChild(who);
  head.appendChild(val);
  const input = document.createElement("input");
  input.type = "range";
  input.min = String(SLIDER_MIN);
  input.max = String(SLIDER_MAX);
  input.step = "0.1";
  input.value = opts.weekly != null ? (opts.weekly * 100).toFixed(1) : (measuredGlobalWeekly() * 100).toFixed(1);
  input.setAttribute("aria-label", opts.title + " weekly growth rate");
  const applyLive = (w) => {
    val.textContent = fmtRate(w);
    opts.oninput(w);
    renderAll({ live: true });
    syncSliderReadouts(input);
  };
  bindRangeDrag(input, {
    onlive: (w) => applyLive(w),
    onend: () => renderAll(),
  });
  input.addEventListener("input", () => {
    if (input._dragPointerId != null) return;
    const w = parseFloat(input.value) / 100;
    if (!Number.isFinite(w)) return;
    applyLive(w);
  });
  input.addEventListener("change", () => {
    if (input._dragPointerId != null) return;
    renderAll();
  });
  val.addEventListener("click", () => {
    const edit = document.createElement("input");
    edit.type = "number";
    edit.className = "value-edit";
    edit.min = String(SLIDER_MIN);
    edit.max = String(SLIDER_MAX);
    edit.step = "0.1";
    edit.inputMode = "decimal";
    const currentPct = opts.weekly != null ? opts.weekly * 100 : measuredGlobalWeekly() * 100;
    edit.value = currentPct.toFixed(1);
    edit.setAttribute("aria-label", opts.title + " weekly growth rate in percent per week");
    let closed = false;
    const finish = (apply) => {
      if (closed) return;
      closed = true;
      if (apply) {
        let n = parseFloat(edit.value);
        if (!Number.isFinite(n)) { renderSliders(); return; }
        n = Math.min(SLIDER_MAX, Math.max(SLIDER_MIN, n));
        opts.oninput(n / 100);
      }
      renderAll();
    };
    edit.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); finish(true); }
      if (e.key === "Escape") { e.preventDefault(); finish(false); }
    });
    edit.addEventListener("blur", () => finish(true));
    val.replaceWith(edit);
    edit.focus();
    edit.select();
  });
  const meta = document.createElement("p");
  meta.className = "growth-slider-meta";
  const d50 = opts.date50
    ? `50% by ${fmtMonthYear(opts.date50)} (est.)`
    : "50% of adoption goal: n/a";
  meta.innerHTML = `<span class="date">${d50}</span>${opts.note ? " · " + opts.note : ""}`;
  wrap.appendChild(head);
  wrap.appendChild(input);
  wrap.appendChild(meta);
  if (opts.kind === "global") {
    const measured = measuredGlobalWeekly();
    const current = opts.weekly != null ? opts.weekly : measured;
    if (!ratesClose(current, measured)) {
      const reset = document.createElement("button");
      reset.type = "button";
      reset.className = "growth-reset growth-reset-data";
      reset.textContent = "Reset to data";
      reset.addEventListener("click", () => {
        model.globalWeekly = measured;
        model.globalTouched = false;
        renderAll();
      });
      wrap.appendChild(reset);
    }
  }
  if (opts.onreset && opts.source === "custom") {
    const reset = document.createElement("button");
    reset.type = "button";
    reset.className = "growth-reset";
    const unprojected = !!opts.unprojected;
    const meas = opts.measuredWeekly;
    const willCap = meas != null && meas > DEFAULT_WEEKLY_CAP;
    reset.textContent = unprojected || willCap ? "Reset to data" : "Reset";
    reset.title = unprojected
      ? "Clear this city's rate. Growth stays n/a until you set one."
      : willCap
        ? `Return to the capped default (${fmtRate(DEFAULT_WEEKLY_CAP)}; measured ${fmtRate(meas)}).`
        : "Return to this city's measured rate.";
    reset.addEventListener("click", opts.onreset);
    wrap.appendChild(reset);
  }
  return wrap;
}


const THRESHOLDS = [
  { p: 0.025, key: "innovators" },
  { p: 0.135, key: "early adopters" },
  { p: 0.16,  key: "chasm" },
  { p: 0.34,  key: "early majority" },
  { p: 0.50,  key: "early mass adoption" },
  { p: 0.84,  key: "late majority" },
  { p: 0.99,  key: "laggards" },
];

function fmtDMY(d) {
  if (!d || Number.isNaN(d.getTime())) return "";
  return `${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`;
}

function weekSinceLaunch(city, date) {
  if (!city || !city.launch_date || !date) return null;
  const launch = parseISO(city.launch_date);
  if (!launch || Number.isNaN(launch.getTime())) return null;
  const days = (date - launch) / 86400000;
  if (days < 0) return null;
  return Math.floor(days / 7) + 1;
}

function findThresholdCrossing(city, frac) {
  if (!city || !city.K) return null;
  const target = frac * city.K;
  const pts = (city.points || [])
    .filter((p) => p.in_service != null && p.date)
    .map((p) => ({ date: parseISO(p.date), n: p.in_service }))
    .filter((p) => p.date && !Number.isNaN(p.date.getTime()))
    .sort((a, b) => a.date - b.date);
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    if (a.n < target && b.n >= target) {
      const span = b.n - a.n;
      const u = span === 0 ? 0 : (target - a.n) / span;
      const date = new Date(a.date.getTime() + u * (b.date - a.date));
      return { date, historic: true };
    }
  }
  if (city.N0 != null && city.N0 >= target) return null;
  const r = rFor(city);
  if (r == null || city.N0 == null || city.N0 <= 0) return null;
  const t = timeToN(target, city.N0, city.K, r);
  if (!Number.isFinite(t) || t < -1e-9) return null;
  return { date: addYears(T0, Math.max(0, t)), historic: false };
}

function labeledChartSlug() {
  if (model.chartHoverSlug && model.selected.includes(model.chartHoverSlug)) {
    return model.chartHoverSlug;
  }
  return model.selected[0] || null;
}

function notePicked(slug) {
  if (slug && rec(slug)) model.lastPickedSlug = slug;
}

function todayColorSlug() {
  if (model.chartHoverSlug && model.selected.includes(model.chartHoverSlug)) {
    return model.chartHoverSlug;
  }
  if (model.lastHoverSlug && model.selected.includes(model.lastHoverSlug)) {
    return model.lastHoverSlug;
  }
  if (model.lastPickedSlug && model.selected.includes(model.lastPickedSlug)) {
    return model.lastPickedSlug;
  }
  return model.selected[0] || null;
}

function syncTodayMark(svg) {
  if (!svg) return;
  const g = svg.querySelector(".today-mark");
  if (!g) return;
  const slug = todayColorSlug();
  const color = slug ? cityColor(slug) : chartTheme().axis;
  const line = g.querySelector(".today-line");
  const lab = g.querySelector(".today-label");
  if (line) line.setAttribute("stroke", color);
  if (lab) lab.setAttribute("fill", color);
}

function syncCrossingLabels(svg) {
  if (!svg) return;
  /* 14:01: only the 50% drop/label stays on. Other milestone drops + MMM YY
     labels appear only while that city is hovered. */
  const hover = model.chartHoverSlug;
  svg.querySelectorAll(".moore-drop, .x-label").forEach((el) => {
    const on = hover && el.getAttribute("data-slug") === hover;
    el.setAttribute("visibility", on ? "visible" : "hidden");
  });
}

function paramsFor(slug) {
  const c = rec(slug);
  if (!c) return null;
  return {
    N0: c.N0,
    K: c.K,
    weekly: appliedWeekly(c),
    measuredWeekly: (measuredWeekly(c) || {}).weekly,
    r: rFor(c),
    source: appliedSource(c),
    points: c.points || [],
    launch_date: c.launch_date,
  };
}

function focusCity(slug, opts) {
  if (slug && rec(slug)) {
    notePicked(slug);
    if (!model.selected.includes(slug)) {
      if (model.selected.length >= MAX_SELECTED) model.selected.pop();
      model.selected.unshift(slug);
    } else if (model.selected[0] !== slug) {
      model.selected = [slug, ...model.selected.filter((s) => s !== slug)];
    }
    renderAll();
  }
  const id = opts && opts.scrollTo;
  if (id) {
    const el = document.getElementById(id);
    if (typeof window.revealJumpTarget === "function") {
      window.revealJumpTarget(el, { slug: slug, color: slug ? cityColor(slug) : undefined });
    } else if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }
}

function applyExplainerDeepLink() {
  const params = new URLSearchParams(location.search);
  const slug = params.get("city");
  const hash = (location.hash || "").replace(/^#/, "");
  if (slug) focusCity(slug, hash ? { scrollTo: hash } : null);
  else if (hash === "growth-explainers") {
    const el = document.getElementById("growth-explainers");
    if (typeof window.revealJumpTarget === "function") window.revealJumpTarget(el);
    else if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
  }
}

/* ---------------- Chart ---------------- */


function renderStageExplainer() {
  const host = qs("#stage-curve");
  if (!host) return;
  host.innerHTML = "";
  const W = 900, H = 220;
  const m = { l: 44, r: 200, t: 12, b: 16 };
  const iw = W - m.l - m.r, ih = H - m.t - m.b;
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  const add = (tag, attrs, parent) => {
    const el = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
    (parent || svg).appendChild(el);
    return el;
  };
  // Illustrative Gompertz: early inflection, long flattening tail. Not a forecast.
  const bG = 5.5;
  const cG = Math.log(bG) / 0.28;
  const share = (u) => Math.exp(-bG * Math.exp(-cG * u));
  const xOf = (u) => m.l + u * iw;
  const yOf = (p) => m.t + (1 - p) * ih;
  const bands = [
    { from: 0, to: 0.025, title: "innovators", range: "0–2.5%", color: "var(--stage-innovators)" },
    { from: 0.025, to: 0.16, title: "early adopters", range: "2.5–16%", color: "var(--stage-early-adopters)" },
    { from: 0.16, to: 0.50, title: "early majority", range: "16–50%", color: "var(--stage-early-majority)" },
    { from: 0.50, to: 0.84, title: "late majority", range: "50–84%", color: "var(--stage-late-majority)" },
    { from: 0.84, to: 1, title: "laggards", range: "84–100%", color: "var(--stage-laggards)" },
  ];
  const labelYs = [];
  for (const b of bands) {
    add("rect", {
      x: m.l, y: yOf(b.to), width: iw, height: Math.max(0.8, yOf(b.from) - yOf(b.to)),
      fill: b.color, "fill-opacity": 0.18,
    });
    const mid = (b.from + Math.min(b.to, 0.99)) / 2;
    labelYs.push({ b, y: yOf(mid) + 4 });
  }
  const minGap = 18;
  if (labelYs.length) labelYs[0].y = Math.max(labelYs[0].y, H - 6);
  for (let i = 1; i < labelYs.length; i++) {
    if (labelYs[i - 1].y - labelYs[i].y < minGap) {
      labelYs[i].y = labelYs[i - 1].y - minGap;
    }
  }
  if (labelYs.length && labelYs[labelYs.length - 1].y < m.t + 10) {
    let y = m.t + 10 + (labelYs.length - 1) * minGap;
    if (y > H - m.b - 2) y = H - m.b - 2;
    for (let i = labelYs.length - 1; i >= 0; i--) {
      labelYs[i].y = y - (labelYs.length - 1 - i) * minGap;
    }
  }
  for (const { b, y } of labelYs) {
    add("text", {
      x: W - m.r + 10, y,
      fill: b.color, "font-size": 11, "font-weight": 650,
    }).textContent = `${b.title} ${b.range}`;
  }
  const steps = 80;
  for (let i = 0; i < steps; i++) {
    const u0 = i / steps, u1 = (i + 1) / steps;
    const p0 = share(u0), p1 = share(u1);
    const mid = (p0 + p1) / 2;
    const band = bands.find((b) => mid < b.to || b.to === 1) || bands[bands.length - 1];
    add("line", {
      x1: xOf(u0), y1: yOf(p0), x2: xOf(u1), y2: yOf(p1),
      stroke: band.color, "stroke-width": 3, "stroke-linecap": "round",
    });
  }
  host.appendChild(svg);
}

function chartWeekOf(city, date, origin) {
  if (!date) return null;
  if (model.timeline === "relative") {
    const d0 = firstSighting(city);
    if (!d0) return null;
    return weeksBetween(d0, date);
  }
  if (!origin) return null;
  return weeksBetween(origin, date);
}

function setupChartToggles() {
  const root = qs("#growth-toggles");
  if (!root || root.dataset.bound) return;
  root.dataset.bound = "1";
  root.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-yscale], [data-timeline]");
    if (!btn) return;
    if (btn.dataset.yscale) {
      model.yScale = btn.dataset.yscale;
      root.querySelectorAll("[data-yscale]").forEach((b) => {
        const on = b === btn;
        b.classList.toggle("is-on", on);
        b.setAttribute("aria-pressed", on ? "true" : "false");
      });
    }
    if (btn.dataset.timeline) {
      model.timeline = btn.dataset.timeline;
      root.querySelectorAll("[data-timeline]").forEach((b) => {
        const on = b === btn;
        b.classList.toggle("is-on", on);
        b.setAttribute("aria-pressed", on ? "true" : "false");
      });
    }
    renderChart();
  });
}

function chartExpanded() {
  return document.body.classList.contains("growth-chart-expanded");
}


function chartExportBackground() {
  const expanded = chartExpanded();
  const el = expanded ? qs("#growth-chart-frame") : qs(".growth-chart-wrap");
  if (el) {
    const bg = getComputedStyle(el).backgroundColor;
    if (bg && bg !== "transparent" && bg !== "rgba(0, 0, 0, 0)") return bg;
  }
  return themeColor("--bg", "#0c0e11");
}

function downloadChartPng() {
  const expanded = chartExpanded();
  const host = expanded ? qs("#growth-chart-frame-plot") : qs("#growth-chart");
  const svg = host && host.querySelector("svg.growth-plot");
  if (!svg) return;
  const clone = svg.cloneNode(true);
  clone.classList.remove("is-hovering");
  clone.querySelectorAll(".city-series").forEach((g) => g.classList.remove("is-active"));
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  const vb = (clone.getAttribute("viewBox") || "0 0 1040 460").split(/\s+/).map(Number);
  const W = vb[2] || 1040, H = vb[3] || 460;
  clone.setAttribute("width", String(W));
  clone.setAttribute("height", String(H));
  const bg = chartExportBackground();
  const halo = themeColor("--chart-halo", "#0c0e11");
  const firstRect = clone.querySelector("rect");
  if (firstRect) firstRect.setAttribute("fill", bg);
  const style = document.createElementNS("http://www.w3.org/2000/svg", "style");
  style.textContent = `svg,text{font-family:Inter,"Segoe UI",system-ui,sans-serif}` +
    `.today-label,.goal-count-label{paint-order:stroke;stroke:${halo};stroke-width:3px;stroke-linejoin:round}`;
  clone.insertBefore(style, clone.firstChild);
  const xml = new XMLSerializer().serializeToString(clone);
  const blob = new Blob([xml], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const scale = 2;
  const go = () => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(W * scale);
      canvas.height = Math.round(H * scale);
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      canvas.toBlob((out) => {
        if (!out) return;
        const a = document.createElement("a");
        const stamp = new Date().toISOString().slice(0, 10);
        const mode = `${model.timeline}-${model.yScale}`;
        a.href = URL.createObjectURL(out);
        a.download = `s-curve-${mode}-${stamp}.png`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      }, "image/png");
    };
    img.onerror = () => URL.revokeObjectURL(url);
    img.src = url;
  };
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(go, go);
  else go();
}

function setupChartExpand() {
  if (setupChartExpand.bound) return;
  setupChartExpand.bound = true;
  const btn = qs("#growth-chart-expand");
  const back = qs("#growth-chart-back");
  const frame = qs("#growth-chart-frame");
  if (btn) btn.addEventListener("click", () => openChartFrame());
  if (back) back.addEventListener("click", () => closeChartFrame());
  const cam = qs("#growth-chart-camera");
  if (cam && !cam.dataset.bound) {
    cam.dataset.bound = "1";
    cam.addEventListener("click", () => downloadChartPng());
  }
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !chartExpanded()) return;
    e.preventDefault();
    closeChartFrame();
  }, true);
}

function parkToggles() {
  const toggles = qs("#growth-toggles");
  const slot = chartExpanded() ? qs("#growth-chart-frame-toggles") : qs("#growth-toggles-home");
  if (toggles && slot && toggles.parentElement !== slot) slot.appendChild(toggles);
}

function parkPicker() {
  const picker = qs("#growth-picker");
  const slot = chartExpanded() ? qs("#growth-chart-frame-picker") : qs("#growth-picker-home");
  if (picker && slot && picker.parentElement !== slot) slot.appendChild(picker);
}

function parkCamera() {
  const cam = qs("#growth-chart-camera");
  const slot = chartExpanded() ? qs("#growth-chart-frame-camera") : qs("#growth-chart-camera-home");
  if (cam && slot && cam.parentElement !== slot) slot.appendChild(cam);
}

function parkFleetLine() {
  const line = qs("#growth-fleet-50");
  if (!line) return;
  const expanded = chartExpanded();
  const slot = expanded ? qs("#growth-fleet-50-expanded") : qs(".growth-chart-wrap");
  if (!slot) return;
  if (expanded) slot.appendChild(line);
  else {
    const caption = slot.querySelector(".growth-chart-caption");
    if (caption && caption.nextSibling) slot.insertBefore(line, caption.nextSibling);
    else slot.appendChild(line);
  }
}

function openChartFrame() {
  const frame = qs("#growth-chart-frame");
  if (!frame) return;
  document.body.classList.add("growth-chart-expanded");
  frame.hidden = false;
  parkToggles();
  parkPicker();
  parkCamera();
  parkFleetLine();
  const back = qs("#growth-chart-back");
  if (back) back.focus();
  renderChart();
}

function closeChartFrame() {
  const frame = qs("#growth-chart-frame");
  document.body.classList.remove("growth-chart-expanded");
  if (frame) frame.hidden = true;
  parkFleetLine();
  parkToggles();
  parkPicker();
  parkCamera();
  renderChart();
}

function pointWeekNumber(city, date) {
  const d0 = firstSighting(city);
  if (!d0 || !date) return null;
  const w = weeksBetween(d0, date);
  if (w == null || !Number.isFinite(w) || w < -1e-6) return null;
  return Math.floor(w) + 1;
}

function clientToChartSvg(svg, ev, W, H) {
  const r = svg.getBoundingClientRect();
  if (!r.width || !r.height) return null;
  return {
    x: (ev.clientX - r.left) * (W / r.width),
    y: (ev.clientY - r.top) * (H / r.height),
    scale: W / r.width,
  };
}

function bindChartHover(svg, histPts, wrap, W, H) {
  if (!svg || !wrap) return;
  let tip = wrap.querySelector(".growth-point-tip");
  if (!tip) {
    tip = document.createElement("div");
    tip.className = "growth-point-tip";
    tip.hidden = true;
    wrap.appendChild(tip);
  }
  const clear = () => {
    svg.classList.remove("is-hovering");
    svg.querySelectorAll(".city-series").forEach((g) => g.classList.remove("is-active"));
    tip.hidden = true;
    tip.textContent = "";
    model.chartHoverSlug = null;
    syncCrossingLabels(svg);
    syncTodayMark(svg);
    syncRightGoalCounts(svg);
  };
  const highlight = (slug) => {
    svg.classList.add("is-hovering");
    svg.querySelectorAll(".city-series").forEach((g) => {
      g.classList.toggle("is-active", g.getAttribute("data-slug") === slug);
    });
    model.chartHoverSlug = slug;
    if (slug) model.lastHoverSlug = slug;
    syncCrossingLabels(svg);
    syncTodayMark(svg);
    syncRightGoalCounts(svg);
  };
  const showTip = (pt, ev) => {
    tip.textContent = pt.tip || pt.label || "";
    tip.hidden = false;
    const wr = wrap.getBoundingClientRect();
    let left = ev.clientX - wr.left + 14;
    let top = ev.clientY - wr.top - 36;
    tip.style.left = "0px";
    tip.style.top = "0px";
    const tw = tip.offsetWidth || 120;
    const th = tip.offsetHeight || 28;
    if (left + tw > wr.width - 8) left = ev.clientX - wr.left - tw - 12;
    if (top < 4) top = ev.clientY - wr.top + 16;
    tip.style.left = `${Math.max(4, left)}px`;
    tip.style.top = `${Math.max(4, top)}px`;
  };
  svg.addEventListener("pointermove", (ev) => {
    const loc = clientToChartSvg(svg, ev, W, H);
    if (!loc) return;
    const thresh = 12 * loc.scale;
    let best = null, bestD = thresh;
    for (const preferProjected of [false, true]) {
      for (const pt of histPts) {
        if (Boolean(pt.projected) !== preferProjected) continue;
        const d = Math.hypot(pt.x - loc.x, pt.y - loc.y);
        if (d <= bestD) { best = pt; bestD = d; }
      }
      if (best) break;
    }
    if (best) {
      highlight(best.slug);
      showTip(best, ev);
      return;
    }
    tip.hidden = true;
    const series = ev.target && ev.target.closest && ev.target.closest(".city-series");
    if (series && series.getAttribute("data-slug")) {
      highlight(series.getAttribute("data-slug"));
      return;
    }
    clear();
  });
  svg.addEventListener("pointerleave", clear);
}

function renderChart() {
  setupChartToggles();
  setupChartExpand();
  parkToggles();
  const expanded = chartExpanded();
  const host = expanded ? qs("#growth-chart-frame-plot") : qs("#growth-chart");
  const wrap = expanded ? qs("#growth-chart-frame") : qs(".growth-chart-wrap");
  if (!host) return;
  /* Size the viewBox from the painted CSS width so user-unit fonts stay
     close to CSS pixels (a 1040-wide viewBox in a 360px column made ~4px type). */
  const cssW = Math.round((host.getBoundingClientRect().width || host.clientWidth || 0));
  const pageNarrow = window.innerWidth <= 800;
  const narrow = pageNarrow || (cssW > 0 && cssW <= 560);
  const compact = narrow;
  const W = cssW > 0 ? Math.max(narrow ? 320 : 640, cssW) : (expanded ? (narrow ? 400 : 1400) : (narrow ? 400 : 1040));
  const H = expanded ? (narrow ? Math.max(400, Math.round(W * 0.92)) : 760) : (narrow ? Math.max(360, Math.round(W * 0.88)) : 460);
  const m = compact ? { l: 56, r: 70, t: 28, b: 92 } : { l: 66, r: 96, t: 22, b: 78 };
  const tickFont = compact ? 14 : 11;
  const iw = W - m.l - m.r, ih = H - m.t - m.b;
  const yAxis = m.t + ih;
  const axisLabelY = yAxis + 14;
  const fiftyLabelTop = axisLabelY + 10;
  const calEnd = new Date(2033, 0, 1);
  const origin = selectedOrigin();
  const relative = model.timeline === "relative";
  const logY = model.yScale === "log";

  let weekMax;
  if (relative) {
    weekMax = 4;
    for (const slug of model.selected) {
      const d0 = firstSighting(rec(slug));
      if (d0) weekMax = Math.max(weekMax, weeksBetween(d0, calEnd));
    }
  } else {
    weekMax = Math.max(4, weeksBetween(origin, calEnd));
  }
  const xOfDate = (date, city) => {
    const w = chartWeekOf(city, date, origin);
    if (w == null) return null;
    return m.l + (w / weekMax) * iw;
  };
  const xOfWeek = (w) => m.l + (w / weekMax) * iw;
  const yOf = (p) => {
    if (logY) {
      const lo = Math.log10(Y_FLOOR);
      const hi = Math.log10(1);
      const v = Math.log10(Math.max(p, Y_FLOOR));
      return m.t + (1 - (v - lo) / (hi - lo)) * ih;
    }
    return m.t + (1 - p) * ih;
  };

  const th = chartTheme();
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("class", "growth-plot");
  svg.setAttribute("role", "img");
  svg.setAttribute(
    "aria-label",
    relative
      ? "S-curve comparison, share of saturation vs weeks since each city's first sighting"
      : "S-curve comparison of selected geofences, share of saturation over calendar time"
  );

  const add = (tag, attrs, parent) => {
    const el = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
    (parent || svg).appendChild(el);
    return el;
  };

  add("rect", { x: 0, y: 0, width: W, height: H, fill: "none" });

  const week0 = 0;
  const week1 = Math.floor(weekMax / 26) * 26;
  let tickIndex = 0;
  for (let w = week0; w <= week1; w += 26, tickIndex++) {
    const x = xOfWeek(w);
    /* No vertical grid lines. Show every other date/week label (50% fewer). */
    if (tickIndex % 2 !== 0) continue;
    let tickLabel;
    if (relative) {
      tickLabel = w === 0 ? "week 0" : `week ${w}`;
    } else {
      const d = new Date(origin.getTime() + w * WEEK_MS);
      tickLabel = fmtMonthYear(d);
      if (tickLabel === "n/a") tickLabel = "";
    }
    const first = w === week0;
    add("text", {
      x: first ? x + 2 : x,
      y: axisLabelY,
      fill: th.axis,
      "font-size": tickFont,
      "text-anchor": first ? "start" : "middle",
    }).textContent = tickLabel;
  }

  const yTicks = logY
    ? [0.002, 0.01, 0.025, 0.16, 0.50, 1]
    : [0, 0.25, 0.5, 0.75, 1];
  for (const p of yTicks) {
    const pct = p * 100;
    const label = Math.abs(pct - Math.round(pct)) < 1e-9 ? `${Math.round(pct)}%` : `${parseFloat(pct.toFixed(1))}%`;
    const yTickY = p === 0 ? yOf(p) - 2 : yOf(p) + 4;
    add("text", { x: m.l - 8, y: yTickY, fill: th.axis, "font-size": tickFont, "text-anchor": "end" }).textContent = label;
  }
  add("text", { x: 14, y: m.t + ih / 2, fill: th.axis, "font-size": 11, "text-anchor": "middle", transform: `rotate(-90 14 ${m.t + ih / 2})` }).textContent = "Adoption (% of saturation)";

  const yLines = [
    { p: 0.025, label: "2.5%", kind: "subtle" },
    { p: 0.16, label: "16%", kind: "chasm" },
    { p: 0.50, label: "50%", kind: "fifty" },
    { p: 0.84, label: "84%", kind: "subtle" },
  ];
  for (const line of yLines) {
    const y = yOf(line.p);
    if (line.kind === "chasm") {
      add("line", { x1: m.l, y1: y, x2: W - m.r, y2: y, stroke: "#E6B84A", "stroke-width": 1.15, "stroke-opacity": 0.9 });
    } else if (line.kind === "fifty") {
      add("line", { x1: m.l, y1: y, x2: W - m.r, y2: y, stroke: th.fifty, "stroke-width": 0.9, "stroke-opacity": 0.85 });
    } else {
      add("line", { x1: m.l, y1: y, x2: W - m.r, y2: y, stroke: th.axis, "stroke-width": 0.7, "stroke-opacity": 0.45 });
    }
    const fill = line.kind === "chasm" ? "#E6B84A" : line.kind === "fifty" ? th.fifty : th.axis;
    add("text", {
      x: W - m.r + 8,
      y: y + 3,
      fill, "font-size": line.kind === "chasm" ? 10 : 9,
      "font-weight": line.kind === "chasm" ? 650 : 400,
    }).textContent = line.label;
  }

  const goalCounts = add("g", { class: "right-goal-counts" });
  add("text", {
    class: "goal-count-label",
    "data-share": "0.5",
    x: W - m.r + 8,
    y: yOf(0.50) + 16,
    fill: th.axis,
    "font-size": compact ? 11 : 10,
    "font-weight": 650,
  }, goalCounts);
  add("text", {
    class: "goal-count-label",
    "data-share": "1",
    x: W - m.r + 8,
    y: yOf(1) + 11,
    fill: th.axis,
    "font-size": compact ? 11 : 10,
    "font-weight": 650,
  }, goalCounts);
  add("text", {
    class: "right-axis-unit",
    x: W - m.r + 8,
    y: yOf(1) - 6,
    fill: th.axis,
    "font-size": compact ? 9 : 8,
    "font-weight": 650,
  }, goalCounts).textContent = "robotaxis";

  const projEnd = calEnd;
  const histPts = [];
  const endLabels = [];
  const hoverPts = [];

  for (const slug of model.selected) {
    const c = rec(slug);
    if (!c || c.N0 == null || !c.K) continue;
    const color = cityColor(slug);
    const r = rFor(c);
    const series = add("g", { class: "city-series", "data-slug": slug });
    const pts = (c.points || []).filter((p) => p.in_service != null);
    if (pts.length) {
      const d = pts.map((p) => {
        const dt = parseISO(p.date);
        const x = xOfDate(dt, c);
        if (x == null) return null;
        return `L ${x.toFixed(1)} ${yOf(p.in_service / c.K).toFixed(1)}`;
      }).filter(Boolean);
      if (d.length) {
        d[0] = "M" + d[0].slice(1);
        add("path", {
          d: d.join(" "), fill: "none", stroke: color, "stroke-width": 8,
          "stroke-linecap": "round", "stroke-linejoin": "round",
          "stroke-opacity": "0", class: "growth-hist-hit",
        }, series);
        add("path", {
          d: d.join(" "), fill: "none", stroke: color, "stroke-width": 2.2,
          "stroke-linecap": "round", "stroke-linejoin": "round",
          class: "growth-hist",
        }, series);
      }
      for (const p of pts) {
        const dt = parseISO(p.date);
        const x = xOfDate(dt, c);
        if (x == null) continue;
        const cy = yOf(p.in_service / c.K);
        add("circle", { cx: x.toFixed(1), cy: cy.toFixed(1), r: 10, fill: "transparent", class: "growth-pt-hit" }, series);
        add("circle", { cx: x.toFixed(1), cy: cy.toFixed(1), r: 2.4, fill: color, class: "growth-pt" }, series);
        const wk = pointWeekNumber(c, dt);
        const veh = fmtVehicles(p.in_service);
        const tip = [c.short_name, fmtDayMonYear(dt), wk != null ? `week ${wk}` : "", veh]
          .filter(Boolean).join(" · ");
        const pt = { slug, name: c.short_name, x, y: cy, date: dt, week: wk, label: fmtDayMonYear(dt), tip, vehicles: p.in_service, projected: false };
        histPts.push(pt);
        hoverPts.push(pt);
      }
    }
    if (r != null) {
      const last = pts.length ? parseISO(pts[pts.length - 1].date) : T0;
      const steps = 80;
      const segs = [];
      for (let i = 0; i <= steps; i++) {
        const u = i / steps;
        const dt = new Date(last.getTime() + u * (projEnd - last));
        const x = xOfDate(dt, c);
        if (x == null) continue;
        const t = yearsBetween(T0, dt);
        const N = logisticN(Math.max(0, t), c.N0, c.K, r);
        segs.push({ x, y: yOf(N / c.K), p: N / c.K, u });
      }
      for (let i = 0; i < segs.length - 1; i++) {
        const a = segs[i], b = segs[i + 1];
        const fade = 0.7 * (1 - a.u) + 0.10 * a.u;
        const band = 3 + a.u * 5;
        add("line", {
          x1: a.x, y1: a.y, x2: b.x, y2: b.y,
          stroke: color, "stroke-width": band,
          "stroke-opacity": (fade * 0.18).toFixed(3),
          "stroke-linecap": "round", class: "growth-proj-glow",
        }, series);
      }
      for (let i = 0; i < segs.length - 1; i++) {
        const a = segs[i], b = segs[i + 1];
        const fade = 0.7 * (1 - a.u) + 0.10 * a.u;
        add("line", {
          x1: a.x, y1: a.y, x2: b.x, y2: b.y,
          stroke: color, "stroke-width": 2, "stroke-opacity": fade.toFixed(3),
          "stroke-dasharray": "6 4", "stroke-linecap": "round",
          class: "growth-proj",
        }, series);
      }
      if (segs.length) {
        const lastSeg = segs[segs.length - 1];
        endLabels.push({
          slug, name: c.short_name, color, x: lastSeg.x, y: lastSeg.y, na: false,
        });
        for (let i = 1; i < segs.length; i += 5) {
          const u = i / steps;
          const dt = new Date(last.getTime() + u * (projEnd - last));
          const t = yearsBetween(T0, dt);
          const N = logisticN(Math.max(0, t), c.N0, c.K, r);
          const wk = pointWeekNumber(c, dt);
          const veh = fmtVehicles(vehiclesAtShare(c, N / c.K) ?? N);
          const tip = [c.short_name, fmtDayMonYear(dt), wk != null ? `week ${wk}` : "", veh ? `${veh} (est.)` : ""]
            .filter(Boolean).join(" · ");
          hoverPts.push({ slug, name: c.short_name, x: segs[i].x, y: segs[i].y, date: dt, week: wk, tip, vehicles: N, projected: true });
        }
      }
    }
    if (!endLabels.some((e) => e.slug === slug)) {
      const lastPt = histPts.filter((pt) => pt.slug === slug).slice(-1)[0];
      if (lastPt) {
        endLabels.push({
          slug, name: c.short_name, color, x: lastPt.x, y: lastPt.y, na: true,
        });
      } else {
        endLabels.push({
          slug, name: c.short_name, color, x: m.l + iw, y: yOf((c.N0 || 0) / c.K), na: true,
        });
      }
    }
  }

  const marks = [];
  for (const slug of model.selected) {
    const c = rec(slug);
    if (!c || c.N0 == null || !c.K) continue;
    // #54: n/a cities have no projection, no 50% crossing, and no Moore lines.
    if (rFor(c) == null) continue;
    const color = cityColor(slug);
    const series = svg.querySelector(`.city-series[data-slug="${slug}"]`);
    for (const thd of THRESHOLDS) {
      const hit = findThresholdCrossing(c, thd.p);
      if (!hit || !hit.date || hit.date > projEnd) continue;
      const x = xOfDate(hit.date, c);
      if (x == null || x < m.l - 2 || x > m.l + iw + 2) continue;
      const w = chartWeekOf(c, hit.date, origin);
      const y = yOf(thd.p);
      marks.push({
        slug, color, name: c.short_name, p: thd.p, key: thd.key,
        date: hit.date, historic: hit.historic,
        x, y,
        week: w == null ? null : Math.round(w),
      });
      if (thd.p !== 0.50) {
        add("line", {
          x1: x, y1: y, x2: x, y2: yAxis,
          stroke: color, "stroke-width": "1.15", "stroke-dasharray": "3 3",
          "stroke-opacity": "0.85", "stroke-linecap": "round",
          class: "moore-drop", "data-slug": slug,
          visibility: "hidden",
        }, series || svg);
        const lab = add("text", {
          x: x, y: yAxis + 12,
          fill: color,
          "font-size": 10,
          "font-weight": 650,
          "text-anchor": "middle",
          class: "x-label",
          "data-slug": slug,
          visibility: "hidden",
          "paint-order": "stroke",
          stroke: th.halo,
          "stroke-width": 3,
          "stroke-linejoin": "round",
        }, series || svg);
        lab.textContent = `${fmtMonYY(hit.date)} est`;
      }
    }
  }

  for (const cr of marks) {
    const series = svg.querySelector(`.city-series[data-slug="${cr.slug}"]`) || svg;
    const is50 = cr.p === 0.50;
    const rDot = is50 ? 4.8 : (cr.historic ? 3.2 : 3.4); // 50% dot is ~2× the 2.4 hist points
    if (cr.historic) {
      add("circle", { cx: cr.x, cy: cr.y, r: rDot, fill: cr.color, class: "x-dot" + (is50 ? " x-dot-50" : ""), "data-slug": cr.slug }, series);
    } else {
      add("circle", {
        cx: cr.x, cy: cr.y, r: rDot,
        fill: is50 ? cr.color : "none",
        stroke: cr.color,
        "stroke-width": is50 ? 1.2 : 1.4,
        class: "x-dot" + (is50 ? " x-dot-50" : ""),
        "data-slug": cr.slug,
      }, series);
    }
    const wk = cr.week != null ? `week ${cr.week}` : "";
    const mon = fmtMonthYear(cr.date);
    const vehN = vehiclesAtShare(rec(cr.slug), cr.p);
    const veh = fmtVehicles(vehN);
    const vehBit = veh ? (cr.historic ? veh : `${veh} (est.)`) : "";
    const tip = [cr.name, mon, wk, vehBit].filter(Boolean).join(" · ");
    hoverPts.push({ slug: cr.slug, name: cr.name, x: cr.x, y: cr.y, week: cr.week, tip, vehicles: vehN, projected: !cr.historic });
  }

  // 13:07: 50% drop to the time axis and "MMM YY est" labels below axis ticks, city color, no collisions.
  const fiftyMarks = marks.filter((cr) => cr.p === 0.50).sort((a, b) => a.x - b.x);
  const fiftyLabs = [];
  const fs50 = 10;
  for (const cr of fiftyMarks) {
    const text = `${fmtMonYY(cr.date)} est`;
    const tw = text.length * 6.1;
    fiftyLabs.push({ cr, text, tw, x: cr.x });
  }
  const minGap = 8;
  for (let i = 1; i < fiftyLabs.length; i++) {
    const prev = fiftyLabs[i - 1];
    const lab = fiftyLabs[i];
    const prevRight = prev.x + prev.tw / 2;
    const thisLeft = lab.x - lab.tw / 2;
    if (thisLeft < prevRight + minGap) {
      lab.x = prevRight + minGap + lab.tw / 2;
    }
  }
  if (fiftyLabs.length) {
    const last = fiftyLabs[fiftyLabs.length - 1];
    const maxX = m.l + iw + m.r - 4;
    if (last.x + last.tw / 2 > maxX) {
      last.x = maxX - last.tw / 2;
      for (let i = fiftyLabs.length - 2; i >= 0; i--) {
        const nxt = fiftyLabs[i + 1];
        const lab = fiftyLabs[i];
        const nxtLeft = nxt.x - nxt.tw / 2;
        if (lab.x + lab.tw / 2 + minGap > nxtLeft) {
          lab.x = nxtLeft - minGap - lab.tw / 2;
        }
      }
    }
  }
  for (const lab of fiftyLabs) {
    const cr = lab.cr;
    const series = svg.querySelector(`.city-series[data-slug="${cr.slug}"]`) || svg;
    /* Dotted 50% drop to the time axis only — no date pill under the axis. */
    add("line", {
      x1: cr.x, y1: cr.y, x2: cr.x, y2: yAxis,
      stroke: cr.color, "stroke-width": "1.35", "stroke-dasharray": "3 3",
      "stroke-opacity": "0.95", "stroke-linecap": "round",
      class: "fifty-drop", "data-slug": cr.slug,
    }, series);
  }
  // Non-50% Moore drops already go to yAxis. Hide duplicate 50% drops from the generic loop
  // by not drawing those generic 50% drops — we drew them above to the label.

  svg.addEventListener("click", (e) => {
    const series = e.target && e.target.closest && e.target.closest(".city-series");
    const slug = (series && series.getAttribute("data-slug")) || (e.target && e.target.getAttribute && e.target.getAttribute("data-slug"));
    if (slug) {
      notePicked(slug);
      if (!model.selected.includes(slug)) {
        if (model.selected.length >= MAX_SELECTED) model.selected.pop();
        model.selected.push(slug);
        renderAll();
      } else {
        syncTodayMark(svg);
      }
    }
  });

  const lowFlags = [];
  for (const slug of model.selected) {
    const c = rec(slug);
    if (!c || !hasLowSampleConfidence(c)) continue;
    lowFlags.push({ slug, name: c.short_name, color: cityColor(slug) });
  }
  if (lowFlags.length) {
    let y = m.t + 12;
    const x = m.l + 8;
    for (const f of lowFlags) {
      const lab = add("text", {
        x, y,
        fill: f.color,
        "font-size": "11",
        "font-weight": "650",
        "text-anchor": "start",
        class: "growth-low-conf",
        "data-slug": f.slug,
        "paint-order": "stroke",
        stroke: th.halo,
        "stroke-width": "3",
        "stroke-linejoin": "round",
      });
      lab.textContent = `${f.name}: ${LOW_SAMPLE_FLAG}`;
      y += 14;
    }
  }

  if (!relative) {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const wToday = weeksBetween(origin, today);
    const xToday = wToday == null ? null : xOfWeek(wToday);
    if (xToday != null && xToday >= m.l - 1 && xToday <= m.l + iw + 1) {
      const tg = add("g", { class: "today-mark", "pointer-events": "none", "aria-label": "Today" });
      add("line", {
        class: "today-line",
        x1: String(xToday), x2: String(xToday),
        y1: String(m.t), y2: String(m.t + ih),
        "stroke-width": "1.35",
        "stroke-linecap": "round",
      }, tg);
      /* Label at the TOP of the today line so it cannot sit on the
         bottom-left legend or a low-confidence flag at the bottom. */
      const nearRight = xToday > m.l + iw - 56;
      const nearLeft = xToday < m.l + 70;
      const tLab = add("text", {
        class: "today-label",
        x: String(nearRight ? xToday - 5 : xToday + 5),
        y: String(m.t + 12),
        "font-size": compact ? "13" : "10",
        "font-weight": "650",
        "text-anchor": nearRight || nearLeft ? (nearRight ? "end" : "start") : "start",
        "paint-order": "stroke",
        stroke: th.halo,
        "stroke-width": "3.5",
        "stroke-linejoin": "round",
      }, tg);
      tLab.textContent = "today";
      syncTodayMark(svg);
    }
  }

  // End-of-curve labels in the city's color; n/a cities get "(n/a)".
  endLabels.sort((a, b) => a.y - b.y);
  const minEndGap = compact ? 16 : 14;
  for (let i = 1; i < endLabels.length; i++) {
    if (endLabels[i].y - endLabels[i - 1].y < minEndGap) {
      endLabels[i].y = endLabels[i - 1].y + minEndGap;
    }
  }
  const yTop = m.t + 16; /* stay inside the plot; do not sit above the frame */
  const yBot = m.t + ih - 8;
  if (endLabels.length) {
    const overflow = endLabels[endLabels.length - 1].y - yBot;
    if (overflow > 0) {
      for (const lab of endLabels) lab.y -= overflow;
    }
    if (endLabels[0].y < yTop) {
      const shift = yTop - endLabels[0].y;
      for (const lab of endLabels) lab.y += shift;
    }
    for (const lab of endLabels) {
      lab.y = Math.min(yBot, Math.max(yTop, lab.y));
    }
  }
  // Reserve the bottom-left legend box so end labels do not sit on it.
  {
    const nItems = model.selected.filter((slug) => {
      const c = rec(slug);
      return c && c.N0 != null && c.K;
    }).length;
    if (nItems) {
      const rowH = compact ? 18 : 16, pad = 8;
      const boxH = pad * 2 + nItems * rowH - 2;
      const boxW = 130;
      const lx1 = m.l + 6 + boxW;
      const ly0 = m.t + ih - boxH - 6;
      for (const lab of endLabels) {
        if (lab.x - 40 > lx1) continue;
        if (lab.y >= ly0 - 6) lab.y = Math.max(yTop, ly0 - 12);
      }
    }
  }
  for (const lab of endLabels) {
    const text = lab.na ? `${lab.name} (n/a)` : lab.name;
    const x = Math.min(lab.x, m.l + iw) - 4;
    const t = add("text", {
      x, y: lab.y,
      fill: lab.color,
      "font-size": compact ? 13 : 11,
      "font-weight": 700,
      "text-anchor": "end",
      class: "city-end-label",
      "data-slug": lab.slug,
      "paint-order": "stroke",
      stroke: th.halo,
      "stroke-width": 3.5,
      "stroke-linejoin": "round",
    });
    t.textContent = text;
  }

  // In-chart legend: bottom-left, clear of right-side end labels and the
  // today label (now at the top of the today line).
  {
    const items = [];
    for (const slug of model.selected) {
      const c = rec(slug);
      if (!c || c.N0 == null || !c.K) continue;
      const na = rFor(c) == null;
      items.push({ slug, name: na ? `${c.short_name} (n/a)` : c.short_name, color: cityColor(slug) });
    }
    if (items.length) {
      const sw = 12, rowH = compact ? 18 : 16, pad = 8;
      let maxChars = 0;
      for (const it of items) maxChars = Math.max(maxChars, it.name.length);
      const boxW = pad * 2 + sw + 6 + maxChars * (compact ? 7.2 : 6.4);
      const boxH = pad * 2 + items.length * rowH - 2;
      const x = m.l + 6;
      const y = m.t + ih - boxH - 6;
      const g = add("g", { class: "chart-legend", "pointer-events": "none" });
      add("rect", {
        x, y, width: boxW, height: boxH, rx: 5,
        fill: "var(--bg-2)", "fill-opacity": "0.9",
        stroke: "var(--line)", "stroke-width": 0.7,
      }, g);
      items.forEach((it, i) => {
        const iy = y + pad + i * rowH + 6;
        add("line", {
          x1: x + pad, y1: iy, x2: x + pad + sw, y2: iy,
          stroke: it.color, "stroke-width": 2.4, "stroke-linecap": "round",
        }, g);
        add("text", {
          x: x + pad + sw + 5, y: iy + 4,
          fill: it.color, "font-size": 11, "font-weight": 650,
        }, g).textContent = it.name;
      });
    }
  }

  const other = expanded ? qs("#growth-chart") : qs("#growth-chart-frame-plot");
  if (other && other !== host) other.innerHTML = "";
  host.innerHTML = "";
  host.appendChild(svg);
  syncRightGoalCounts(svg);
  bindChartHover(svg, hoverPts, wrap || host, W, H);
}

function parseISO(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function renderTiles() {
  if (typeof window.renderCityTiles === "function") window.renderCityTiles();
}

function periodWeekly(a, b) {
  const d0 = parseISO(a.date), d1 = parseISO(b.date);
  const days = Math.round((d1 - d0) / (24 * 3600 * 1000));
  if (days <= 0 || !(a.in_service > 0) || !(b.in_service > 0)) return null;
  return { weekly: Math.pow(b.in_service / a.in_service, 7 / days) - 1, days };
}

function renderTable() {
  const host = qs("#growth-table-body");
  if (!host) return;
  host.innerHTML = "";
  for (const c of model.cities) {
    const pts = c.points || [];
    if (!pts.length) {
      const tr = document.createElement("tr");
      tr.dataset.slug = c.slug;
      tr.innerHTML = `<td>${c.short_name}</td><td>—</td><td class="na">n/a</td><td class="na">n/a</td><td class="na">n/a</td><td class="na">n/a</td><td class="na">n/a</td><td class="na">${(c.fit && c.fit.note) || "no published in-service count"}</td>`;
      host.appendChild(tr);
      continue;
    }
    pts.forEach((p, i) => {
      const prev = i ? pts[i - 1] : null;
      const g = prev ? periodWeekly(prev, p) : null;
      const tr = document.createElement("tr");
      tr.dataset.slug = c.slug;
      const y = p.model_y == null ? `<td class="na">n/a</td>` : `<td>${comma(p.model_y)} robotaxis</td>`;
      const cc = p.cybercab == null ? `<td class="na">n/a</td>` : `<td>${comma(p.cybercab)} robotaxis</td>`;
      const rate = g ? `${(g.weekly * 100).toFixed(1)}%/wk over ${g.days} days` : "n/a";
      const note = p.note || "";
      const src = (p.source || "").trim();
      const srcTd = src ? `<td>${String(src).replace(/</g, "&lt;")}</td>` : `<td class="na">n/a</td>`;
      const noteTd = note ? `<td>${String(note).replace(/</g, "&lt;")}</td>` : `<td class="na">n/a</td>`;
      tr.innerHTML = `<td>${i === 0 ? c.short_name : ""}</td><td>${fmtShort(p.date)}</td><td>${comma(p.in_service)} robotaxis</td>${y}${cc}<td>${rate}</td>${srcTd}${noteTd}`;
      host.appendChild(tr);
    });
  }
}

let pendingPanel = null;


function trioClass(na) {
  return "headline-num trio-num" + (na ? " na" : "");
}

function isNaGrowthText(text) {
  const s = String(text || "").trim();
  return !s || s === "n/a" || s.startsWith("growth n/a") || /^n\/a\b/i.test(s);
}

function setTrioGrowth(el, text) {
  if (!el) return;
  const na = isNaGrowthText(text);
  el.className = trioClass(na);
  el.textContent = "";
  if (na) {
    el.textContent = (text && String(text).startsWith("growth n/a")) ? text : (text === "n/a" || !text ? "growth n/a" : String(text));
    return;
  }
  const m = String(text).match(/^(\d+(?:\.\d+)?)(%?)(\/wk)(.*)$/);
  if (!m) {
    el.textContent = text;
    return;
  }
  el.appendChild(document.createTextNode(m[1] + (m[2] || "%")));
  const unit = document.createElement("span");
  unit.className = "trio-unit";
  unit.textContent = "/wk";
  el.appendChild(unit);
  const extra = (m[4] || "").trim();
  if (extra) {
    const flag = document.createElement("span");
    flag.className = "trio-flag";
    flag.textContent = extra;
    el.appendChild(flag);
  }
}

function applyToPanel(city) {
  if (!model.ready) { pendingPanel = city; return; }
  const slug = city && (city.slug || city);
  const c = rec(slug);
  if (!c) return;
  const d50 = dateForFrac(c, 0.5);
  const d90 = dateForFrac(c, 0.9);
  const date50 = (c.N0 != null && d50) ? fmtMonthYear(d50) : null;
  const naReason = date50 ? "" : growthNaReason(c);
  const goalText = date50
    ? `50% of adoption goal by ${date50} (est.)`
    : (naReason ? `50% of adoption goal: n/a — ${naReason}` : "50% of adoption goal: n/a");
  if (typeof window.setGoal50Line === "function") {
    window.setGoal50Line(document.getElementById("stat-50-line"), date50, naReason, hasLowSampleConfidence(c));
    window.setGoal50Line(document.getElementById("full-stat-50-line"), date50, naReason, hasLowSampleConfidence(c));
  }
  if (typeof window.fillDoumaNowCounts === "function") window.fillDoumaNowCounts(c.card || city);
 else {
    for (const id of ["stat-50-line", "full-stat-50-line"]) {
      const el = document.getElementById(id);
      if (!el) continue;
      el.textContent = goalText;
      el.className = "goal-50" + (date50 ? "" : " na");
    }
  }
  const el50 = document.getElementById("stat-50-date");
  if (el50) {
    el50.textContent = goalText;
    el50.className = "sat-detail-note" + (c.N0 != null && d50 ? "" : " na");
  }
  const setDetail = (id, text, muted) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = text;
    el.className = muted ? "na" : "";
  };
  setDetail("detail-50", d50 ? `${fmtMonthYear(d50)} (est.)` : "n/a", !d50);
  setDetail("detail-90", d90 ? `${fmtMonthYear(d90)} (est.)` : "n/a", !d90);
  const weekBits = (() => {
    const d0 = firstSighting(c);
    const days = d0 ? (T0 - d0) / 86400000 : null;
    const wk = days == null || days < 0 || !Number.isFinite(days) ? null : Math.floor(days / 7) + 1;
    return wk;
  })();
  for (const id of ["stat-week", "full-stat-week"]) {
    const weekEl = document.getElementById(id);
    if (!weekEl) continue;
    if (weekBits == null) {
      weekEl.textContent = "n/a";
      weekEl.className = trioClass(true);
    } else {
      weekEl.textContent = `${weekBits} wk`;
      weekEl.className = trioClass(false);
    }
  }
  const taxiText = c.N0 == null ? "n/a" : comma(c.N0);
  for (const id of ["stat-robotaxis", "full-stat-robotaxis"]) {
    const taxiEl = document.getElementById(id);
    if (taxiEl) taxiEl.textContent = taxiText;
  }
  const asOf = lastPublishedDate(c);
  const asOfText = asOf ? fmtCountDateSafe(asOf) : "";
  for (const id of ["stat-robotaxis-date", "full-stat-robotaxis-date"]) {
    const el = document.getElementById(id);
    if (el) el.textContent = asOfText ? `(${asOfText})` : "";
  }
  const detailTaxi = document.getElementById("detail-robotaxis");
  if (detailTaxi) {
    const unitTaxi = c.N0 == null ? "n/a" : `${taxiText} robotaxis`;
    detailTaxi.textContent = c.N0 == null ? "n/a" : (asOfText ? `${unitTaxi} · ${asOfText}` : unitTaxi);
    detailTaxi.className = c.N0 == null ? "na" : "";
  }
  if (typeof window.fillRobotaxiHistoryLists === "function") {
    window.fillRobotaxiHistoryLists(c.slug);
  }
  const meas = measuredWeekly(c);
  const growText = fmtAppliedRateLabel(c);
  setTrioGrowth(document.getElementById("stat-growth"), growText);
  setTrioGrowth(document.getElementById("full-stat-growth"), growText);
  const low = hasLowSampleConfidence(c);
  for (const id of ["full-data-flag", "data-flag"]) {
    const flag = document.getElementById(id);
    if (!flag) continue;
    flag.hidden = !low;
    flag.textContent = low ? LOW_SAMPLE_FLAG : "";
  }
  const growInfoText = (!meas)
    ? ((c.fit && c.fit.kind === "none")
      ? "No published in-service count."
      : "Not enough history for a measured weekly rate.")
    : (meas.window + (meas.weekly >= 0.10 ? " — window shown because this rate is double-digit." : "")
      + (c.slug === "houston" ? " This window includes a roughly 10× geofence expansion." : ""));
  for (const id of ["growth-info-text", "full-growth-info-text"]) {
    const growInfo = document.getElementById(id);
    if (growInfo) growInfo.textContent = growInfoText;
  }
}

window.growthModel = {
  applyToPanel,
  paramsFor,
  firstSighting,
  growthNaReason,
  growthNaLabel,
  publishedInServiceCount,
  focusCity,
  notePicked,
  cityColor,
  getDate50: (slug) => { const c = rec(slug); return c ? dateForFrac(c, 0.5) : null; },
  fmtMonthYear,
};

async function initGrowth() {
  const section = qs("#growth");
  if (!section) return;
  const [cards, history] = await Promise.all([
    fetch((window.withAssetVersion ? window.withAssetVersion("data/cards.json") : "data/cards.json?v=1.003")).then((r) => r.json()),
    fetch((window.withAssetVersion ? window.withAssetVersion("data/city_history.json") : "data/city_history.json?v=1.003")).then((r) => r.json()),
  ]);
  mergeData(cards, history);
  model.ready = true;
  if (pendingPanel) {
    applyToPanel(pendingPanel);
    pendingPanel = null;
  }
  renderAll();
  const chartSection = qs("#growth-chart-section");
  if (chartSection) chartSection.open = true;
  parkFleetLine();
  applyExplainerDeepLink();
  window.addEventListener("hashchange", () => {
    if ((location.hash || "").replace(/^#/, "") === "growth-explainers") {
      applyExplainerDeepLink();
    }
  });
}

window.addEventListener("themechange", () => {
  if (model.ready) {
    renderChart();
    renderStageExplainer();
  }
});

(function observeChartSize() {
  let lastW = 0, timer = 0;
  const schedule = () => {
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      const host = (document.getElementById("growth-chart-frame-plot") && !document.getElementById("growth-chart-frame")?.hidden)
        ? document.getElementById("growth-chart-frame-plot")
        : document.getElementById("growth-chart");
      const w = host ? Math.round(host.getBoundingClientRect().width) : 0;
      if (w && Math.abs(w - lastW) >= 8 && model.ready) {
        lastW = w;
        renderChart();
      } else if (w && !lastW) {
        lastW = w;
      }
    }, 80);
  };
  window.addEventListener("resize", schedule);
  if (typeof ResizeObserver === "function") {
    const ro = new ResizeObserver(schedule);
    const hook = () => {
      const a = document.getElementById("growth-chart");
      const b = document.getElementById("growth-chart-frame-plot");
      if (a) ro.observe(a);
      if (b) ro.observe(b);
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", hook);
    else hook();
  }
})();

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initGrowth);
else initGrowth();
