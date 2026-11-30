// One-line evidence labels, written from the backtest studies (backtest/reports/regime_gate_study.md).
// Each label is deliberately short and says what the study found, including negative results. Verdict language follows the studies'
// pre-registered criteria; "no per-trade benefit" = the early-stop-out criterion (C2 / T2) was not passed.
// If a study is re-run and a verdict changes, change the label here AND bump the schema description in schema.ts.

export const EVIDENCE = {
  // Study section "EMA trend-confirmation trial" (Reading): E3 + policy P1 is the best portfolio result (+0.14 pp excess CAGR vs -3.06 pp
  // for no gate; beats its shifted placebo by 3.1 pp/yr, 1.5 SD) but fails the per-signal early-stop criterion (diff/SE -0.05); the gain is
  // largely a fresh-capital-into-SPY effect; E3 was a post-hoc best of the trial and needs an out-of-sample check.
  // Search size and data-snooping tests: reference backtest, snooping study, section A3 (Hansen SPA vs no gate p = 0.009, vs the plain SMA
  // gate E0 p = 0.096; 288 variants counted, a lower bound) and A6 (placebo margin = best of about 7-10 null variants). Unconfirmed out of sample.
  e3_trend: "Chosen post hoc from ~288 variants; beats no gate (SPA p = 0.01) but not the plain SMA gate (SPA vs E0 p = 0.10); +3.1 pp/yr vs placebo; no per-trade benefit",

  // Study section "Price-vs-EMA trial" (Reading): X100a-M10 is the only one of 32 variants passing all four pre-registered per-signal
  // criteria (C2 only barely, -1.06 SE vs a -1 bar), but it is worst of the top five in the portfolio sim (-1.4 pp/yr vs E3, P1) and fails
  // the mechanical worth-adopting test.
  x100_trend: "Only variant passing all four per-signal criteria, marginally; worse than E3 in the portfolio sim (-1.4 pp/yr)",

  // Study section "Indicator agreement, momentum, and agent-proxy" (Reading, point 3): MOM-b passes C1-C4 and MOM-a misses C2 by rounding,
  // but as in every trial the early-stop gain sits entirely on the TIME_RELEASE path (deferral per se), and momentum splits do not sharpen X or E.
  momentum: "Standalone momentum gate passed per-signal criteria, but the gain is deferral per se (time cap); adds nothing over E3 / X100",

  // Study section "Research shortlist backtest" (Reading, A): A1/A2 confirm under all four pre-registered criteria (monotone early stop-outs
  // across multiplier buckets, +1.8 / +1.9 pp/yr over matched-size placebos, 2.4-3.0 pp shallower max DD) but trail E3-P1 by 1.1-1.5 pp/yr.
  // Section "Market-volatility-sized stops": widening stops by this signal was not adopted (timing placebo failed).
  volatility: "Confirms as a lot-size scaler (shallower drawdown, small timing gain) but trails E3 by 1.1-1.5 pp/yr; not adopted as a gate",

  // Breadth is only an input to E3 (selling pressure at entry: <= 3 of 11 sector ETFs above SMA50; breadth thrust: >= 7 of 11 above SMA20
  // after a <= 3 of 11 reading within 10 sessions) in the EMA trial; there is no standalone study of it.
  breadth: "Input to E3 (selling pressure, breadth thrust); not tested standalone",

  // E3 and X100 entry requires SPY >= 6% below its 252-day closing high (RegimeParams.dd_entry); no standalone study of the drawdown.
  drawdown: "Entry filter inside E3 / X100 (>= 6% below 252d high); not tested standalone",

  // Study section "Research shortlist backtest" (Reading, B): fast release (3.1 sessions) but release price above deferral price for 55.7%
  // of signals (bar <= 50%), 58 of 100 non-time releases followed by a new SPY low within 60 sessions, worst max DD of every policy.
  vix_term: "Failed: frequent false releases (58 of 100 followed by a new SPY low) and worst drawdown of any policy",

  // Study section "Research shortlist backtest" (Reading, C): BAA10Y z is late (83% of releases via the 20-session time cap), helps in 2008 and
  // 2022 but adds deferral days in 2018 Q4 and does not improve A1 (+0.87 pp, 0.52 SD); HYG/IEF proxy (C-h) gated 31% of days (budget 15%).
  credit: "Failed: late, 83% time-cap releases, helps 2008 / 2022 only; HYG/IEF proxy gated 31% of days (over budget)",

  // Study section "Risk gate inputs: 30-year yield and fund flows" (Reading, a-D1 and D1): standalone D1 is almost a no-gate policy (6.2% of
  // time, never fired in 2020 or 2023); as an E3 overlay (E3 OR D1) it was the closest miss: +1.17 pp, +0.76 SD, shallower DD by 0.16 pp.
  yield_30y: "Near miss as E3 overlay (+1.2 pp, 0.8 SD, not significant); standalone rarely fires and missed the Oct 2023 spike",

  // Same section (Reading, F standalone): +2.0 pp vs no gate but -1.2 pp vs E3-P1; blind to 2008 (SPY had net creations); deferring after
  // redemptions cost 5.5 pp of 120d excess in V-shaped rebounds; no overlay improved E3. True flow for one fund, not aggregate fund flows.
  spy_flows: "Failed standalone: blind in 2008, costs V-shaped rebounds; no overlay beat E3",
} as const;

export type EvidenceKey = keyof typeof EVIDENCE;
