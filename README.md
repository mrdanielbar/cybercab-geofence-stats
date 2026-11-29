# Tesla Robotaxi: Crossing the Chasm

Stats and map cards for Tesla’s Robotaxi / Cybercab service areas in Austin and Dallas / Richardson: how much of US driving, population, land, and roads sit inside each geofence, plus a true-scale Cybercab range line.

The heat on the map is **ordinary traffic** (FHWA HPMS 2024), not Tesla miles.

![Austin geofence card, v4.12](geofences/austin-2026-11-09-geofence-v4.12.png)

The map uses the current Austin geofence, dated **9 Nov 2026** (443 sq mi, 9.01 billion annual miles). An earlier outline, in effect on 18 Oct 2026 (valid 31 Aug–23 Oct 2026; 264 sq mi), is in [`geofences/austin-geofence-v4.12.png`](geofences/austin-geofence-v4.12.png) and in the table below. Earlier mockups remain in `mockups/`. v4.11 and v4.10 cards are kept in `geofences/`.

**Changelog (29 Nov 2026):** Added the v4.4 render scripts and placement-variant mockups (Cybercab cutout on the range line).

**Changelog (29 Nov 2026, later):** v4.5 is now the hero card. The legend is a uniform-width bar at the bottom, road width is linear in each section’s share of geofence VMT, and the Cybercab cutout is 2× the v4.4 size and sits left of the range line.

**Changelog (29 Nov 2026, v4.6):** v4.6 is the hero card. Low-share roads use a 1.0 px width floor and a brighter low-end blue (width still linear in VMT share above that floor; red still heaviest). “#12 US city” is 1.6× its v4.5 size. Annual VMT sits directly under the top share figure, written as “7.71 B annual VMT in geofence.” Area % and road miles % share one row. The Teslas-in-geofence stat is removed; the robotaxi count stays a placeholder. Fine print on the PNG is two short credit lines; the method stays in this README. The Cybercab range line is a champagne-to-bronze gold gradient at the same true 279 mi scale, with the cutout left of the start.

**Changelog (29 Nov 2026, v4.7):** v4.7 is the hero card. The robotaxi count is **778 (est.)**, from [Robotaxi Tracker](https://robotaxitracker.com/), 28 Nov 2026 (in-service unsupervised Austin fleet). The range-line title is 1.5× (15.75 pt). Serpentine horizontals are straight, flat bars with square mitred corners, and the gold is a cross-sectional metal sheen, the same on every bar.

**Changelog (29 Nov 2026, v4.8):** v4.8 is the hero card. The legend caption is the short “Share of geofence VMT,” with caption and tick labels at 1.5× the v4.7 size. The range line is one continuous bent metal bar (uniform width, small rounded corners, one sheen). A Dallas / Richardson card is included: **252 (est.)** robotaxis, from [Robotaxi Tracker](https://robotaxitracker.com/), 28 Nov 2026.

**Changelog (29 Nov 2026, v4.9):** v4.9 is the hero card. Each card now shows an estimated robotaxi share of US VMT next to the fleet count: **0.00116%** in Austin (778 cars) and **0.00038%** in Dallas (252 cars), using **49,626 mi/yr per car** (Tesla Safety Report, Austin week ending 18 Oct 2026: 437,800 driverless mi ÷ 7 ÷ ~460 cars × 365; [tesla.com/robotaxi/safety](https://www.tesla.com/robotaxi/safety), [robotaxitracker.com/miles](https://robotaxitracker.com/miles)) and FHWA VM-2 2025 as the national denominator.

**Changelog (29 Nov 2026, v4.10):** v4.10 is the hero card. Robotaxi count and robotaxi VMT % of US sit in two equal columns, with same-size numbers and a half-size “(est.)”. The VMT shares are rounded to 1 significant digit: **0.001%** in Austin and **0.0004%** in Dallas.

**Changelog (29 Nov 2026, all geofences):** Added [`geofences/`](geofences/) with v4.10 cards for every current service area, plus `render_city_v410.py` and `compute_city_card.py`. The README hero is still the 18 Oct Austin card.

**Changelog (29 Nov 2026, v4.11):** v4.11 is the hero card — the current **9 Nov 2026** Austin outline. The robotaxi VMT % of US column is replaced by the Douma goal (1 robotaxi per 240 residents) and % of that goal. v4.11 cards for every service area are in [`geofences/`](geofences/); v4.10 files are kept. Render scripts live in `geofences/scripts/`.

**Changelog (29 Nov 2026, explorer):** A static geofence explorer is in [`geofences/`](geofences/) and is published with GitHub Pages at https://mrdanielbar.github.io/tesla-robotaxi-crossing-the-chasm/geofences/. Look up a US address (Nominatim) or pick a city on the map. The panel uses a Douma goal of **1 robotaxi per 250 residents** (the v4.11 cards still show 1:240). 50% and 90% dates come from the base-case [S-curve model](scurve/). The card PNG suffix is configured in `geofences/data/cards.json` (currently `-geofence-v4.18.png`).

**Changelog (29 Nov 2026, v4.12):** v4.12 is the hero card and the explorer card (`geofences/<slug>-geofence-v4.12.png`, blue→red roads). v4.11 files are kept. The explorer reads the suffix from `geofences/data/cards.json`.


## Live explorer

Open the **[geofence explorer](geofences/)** (also served on [GitHub Pages](https://mrdanielbar.github.io/tesla-robotaxi-crossing-the-chasm/geofences/)). Paste a US address to test whether it sits inside a current geofence, use the optional browser location button, or pick a city from the US mini-map and chips. The 18 Oct Austin outline is not in the picker.

The explorer shows the map and range line from each card (not the card’s stats column) so each figure appears once, in the panel. The headline is the saturation percentage beside the label **market saturation** (current robotaxis ÷ residents/250; Bay Area n/a). Percentages in the explorer are whole numbers (standard half-up rounding); values under 1% show “<1%.” A progress bar sits directly under the number, with a small red dot at the current value and a short 50% tick. Centered under the tick is **50% · 1,978 units** in Austin (half the Douma goal, whole number) and the matching half-goal for every other city. Under the bar is the line “according to James Douma’s Chicago model (1 robotaxi per ~250 people = saturation/equilibrium),” then the base-case projection **50% saturation by Jul 2027 (est.)** in Austin and the matching month for every other city with a Tracker count (Bay Area n/a). An eye button beside the saturation line opens (on click, focus, or desktop hover) current robotaxis, the Douma goal, residents in the fence, the 50% and 90% S-curve dates (est.), and a short Douma wait-time note. The city rank sits as a large badge beside the title (for example **#12**). Geofence VMT as a percentage of local traffic follows, then robotaxis per 100,000 residents as **79 / 400** (current, whole number, then the Douma saturation target of 100,000 ÷ 250) and weekly fleet growth. Austin weekly growth is **4%/wk (est.)**, from the 31 Oct–28 Nov Tracker counts (674→778); other cities show n/a with “no weekly tracker history.” Mini-map pins show the selected city’s name and saturation; other city names appear on hover or keyboard focus (chips still name cities on mobile). The full designed card is linked beside the map. Address lookups use the public Nominatim API and are not stored. Geocoding © OpenStreetMap. The [S-curve model](scurve/) has the base-case chart and table.

## Austin card metrics

| Metric | Value | Definition |
|---|---:|---|
| **% of US annual VMT** | **0.232%** | Annual vehicle miles on HPMS-counted roads inside the geofence, divided by US annual VMT (FHWA VM-2 2025: 3,318,485,319,230 mi). This is the top number. |
| **Population, % of US** | **0.241%** | 2020 Census block population, area-weighted into the polygon, divided by the 2020 US resident population (331,449,281). Equals 797,486 people. |
| **#12 US city** | City of Austin | Census Vintage 2025 place estimates, 1 July 2025 (Austin city 1,002,632). Rank of the **incorporated city**, not of the geofence population. |
| **Robotaxis in geofence** | **778 (est.)** | [Robotaxi Tracker](https://robotaxitracker.com/) in-service unsupervised count for Austin, 28 Nov 2026 (530 Cybercabs, 248 Model Ys). Community estimate, not an official Tesla figure. |
| **Robotaxi share of US VMT** | **0.001% (est.)** | 778 × 49,626 mi/yr per car, divided by FHWA VM-2 2025 US VMT (3,318,485,319,230), rounded to 1 significant digit (exact 0.00116%). See the estimate note below. |
| **Area, % of US land** | 0.0075% (264 sq mi) | Geofence area in UTM (EPSG:32614), divided by US land area (Census 2020 GEOINFO: 3,533,038.280 sq mi, 50 states + DC). |
| **Road miles, % of US** | 0.069% (2,906 mi) | HPMS 2024 centerline miles clipped to the geofence, including local streets with no AADT, divided by US public road miles (FHWA HM-20 2025: 4,213,536 mi). |
| **Annual VMT in geofence** | 7.71 billion | AADT × clipped centerline length (mi) × 365, on counted roads only. Shown under the top share figure. |
| **Cybercab range (est.)** | 279 mi | True-scale line next to the map, folded because a straight 279-mile bar would be about 8× the panel width. |

### Colour scale

Each line is one **undissolved** HPMS 2024 section clipped to the geofence, coloured by

> section annual VMT ÷ all counted-road VMT inside the Austin geofence

on a log scale from **0.001% to 0.3%**. Line width is linear in the same share, with a **1.0 px floor** and a 7 px cap at 0.3% (the busiest Austin section is 0.227%, drawn at 5.54 px). Local streets (functional system 7) usually have no AADT in HPMS, so they are omitted from the heat and from the 7.71 billion / 0.232% figures; they **are** included in the 2,906 road-mile count (892 mi with AADT + 2,014 mi local, no AADT). Road miles are HPMS clipped centerlines, not OSM.

## Dallas / Richardson (v4.10)

![Dallas / Richardson geofence card, v4.10](mockups/dallas-geofence-v4.10.png)

The map uses the **current** Dallas geofence, dated **25 Nov 2026** (150 sq mi). Combined stats are for the whole geofence. The title names Dallas and Richardson because both are major cities (Vintage 2025 population ≥ 50,000) with more than 10% of the city’s population inside the geofence. The outline is a traced Tesla map (`exact = False`), not an exact app polygon.

| Metric | Value | Definition |
|---|---:|---|
| **% of US annual VMT** | **0.236%** | Annual vehicle miles on HPMS-counted roads inside the geofence, divided by US annual VMT (FHWA VM-2 2025). Equals 7.84 billion miles. |
| **Population, % of US** | **0.215%** | 2020 Census block population, area-weighted into the polygon, divided by the 2020 US resident population. Equals 713,445 people. |
| **#9 Dallas** | City of Dallas | Census Vintage 2025 place estimates, 1 July 2025 (Dallas city 1,329,491). Rank of the **incorporated city**, not of the geofence population. About 46% of Dallas’s 2020 block population sits inside the geofence. |
| **#260 Richardson** | City of Richardson | Same Vintage 2025 estimates (Richardson city 118,542). About 23% of Richardson’s 2020 block population sits inside the geofence. |
| **Robotaxis in geofence** | **252 (est.)** | [Robotaxi Tracker](https://robotaxitracker.com/) in-service unsupervised count for Dallas, 28 Nov 2026. Community estimate, not an official Tesla figure. |
| **Robotaxi share of US VMT** | **0.0004% (est.)** | 252 × 49,626 mi/yr per car, divided by the same FHWA VM-2 2025 US VMT, rounded to 1 significant digit (exact 0.00038%). |
| **Area, % of US land** | 0.0043% (150 sq mi) | Geofence area in local UTM, divided by US land area (Census 2020 GEOINFO). |
| **Road miles, % of US** | 0.060% (2,534 mi) | HPMS 2024 centerline miles clipped to the geofence, including local streets with no AADT. |
| **Cybercab range (est.)** | 279 mi | Same true-scale convention as the Austin card. |

Place-level coverage is in `data/dallas_city_coverage.csv`. The heat map uses the same colour and width scales as Austin; the busiest Dallas section is 0.953% of geofence counted-road VMT, so it clips to the 0.3% / 7 px cap.

## All geofences

v4.12 cards for every current service area live in [`geofences/`](geofences/), named `<slug>-geofence-v4.12.png`. The README hero above is the **9 Nov 2026** Austin outline. The earlier **18 Oct 2026** Austin card is [`geofences/austin-geofence-v4.12.png`](geofences/austin-geofence-v4.12.png). v4.11 and v4.10 cards are kept in the same folder.

A city is named in a card title when it is a major incorporated place (Vintage 2025 population ≥ 50,000) with more than 10% of the city’s population **and** at least 10,000 residents inside the geofence. Ranks are of the incorporated city, not of the geofence population. Combined stats are for the whole geofence. The Bay Area has no Robotaxi Tracker fleet count, so its robotaxi figures are n/a.

Robotaxi counts (est.) are from [Robotaxi Tracker](https://robotaxitracker.com/), 28 Nov 2026. On the v4.11 cards and in the table below, the Douma goal (est.) is 1 robotaxi per 240 residents, chosen from James Douma’s public Chicago model of about 10,000 cars for about 2.7 million people. The live explorer uses **1 per 250** as the saturation goal and shows **Robotaxi saturation percentage**, plus base-case 50% and 90% dates from the [S-curve model](scurve/). Cities in the picker and in the table below are ordered by that percentage, highest first (Bay Area n/a last).

| City | Fence date | Area (sq mi) | Road mi | Annual VMT | VMT % US | Pop % US | Rank | Residents | Robotaxis (est.) | Douma goal | Robotaxi saturation percentage |
|---|---:|---:|---:|---:|---:|---:|---|---:|---:|---:|---:|
| [Austin](geofences/austin-2026-11-09-geofence-v4.12.png) | 9 Nov 2026 | 443 | 3,850 | 9.01 B | 0.271% | 0.298% | #12 | 988,628 | 778 | 4,119 | 18.9% |
| [Austin (18 Oct)](geofences/austin-geofence-v4.12.png) | 18 Oct 2026 | 264 | 2,906 | 7.71 B | 0.232% | 0.241% | #12 | 797,486 | 778 | 3,323 | 23.4% |
| [Dallas / Richardson](geofences/dallas-geofence-v4.12.png) | 25 Nov 2026 | 150 | 2,534 | 7.84 B | 0.236% | 0.215% | #9 Dallas / #260 Richardson | 713,445 | 252 | 2,973 | 8.5% |
| [Tampa](geofences/tampa-geofence-v4.12.png) | 27 Jul 2026 | 24 | 503 | 1.40 B | 0.042% | 0.032% | #49 | 107,585 | 26 | 448 | 5.8% |
| [Orlando](geofences/orlando-geofence-v4.12.png) | 27 Jul 2026 | 26 | 196 | 0.82 B | 0.025% | 0.027% | #58 | 90,268 | 13 | 376 | 3.5% |
| [Houston](geofences/houston-geofence-v4.12.png) | 26 Oct 2026 | 257 | 4,119 | 12.55 B | 0.378% | 0.378% | #4 | 1,252,013 | 163 | 5,217 | 3.1% |
| [Fort Worth](geofences/fort-worth-geofence-v4.12.png) | 2 Nov 2026 | 145 | 2,324 | 5.45 B | 0.164% | 0.138% | #10 | 457,281 | 43 | 1,905 | 2.3% |
| [San Antonio](geofences/san-antonio-geofence-v4.12.png) | 9 Nov 2026 | 274 | 4,116 | 10.26 B | 0.309% | 0.314% | #7 | 1,039,289 | 64 | 4,330 | 1.5% |
| [Miami](geofences/miami-geofence-v4.12.png) | 16 Nov 2026 | 59 | 1,105 | 4.21 B | 0.127% | 0.160% | #41 | 530,186 | 17 | 2,209 | 0.8% |
| [San Francisco Bay Area](geofences/bay-area-geofence-v4.12.png) | 20 Apr 2026 | 1,096 | 9,990 | 28.42 B | 0.857% | 1.465% | #13 San Jose / #17 San Francisco / #45 Oakland +16 | 4,854,625 | n/a | 20,228 | n/a |

## Estimated or placeholder

- **Robotaxis in the Austin geofence** is an estimate: **778**, from [Robotaxi Tracker](https://robotaxitracker.com/), 28 Nov 2026. That figure is 598 cars spotted on the road plus 180 known only from DMV records; the tracker’s estimated-active range is 670–920. Tesla has not published a current official operating count (its last public figure was “300+ Cybercabs serving Austin,” 10 Oct 2026).
- **Robotaxis in the Dallas geofence** is an estimate: **252**, from the same [Robotaxi Tracker](https://robotaxitracker.com/) snapshot, 28 Nov 2026.
- **Robotaxi share of US VMT** is an estimate: **49,626 mi/yr per car**, from Tesla’s Robotaxi Safety Report for the Austin week ending 18 Oct 2026 (437,800 driverless miles ÷ 7 ÷ ~460 cars × 365). The ~460 late-Oct fleet is interpolated from [Robotaxi Tracker](https://robotaxitracker.com/) (265 on 30 Sep, 674 on 31 Oct). Applied to the 28 Nov counts, that is **0.001%** (0.00116%) of US VMT in Austin (778 cars) and **0.0004%** (0.00038%) in Dallas (252 cars). National denominator: FHWA VM-2 2025, 3,318,485,319,230 miles. Sources: https://www.tesla.com/robotaxi/safety and https://robotaxitracker.com/miles.
- **Cybercab range** is an estimate: Tesla’s invited-buyer configurator figure, “279 mi (EPA est.),” reported 19 Nov 2026. It is not the unadjusted EPA CSI figure (418.226 mi, May 2026).
- Some outlines were **traced from published maps**, not exact app polygons. See the `source` column in `data/austin_geofence_history.csv` and `data/dallas_current.geojson`. The 18 Oct 2026 Austin outline is an exact app polygon (`exact = True`). The current 9 Nov 2026 Austin outline used on the hero card is a traced Tesla map (`exact = False`). The 25 Nov 2026 Dallas outline is a traced Tesla map (`exact = False`).

## Method

1. **Geofence polygon.** Taken from [EwoutH/robotaxi_stats](https://github.com/EwoutH/robotaxi_stats) (`tesla_service_areas.geojson`), which combines [Robotaxi Tracker](https://github.com/Robotaxi-Tracker/robotaxi-service-areas) (CC BY 4.0) exact app polygons with traces from Tesla map images (AV Map, MIT). The original Austin card used the version valid on 18 Oct 2026 (Austin `valid_from` 31 Aug 2026). The current hero uses the 9 Nov 2026 Austin outline.
2. **Area.** Polygon area in the local UTM zone (EPSG:32614), converted with 1,609.344 m = 1 mi.
3. **Population.** 2020 Census PL 94-171 block counts (P1), area-weighted into the polygon (intersection area / block area) in EPSG:5070. Austin uses TIGER/Line 2020 tabulation blocks for Travis, Williamson, Bastrop, and Hays Counties; Dallas uses Dallas County blocks. City ranks are Vintage 2025 incorporated-place estimates, not the geofence population.
4. **Road miles and VMT.** FHWA HPMS 2024 (BTS NTAD GDB, data as of 31 Dec 2024), clipped to the polygon. VMT = AADT × clipped length × 365. HPMS stores one centerline per route with two-way AADT, so divided highways are not double-counted.
5. **Range line.** 279 miles of true ground distance at the geofence’s latitude, drawn in Web Mercator with the same metres-per-pixel convention as the map and the 5-mile scale bar (40.793 true m/px; axes 1314×978), then folded to fit. From v4.6 the line is a gold gradient, pale champagne at the start to deep amber/bronze at the end, matching the Cybercab cutout.

Geofence history (nine Austin versions, 22 Jun 2025 onward) is computed the same way and stored as data, not drawn on the card: `data/austin_geofence_history.csv` and `data/geofences.sqlite` (table `geofence_versions`).

## Sources

- **Tesla Robotaxi Safety Report** (official city miles and methodology): https://www.tesla.com/robotaxi/safety
- **US annual VMT:** FHWA VM-2 2025, 50 states + DC, [data.transportation.gov nps9-3pm2](https://data.transportation.gov/Roadways-and-Bridges/Vehicle-Miles-of-Travel-by-Functional-System-and-S/nps9-3pm2)
- **US public road miles:** FHWA HM-20 2025, 50 states + DC, [data.transportation.gov 3hqe-sh4k](https://data.transportation.gov/Roadways-and-Bridges/Public-Road-Length-by-Functional-System-and-State-/3hqe-sh4k). The 2024 published PDF is 4,208,454 mi.
- **Roads / VMT inside the geofence:** FHWA HPMS 2024, BTS National Transportation Atlas Database, data as of 31 Dec 2024. Item: [geodata.bts.gov 5e6a977c2d7c4ec1bdc82e684d3384f2](https://geodata.bts.gov/datasets/5e6a977c2d7c4ec1bdc82e684d3384f2). Direct download (~2.6 GB): https://www.arcgis.com/sharing/rest/content/items/5e6a977c2d7c4ec1bdc82e684d3384f2/data
- **US land area:** 3,533,038.280 sq mi, Census 2020 GEOINFO (`GEOINFO2020.GEOINFO`), 50 states + DC, land only. https://data.census.gov/table/GEOINFO2020.GEOINFO
- **Geofence population:** 2020 Census PL 94-171 (P1) and TIGER/Line 2020 tabulation blocks (`tl_2020_*_tabblock20`), https://www2.census.gov/geo/tiger/TIGER2020/TABBLOCK20/
- **City rank:** Census Vintage 2025 population estimates for incorporated places, 1 July 2025; Census press release CB26-80, 14 May 2026, Table 5.
- **Geofence outlines:** [EwoutH/robotaxi_stats](https://github.com/EwoutH/robotaxi_stats) polygons, CC BY 4.0 (Robotaxi Tracker service areas, CC BY 4.0; AV Map traces, MIT).
- **Robotaxis in the Austin geofence:** 778 (est.), [Robotaxi Tracker](https://robotaxitracker.com/), 28 Nov 2026, in-service unsupervised count.
- **Robotaxis in the Dallas geofence:** 252 (est.), same source and date.
- **Robotaxi VMT estimate:** 49,626 mi/yr per car, from the Tesla Robotaxi Safety Report Austin week ending 18 Oct 2026 (437,800 driverless mi ÷ 7 ÷ ~460 cars × 365); https://www.tesla.com/robotaxi/safety, https://robotaxitracker.com/miles. National denominator: FHWA VM-2 2025.
- **Cybercab range:** 279 mi EPA estimate, Tesla invited-buyer configurator, reported 19 Nov 2026.
- **Basemap:** © OpenStreetMap contributors (tiles darkened and desaturated).

## Reproduce

Render the current card from the processed inputs already in `data/` (no HPMS download required). OpenStreetMap tiles are fetched at render time.

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python3 geofences/scripts/render_city_v412.py austin-2026-11-09
```

`python3 geofences/scripts/render_city_v412.py <slug>` writes the current v4.12 card, `geofences/<slug>-geofence-v4.12.png`, and needs `assets/cybercab-cutout.png`. The hero is `python3 geofences/scripts/render_city_v412.py austin-2026-11-09`. The 18 Oct Austin card is `python3 geofences/scripts/render_city_v412.py austin`. Other slugs: `bay-area`, `dallas`, `fort-worth`, `houston`, `miami`, `orlando`, `san-antonio`, `tampa`.

`python3 render_austin_v410.py` writes the previous hero, `mockups/austin-geofence-v4.10.png`.

`python3 render_dallas_v410.py` writes `mockups/dallas-geofence-v4.10.png` from the Dallas processed inputs already in `data/`.

`python3 geofences/scripts/render_city_v410.py <slug>` (or `python3 render_city_v410.py <slug>` at the repo root) writes the earlier `geofences/<slug>.png` v4.10 cards.

`python3 render_austin_v49.py` rebuilds the previous hero. `python3 render_dallas_v49.py` rebuilds the v4.9 Dallas card. `python3 render_austin_v48.py` rebuilds v4.8. `python3 render_dallas_v48.py` rebuilds the v4.8 Dallas card. `python3 render_austin_v47.py` rebuilds v4.7. `render_austin_v46.py` and `render_austin_v45.py` rebuild earlier cards. `python3 render_austin_v44.py` writes `mockups/austin-geofence-v4.4.png`. `python3 render_austin_v44_variants.py` writes the start / middle / end placements and a side-by-side compare.

To recompute Austin history or a city card from scratch (needs the 2.6 GB HPMS geodatabase and Census extracts; see `scripts/download_raw.sh` and the list of extra Census files printed at the end of that script):

```bash
bash scripts/download_raw.sh
python3 compute_austin_history.py
python3 compute_dallas_card.py
python3 compute_city_card.py houston Houston TX
```

`scripts/download_raw.sh` does not commit those files; they land in `raw/`, which is gitignored. Austin block population counts are already in `data/austin_area_block_pop.csv`. The committed card CSVs, polygons, and clipped segments are enough to re-render without a rebuild.

## Files

| Path | Role |
|---|---|
| `geofences/index.html` | Static geofence explorer (address lookup, map picker, stats panel) |
| `geofences/data/cards.json` | Panel numbers, Douma 1:250 goals, S-curve dates, and card PNG suffix |
| `data/fleet_growth.json` | Weekly growth and 50% dates used by the v4.12 renderer |
| `geofences/data/<slug>.geojson` | Simplified current geofence polygons for point-in-polygon lookup |
| `scurve/` | Base-case S-curve chart, table, CSV, and model README |
| `geofences/scripts/render_city_v412.py` | Builds the current v4.12 cards, including the hero (9 Nov Austin) |
| `geofences/scripts/render_city_v411.py` | Builds the previous v4.11 cards |
| `geofences/scripts/render_city_v410.py` | Builds v4.10 cards into `geofences/<slug>.png` (copy of the repo-root script) |
| `geofences/scripts/compute_city_card.py` | Rebuilds a city’s card CSV, coverage, polygon, meta, and clipped segments |
| `render_austin_v410.py` | Builds the previous hero Austin card (v4.10, 18 Oct outline) in `mockups/` |
| `render_dallas_v410.py` | Builds the Dallas / Richardson v4.10 card in `mockups/` |
| `render_city_v410.py` | Repo-root copy: builds v4.10 cards into `geofences/<slug>.png` |
| `compute_city_card.py` | Repo-root copy: rebuilds a city’s processed inputs |
| `render_austin_v49.py` | Previous Austin hero (v4.9 layout) |
| `render_dallas_v49.py` | Dallas / Richardson v4.9 card |
| `render_austin_v48.py` | v4.8 layout |
| `render_dallas_v48.py` | Dallas / Richardson v4.8 card |
| `render_austin_v47.py` | v4.7 layout |
| `render_austin_v46.py` | v4.6 layout |
| `render_austin_v45.py` | v4.5 layout |
| `render_austin_v44.py` | v4.4 card (stylised Cybercab icon) |
| `render_austin_v44_variants.py` | v4.4 start / middle / end placements with a cutout on the range line |
| `render_austin_v43.py` | v4.3 layout |
| `render_austin_v42.py`, `render_austin_v41.py` | Earlier card layouts |
| `compute_austin_history.py` | Rebuilds the Austin history CSV and SQLite database |
| `compute_dallas_card.py` | Rebuilds the Dallas card CSV, coverage table, polygon, and clipped segments |
| `scripts/download_raw.sh` | Fetches HPMS 2024 and Census TIGER blocks into `raw/` |
| `geofences/austin-2026-11-09-geofence-v4.12.png` | Hero image (Austin, 9 Nov 2026 outline) |
| `geofences/<slug>-geofence-v4.12.png` | Current v4.12 card for each service area |
| `geofences/<slug>-geofence-v4.11.png` | Previous v4.11 card for each service area |
| `geofences/<slug>.png` | Earlier v4.10 card for each service area |
| `mockups/austin-geofence-v4.10.png` | Previous hero (Austin, 18 Oct 2026 outline) |
| `mockups/dallas-geofence-v4.10.png` | Dallas / Richardson v4.10 card |
| `mockups/austin-geofence-v4.9.png` | Previous Austin hero |
| `mockups/dallas-geofence-v4.9.png` | Dallas / Richardson v4.9 card |
| `mockups/austin-geofence-v4.8.png` | v4.8 card |
| `mockups/dallas-geofence-v4.8.png` | Dallas / Richardson v4.8 card |
| `mockups/austin-geofence-v4.7.png` | v4.7 card |
| `mockups/austin-geofence-v4.6.png` | v4.6 card |
| `mockups/austin-geofence-v4.5.png` | v4.5 card |
| `mockups/austin-geofence-v4.3.png` | v4.3 card |
| `mockups/austin-geofence-v4.4.png` | v4.4 card |
| `mockups/austin-geofence-v4.4-{start,middle,end,compare}.png` | v4.4 placement variants |
| `mockups/austin-geofence-v4.2.png`, `v4.1.png`, `v4.png` | Prior layouts |
| `assets/cybercab-cutout.png` | Cutout used from v4.4 onward |
| `data/austin_card.csv` | Numbers drawn on the 18 Oct Austin card |
| `data/austin_current.geojson` | 18 Oct 2026 Austin geofence (valid 31 Aug–23 Oct 2026) |
| `data/austin_meta.json` | Title, rank, and robotaxi count for the 18 Oct Austin card |
| `data/dallas_card.csv` | Numbers drawn on the Dallas / Richardson card |
| `data/dallas_city_coverage.csv` | Share of each intersecting city’s population inside the Dallas geofence |
| `data/dallas_current.geojson` | Current Dallas geofence (25 Nov 2026) |
| `data/segments_dallas_current.gpkg` | Clipped HPMS 2024 sections for the current Dallas geofence |
| `data/<slug>_card.csv`, `_city_coverage.csv`, `_current.geojson`, `_meta.json`, `segments_<slug>_current.gpkg` | Processed inputs for each current service area (no raw HPMS or Census) |
| `data/us_denominators.csv` | US land, road miles, VMT, and population |
| `data/austin_geofence_history.csv` | Nine Austin geofence versions with area, population, road miles, and VMT |
| `data/geofences.sqlite` | Same history as a `geofence_versions` table, plus polygon WKT/GeoJSON |
| `data/geofences.geojson` | Polygons used by the renderer (18 Oct 2026 Austin outline) |
| `data/segments_austin.gpkg` | Clipped HPMS 2024 sections for Austin (processed; not the national GDB) |
| `data/tesla_service_areas.geojson` | Versioned service-area polygons used to build history |
| `data/austin_area_block_pop.csv` | 2020 block population counts for the four-county area |

## License

Code and compiled stats in this repository are under the MIT License (see `LICENSE`).

Geofence polygons are from [EwoutH/robotaxi_stats](https://github.com/EwoutH/robotaxi_stats), which attributes service areas to [Robotaxi Tracker](https://github.com/Robotaxi-Tracker/robotaxi-service-areas) (CC BY 4.0) and traces to AV Map (MIT). The HPMS geodatabase, Census files, and OpenStreetMap tiles remain under their own terms.
