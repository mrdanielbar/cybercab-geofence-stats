# Tesla robotaxi S-curve  ·  geofence adoption (est.)

_Model date: 29 Nov 2026 (Israel time).  t = 0 is 28 Nov 2026, the Robotaxi Tracker count date._

## Upshot

Base case, estimated: Austin’s 778 robotaxis are already 20% of a one-per-250 saturation fleet, and they reach the halfway mark — one per 500 people — in July 2027, then 90 percent of the ceiling by June 2028. Dallas follows about five months later and Miami about a year and a half later; Austin’s implied CAGR falls from around 260% in year one to 72% by year three, which is the S-curve flattening toward equilibrium.

## Formula

Standard logistic:

```
N(t) = K / (1 + ((K − N0) / N0) · e^(−r t))
K    = residents / 250     # 1 robotaxi per 250 people
t    = years since 28 Nov 2026
```

The logistic inflection is at K/2, which is **1 robotaxi per 500 people** (0.2% of residents, 50% of ceiling). After that the curve tapers toward K.

Implied CAGR between two points Na and Nb, t years apart:

```
CAGR = (Nb / Na)^(1/t) − 1
```

Time to a target N (N0 < N < K):

```
t = (1/r) · ln( (N/N0) · (K − N0) / (K − N) )
```

The 1-per-250 ceiling is an asymptote. The year labeled for the ceiling is the first date penetration reaches **90% of K**. The curve is then already flattening toward saturation.

## Assumptions

Assumptions, 29 Nov 2026 (updated):

- **Saturation / equilibrium:** 1 robotaxi per 250 residents (K = residents/250). This replaces the earlier 1-per-100 ceiling.
- **Inflection:** 50% of K, which is 1 per 500 people. Growth accelerates up to that point, then tapers toward 1:250.
- The older 1:300 and 1:100 destinations are dropped; 1:300 would sit at 83% of this ceiling and is not used as a headline.
- CAGR and compounding are implied by the logistic and fall over time — that is the S-curve.

### Why 1:250  (Douma saturation)

James Douma’s March 2024 napkin model: about 10,000 robotaxis could cover all of Chicago’s rideshare demand, at ~55k miles per car per year.

Chicago city population, 2020 Census: **2,746,388** ([Census QuickFacts](https://www.census.gov/quickfacts/fact/table/chicagocityillinois/POP010220)).

- 10,000 / 2,746,388 = **1:275**, or 0.364% of residents.
- That ≈ 1:270 figure is summarized as **1 robotaxi per 250 people = saturation / equilibrium**.
- Halfway to that ceiling is 1 per 500, which is also Douma’s 10k halved (5,000 / 2,746,388 = 1:549), rounded to the inflection at 50% of K.

## Calibration  ·  Base, Fast, Slow

r is a Tesla-level parameter, fitted on Austin (the only fence with a published monthly series) and applied to every city with that city’s own N0 and K. Do not over-fit one month. Because r of a logistic depends on K, the rates below were **re-fitted with K = residents/250**.

Austin in-service unsupervised counts, Robotaxi Tracker home page “Fleet growth · Tesla · Austin”, retrieved 29 Nov 2026:

| Date | In service · unsupervised | Model Y | Cybercab |
|---|---:|---:|---:|
| 30 Jun 2026 | 57 | 57 | 0 |
| 31 Jul 2026 | 84 | 84 | 0 |
| 31 Aug 2026 | 130 | 129 | 1 |
| 30 Sep 2026 | 265 | 199 | 66 |
| 31 Oct 2026 | 674 | 238 | 436 |
| 28 Nov 2026 | 778 | 248 | 530 |

Implied logistic r on the current Austin K (3,955 cars = residents/250, 9 Nov 2026 fence, 988,628 residents):

| Window | Move | Days | r (/year) | Why it matters |
|---|---|---:|---:|---|
| 30 Jun–28 Nov (full) | 57→778 | 151 | 6.817 | **Fast** scenario. Includes the October Cybercab injection. |
| 30 Jun–30 Sep (pre-surge) | 57→265 | 92 | 6.319 | Launch from a tiny base. |
| 30 Sep–31 Oct (Cybercab surge) | 265→674 | 31 | 12.383 | One-month stock injection. **Excluded from Base.** |
| 31 Oct–28 Nov (post-surge) | 674→778 | 28 | 2.292 | **Base.** Rate at today’s fleet scale. |
| Slow | — | — | 1.146 | Half of Base r, a production-constrained case. The November window is only 28 days. |

**Base r = 2.292 / year.** Fast r = 6.817. Slow r = 1.146.

Base uses the post-Cybercab window rather than the full June–November annualized rate so the October jump is not treated as a sustainable monthly pace. It is still a short sample, which is why Fast and Slow are reported. A non-October blend of June–September plus November still yields a much higher r, because June–September starts from only 57 cars; that is a launch curve, not the rate at today’s 778-car scale.

Under Base, Austin’s inflection (50% of K, 1:500) lands in Jul 2027, and 90% of K lands in Jun 2028. Austin is already **19.7% of K** today.

The year-1 and year-3 CAGRs in the table are implied by the logistic, and they fall over time.

## Bay Area seed

Robotaxi Tracker listed no Bay Area Tesla count on 28 Nov 2026. The curve uses an **assumed seed**: the median robotaxis-per-resident of the other eight fences (0.0137%, or 1:7,294), times Bay Area fence residents (4,854,625) = **666 robotaxis** (3.4% of that fence’s K). This is labeled on the chart and in the table. The dashed total on the fleet panel adds this seed; the stacked area does not.

## Base results

| Geofence | Residents | Now | Now % | % of K | K (1:250) | 50% of K | Year | 90% of K | Year | End-2027 | End-2028 | End-2030 | End-2035 | CAGR y1 | CAGR y3 |
|---|---:|---:|---:|---:|---:|---:|---|---:|---|---:|---:|---:|---:|---:|---:|
| Austin | 988,628 | 778 | 0.079% (1:1,271) | 19.7% | 3,955 | 1,977 | Jul 2027 | 3,559 | Jun 2028 | 2,960 (75% of K) | 3,825 (97% of K) | 3,953 (100% of K) | 3,955 (100% of K) | 260% | 72% |
| Dallas / Richardson | 713,445 | 252 | 0.035% (1:2,831) | 8.8% | 2,854 | 1,427 | Dec 2027 | 2,568 | Nov 2028 | 1,543 (54% of K) | 2,629 (92% of K) | 2,851 (100% of K) | 2,854 (100% of K) | 454% | 124% |
| Houston | 1,252,013 | 163 | 0.013% (1:7,681) | 3.3% | 5,008 | 2,504 | May 2028 | 4,507 | May 2029 | 1,453 (29% of K) | 4,019 (80% of K) | 4,995 (100% of K) | 5,008 (100% of K) | 667% | 210% |
| San Antonio | 1,039,289 | 64 | 0.006% (1:16,239) | 1.5% | 4,157 | 2,079 | Sep 2028 | 3,741 | Sep 2029 | 664 (16% of K) | 2,718 (65% of K) | 4,135 (99% of K) | 4,157 (100% of K) | 770% | 294% |
| Fort Worth | 457,281 | 43 | 0.009% (1:10,634) | 2.4% | 1,829 | 915 | Jul 2028 | 1,646 | Jun 2029 | 414 (23% of K) | 1,361 (74% of K) | 1,823 (100% of K) | 1,829 (100% of K) | 718% | 244% |
| Tampa | 107,585 | 26 | 0.024% (1:4,138) | 6.0% | 430 | 215 | Feb 2028 | 387 | Jan 2029 | 189 (44% of K) | 381 (89% of K) | 430 (100% of K) | 430 (100% of K) | 544% | 153% |
| Orlando | 90,268 | 13 | 0.014% (1:6,944) | 3.6% | 361 | 181 | May 2028 | 325 | Apr 2029 | 113 (31% of K) | 296 (82% of K) | 360 (100% of K) | 361 (100% of K) | 650% | 200% |
| Miami | 530,186 | 17 | 0.003% (1:31,187) | 0.8% | 2,121 | 1,060 | Jan 2029 | 1,909 | Dec 2029 | 190 (9% of K) | 1,048 (49% of K) | 2,099 (99% of K) | 2,121 (100% of K) | 824% | 380% |
| Bay Area † | 4,854,625 | 666 | 0.014% (1:7,294) | 3.4% | 19,419 | 9,709 | May 2028 | 17,477 | Apr 2029 | 5,852 (30% of K) | 15,747 (81% of K) | 19,372 (100% of K) | 19,419 (100% of K) | 658% | 205% |

† Bay Area N0 is an assumed seed, not a Tracker count.

End-20xx figures are at 31 Dec of that year. Snapshot percentages in this table are **percent of K**, not of residents.

### Phase CAGRs  ·  Base

- now → 50% of K (1:500): city-specific (Austin 357% over 0.61 years; Miami 614% over 2.10 years)
- 50% of K → 90% of K: **85%** over 0.96 years, the same in every city

### Combined fleet of the 8 counted fences  ·  Base (est.)

- Now (28 Nov 2026): **1,356**  (6.5% of combined K)
- End-2027: **7,526**
- End-2028: **16,278**
- End-2030: **20,646**
- End-2035: **20,715**  (combined ceiling K for the eight is 20,715)

These sums treat each city as an independent logistic. They can overstate the combined fleet if Tesla cannot supply every market at once.

### Austin Fast / Slow  (for scale)

| Scenario | r | 50% of K (1:500) | 90% of K |
|---|---:|---|---|
| Fast | 6.817 | Feb 2027 | Jun 2027 |
| Base | 2.292 | Jul 2027 | Jun 2028 |
| Slow | 1.146 | Feb 2028 | Jan 2030 |

## Inputs and sources

- **Robotaxi counts:** Robotaxi Tracker city chips, 28 Nov 2026: Austin 778, Dallas 252, Houston 163, San Antonio 64, Fort Worth 43, Tampa 26, Miami 17, Orlando 13, Bay Area not listed. Source also printed on each `*_card.csv` in `/workspace/tesla-robotaxi-map/v4/data/`.
- **Austin monthly series:** Robotaxi Tracker home page, “Fleet growth · Tesla · Austin” table, retrieved 29 Nov 2026. Tracker notes the series starts 3 Jun 2026, when service outside the Bay Area went fully unsupervised.
- **Residents in fence:** 2020 Census PL 94-171 tabblocks, area-weighted clip to the current geofence (`compute_city_card.py`). Austin uses the **9 Nov 2026** fence (988,628 residents), not the older 264 sq mi fence.
- **Chicago population (Douma math only):** 2,746,388, U.S. Census 1 Apr 2020.
- **Douma model:** March 2024 Chicago thread; ~10k robotaxis for Chicago rideshare demand, ~55k miles/car/year. 10k / 2,746,388 ≈ 1:275, summarized as 1:250 saturation.

## Caveats

1. This is a **model (est.)**, not a Tesla forecast and not a fit to demand, production, or regulation.
2. **K = residents/250 of 2020 block population inside today’s fence** is an assumption (Douma saturation, rounded from ≈1:270). Fences expand; 2026 population is not 2020 population.
3. **r is calibrated on Austin only.** New cities may ramp differently. The November Base window is 28 days long.
4. The October 2026 Austin jump coincided with public Cybercab bookings and a large stock injection; treating that month as a steady rate is the Fast case.
5. **Independent city logistics share one production line.** Stacking them can overstate the combined fleet. Texas DMV listings (1,841 Tesla AVs, +761 in 30 days as of late Nov 2026, per Robotaxi Tracker) are a capacity signal not used in the fit.
6. Historical Austin counts span smaller fences than the 9 Nov 2026 fence used for K. Because N is still well below K in 2026, the effect on fitted r is modest, but it is not zero (Austin is already ~20% of the new K).
7. **Bay Area N0 is assumed**, not observed.
8. 1:250 is never actually reached by a logistic; 90% of K is the operational stand-in.

## Files

- `robotaxi-scurve-chart.png` — penetration 2026–2035 for all fences in Base, with 1:500 (50% of K), 90% of K, and 1:250 ceiling lines, plus a total-fleet panel.
- `robotaxi-scurve-table.png` — per-city tiles with % of K now, 50%/90% fleets and years, plus phase CAGRs.
- `robotaxi-scurve-grid.png` — compact snapshot table.
- `robotaxi-scurve-base.csv` — the same figures in tabular form.
- `robotaxi-scurve-series.csv` — weekly Base/Fast/Slow series for every city.
- `austin-tracker-history.csv`, `calibration-r.csv` — observed series and fitted r.
- `compute_scurve.py`, `render_scurve.py` — reproducible model and charts.

