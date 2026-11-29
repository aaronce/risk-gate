// Indicators without an upstream TypeScript implementation: gate B (VIX / VIX3M term structure), D1 (30-year Treasury yield shock),
// F (SPY net-creation flow z), the SPY drawdown, plus the pure series transforms they need.
//
// Each function is a line-by-line port of the Python reference and is pinned by the private panel-extras-golden.json fixture, produced by
// export_riskgate_panel_fixture.py of the reference backtest (backtest/scripts/):
//   B   backtest/src/backtest/candidates.py gate_machine on VIX/VIX3M (reports/regime_gate_shortlist.py gate_conds "B")
//   D1  backtest/src/backtest/riskgate_inputs.py mask_gap / on_calendar / yield_shock_z / d1_conditions
//   F   backtest/src/backtest/riskgate_inputs.py net_creation_flow / rolling_z / f_conditions
//   drawdown  backtest/src/backtest/riskgate_inputs.py drawdown (win 252, min_periods 1)
// Study sections: regime_gate_study.md "Research shortlist backtest" (B) and "Risk gate inputs: 30-year yield and fund flows" (D1, F).
// If you change anything here you MUST regenerate the fixture with the exporter (see CLAUDE.md, "Parity fixtures").
import { ffillOnto, gateMachine, mean, rollingFull, std1, type GateMachineSeries } from "./context.ts";

type Series = number[]; // NaN = missing

/** FRED's own note: the 30-year constant-maturity series was discontinued 2002-02-18 and reintroduced 2006-02-09 (riskgate_inputs.DGS30_GAP). */
export const DGS30_GAP: readonly [string, string] = ["2002-02-18", "2006-02-08"];

/** riskgate_inputs.mask_gap: NaN for the dates the 30-year was not issued. */
export function maskGap(dates: string[], y: Series, gap: readonly [string, string] = DGS30_GAP): Series {
  return y.map((v, i) => (dates[i] >= gap[0] && dates[i] <= gap[1] ? NaN : v));
}

/** pandas Series.shift(k) for k >= 0: row t takes row t-k, NaN for the first k rows. */
export const shift = (x: Series, k: number): Series => x.map((_, t) => (t >= k ? x[t - k] : NaN));

/** pandas rolling(win, min_periods=win).sum() (NaN-skipping count). */
const rollSum = (x: Series, win: number): Series => rollingFull(x, win, (v) => v.reduce((a, b) => a + b, 0));

const zscore = (x: Series, m: Series, sd: Series): Series => x.map((v, t) => (sd[t] > 0 ? (v - m[t]) / sd[t] : NaN));

/** riskgate_inputs.rolling_z: (x - rolling mean) / rolling sd (ddof 1), window 252, min_periods = window. */
export function rollingZ(x: Series, win = 252): Series {
  return zscore(x, rollingFull(x, win, mean), rollingFull(x, win, std1));
}

/** riskgate_inputs.yield_shock_z: z of the h-day change d_t = y_t - y_{t-h}, over the last `win` changes. */
export function yieldShockZ(y: Series, h = 20, win = 252): Series {
  const d = y.map((v, t) => (t >= h ? v - y[t - h] : NaN));
  return zscore(d, rollingFull(d, win, mean), rollingFull(d, win, std1));
}

/** riskgate_inputs.d1_conditions: enter z > 2, release z < 1, normalise z < 1 (NaN compares false). */
export function gateD1(close: Series, z: Series): GateMachineSeries {
  return gateMachine(close, z.map((v) => v > 2.0), z.map((v) => v < 1.0), z.map((v) => v < 1.0), { enterPersist: 1, exitPersist: 2 });
}

/** riskgate_inputs.f_conditions: risk-off on heavy net redemptions: enter z < -1.5, release z > -0.5, normalise z > -1.0. */
export function gateF(close: Series, z: Series): GateMachineSeries {
  return gateMachine(close, z.map((v) => v < -1.5), z.map((v) => v > -0.5), z.map((v) => v > -1.0), { enterPersist: 1, exitPersist: 2 });
}

/** Candidate B (regime_gate_shortlist.gate_conds "B"): enter VIX/VIX3M > 1 (1 close), release < 1 (2 closes), normalise < 1. */
export function gateB(close: Series, ratio: Series): GateMachineSeries {
  return gateMachine(close, ratio.map((v) => v > 1.0), ratio.map((v) => v < 1.0), ratio.map((v) => v < 1.0), { enterPersist: 1, exitPersist: 2 });
}

export interface Navhist {
  /** Observation dates ascending (YYYY-MM-DD); value arrays aligned, NaN where the file has no number. */
  date: string[];
  nav: Series;
  shares: Series;
  tna: Series;
}

/**
 * riskgate_inputs.net_creation_flow: h-session net creation flow of an ETF as a fraction of its assets,
 * sum over the window of (shares_i - shares_{i-1}) * NAV_i divided by total net assets at the start of the window, lagged `pubLag`
 * sessions. Each leg is forward-filled (limit 3 rows of the union index) onto `idx`, the SPY calendar.
 */
export function netCreationFlow(idx: string[], nav: Navhist, h = 20, pubLag = 1): Series {
  const sh = ffillOnto(idx, nav.date, nav.shares, 3);
  const px = ffillOnto(idx, nav.date, nav.nav, 3);
  const tna = ffillOnto(idx, nav.date, nav.tna, 3);
  const usd = sh.map((v, t) => (t >= 1 ? (v - sh[t - 1]) * px[t] : NaN));
  const flow = rollSum(usd, h).map((v, t) => v / (t >= h ? tna[t - h] : NaN));
  return shift(flow, pubLag);
}

/** riskgate_inputs.drawdown: fraction below the trailing `win`-session closing high (min_periods 1), >= 0. */
export function drawdown(close: Series, win = 252): Series {
  return close.map((v, t) => {
    let hi = -Infinity;
    for (let k = Math.max(0, t - win + 1); k <= t; k++) if (!Number.isNaN(close[k]) && close[k] > hi) hi = close[k];
    return hi === -Infinity ? NaN : 1.0 - v / hi;
  });
}
