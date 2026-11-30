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

function parseHexColor(hex) {
  const s = String(hex || "").trim();
  const m = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (!m) return null;
  let h = m[1];
  if (h.length === 3) h = h[0]+h[0]+h[1]+h[1]+h[2]+h[2];
  return { r: parseInt(h.slice(0,2), 16), g: parseInt(h.slice(2,4), 16), b: parseInt(h.slice(4,6), 16) };
}

function fillForWhiteText(hex) {
  const rgb = parseHexColor(hex);
  if (!rgb) return hex;
  const lum = (0.2126 * rgb.r + 0.7152 * rgb.g + 0.0722 * rgb.b) / 255;
  if (lum <= 0.54) return hex;
  const t = 0.54 / lum;
  const d = (x) => Math.max(0, Math.min(255, Math.round(x * t)));
  return `rgb(${d(rgb.r)}, ${d(rgb.g)}, ${d(rgb.b)})`;
}

const T0 = new Date(2026, 10, 29); // 29 Nov 2026
const WEEK = 7 / 365.25;
const SLIDER_MIN = 0.5;
const SLIDER_MAX = 40;
/* Default applied weekly rate is min(measured, this cap).
 * The user can still drag or type above the cap; Reset to data uses the uncapped measured rate. */
const DEFAULT_WEEKLY_CAP = 0.05;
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
  chartHoverMark: null,
  lastPickedSlug: null,
  zoom: { lo: 0, hi: 1 },
  yZoom: { lo: 0, hi: 1 },
  zoomUser: false,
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
    el.textContent = fmtVehicles(k * share, false);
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

function doublingMonths(weekly) {
  if (!(weekly > 0)) return null;
  const weeks = Math.LN2 / Math.log(1 + weekly);
  if (!Number.isFinite(weeks) || weeks <= 0) return null;
  return weeks / 4.345;
}

function fmtDoublingLine(weekly) {
  const mo = doublingMonths(weekly);
  if (mo == null) return "";
  return `Current growth rate implies 2× every ~${mo.toFixed(1)} months`;
}

function fmtDoublingForSlug(slug) {
  if (slug === "global") return fmtDoublingLine(model.globalWeekly != null ? model.globalWeekly : measuredGlobalWeekly());
  return fmtDoublingLine(appliedWeekly(rec(slug)));
}
window.fmtDoublingLine = fmtDoublingLine;
window.fmtDoublingForSlug = fmtDoublingForSlug;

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
  /* Inclusive count of distinct week slots in the span of published
     in-service counts (first→last). Elapsed weeks of 4.29 is 5 week
     slots (floor(w)+1), matching the card's "5 wk" for Houston. */
  const first = firstSighting(city);
  const last = lastPublishedDate(city);
  if (!first || !last) return null;
  const w = weeksBetween(first, last);
  if (w == null || Number.isNaN(w) || w < 0) return null;
  return Math.floor(w) + 1;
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
  /* Span of published in-service counts, not weeks since first sighting.
     Resolve through rec() so a card object without `points` still works. */
  const c = (city && (city.points || city.fit)) ? city : (rec(city && (city.slug || city)) || city);
  const w = sampleWeeks(c);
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

function canMeasureWeekly(city) {
  const c = asGrowthCity(city);
  const meas = measuredWeekly(c);
  if (!c || !meas || meas.weekly == null) return false;
  if (c.fit && (c.fit.kind === "none" || c.fit.kind === "assumed")) return false;
  if (publishedInServiceCount(c) < 2) return false;
  if (publishedSpanDays(c) < 6.5) return false;
  return true;
}

function cardGrowthInfoText(city) {
  const c = asGrowthCity(city);
  if (canMeasureWeekly(c)) {
    const meas = measuredWeekly(c);
    const bits = [];
    if (meas.window) bits.push(`Measured from published counts ${meas.window}.`);
    if (meas.note) bits.push(meas.note);
    if (c.slug === "houston" && !(meas.note && /10[×x]|expansion/i.test(meas.note))) {
      bits.push("This window includes a roughly 10× geofence expansion.");
    }
    if (meas.weekly > DEFAULT_WEEKLY_CAP) {
      bits.push(`This pace is flagged as unsustainable. The S-curve projection uses a 5%/wk cap.`);
    } else if (hasLowSampleConfidence(c)) {
      bits.push(LOW_SAMPLE_FLAG + ".");
    }
    return bits.join(" ");
  }
  const note = c && c.fit && c.fit.note;
  if (note) return `Growth rate n/a. ${note}`;
  return `Growth rate n/a: ${growthNaReason(c)}. A rate needs at least two published in-service counts about a week apart.`;
}

function cardGrowthDisplay(city) {
  const c = asGrowthCity(city);
  const reason = cardGrowthInfoText(c);
  if (canMeasureWeekly(c)) {
    const meas = measuredWeekly(c);
    const over = meas.weekly > DEFAULT_WEEKLY_CAP;
    const low = hasLowSampleConfidence(c);
    const flag = (over || low) ? { reason, est: false, mark: over } : null;
    return { text: fmtRate(meas.weekly), na: false, observed: true, weekly: meas.weekly, flag, info: reason };
  }
  return { text: "n/a", na: true, observed: false, weekly: null, flag: { reason, mark: false }, info: reason };
}

function fmtAppliedRateLabel(city) {
  const applied = appliedWeekly(city);
  if (applied == null) return growthNaLabel(city);
  return fmtRate(applied);
}

function sliderExplainer(city, src) {
  const bits = [];
  const meas = city ? measuredWeekly(city) : null;
  if (city && usingCappedDefault(city) && meas) {
    bits.push(`Default is capped at ${fmtRate(DEFAULT_WEEKLY_CAP)}; the latest measured rate is ${fmtRate(meas.weekly)}.`);
  } else if (src === "fitted" && meas && (meas.note || meas.window)) {
    bits.push(meas.note || meas.window);
  } else if (src === "global") {
    bits.push("Following the default slider.");
  } else if (src === "custom") {
    bits.push("Custom rate for this city.");
  } else if (city && !hasMeasuredRate(city)) {
    bits.push("No fitted rate. Drag or type a weekly rate to add a projection.");
  }
  if (city && city.slug === "houston") bits.push("The Houston fence grew about 10×, so early counts sit on a different area.");
  if (city && hasLowSampleConfidence(city)) bits.push(LOW_SAMPLE_FLAG + ".");
  return bits;
}

function defaultWeekly(city) {
  const meas = measuredWeekly(city);
  if (meas && !isThinRateData(city)) {
    return meas.weekly > DEFAULT_WEEKLY_CAP ? DEFAULT_WEEKLY_CAP : meas.weekly;
  }
  return DEFAULT_WEEKLY_CAP;
}

function publishedSpanDays(city) {
  const pts = ((city && city.points) || []).filter((p) => p.in_service != null);
  if (pts.length < 2) return 0;
  const a = new Date(pts[0].date);
  const b = new Date(pts[pts.length - 1].date);
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.abs(b - a) / 86400000;
}

function isThinRateData(city) {
  /* Fewer than two weekly observations, a one-day window, or no fit. */
  if (!city) return true;
  if (city.fit && (city.fit.kind === "none" || city.fit.kind === "assumed")) return true;
  if (publishedInServiceCount(city) < 2) return true;
  if (publishedSpanDays(city) < 6.5) return true;
  if (hasLowSampleConfidence(city)) return true;
  return false;
}

function unsustainableReason(city) {
  if (!city) return "Showing the 5%/wk default (est.).";
  const meas = measuredWeekly(city);
  if (meas && meas.weekly > DEFAULT_WEEKLY_CAP) {
    const fence = city.slug === "houston" ? " This window includes a roughly 10× geofence expansion." : "";
    return `Measured ${fmtRate(meas.weekly)} exceeds the 5%/wk cap, so this pace is flagged as unsustainable.${fence}`;
  }
  if (city.fit && city.fit.kind === "none" || publishedInServiceCount(city) === 0) {
    return "No published in-service count. Showing the 5%/wk default (est.).";
  }
  return "Not enough weekly counts to measure a rate. Showing the 5%/wk default (est.).";
}

function rateFlagInfo(city) {
  if (!city) return null;
  if (model.custom[city.slug] != null) return null;
  const meas = measuredWeekly(city);
  const thin = isThinRateData(city);
  const over = !!(meas && meas.weekly > DEFAULT_WEEKLY_CAP);
  if (!thin && !over) return null;
  return {
    label: "unsustainable",
    reason: unsustainableReason(city),
    est: thin,
    measured: (meas && meas.weekly) || null,
  };
}

function appliedWeekly(city) {
  if (!city) return null;
  if (model.custom[city.slug] != null) return model.custom[city.slug];
  if (model.globalTouched && hasMeasuredRate(city) && !isThinRateData(city)) {
    return model.globalWeekly;
  }
  return defaultWeekly(city);
}

function appliedSource(city) {
  if (!city) return "default";
  if (model.custom[city.slug] != null) {
    const meas = measuredWeekly(city);
    if (meas && ratesClose(model.custom[city.slug], meas.weekly)) return "data";
    return "custom";
  }
  if (model.globalTouched && hasMeasuredRate(city) && !isThinRateData(city)) return "global";
  if (usingCappedDefault(city) && !isThinRateData(city)) return "capped";
  if (city.fit && city.fit.kind === "fitted" && !isThinRateData(city)) return "fitted";
  return "default";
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

function dateForWeekly(city, weekly, frac) {
  /* Project a city at an explicit weekly rate, ignoring appliedWeekly. */
  if (!city || weekly == null || city.N0 == null || !city.K) return null;
  const r = rFromWeekly(weekly, city.N0, city.K);
  const t = timeToN(frac * city.K, city.N0, city.K, r);
  if (!Number.isFinite(t)) return null;
  return addYears(T0, t);
}

function defaultSliderDate50() {
  /* The default slider is Austin's reference rate. Showing the overall
     counted-fleet 50% date here made 3.5%/wk look like Feb 2028 while
     Austin's own card at the same rate is Jul 2027. The fleet date stays
     on the fleet line under the sliders. */
  const weekly = model.globalWeekly != null ? model.globalWeekly : measuredGlobalWeekly();
  const austin = (model.cities || []).find((c) => c.slug === "austin");
  if (austin) return dateForWeekly(austin, weekly, 0.5);
  return fleetDateForFrac(0.5);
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
    ? Math.min(history.austin_reference.weekly, DEFAULT_WEEKLY_CAP)
    : DEFAULT_WEEKLY_CAP;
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
  return DEFAULT_WEEKLY_CAP;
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
    const col = cityColor(c.slug);
    b.style.setProperty("--chip-color", col);
    b.style.setProperty("--chip-fill", fillForWhiteText(col));
    const sw = document.createElement("span");
    sw.className = "swatch";
    sw.style.background = col;
    b.appendChild(sw);
    b.appendChild(document.createTextNode(c.short_name));
    b.addEventListener("click", () => toggleCity(c.slug));
    host.appendChild(b);
  }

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

function fleetFiftyLineText() {
  const d = fleetDateForFrac(0.5);
  return d
    ? `Overall counted fleet reaches 50% saturation in ${fmtMonthYear(d)} (est.)`
    : `Overall counted fleet 50% saturation: n/a`;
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
    date50: defaultSliderDate50(),
    explainers: ["Applies to fitted cities that do not have their own slider. It does not project cities with n/a growth. The 50% date is Austin at this rate (the reference city). The overall counted-fleet date is on the line below the sliders."],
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
      explainers: sliderExplainer(c, usingCappedDefault(c) ? "capped" : src),
      oninput: (val) => {
        model.custom[slug] = val;
      },
      onreset: () => {
        if (meas && meas.weekly != null) model.custom[slug] = meas.weekly;
        else delete model.custom[slug];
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
      date50 = defaultSliderDate50();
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
          ? (slug === "global"
            ? `50% (Austin) by ${fmtMonthYear(date50)} (est.)`
            : `50% by ${fmtMonthYear(date50)} (est.)`)
          : "50% of adoption goal: n/a";
      }
      const dbl = meta.querySelector(".growth-slider-doubling");
      if (dbl) {
        const line = fmtDoublingLine(weekly);
        dbl.textContent = line;
        dbl.hidden = !line;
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
    const srcLabel = { fitted: "Fitted", data: "Data", custom: "Custom", capped: "Capped" };
    tag.textContent = srcLabel[opts.source] || opts.source;
    who.appendChild(tag);
  }
  const explainers = (opts.explainers || []).filter(Boolean);
  if (opts.note) explainers.push(opts.note);
  if (explainers.length) {
    const infoBtn = document.createElement("button");
    infoBtn.type = "button";
    infoBtn.className = "sat-info-btn";
    infoBtn.textContent = "i";
    infoBtn.setAttribute("aria-label", "About " + opts.title + " growth rate");
    infoBtn.setAttribute("aria-expanded", "false");
    const pop = document.createElement("div");
    pop.className = "sat-info-pop";
    pop.hidden = true;
    explainers.forEach((text) => {
      const pEl = document.createElement("p");
      pEl.textContent = text;
      pop.appendChild(pEl);
    });
    infoBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const open = pop.hidden;
      wrap.parentElement && wrap.parentElement.querySelectorAll(".sat-info-pop").forEach((other) => {
        if (other !== pop) other.hidden = true;
      });
      wrap.parentElement && wrap.parentElement.querySelectorAll(".sat-info-btn").forEach((other) => {
        if (other !== infoBtn) other.setAttribute("aria-expanded", "false");
      });
      pop.hidden = !open;
      infoBtn.setAttribute("aria-expanded", open ? "true" : "false");
    });
    who.appendChild(infoBtn);
    who.appendChild(pop);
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
    ? (opts.kind === "global"
      ? `50% (Austin) by ${fmtMonthYear(opts.date50)} (est.)`
      : `50% by ${fmtMonthYear(opts.date50)} (est.)`)
    : "50% of adoption goal: n/a";
  const dateSpan = document.createElement("span");
  dateSpan.className = "date";
  dateSpan.textContent = d50;
  meta.appendChild(dateSpan);
  const dbl = document.createElement("span");
  dbl.className = "growth-slider-doubling";
  const dblText = fmtDoublingLine(opts.weekly);
  dbl.textContent = dblText;
  dbl.hidden = !dblText;
  meta.appendChild(dbl);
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
      reset.title = "Return to the latest measured default rate (uncapped).";
      reset.addEventListener("click", () => {
        model.globalWeekly = measured;
        model.globalTouched = false;
        renderAll();
      });
      wrap.appendChild(reset);
    }
  }
  if (opts.onreset) {
    const meas = opts.measuredWeekly;
    const current = opts.weekly;
    const atData = meas != null && current != null && ratesClose(current, meas);
    const show = !atData && (meas != null || opts.source === "custom" || opts.unprojected);
    if (show) {
      const reset = document.createElement("button");
      reset.type = "button";
      reset.className = "growth-reset growth-reset-data";
      reset.textContent = "Reset to data";
      reset.title = opts.unprojected && meas == null
        ? "Clear this city's rate. Growth stays n/a until you set one."
        : "Return to this city's latest measured rate (uncapped).";
      reset.addEventListener("click", opts.onreset);
      wrap.appendChild(reset);
    }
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

function dateLabelHalfWidth(el) {
  const fs = Number(el.getAttribute("font-size")) || 10;
  return (el.textContent || "").length * fs * 0.62 / 2;
}

function nudgeHoverDateLabel(svg) {
  const lab = svg.querySelector('.moore-date-label[visibility="visible"]');
  if (!lab) return;
  const x0 = Number(lab.getAttribute("data-x0"));
  const tw2 = dateLabelHalfWidth(lab);
  const minX = Number(svg.dataset.dateLabelMinX) || tw2;
  const maxX = Number(svg.dataset.dateLabelMaxX) || 1e9;
  const boxes = [];
  svg.querySelectorAll(".fifty-date-label").forEach((el) => {
    const x = Number(el.getAttribute("x"));
    const w2 = dateLabelHalfWidth(el);
    boxes.push({ left: x - w2, right: x + w2 });
  });
  const gap = 8;
  const overlaps = (x) => boxes.some((b) => x - tw2 < b.right + gap && x + tw2 > b.left - gap);
  let x = Number.isFinite(x0) ? x0 : Number(lab.getAttribute("x"));
  if (overlaps(x)) {
    const rights = boxes.map((b) => b.right + gap + tw2);
    const lefts = boxes.map((b) => b.left - gap - tw2);
    const candidates = [...rights, ...lefts].filter((cx) => cx >= minX && cx <= maxX);
    candidates.sort((a, b) => Math.abs(a - x0) - Math.abs(b - x0));
    x = candidates.find((cx) => !overlaps(cx)) ?? x;
  }
  x = Math.min(maxX, Math.max(minX, x));
  lab.setAttribute("x", String(x));
}

function syncCrossingLabels(svg) {
  if (!svg) return;
  /* Selected cities' 50% drop + MMM YY est stay on. Other milestone
     drops + labels appear only while that point is hovered. */
  const hover = model.chartHoverMark;
  svg.querySelectorAll(".moore-drop, .moore-date-label").forEach((el) => {
    const on = !!(hover
      && el.getAttribute("data-slug") === hover.slug
      && el.getAttribute("data-p") === String(hover.p));
    el.setAttribute("visibility", on ? "visible" : "hidden");
  });
  /* Hover dates sit on their own row, centred on the drop line. */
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

function isShareCitySlug(s) {
  const part = (s || "").split("/")[0];
  if (typeof window.isViewSlug === "function" && window.isViewSlug(part)) return true;
  return !!(part && model.cities && model.cities.some((c) => c.slug === part));
}

function applyExplainerDeepLink() {
  const snap = window.INBOUND_SHARE;
  const first = !!(snap && !snap.consumed);
  if (first) snap.consumed = true;
  const params = new URLSearchParams(location.search);
  const slug = params.get("city") || (first && snap.city) || "";
  const hash = (location.hash || "").replace(/^#/, "");
  const inboundHash = first ? (snap.hash || "") : "";
  const section = (!isShareCitySlug(hash) && hash) || (!isShareCitySlug(inboundHash) && inboundHash) || "";
  if (slug && !(typeof window.isMapOnlySlug === "function" && window.isMapOnlySlug(slug))) {
    focusCity(slug, section ? { scrollTo: section } : null);
  }
  else if (section === "growth-explainers") {
    const el = document.getElementById("growth-explainers");
    if (typeof window.revealJumpTarget === "function") window.revealJumpTarget(el);
    else if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  if (typeof window.normalizeShareUrl === "function") window.normalizeShareUrl();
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
      model.zoomUser = false;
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


function chartLegendEntries() {
  const cities = [];
  for (const slug of model.selected) {
    const c = rec(slug);
    if (!c || c.N0 == null || !c.K) continue;
    const na = rFor(c) == null;
    cities.push({
      name: na ? `${c.short_name} (n/a)` : c.short_name,
      color: cityColor(slug),
    });
  }
  return cities;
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
      const title = "Adoption analysis & forecasts";
      const fleetLine = fleetFiftyLineText();
      const legendItems = chartLegendEntries();
      const padX = Math.round(16 * scale);
      const titleSize = Math.round(18 * scale);
      const titleBand = Math.round(16 * scale) + titleSize + Math.round(8 * scale);
      const footSize = Math.round(15 * scale);
      const footLead = Math.round(footSize * 1.35);
      const legendSize = Math.round(13 * scale);
      const legendKeySize = Math.round(12 * scale);
      const swW = Math.round(14 * scale);
      const swH = Math.max(2, Math.round(3 * scale));
      const keySwW = Math.round(16 * scale);
      const itemGap = Math.round(14 * scale);
      const labelGap = Math.round(6 * scale);
      const ink = themeColor("--ink", "#f2f4f7");
      const muted = themeColor("--muted", "#9aa3ad");
      const ctxProbe = document.createElement("canvas").getContext("2d");
      const maxBand = Math.round(W * scale) - padX * 2;
      const wrapWords = (text, font, maxW) => {
        ctxProbe.font = font;
        const words = text.split(" ");
        const lines = [];
        let line = "";
        for (const word of words) {
          const trial = line ? `${line} ${word}` : word;
          if (ctxProbe.measureText(trial).width <= maxW) line = trial;
          else {
            if (line) lines.push(line);
            line = word;
          }
        }
        if (line) lines.push(line);
        return lines;
      };
      const footLines = wrapWords(fleetLine, `650 ${footSize}px Inter, "Segoe UI", system-ui, sans-serif`, maxBand);
      const footBand = Math.round(14 * scale) + footLines.length * footLead + Math.round(14 * scale);
      const rowH = legendSize + Math.round(8 * scale);
      const layoutLegend = (ctx) => {
        const rows = [];
        let row = [];
        let x = 0;
        const push = (w, draw) => {
          if (row.length && x + w > maxBand) {
            rows.push(row);
            row = [];
            x = 0;
          }
          row.push({ x, w, draw });
          x += w + itemGap;
        };
        ctx.font = `650 ${legendSize}px Inter, "Segoe UI", system-ui, sans-serif`;
        for (const item of legendItems) {
          const tw = ctx.measureText(item.name).width;
          const w = swW + labelGap + tw;
          const color = item.color;
          const name = item.name;
          push(w, (c, bx, by) => {
            c.fillStyle = color;
            c.fillRect(bx, by - swH / 2, swW, swH);
            c.font = `650 ${legendSize}px Inter, "Segoe UI", system-ui, sans-serif`;
            c.fillStyle = color;
            c.textAlign = "left";
            c.textBaseline = "middle";
            c.fillText(name, bx + swW + labelGap, by);
          });
        }
        ctx.font = `550 ${legendKeySize}px Inter, "Segoe UI", system-ui, sans-serif`;
        const k1 = "published counts";
        const k2 = "est.";
        const k1w = ctx.measureText(k1).width;
        const k2w = ctx.measureText(k2).width;
        const keyW = keySwW + labelGap + k1w + itemGap + keySwW + labelGap + k2w;
        const lw = Math.max(2, Math.round(2.2 * scale));
        push(keyW, (c, bx, by) => {
          c.strokeStyle = ink;
          c.lineWidth = lw;
          c.lineCap = "butt";
          c.setLineDash([]);
          c.beginPath();
          c.moveTo(bx, by);
          c.lineTo(bx + keySwW, by);
          c.stroke();
          c.font = `550 ${legendKeySize}px Inter, "Segoe UI", system-ui, sans-serif`;
          c.fillStyle = muted;
          c.textAlign = "left";
          c.textBaseline = "middle";
          c.fillText(k1, bx + keySwW + labelGap, by);
          const x2 = bx + keySwW + labelGap + k1w + itemGap;
          c.setLineDash([Math.round(3.5 * scale), Math.round(2.8 * scale)]);
          c.beginPath();
          c.moveTo(x2, by);
          c.lineTo(x2 + keySwW, by);
          c.stroke();
          c.setLineDash([]);
          c.fillText(k2, x2 + keySwW + labelGap, by);
        });
        if (row.length) rows.push(row);
        return rows;
      };
      const legendRows = layoutLegend(ctxProbe);
      const legendBand = Math.round(6 * scale) + legendRows.length * rowH + Math.round(8 * scale);
      canvas.width = Math.round(W * scale);
      canvas.height = Math.round(H * scale) + titleBand + legendBand + footBand;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = ink;
      ctx.font = `650 ${titleSize}px Inter, "Segoe UI", system-ui, sans-serif`;
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText(title, padX, Math.round(16 * scale));
      const legendY0 = titleBand + Math.round(6 * scale);
      legendRows.forEach((row, ri) => {
        const mid = legendY0 + ri * rowH + rowH / 2;
        row.forEach((it) => it.draw(ctx, padX + it.x, mid));
      });
      const plotY = titleBand + legendBand;
      ctx.drawImage(img, 0, plotY, Math.round(W * scale), Math.round(H * scale));
      ctx.fillStyle = ink;
      ctx.font = `650 ${footSize}px Inter, "Segoe UI", system-ui, sans-serif`;
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      const footY0 = plotY + Math.round(H * scale) + Math.round(14 * scale);
      footLines.forEach((ln, i) => ctx.fillText(ln, padX, footY0 + i * footLead));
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
  parkChartControls();
}

function chartPlotHost() {
  return chartExpanded() ? qs("#growth-chart-frame-plot") : qs("#growth-chart");
}

function chartControlEls() {
  return ["#growth-chart-camera", "#growth-chart-expand", "#btn-chart-info", "#chart-info-pop"]
    .map((sel) => qs(sel))
    .filter(Boolean);
}

function rescueChartControls(host) {
  if (!host || !host.parentElement) return;
  for (const el of chartControlEls()) {
    if (host.contains(el)) host.parentElement.insertBefore(el, host);
  }
}

function parkChartControls() {
  const host = chartPlotHost();
  if (!host) return;
  for (const el of chartControlEls()) {
    if (el.parentElement !== host) host.appendChild(el);
  }
}

function parkFleetLine() {
  const line = qs("#growth-fleet-50");
  if (!line) return;
  const expanded = chartExpanded();
  const slot = expanded ? qs("#growth-fleet-50-expanded") : qs(".growth-chart-wrap");
  if (!slot) return;
  if (expanded) slot.appendChild(line);
  else {
    slot.appendChild(line);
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
  parkToolbar();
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
  parkToolbar();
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
  let pinned = false;
  const isMouse = (ev) => !ev.pointerType || ev.pointerType === "mouse";
  const clear = (opts) => {
    if (pinned && !(opts && opts.force)) return;
    pinned = false;
    svg.classList.remove("is-hovering");
    svg.querySelectorAll(".city-series").forEach((g) => g.classList.remove("is-active"));
    tip.hidden = true;
    tip.textContent = "";
    model.chartHoverSlug = null;
    model.chartHoverMark = null;
    syncCrossingLabels(svg);
    syncTodayMark(svg);
    syncRightGoalCounts(svg);
  };
  const highlight = (slug, mark) => {
    svg.classList.add("is-hovering");
    svg.querySelectorAll(".city-series").forEach((g) => {
      g.classList.toggle("is-active", g.getAttribute("data-slug") === slug);
    });
    model.chartHoverSlug = slug;
    model.chartHoverMark = mark || null;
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
  const hitTest = (ev) => {
    const loc = clientToChartSvg(svg, ev, W, H);
    if (!loc) return null;
    const thresh = 14 * loc.scale;
    let best = null, bestD = thresh;
    for (const pt of histPts) {
      if (!pt.milestone) continue;
      const d = Math.hypot(pt.x - loc.x, pt.y - loc.y);
      if (d <= bestD) { best = pt; bestD = d; }
    }
    if (!best) {
      for (const preferProjected of [false, true]) {
        for (const pt of histPts) {
          if (pt.milestone || Boolean(pt.projected) !== preferProjected) continue;
          const d = Math.hypot(pt.x - loc.x, pt.y - loc.y);
          if (d <= bestD) { best = pt; bestD = d; }
        }
        if (best) break;
      }
    }
    return best;
  };
  const applyHit = (best, ev) => {
    if (best) {
      const mark = (best.milestone && best.p != null && best.p !== 0.50)
        ? { slug: best.slug, p: best.p }
        : null;
      highlight(best.slug, mark);
      if (ev) showTip(best, ev);
      return true;
    }
    return false;
  };
  svg.addEventListener("pointermove", (ev) => {
    if (!isMouse(ev)) return;
    const best = hitTest(ev);
    if (applyHit(best, ev)) return;
    tip.hidden = true;
    const series = ev.target && ev.target.closest && ev.target.closest(".city-series");
    if (series && series.getAttribute("data-slug")) {
      highlight(series.getAttribute("data-slug"), null);
      return;
    }
    clear({ force: true });
  });
  svg.addEventListener("pointerleave", (ev) => {
    if (!isMouse(ev)) return;
    clear({ force: true });
  });
  svg.addEventListener("pointerdown", (ev) => {
    if (isMouse(ev)) return;
    const best = hitTest(ev);
    if (best && best.milestone && best.p != null && best.p !== 0.50) {
      pinned = true;
      applyHit(best, ev);
    } else {
      clear({ force: true });
    }
  });
  if (!bindChartHover._docClear) {
    bindChartHover._docClear = true;
    document.addEventListener("pointerdown", (ev) => {
      const host = ev.target && ev.target.closest && ev.target.closest(".growth-plot, .growth-chart-plot, .growth-chart-wrap");
      if (host) return;
      const plot = document.querySelector(".growth-plot");
      if (plot && model.chartHoverMark) {
        model.chartHoverMark = null;
        model.chartHoverSlug = null;
        /* next renderChart/sync will pick this up; also sync current svg */
        document.querySelectorAll(".growth-plot").forEach((s) => {
          s.classList.remove("is-hovering");
          s.querySelectorAll(".city-series").forEach((g) => g.classList.remove("is-active"));
          syncCrossingLabels(s);
        });
      }
    }, true);
  }
}


function ensureChartParts(host) {
  let box = host.querySelector(":scope > .growth-chart-stack");
  if (!box) {
    const strayToolbar = host.querySelector(".growth-chart-toolbar");
    if (strayToolbar && host.parentElement) host.parentElement.insertBefore(strayToolbar, host);
    rescueChartControls(host);
    host.innerHTML = "";
    box = document.createElement("div");
    box.className = "growth-chart-stack";
    box.innerHTML = '<div class="growth-chart-chrome"><div class="growth-chart-legend"></div></div><div class="growth-chart-y-scrubber" role="group" aria-label="Share zoom"></div><div class="growth-chart-plot"></div><div class="growth-chart-scrubber" role="group" aria-label="Time zoom"></div>';
    host.appendChild(box);
  } else if (!box.querySelector(".growth-chart-y-scrubber")) {
    const yEl = document.createElement("div");
    yEl.className = "growth-chart-y-scrubber";
    yEl.setAttribute("role", "group");
    yEl.setAttribute("aria-label", "Share zoom");
    const plotEl = box.querySelector(".growth-chart-plot");
    if (plotEl) box.insertBefore(yEl, plotEl);
    else box.appendChild(yEl);
  }
  let chrome = box.querySelector(":scope > .growth-chart-chrome");
  if (!chrome) {
    chrome = document.createElement("div");
    chrome.className = "growth-chart-chrome";
    const legend = box.querySelector(".growth-chart-legend");
    box.insertBefore(chrome, box.firstChild);
    if (legend) chrome.appendChild(legend);
  } else {
    const legend = box.querySelector(".growth-chart-legend");
    if (legend && legend.parentElement !== chrome) chrome.appendChild(legend);
  }
  const leftover = box.querySelector(".growth-low-conf-line");
  if (leftover) leftover.remove();
  parkChartControls();
  return {
    chrome,
    legend: chrome.querySelector(".growth-chart-legend") || box.querySelector(".growth-chart-legend"),
    plot: box.querySelector(".growth-chart-plot"),
    yScrub: box.querySelector(".growth-chart-y-scrubber"),
    scrub: box.querySelector(".growth-chart-scrubber"),
    low: null,
  };
}

function parkToolbar() {
  parkChartControls();
}

function alignChartChrome(parts, svg, m, W) {
  const chrome = parts && parts.chrome;
  const plot = parts && parts.plot;
  if (!chrome || !plot || !svg) return;
  const plotRect = plot.getBoundingClientRect();
  const vbW = (svg.viewBox && svg.viewBox.baseVal && svg.viewBox.baseVal.width) || W;
  if (!(plotRect.width > 0) || !(vbW > 0)) return;
  const scale = plotRect.width / vbW;
  let leftPx = Math.max(0, (m.l - 8) * scale);
  let minLeft = Infinity;
  svg.querySelectorAll(".y-tick").forEach((t) => {
    const r = t.getBoundingClientRect();
    if (r.width > 0) minLeft = Math.min(minLeft, r.left - plotRect.left);
  });
  if (Number.isFinite(minLeft)) leftPx = Math.max(0, minLeft);
  const rightAxis = (m.l + (W - m.l - m.r)) * scale;
  const rightPad = Math.max(0, plotRect.width - rightAxis);
  chrome.style.paddingLeft = `${Math.round(leftPx)}px`;
  chrome.style.paddingRight = `${Math.round(rightPad)}px`;
}

function renderChartLegend(el) {
  if (!el) return;
  el.innerHTML = "";
  for (const slug of model.selected) {
    const c = rec(slug);
    if (!c || c.N0 == null || !c.K) continue;
    const na = rFor(c) == null;
    const item = document.createElement("span");
    item.className = "growth-legend-item";
    item.style.color = cityColor(slug);
    const sw = document.createElement("span");
    sw.className = "swatch";
    sw.style.background = cityColor(slug);
    item.appendChild(sw);
    item.appendChild(document.createTextNode(na ? `${c.short_name} (n/a)` : c.short_name));
    el.appendChild(item);
  }
  const key = document.createElement("span");
  key.className = "growth-legend-key";
  key.innerHTML = '<span class="swatch swatch-solid"></span> published counts <span class="swatch swatch-dash"></span> est.';
  el.appendChild(key);
}

function renderLowConfLine() {
  const pop = qs("#chart-info-pop");
  if (!pop) return;
  let el = pop.querySelector(".chart-tip-low-conf");
  if (!el) {
    el = document.createElement("p");
    el.className = "chart-tip-low-conf";
    pop.appendChild(el);
  }
  const names = [];
  for (const slug of model.selected) {
    const c = rec(slug);
    if (c && hasLowSampleConfidence(c)) names.push(c.short_name);
  }
  if (!names.length) {
    el.hidden = true;
    el.textContent = "";
    return;
  }
  el.hidden = false;
  el.textContent = "Low confidence (<5 wks data): " + names.join(", ");
}

function defaultXZoom(weekMax, origin) {
  /* Default time window: launch (0 adoption) to the latest 84% point
     among shown cities, plus 10% of that 0→84% duration. */
  weekMax = Math.max(Number(weekMax) || 0, 1e-6);
  let wEnd = null;
  for (const slug of model.selected) {
    const c = rec(slug);
    if (!c) continue;
    const d84 = dateForFrac(c, 0.84);
    if (!d84) continue;
    const w = chartWeekOf(c, d84, origin);
    if (w == null || !Number.isFinite(w) || w <= 0) continue;
    wEnd = wEnd == null ? w : Math.max(wEnd, w);
  }
  if (wEnd == null) return { lo: 0, hi: 1 };
  const hi = Math.min(1, (wEnd * 1.10) / weekMax);
  return { lo: 0, hi: Math.max(hi, 0.03) };
}

function applyDefaultXZoom(weekMax, origin) {
  const d = defaultXZoom(weekMax, origin);
  if (!model.zoom) model.zoom = { lo: d.lo, hi: d.hi };
  clampZoom(d.lo, d.hi);
}

function clampZoom(lo, hi) {
  lo = Math.max(0, Math.min(1, lo));
  hi = Math.max(0, Math.min(1, hi));
  const minSpan = 0.03;
  if (hi - lo < minSpan) {
    const mid = (lo + hi) / 2;
    lo = Math.max(0, mid - minSpan / 2);
    hi = Math.min(1, lo + minSpan);
    lo = Math.max(0, hi - minSpan);
  }
  model.zoom.lo = lo;
  model.zoom.hi = hi;
}

function renderScrubber(el, opts) {
  if (!el) return;
  const weekMax = opts.weekMax;
  const cssW = Math.round(el.getBoundingClientRect().width || opts.W || 640);
  const W = Math.max(200, cssW);
  const H = 44;
  const pad = { l: 10, r: 10, t: 8, b: 8 };
  const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
  const xOfT = (t) => pad.l + t * iw;
  if (!model.zoom) model.zoom = { lo: 0, hi: 1 };
  clampZoom(model.zoom.lo, model.zoom.hi);
  const lo = model.zoom.lo, hi = model.zoom.hi;
  if (model._scrubLive) {
    const svg = el.querySelector("svg.growth-scrubber");
    if (svg) {
      const brush = svg.querySelector(".growth-scrub-brush");
      const handles = svg.querySelectorAll(".growth-scrub-handle");
      if (brush) {
        brush.setAttribute("x", String(xOfT(lo)));
        brush.setAttribute("width", String(Math.max(2, xOfT(hi) - xOfT(lo))));
      }
      if (handles[0]) handles[0].setAttribute("x", String(xOfT(lo) - 5));
      if (handles[1]) handles[1].setAttribute("x", String(xOfT(hi) - 5));
      const moveGripsX = (which, hx) => {
        const mid = hx + 5;
        let i = 0;
        for (const ln of svg.querySelectorAll(`.growth-scrub-grip[data-for="${which}"]`)) {
          const dx = i === 0 ? -2.5 : 2.5;
          ln.setAttribute("x1", String(mid + dx));
          ln.setAttribute("x2", String(mid + dx));
          i += 1;
        }
      };
      moveGripsX("lo", xOfT(lo) - 5);
      moveGripsX("hi", xOfT(hi) - 5);
      const dims = svg.querySelectorAll("rect[fill='rgba(0,0,0,0.35)']");
      if (dims[0]) {
        dims[0].setAttribute("x", String(pad.l));
        dims[0].setAttribute("width", String(Math.max(0, xOfT(lo) - pad.l)));
      }
      if (dims[1]) {
        dims[1].setAttribute("x", String(xOfT(hi)));
        dims[1].setAttribute("width", String(Math.max(0, pad.l + iw - xOfT(hi))));
      }
      return;
    }
  }
  el.innerHTML = "";
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("class", "growth-scrubber");
  svg.setAttribute("role", "slider");
  svg.setAttribute("aria-label", "Drag handles to zoom the time axis");
  const add = (tag, attrs, parent) => {
    const node = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs || {})) node.setAttribute(k, String(v));
    (parent || svg).appendChild(node);
    return node;
  };
  add("rect", { x: pad.l, y: pad.t, width: iw, height: ih, rx: 3, fill: "var(--bg-3, #1a1d22)", stroke: "var(--line)", "stroke-width": 0.8 });
  // mini traces over the full domain (published counts + projection)
  const calEnd = new Date(2033, 0, 1);
  for (const slug of model.selected) {
    const c = rec(slug);
    if (!c || c.N0 == null || !c.K) continue;
    const color = cityColor(slug);
    const pts = (c.points || []).filter((p) => p.in_service != null);
    const yOfP = (p) => pad.t + (1 - Math.max(0, Math.min(1, p))) * ih;
    const tOfDate = (date) => {
      const w = chartWeekOf(c, date, opts.origin);
      if (w == null) return null;
      return w / weekMax;
    };
    const d = [];
    const push = (date, share) => {
      const t = tOfDate(date);
      if (t == null) return;
      d.push(`${d.length ? "L" : "M"} ${xOfT(Math.max(0, Math.min(1, t))).toFixed(1)} ${yOfP(share).toFixed(1)}`);
    };
    for (const p of pts) {
      const dt = parseISO(p.date);
      if (dt) push(dt, p.in_service / c.K);
    }
    const r = rFor(c);
    if (r != null) {
      const last = pts.length ? parseISO(pts[pts.length - 1].date) : (opts.origin || T0);
      if (last) {
        for (let i = 1; i <= 40; i++) {
          const u = i / 40;
          const dt = new Date(last.getTime() + u * (calEnd - last));
          const N = logisticN(Math.max(0, yearsBetween(T0, dt)), c.N0, c.K, r);
          push(dt, N / c.K);
        }
      }
    }
    if (d.length > 1) add("path", { d: d.join(" "), fill: "none", stroke: color, "stroke-width": 1.2, "stroke-opacity": 0.85 });
  }
  // dim sides
  add("rect", { x: pad.l, y: pad.t, width: Math.max(0, xOfT(lo) - pad.l), height: ih, fill: "rgba(0,0,0,0.35)", "pointer-events": "none" });
  add("rect", { x: xOfT(hi), y: pad.t, width: Math.max(0, pad.l + iw - xOfT(hi)), height: ih, fill: "rgba(0,0,0,0.35)", "pointer-events": "none" });
  const brush = add("rect", {
    class: "growth-scrub-brush",
    x: xOfT(lo), y: pad.t, width: Math.max(2, xOfT(hi) - xOfT(lo)), height: ih, rx: 2,
  });
  const handle = (t, which) => {
    const x = xOfT(t) - 5, y = pad.t - 2, w = 10, h = ih + 4;
    add("rect", {
      class: "growth-scrub-handle",
      "data-handle": which,
      x, y, width: w, height: h, rx: 2,
    });
    addScrubGrips(add, x, y, w, h, "ew", which);
  };
  handle(lo, "lo");
  handle(hi, "hi");
  const tFromEvent = (ev) => {
    const r = svg.getBoundingClientRect();
    const x = ev.clientX - r.left;
    const u = (x / r.width) * W;
    return Math.max(0, Math.min(1, (u - pad.l) / iw));
  };
  ensureScrubLabel(el, "Time");
  bindAxisScrubEvents(svg, {
    tFromEvent,
    clamp: clampZoom,
    getLo: () => model.zoom.lo,
    getHi: () => model.zoom.hi,
    apply: () => { renderChart(); },
    liveKey: "_scrubLive",
    axis: "x",
    reset: () => { model.zoomUser = false; applyDefaultXZoom(weekMax, opts.origin); },
  });
  el.appendChild(svg);
}

const DEFAULT_Y_ZOOM = { lo: 0, hi: 1 };

function clampYZoom(lo, hi) {
  lo = Math.max(0, Math.min(1, lo));
  hi = Math.max(0, Math.min(1, hi));
  const minSpan = 0.05;
  if (hi - lo < minSpan) {
    const mid = (lo + hi) / 2;
    lo = Math.max(0, mid - minSpan / 2);
    hi = Math.min(1, lo + minSpan);
    lo = Math.max(0, hi - minSpan);
  }
  model.yZoom.lo = lo;
  model.yZoom.hi = hi;
}

function ensureScrubLabel(el, text) {
  let lab = el.querySelector(":scope > .growth-scrub-label");
  if (!lab) {
    lab = document.createElement("div");
    lab.className = "growth-scrub-label";
    el.insertBefore(lab, el.firstChild);
  }
  lab.textContent = text;
}

function addScrubGrips(add, x, y, w, h, orient, which) {
  const midX = x + w / 2, midY = y + h / 2;
  if (orient === "ew") {
    for (const dx of [-2.5, 2.5]) {
      add("line", {
        class: "growth-scrub-grip",
        "data-for": which,
        "pointer-events": "none",
        x1: midX + dx, x2: midX + dx, y1: y + 6, y2: y + h - 6,
        stroke: "var(--accent)", "stroke-width": 1.2, "stroke-linecap": "round",
      });
    }
  } else {
    for (const dy of [-2.5, 2.5]) {
      add("line", {
        class: "growth-scrub-grip",
        "data-for": which,
        "pointer-events": "none",
        x1: x + 5, x2: x + w - 5, y1: midY + dy, y2: midY + dy,
        stroke: "var(--accent)", "stroke-width": 1.2, "stroke-linecap": "round",
      });
    }
  }
}

function bindAxisScrubEvents(svg, opts) {
  const { tFromEvent, clamp, getLo, getHi, apply, liveKey, axis, reset } = opts;
  svg.setAttribute("tabindex", "0");
  svg.setAttribute("role", "slider");
  const syncAria = () => {
    const lo = getLo(), hi = getHi();
    svg.setAttribute("aria-valuemin", "0");
    svg.setAttribute("aria-valuemax", "1");
    svg.setAttribute("aria-valuenow", String(((lo + hi) / 2).toFixed(3)));
    svg.setAttribute("aria-valuetext", axis === "y"
      ? `${Math.round(lo * 100)}–${Math.round(hi * 100)}% of saturation`
      : `Time window ${Math.round(lo * 100)}–${Math.round(hi * 100)}%`);
  };
  syncAria();
  let mode = null, startT = 0, startLo = 0, startHi = 0, startX = 0, startY = 0, moved = false, which = null;
  const THRESH = 6;
  svg.addEventListener("pointerdown", (ev) => {
    if (ev.button != null && ev.button !== 0) return;
    ev.preventDefault();
    svg.focus({ preventScroll: true });
    startT = tFromEvent(ev);
    startLo = getLo();
    startHi = getHi();
    startX = ev.clientX;
    startY = ev.clientY;
    moved = false;
    mode = "pending";
    const target = ev.target;
    which = target && target.getAttribute && target.getAttribute("data-handle");
    model[liveKey] = true;
    try { svg.setPointerCapture(ev.pointerId); } catch (err) {}
  });
  svg.addEventListener("pointermove", (ev) => {
    if (!mode) return;
    const dist = Math.hypot(ev.clientX - startX, ev.clientY - startY);
    if (!moved && dist < THRESH) return;
    if (!moved) {
      moved = true;
      mode = (which === "lo" || which === "hi") ? which : "pan";
      if (axis === "x") model.zoomUser = true;
    }
    const t = tFromEvent(ev);
    if (mode === "lo") clamp(t, getHi());
    else if (mode === "hi") clamp(getLo(), t);
    else if (mode === "pan") clamp(startLo + (t - startT), startHi + (t - startT));
    apply();
    syncAria();
  });
  const end = (ev) => {
    if (mode === "pending" && !moved) {
      const t = ev && ev.clientX != null ? tFromEvent(ev) : startT;
      const lo = getLo(), hi = getHi();
      const span = hi - lo;
      if (t < lo || t > hi) {
        if (axis === "x") model.zoomUser = true;
        clamp(t - span / 2, t + span / 2);
      }
      apply();
      syncAria();
    }
    mode = null;
    which = null;
    moved = false;
    model[liveKey] = false;
  };
  svg.addEventListener("pointerup", end);
  svg.addEventListener("pointercancel", end);
  svg.addEventListener("dblclick", (ev) => {
    ev.preventDefault();
    reset();
    apply();
    syncAria();
  });
  svg.addEventListener("wheel", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    if (axis === "x") model.zoomUser = true;
    const t = tFromEvent(ev);
    const lo = getLo(), hi = getHi();
    const span = Math.max(1e-6, hi - lo);
    const factor = ev.deltaY > 0 ? 1.12 : 1 / 1.12;
    const newSpan = Math.min(1, Math.max(0.05, span * factor));
    const frac = (t - lo) / span;
    clamp(t - frac * newSpan, t + (1 - frac) * newSpan);
    apply();
    syncAria();
  }, { passive: false });
  svg.addEventListener("keydown", (ev) => {
    const lo = getLo(), hi = getHi();
    const span = hi - lo;
    const step = ev.shiftKey ? 0.08 : 0.03;
    const pan = (d) => { ev.preventDefault(); if (axis === "x") model.zoomUser = true; clamp(lo + d, hi + d); apply(); syncAria(); };
    const zoomAt = (factor) => {
      ev.preventDefault();
      if (axis === "x") model.zoomUser = true;
      const mid = (lo + hi) / 2;
      const newSpan = Math.min(1, Math.max(0.05, span * factor));
      clamp(mid - newSpan / 2, mid + newSpan / 2);
      apply();
      syncAria();
    };
    const goHome = () => { ev.preventDefault(); reset(); apply(); syncAria(); };
    if (axis === "y") {
      if (ev.key === "ArrowUp") pan(step);
      else if (ev.key === "ArrowDown") pan(-step);
      else if (ev.key === "+" || ev.key === "=") zoomAt(1 / 1.15);
      else if (ev.key === "-" || ev.key === "_") zoomAt(1.15);
      else if (ev.key === "Home") goHome();
    } else if (ev.key === "ArrowRight") pan(step);
    else if (ev.key === "ArrowLeft") pan(-step);
    else if (ev.key === "+" || ev.key === "=") zoomAt(1 / 1.15);
    else if (ev.key === "-" || ev.key === "_") zoomAt(1.15);
    else if (ev.key === "Home") goHome();
  });
}

function renderYScrubber(el, opts) {
  if (!el) return;
  const cssH = Math.round((opts && opts.H) || el.getBoundingClientRect().height || 300);
  const W = 44;
  const H = Math.max(120, cssH);
  const plotH = (opts && opts.plotH) || H;
  const plotM = (opts && opts.m) || { t: 22, b: 54 };
  const scale = H / plotH;
  const pad = { l: 8, r: 8, t: Math.max(8, plotM.t * scale), b: Math.max(8, plotM.b * scale) };
  const iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
  const yOfS = (s) => pad.t + (1 - s) * ih;
  if (!model.yZoom) model.yZoom = { lo: DEFAULT_Y_ZOOM.lo, hi: DEFAULT_Y_ZOOM.hi };
  clampYZoom(model.yZoom.lo, model.yZoom.hi);
  const lo = model.yZoom.lo, hi = model.yZoom.hi;
  if (model._yScrubLive) {
    const svg = el.querySelector("svg.growth-y-scrubber");
    if (svg) {
      const brush = svg.querySelector(".growth-scrub-brush");
      const handles = svg.querySelectorAll(".growth-scrub-handle");
      const top = yOfS(hi);
      const bot = yOfS(lo);
      if (brush) {
        brush.setAttribute("y", String(top));
        brush.setAttribute("height", String(Math.max(2, bot - top)));
      }
      if (handles[0]) handles[0].setAttribute("y", String(bot - 7));
      if (handles[1]) handles[1].setAttribute("y", String(top - 7));
      const moveGripsY = (which, hy) => {
        const mid = hy + 7;
        let i = 0;
        for (const ln of svg.querySelectorAll(`.growth-scrub-grip[data-for="${which}"]`)) {
          const dy = i === 0 ? -2.5 : 2.5;
          ln.setAttribute("y1", String(mid + dy));
          ln.setAttribute("y2", String(mid + dy));
          i += 1;
        }
      };
      moveGripsY("lo", bot - 7);
      moveGripsY("hi", top - 7);
      const dims = svg.querySelectorAll("rect[fill='rgba(0,0,0,0.35)']");
      if (dims[0]) {
        dims[0].setAttribute("y", String(pad.t));
        dims[0].setAttribute("height", String(Math.max(0, top - pad.t)));
      }
      if (dims[1]) {
        dims[1].setAttribute("y", String(bot));
        dims[1].setAttribute("height", String(Math.max(0, pad.t + ih - bot)));
      }
      return;
    }
  }
  el.innerHTML = "";
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("class", "growth-y-scrubber");
  svg.setAttribute("role", "slider");
  svg.setAttribute("aria-label", "Drag handles to zoom the share axis");
  const add = (tag, attrs, parent) => {
    const node = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs || {})) node.setAttribute(k, String(v));
    (parent || svg).appendChild(node);
    return node;
  };
  add("rect", { x: pad.l, y: pad.t, width: iw, height: ih, rx: 3, fill: "var(--bg-3, #1a1d22)", stroke: "var(--line)", "stroke-width": 0.8 });
  const weekMax = opts.weekMax;
  const calEnd = new Date(2033, 0, 1);
  const xOfT = (t) => pad.l + t * iw;
  for (const slug of model.selected) {
    const c = rec(slug);
    if (!c || c.N0 == null || !c.K) continue;
    const color = cityColor(slug);
    const pts = (c.points || []).filter((p) => p.in_service != null);
    const tOfDate = (date) => {
      const w = chartWeekOf(c, date, opts.origin);
      if (w == null) return null;
      return w / weekMax;
    };
    const d = [];
    const push = (date, share) => {
      const t = tOfDate(date);
      if (t == null) return;
      d.push(`${d.length ? "L" : "M"} ${xOfT(Math.max(0, Math.min(1, t))).toFixed(1)} ${yOfS(Math.max(0, Math.min(1, share))).toFixed(1)}`);
    };
    for (const p of pts) {
      const dt = parseISO(p.date);
      if (dt) push(dt, p.in_service / c.K);
    }
    const r = rFor(c);
    if (r != null) {
      const last = pts.length ? parseISO(pts[pts.length - 1].date) : (opts.origin || T0);
      if (last) {
        for (let i = 1; i <= 40; i++) {
          const u = i / 40;
          const dt = new Date(last.getTime() + u * (calEnd - last));
          const N = logisticN(Math.max(0, yearsBetween(T0, dt)), c.N0, c.K, r);
          push(dt, N / c.K);
        }
      }
    }
    if (d.length > 1) add("path", { d: d.join(" "), fill: "none", stroke: color, "stroke-width": 1.2, "stroke-opacity": 0.85 });
  }
  const top = yOfS(hi);
  const bot = yOfS(lo);
  add("rect", { x: pad.l, y: pad.t, width: iw, height: Math.max(0, top - pad.t), fill: "rgba(0,0,0,0.35)", "pointer-events": "none" });
  add("rect", { x: pad.l, y: bot, width: iw, height: Math.max(0, pad.t + ih - bot), fill: "rgba(0,0,0,0.35)", "pointer-events": "none" });
  add("rect", {
    class: "growth-scrub-brush",
    x: pad.l, y: top, width: iw, height: Math.max(2, bot - top), rx: 2,
  });
  const handle = (s, which) => {
    const x = pad.l - 2, y = yOfS(s) - 7, w = iw + 4, h = 14;
    add("rect", {
      class: "growth-scrub-handle",
      "data-handle": which,
      x, y, width: w, height: h, rx: 2,
    });
    addScrubGrips(add, x, y, w, h, "ns", which);
  };
  handle(lo, "lo");
  handle(hi, "hi");
  const tFromEvent = (ev) => {
    const r = svg.getBoundingClientRect();
    const y = ev.clientY - r.top;
    const u = (y / r.height) * H;
    return Math.max(0, Math.min(1, 1 - (u - pad.t) / ih));
  };
  ensureScrubLabel(el, "Share\nzoom");
  bindAxisScrubEvents(svg, {
    tFromEvent,
    clamp: clampYZoom,
    getLo: () => model.yZoom.lo,
    getHi: () => model.yZoom.hi,
    apply: () => { renderChart(); },
    liveKey: "_yScrubLive",
    axis: "y",
    reset: () => clampYZoom(DEFAULT_Y_ZOOM.lo, DEFAULT_Y_ZOOM.hi),
  });
  el.appendChild(svg);
}


function placePackedEndLabels(endLabels, m, iw, ih, font) {
  /* City names live in a gutter to the right of the plot (and of the
     right-axis goal counts). Nothing inside the plot covers a curve. */
  const plotT = m.t + font, plotB = m.t + ih - 4;
  const minGap = font + 5;
  const edgeX = m.l + iw;
  const lx = edgeX + 52;
  const items = endLabels.map((lab) => {
    const text = lab.na ? `${lab.name} (n/a)` : lab.name;
    const tw = text.length * (font * 0.62);
    return { ...lab, text, tw, anchor: "start", lx, ly: lab.y, px: edgeX, py: lab.y };
  });
  items.sort((a, b) => a.ly - b.ly || a.lx - b.lx);
  const overlaps = (a, b) => {
    if (Math.abs(a.ly - b.ly) >= minGap) return false;
    const a0 = a.anchor === "end" ? a.lx - a.tw : a.lx;
    const a1 = a.anchor === "end" ? a.lx : a.lx + a.tw;
    const b0 = b.anchor === "end" ? b.lx - b.tw : b.lx;
    const b1 = b.anchor === "end" ? b.lx : b.lx + b.tw;
    return !(a1 < b0 - 3 || b1 < a0 - 3);
  };
  for (let i = 1; i < items.length; i++) {
    for (let j = 0; j < i; j++) {
      if (overlaps(items[i], items[j])) items[i].ly = items[j].ly + minGap;
    }
  }
  if (items.length && items[items.length - 1].ly > plotB) {
    items[items.length - 1].ly = plotB;
    for (let i = items.length - 2; i >= 0; i--) {
      if (items[i].ly > items[i + 1].ly - minGap) items[i].ly = items[i + 1].ly - minGap;
    }
  }
  if (items.length && items[0].ly < plotT) {
    const n = items.length;
    const span = plotB - plotT;
    if (n > 1 && n * minGap > span + 1) {
      for (let i = 0; i < n; i++) items[i].ly = plotT + (span * i) / (n - 1);
    } else {
      items[0].ly = plotT;
      for (let i = 1; i < n; i++) {
        if (items[i].ly < items[i - 1].ly + minGap) items[i].ly = items[i - 1].ly + minGap;
      }
    }
  }
  for (const it of items) it.ly = Math.min(plotB, Math.max(plotT, it.ly));
  return items;
}

function renderChart() {
  setupChartToggles();
  setupChartExpand();
  parkToggles();
  const expanded = chartExpanded();
  const host = expanded ? qs("#growth-chart-frame-plot") : qs("#growth-chart");
  const wrap = expanded ? qs("#growth-chart-frame") : qs(".growth-chart-wrap");
  if (!host) return;
  const parts = ensureChartParts(host);
  /* Size the viewBox from the painted CSS width so user-unit fonts stay
     close to CSS pixels (a 1040-wide viewBox in a 360px column made ~4px type). */
  const cssW = Math.round((parts.plot.getBoundingClientRect().width || host.getBoundingClientRect().width || host.clientWidth || 0));
  const pageNarrow = window.innerWidth <= 800;
  const compact = pageNarrow;
  const W = cssW > 0 ? Math.max(compact ? 320 : cssW, cssW) : (expanded ? (compact ? 400 : 1400) : (compact ? 400 : 1040));
  const H = expanded ? (compact ? Math.max(400, Math.round(W * 0.92)) : 760) : (compact ? Math.max(360, Math.round(W * 0.88)) : 460);
  const tickFont = compact ? 14 : 11;
  /* Tight bottom band: year ticks, then 50% week labels, then a hover row.
     No leftover gap above the Time scrubber. */
  const axisLabelY0 = 13;
  const fiftyGap = Math.ceil(tickFont * 0.95) + 5;
  const hoverGap = 13;
  const mB = axisLabelY0 + fiftyGap + hoverGap + 8;
  const m = compact ? { l: 56, r: 96, t: 28, b: mB } : { l: 66, r: 112, t: 22, b: mB };
  const iw = W - m.l - m.r, ih = H - m.t - m.b;
  const yAxis = m.t + ih;
  const axisLabelY = yAxis + axisLabelY0;
  let fiftyLabelTop = axisLabelY + fiftyGap;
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
  if (!model.zoomUser) applyDefaultXZoom(weekMax, origin);
  else if (!model.zoom) model.zoom = { lo: 0, hi: 1 };
  else clampZoom(model.zoom.lo, model.zoom.hi);
  const w0 = model.zoom.lo * weekMax;
  const w1 = model.zoom.hi * weekMax;
  const xOfDate = (date, city) => {
    const w = chartWeekOf(city, date, origin);
    if (w == null) return null;
    return m.l + ((w - w0) / Math.max(w1 - w0, 1e-6)) * iw;
  };
  const xOfWeek = (w) => m.l + ((w - w0) / Math.max(w1 - w0, 1e-6)) * iw;
  if (!model.yZoom) model.yZoom = { lo: DEFAULT_Y_ZOOM.lo, hi: DEFAULT_Y_ZOOM.hi };
  clampYZoom(model.yZoom.lo, model.yZoom.hi);
  const yLo = model.yZoom.lo, yHi = model.yZoom.hi;
  const yInView = (p) => p >= yLo - 1e-6 && p <= yHi + 1e-6;
  const yOf = (p) => {
    if (logY) {
      const lo = Math.log10(Math.max(yLo, Y_FLOOR));
      const hi = Math.log10(Math.max(yHi, Y_FLOOR * 1.0001));
      const v = Math.log10(Math.max(p, Y_FLOOR));
      return m.t + (1 - (v - lo) / Math.max(hi - lo, 1e-6)) * ih;
    }
    return m.t + (1 - (p - yLo) / Math.max(yHi - yLo, 1e-6)) * ih;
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
  const clip = add("clipPath", { id: "plot-clip" });
  add("rect", { x: m.l, y: m.t, width: iw, height: ih }, clip);

  /* Yearly axis ticks: every year at desktop, every two years on a narrow page.
     Relative mode uses 52-week / 104-week steps to match. */
  const yearStep = compact ? 2 : 1;
  const ticks = [];
  if (relative) {
    const step = yearStep * 52;
    for (let w = 0; w <= weekMax + 1e-6; w += step) {
      ticks.push({ w, label: w === 0 ? "week 0" : `week ${Math.round(w)}` });
    }
  } else {
    const stepW = yearStep * 52;
    for (let w = 0; w <= weekMax + 1e-6; w += stepW) {
      const d = new Date(origin.getTime() + w * WEEK_MS);
      ticks.push({ w, label: String(d.getFullYear()) });
    }
  }
  const visibleTicks = ticks.filter((tick) => {
    const x = xOfWeek(tick.w);
    return x >= m.l - 2 && x <= m.l + iw + 2;
  });
  const shortYear = (label) => {
    if (/^20\d\d$/.test(label)) return `’${label.slice(2)}`;
    return label;
  };
  const tickFits = (labels, font, gap) => {
    let lastRight = -1e9;
    for (let i = 0; i < visibleTicks.length; i++) {
      const x = xOfWeek(visibleTicks[i].w);
      const first = i === 0 && x <= m.l + 8;
      const estW = labels[i].length * font * 0.62;
      const left = first ? x + 2 : x - estW / 2;
      const right = left + estW;
      if (left < lastRight + gap) return false;
      if (right > m.l + iw + m.r - 2) return false;
      lastRight = right;
    }
    return true;
  };
  let axisFont = tickFont;
  let labels = visibleTicks.map((t) => t.label);
  if (!tickFits(labels, axisFont, 6)) {
    labels = visibleTicks.map((t) => shortYear(t.label));
  }
  while (axisFont > 9 && !tickFits(labels, axisFont, 4)) axisFont -= 1;
  let lastTickRight = -1e9;
  visibleTicks.forEach((tick, i) => {
    const tickLabel = labels[i];
    const x = xOfWeek(tick.w);
    const first = lastTickRight < 0 && x <= m.l + 8;
    const estW = tickLabel.length * axisFont * 0.62;
    const tx = first ? x + 2 : x;
    const left = first ? tx : tx - estW / 2;
    const right = left + estW;
    lastTickRight = right;
    add("text", {
      x: tx,
      y: axisLabelY,
      fill: th.axis,
      "font-size": axisFont,
      "text-anchor": first ? "start" : "middle",
      class: "year-tick",
    }).textContent = tickLabel;
  });
  fiftyLabelTop = axisLabelY + Math.ceil(axisFont * 0.95) + 5;
  const hoverLabelTop = fiftyLabelTop + 13;
  svg.dataset.dateLabelMinX = String(m.l + 4);
  svg.dataset.dateLabelMaxX = String(m.l + iw + m.r - 4);
  const dateLayer = add("g", { class: "date-label-layer" });

  const yTicks = logY
    ? [0.002, 0.01, 0.025, 0.16, 0.50, 1]
    : [0, 0.25, 0.5, 0.75, 1];
  for (const p of yTicks) {
    if (!yInView(p)) continue;
    const pct = p * 100;
    const label = Math.abs(pct - Math.round(pct)) < 1e-9 ? `${Math.round(pct)}%` : `${parseFloat(pct.toFixed(1))}%`;
    const yTickY = p === 0 ? yOf(p) - 2 : yOf(p) + 4;
    add("text", { class: "y-tick", x: m.l - 8, y: yTickY, fill: th.axis, "font-size": tickFont, "text-anchor": "end" }).textContent = label;
  }
  if (!yTicks.some((p) => yInView(p) && Math.abs(p - yHi) < 0.02)) {
    const pct = yHi * 100;
    const label = Math.abs(pct - Math.round(pct)) < 1e-9 ? `${Math.round(pct)}%` : `${parseFloat(pct.toFixed(1))}%`;
    add("text", { class: "y-tick y-tick-edge", x: m.l - 8, y: yOf(yHi) + 4, fill: th.axis, "font-size": tickFont, "text-anchor": "end" }).textContent = label;
  }
  add("text", { x: 14, y: m.t + ih / 2, fill: th.axis, "font-size": 11, "text-anchor": "middle", transform: `rotate(-90 14 ${m.t + ih / 2})` }).textContent = "Adoption";

  const yLines = [
    { p: 0.025, label: "2.5%", kind: "subtle" },
    { p: 0.16, label: "16%", kind: "chasm" },
    { p: 0.50, label: "50%", kind: "fifty" },
    { p: 0.84, label: "84%", kind: "subtle" },
  ];
  for (const line of yLines) {
    if (!yInView(line.p)) continue;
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
  const goalShares = [0.5, 1].filter(yInView);
  for (const share of goalShares) {
    add("text", {
      class: "goal-count-label",
      "data-share": String(share),
      x: W - m.r + 8,
      y: yOf(share) + (share === 1 ? 11 : 16),
      fill: th.axis,
      "font-size": compact ? 11 : 10,
      "font-weight": 650,
    }, goalCounts);
  }
  if (goalShares.length) {
    const topShare = goalShares[goalShares.length - 1];
    const unitY = topShare === 1 ? yOf(1) - 6 : yOf(topShare) - 8;
    add("text", {
      class: "right-axis-unit",
      x: W - m.r + 8,
      y: unitY,
      fill: th.axis,
      "font-size": compact ? 9 : 8,
      "font-weight": 650,
    }, goalCounts).textContent = "robotaxis";
  }

  const projEnd = calEnd;
  const histPts = [];
  const endLabels = [];
  const hoverPts = [];

  for (const slug of model.selected) {
    const c = rec(slug);
    if (!c || c.N0 == null || !c.K) continue;
    const color = cityColor(slug);
    const r = rFor(c);
    const series = add("g", { class: "city-series", "data-slug": slug, "clip-path": "url(#plot-clip)" });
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
    // Cities without a starting count (no N0) still have no projection.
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
          class: "moore-drop", "data-slug": slug, "data-p": String(thd.p),
          visibility: "hidden",
        }, series || svg);
        const lab = add("text", {
          x: x, y: hoverLabelTop,
          fill: color,
          "font-size": 10,
          "font-weight": 650,
          "text-anchor": "middle",
          class: "moore-date-label",
          "data-slug": slug,
          "data-p": String(thd.p),
          "data-x0": String(x),
          visibility: "hidden",
          "paint-order": "stroke",
          stroke: th.halo,
          "stroke-width": 3,
          "stroke-linejoin": "round",
        }, dateLayer);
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
    hoverPts.push({
      slug: cr.slug, name: cr.name, x: cr.x, y: cr.y, week: cr.week, tip,
      vehicles: vehN, projected: !cr.historic, milestone: true, p: cr.p,
    });
  }

  // 50% drop to the time axis. Absolute: "MMM YY est". Relative: "Week N (est.)". Hover shows date + week.
  const fiftyMarks = marks.filter((cr) => cr.p === 0.50).sort((a, b) => a.x - b.x);
  const fiftyLabs = [];
  const fs50 = 10;
  for (const cr of fiftyMarks) {
    const text = relative
      ? (cr.week != null ? `Week ${cr.week} (est.)` : "n/a")
      : `${fmtMonYY(cr.date)} est`;
    const tw = text.length * (relative ? 6.4 : 6.1);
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
    add("line", {
      x1: cr.x, y1: cr.y, x2: cr.x, y2: yAxis,
      stroke: cr.color, "stroke-width": "1.35", "stroke-dasharray": "3 3",
      "stroke-opacity": "0.95", "stroke-linecap": "round",
      class: "fifty-drop", "data-slug": cr.slug,
    }, series);
    const tEl = add("text", {
      x: lab.x,
      y: fiftyLabelTop,
      fill: cr.color,
      "font-size": fs50,
      "font-weight": 650,
      "text-anchor": "middle",
      class: "fifty-date-label",
      "data-slug": cr.slug,
      "paint-order": "stroke",
      stroke: th.halo,
      "stroke-width": 3,
      "stroke-linejoin": "round",
    }, dateLayer);
    tEl.textContent = lab.text;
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
      /* At 390, clipped curve tops sit at m.t; put "today" left of the
         line and a bit lower so it does not collide with the cut-off tops. */
      let todayX, todayY, todayAnchor;
      if (compact) {
        todayY = m.t + 28;
        if (nearLeft) { todayX = xToday + 5; todayAnchor = "start"; }
        else { todayX = xToday - 6; todayAnchor = "end"; }
      } else {
        todayY = m.t + 12;
        todayX = nearRight ? xToday - 5 : xToday + 5;
        todayAnchor = nearRight || nearLeft ? (nearRight ? "end" : "start") : "start";
      }
      const tLab = add("text", {
        class: "today-label",
        x: String(todayX),
        y: String(todayY),
        "font-size": compact ? "13" : "10",
        "font-weight": "650",
        "text-anchor": todayAnchor,
        "paint-order": "stroke",
        stroke: th.halo,
        "stroke-width": "3.5",
        "stroke-linejoin": "round",
      }, tg);
      tLab.textContent = "today";
      syncTodayMark(svg);
    }
  }

  const other = expanded ? qs("#growth-chart") : qs("#growth-chart-frame-plot");
  if (other && other !== host) {
    const op = other.querySelector(".growth-chart-plot");
    if (op) op.innerHTML = "";
  }
  parts.plot.innerHTML = "";
  parts.plot.appendChild(svg);
  parkToolbar();
  renderChartLegend(parts.legend);
  renderLowConfLine();
  requestAnimationFrame(() => alignChartChrome(parts, svg, m, W));
  renderScrubber(parts.scrub, { weekMax, origin, relative, W });
  renderYScrubber(parts.yScrub, { weekMax, origin, relative, H: parts.plot.getBoundingClientRect().height || H, plotH: H, m });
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
    ? `50% adoption: ${date50} (est.)`
    : "50% adoption: n/a";
  if (typeof window.setGoal50Line === "function") {
    const rateFlag = rateFlagInfo(c);
    const lowConf = hasLowSampleConfidence(c);
    window.setGoal50Line(document.getElementById("stat-50-line"), date50, naReason, lowConf);
    window.setGoal50Line(document.getElementById("full-stat-50-line"), date50, naReason, lowConf);
    if (typeof window.syncLowConfTips === "function") window.syncLowConfTips(lowConf);
    if (typeof window.setProdWeeksLine === "function") {
      const card = c.card || (window.state && (state.cities || []).find((x) => x.slug === c.slug)) || c;
      window.setProdWeeksLine(document.getElementById("stat-prod-weeks"), card);
      window.setProdWeeksLine(document.getElementById("full-stat-prod-weeks"), card);
    }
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
  const cardGrow = cardGrowthDisplay(c);
  setTrioGrowth(document.getElementById("stat-growth"), cardGrow.text, cardGrow.flag);
  setTrioGrowth(document.getElementById("full-stat-growth"), cardGrow.text, cardGrow.flag);
  for (const id of ["full-data-flag", "data-flag"]) {
    const el = document.getElementById(id);
    if (!el) continue;
    /* The unsustainable ▲+(i) on the rate replaces this separate line. */
    el.hidden = true;
    el.textContent = "";
  }
  const growInfoText = cardGrow.info || cardGrowthInfoText(c);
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
  cardGrowthDisplay: (slug) => cardGrowthDisplay(asGrowthCity(slug)),
  rateFlagInfo: (slug) => rateFlagInfo(asGrowthCity(slug)),
  isThinRateData: (slug) => isThinRateData(asGrowthCity(slug)),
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
    fetch((window.withAssetVersion ? window.withAssetVersion("data/cards.json") : "data/cards.json?v=1.007")).then((r) => r.json()),
    fetch((window.withAssetVersion ? window.withAssetVersion("data/city_history.json") : "data/city_history.json?v=1.007")).then((r) => r.json()),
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
