// Pure TypeScript port of the two trend gates (E3, X100a-M10) and the SPY momentum state (M_mkt).
// Ported unchanged from the reference implementation's TypeScript gate, which is parity-pinned bit-for-bit against the Python backtest
// (backtest/src/backtest/regime.py and momentum.py) by the private market-regime-golden.json fixture.
//
//   E3        entry_mode "ema", release_mode "ema_extra", normal_mode "sma", reentry_rule "lower_low"
//   X100a-M10 entry_mode "px_ema_pure" (EMA100), release_mode "px_ema" (EMA10), normal_mode "px_ema", "lower_low"
//   M_mkt     Wilder RSI14 + ROC20 state
//
// Internal state names stay NORMAL / CORRECTION / RECOVERING (the backtest vocabulary); labels.ts maps them to
// RISK_ON / RISK_OFF / RISK_ON_STAGED at the panel boundary. Every value on day t uses closes up to and including day t.
// If you change anything here you MUST regenerate or re-verify the golden fixtures (see CLAUDE.md, "Parity fixtures").

export type RegimeState = "NORMAL" | "CORRECTION" | "RECOVERING";
export type MomentumState = "NEGATIVE" | "NEUTRAL" | "TURNING" | "POSITIVE";

export const SPY = "SPY";
export const SECTOR_ETFS = ["XLK", "XLF", "XLV", "XLY", "XLP", "XLE", "XLI", "XLB", "XLU", "XLRE", "XLC"] as const;
export const REGIME_SYMBOLS = [SPY, ...SECTOR_ETFS] as const;

/**
 * Bars needed before the latest-day state equals a full-history replay. Measured (backtest/scripts/export_regime_fixture.py
 * --warmup, SPY 2005-2025, every 3rd end date from 2007, E3 + X100a-M10 + M_mkt): a cold replay over the last 260 bars differs
 * from the full replay on some end dates, 400 bars did not. The structural floor is 252 (high window) + 20 (vol window); the
 * EMA100 / Wilder RSI tails are < 1e-6 after 400 bars; the rest is state-machine memory (RECOVERING's prior-low), bounded in
 * this history. We require 500 and fetch more (FETCH_BARS).
 */
export const WARMUP_BARS = 500;
/** What the CLI fetches per symbol: comfortably more than WARMUP_BARS (trading days; the fetch window adds calendar slack). */
export const FETCH_BARS = 800;

// ---------------------------------------------------------------------------------------------------------------------
// parameters (the subset of backtest RegimeParams that matters, with the study's defaults)
// ---------------------------------------------------------------------------------------------------------------------
export interface GateParams {
  name: string;
  entry: { kind: "ema"; fast: number; slow: number } | { kind: "px_ema_pure"; span: number };
  release: { kind: "ema_extra" } | { kind: "px_ema"; span: number };
  normal: { kind: "sma" } | { kind: "px_ema"; span: number };
}

/** Fixed (non-swept) constants shared by both gates: RegimeParams defaults. */
export const C = {
  smaN: 50,
  smaShort: 20,
  highWin: 252,
  ddEntry: 0.06,
  volWin: 20,
  volShort: 10,
  volAbs: 0.22,
  volRel: 1.5,
  volMedWin: 252,
  volMedMin: 126,
  breadthMinBars: 50,
  breadthLow: 3 / 11,
  breadthHigh: 7 / 11,
  thrustWindow: 10,
  enterPersist: 2,
  exitPersist: 2,
  exitK: 2,
  volContractRatio: 0.75,
  higherLowDays: 5,
  maxDeferral: 20,
  emaRelFast: 8,
  emaRelSlow: 21,
  eps: 1e-9,
} as const;

export const E3_PARAMS: GateParams = {
  name: "E3",
  entry: { kind: "ema", fast: 20, slow: 50 },
  release: { kind: "ema_extra" },
  normal: { kind: "sma" },
};
export const X100_PARAMS: GateParams = {
  name: "X100a-M10",
  entry: { kind: "px_ema_pure", span: 100 },
  release: { kind: "px_ema", span: 10 },
  normal: { kind: "px_ema", span: 100 },
};

// ---------------------------------------------------------------------------------------------------------------------
// input
// ---------------------------------------------------------------------------------------------------------------------
/** A daily bar reduced to what the core needs: ISO timestamp or date in `t`, close in `c`. */
export interface Bar {
  t: string;
  c: number;
}

export interface RegimeInput {
  /** ISO dates (YYYY-MM-DD), ascending, one per SPY session. */
  dates: string[];
  /** SPY (split/dividend-adjusted) closes, aligned to `dates`. */
  spy: number[];
  /** Sector-ETF closes aligned to `dates`; null where the ETF has no bar that day (before its listing, or missing). */
  sectors: Record<string, (number | null)[]>;
}

/** Build a RegimeInput from per-symbol daily bars. Sector bars on dates SPY lacks are dropped; SPY dates drive the index. */
export function alignBars(bars: Record<string, Bar[]>): RegimeInput {
  const day = (b: Bar) => b.t.slice(0, 10);
  const spyBars = bars[SPY] ?? [];
  const seen = new Set<string>();
  const dates: string[] = [];
  const spy: number[] = [];
  for (const b of [...spyBars].sort((a, c) => (day(a) < day(c) ? -1 : 1))) {
    const d = day(b);
    if (seen.has(d)) continue;
    seen.add(d);
    dates.push(d);
    spy.push(b.c);
  }
  const sectors: Record<string, (number | null)[]> = {};
  for (const sym of SECTOR_ETFS) {
    const m = new Map((bars[sym] ?? []).map((b) => [day(b), b.c] as const));
    sectors[sym] = dates.map((d) => (m.has(d) ? m.get(d)! : null));
  }
  return { dates, spy, sectors };
}

// ---------------------------------------------------------------------------------------------------------------------
// numeric helpers (pandas semantics: NaN-skipping windows, min_periods)
// ---------------------------------------------------------------------------------------------------------------------
type Series = number[]; // NaN = missing

function rolling(x: Series, win: number, minPeriods: number, f: (vals: number[]) => number): Series {
  const out = new Array<number>(x.length).fill(NaN);
  for (let t = 0; t < x.length; t++) {
    const vals: number[] = [];
    for (let k = Math.max(0, t - win + 1); k <= t; k++) if (!Number.isNaN(x[k])) vals.push(x[k]);
    if (vals.length >= minPeriods) out[t] = f(vals);
  }
  return out;
}
const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
const std1 = (v: number[]) => {
  const m = mean(v);
  return Math.sqrt(v.reduce((a, b) => a + (b - m) * (b - m), 0) / (v.length - 1));
};
const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  const h = s.length >> 1;
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
};
const rollMean = (x: Series, w: number) => rolling(x, w, w, mean);
const rollMax = (x: Series, w: number) => rolling(x, w, w, (v) => Math.max(...v));

/** pandas ewm(span=n, adjust=False, min_periods=n).mean(): seeded with x[0], NaN until n observations. */
export function ema(x: Series, n: number): Series {
  const a = 2 / (n + 1);
  const out = new Array<number>(x.length).fill(NaN);
  let y = NaN;
  let count = 0;
  for (let t = 0; t < x.length; t++) {
    if (Number.isNaN(x[t])) continue; // inputs are NaN-free closes; kept for safety
    y = count === 0 ? x[t] : (1 - a) * y + a * x[t];
    count++;
    if (count >= n) out[t] = y;
  }
  return out;
}

/** Wilder RSI exactly as backtest momentum.wilder_rsi: SMA seed over the first n changes, then (prev*(n-1)+x)/n. */
export function wilderRsi(c: Series, n = 14): Series {
  const out = new Array<number>(c.length).fill(NaN);
  if (c.length <= n) return out;
  const d = c.slice(1).map((v, i) => v - c[i]);
  const gain = d.map((v) => (v > 0 ? v : 0));
  const loss = d.map((v) => (v < 0 ? -v : 0));
  let ag = mean(gain.slice(0, n));
  let al = mean(loss.slice(0, n));
  const rsi = (a: number, b: number) => (b === 0 ? (a > 0 ? 100 : 50) : 100 - 100 / (1 + a / b));
  out[n] = rsi(ag, al);
  for (let k = n; k < d.length; k++) {
    ag = (ag * (n - 1) + gain[k]) / n;
    al = (al * (n - 1) + loss[k]) / n;
    out[k + 1] = rsi(ag, al);
  }
  return out;
}

// M_mkt thresholds (momentum.py, pre-registered)
const NEG_RSI = 40;
const POS_RSI = 50;
const TURN_LOW = 35;
const TURN_WIN = 20;
const ROC_N = 20;
const MOM_EPS = 1e-12;

export interface MomentumSeries {
  rsi14: Series;
  roc20: Series;
  state: MomentumState[];
}

export function marketMomentum(c: Series): MomentumSeries {
  const rsi = wilderRsi(c, 14);
  const roc = c.map((v, t) => (t >= ROC_N ? v / c[t - ROC_N] - 1 : NaN));
  const rmin = rolling(rsi, TURN_WIN, 1, (v) => Math.min(...v));
  const state = c.map((_, t): MomentumState => {
    const neg = rsi[t] < NEG_RSI && roc[t] < 0;
    const turning = rsi[t] >= POS_RSI - MOM_EPS && rmin[t] < TURN_LOW;
    const pos = rsi[t] >= POS_RSI - MOM_EPS && roc[t] > 0 && !turning;
    return neg ? "NEGATIVE" : turning ? "TURNING" : pos ? "POSITIVE" : "NEUTRAL";
  });
  return { rsi14: rsi, roc20: roc, state };
}

// ---------------------------------------------------------------------------------------------------------------------
// shared indicators
// ---------------------------------------------------------------------------------------------------------------------
export interface Indicators {
  dates: string[];
  c: Series;
  sma50: Series;
  sma20: Series;
  dd: Series;
  ddOk: boolean[];
  vol20: Series;
  vol10: Series;
  volatile: boolean[];
  breadth50: Series;
  breadth20: Series;
  /** Number of sector ETFs above their SMA50 / SMA20 and the number with >= 50 bars (the denominator), per day. */
  above50: number[];
  above20: number[];
  avail: number[];
  selling: boolean[];
  thrust: boolean[];
  ema: Record<number, Series>;
  momentum: MomentumSeries;
  sectorsMissingLast: string[];
}

export function computeIndicators(input: RegimeInput): Indicators {
  const n = input.spy.length;
  if (input.dates.length !== n) throw new Error("dates and spy length differ");
  const c = input.spy;
  const sma50 = rollMean(c, C.smaN);
  const sma20 = rollMean(c, C.smaShort);
  const hi = rollMax(c, C.highWin);
  const dd = c.map((v, t) => 1 - v / hi[t]);
  const ddOk = dd.map((v) => v >= C.ddEntry - C.eps); // NaN -> false

  const lr = c.map((v, t) => (t === 0 ? NaN : Math.log(v) - Math.log(c[t - 1])));
  const ann = Math.sqrt(252);
  const vol20 = rolling(lr, C.volWin, C.volWin, std1).map((v) => v * ann);
  const vol10 = rolling(lr, C.volShort, C.volShort, std1).map((v) => v * ann);
  const volMed = rolling(vol20, C.volMedWin, C.volMedMin, median);
  const volatile = vol20.map((v, t) => v >= C.volAbs || v >= C.volRel * volMed[t]);

  // breadth: denominator = ETFs with >= 50 bars that day
  const a50 = new Array<number>(n).fill(0);
  const a20 = new Array<number>(n).fill(0);
  const avail = new Array<number>(n).fill(0);
  const missingLast: string[] = [];
  for (const sym of SECTOR_ETFS) {
    const raw = input.sectors[sym];
    if (!raw) throw new Error(`missing sector series ${sym}`);
    if (raw.length !== n) throw new Error(`sector ${sym} length ${raw.length} != ${n}`);
    const s = raw.map((v) => (v === null || v === undefined ? NaN : v));
    if (Number.isNaN(s[n - 1])) missingLast.push(sym);
    const s50 = rollMean(s, C.smaN);
    const s20 = rollMean(s, C.smaShort);
    let nbars = 0;
    for (let t = 0; t < n; t++) {
      if (!Number.isNaN(s[t])) nbars++;
      if (nbars >= C.breadthMinBars && !Number.isNaN(s[t])) {
        avail[t]++;
        if (s[t] > s50[t]) a50[t]++;
        if (s[t] > s20[t]) a20[t]++;
      }
    }
  }
  const breadth50 = a50.map((a, t) => (avail[t] > 0 ? a / avail[t] : NaN));
  const breadth20 = a20.map((a, t) => (avail[t] > 0 ? a / avail[t] : NaN));
  const selling = breadth50.map((b) => b <= C.breadthLow + C.eps);
  const priorMin = rolling(breadth20, C.thrustWindow + 1, 1, (v) => Math.min(...v));
  const thrust = breadth20.map((b, t) => b >= C.breadthHigh - C.eps && priorMin[t] <= C.breadthLow + C.eps);

  const spans = new Set<number>([20, 50, C.emaRelFast, C.emaRelSlow, 100, 10]);
  const emas: Record<number, Series> = {};
  for (const sp of spans) emas[sp] = ema(c, sp);

  return {
    dates: input.dates, c, sma50, sma20, dd, ddOk, vol20, vol10, volatile, breadth50, breadth20, above50: a50, above20: a20, avail, selling, thrust,
    ema: emas, momentum: marketMomentum(c), sectorsMissingLast: missingLast,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// the gate state machine (regime.py compute_regime main loop, restricted to the modes above)
// ---------------------------------------------------------------------------------------------------------------------
export interface GateSeries {
  name: string;
  state: RegimeState[];
  /** Release path ON THE RELEASE DAY only ("" otherwise), exactly as regime.py's exit_path. */
  exit_path: string[];
  half_lot: boolean[];
  episode: number[];
  /** Consecutive CORRECTION closes including today (entry day = 1); 0 outside CORRECTION. */
  days_in_correction: number[];
  enter_cond: boolean[];
  enter_streak: number[];
  exit_streak: number[];
  /** E3's four release signals (vol-contraction, higher-low, breadth-thrust, EMA8>EMA21 & close>EMA21); only meaningful in CORRECTION. */
  sig_a: boolean[];
  sig_b: boolean[];
  sig_c: boolean[];
  sig_d: boolean[];
  /** Carried release path: how the current RECOVERING spell began ("" when not RECOVERING). */
  released_via: string[];
}

export function runGate(ind: Indicators, p: GateParams): GateSeries {
  const n = ind.c.length;
  const c = ind.c;
  const E = ind.ema;

  const emaRF = E[C.emaRelFast];
  const emaRS = E[C.emaRelSlow];
  const sigD = c.map((v, t) => emaRF[t] > emaRS[t] && v > emaRS[t]);

  let enterCond: boolean[];
  if (p.entry.kind === "ema") {
    const f = E[p.entry.fast];
    const s = E[p.entry.slow];
    enterCond = c.map((v, t) => v < s[t] && f[t] < s[t] && ind.ddOk[t] && (ind.volatile[t] || ind.selling[t]));
  } else {
    const e = E[p.entry.span];
    enterCond = c.map((v, t) => v < e[t] && ind.ddOk[t]);
  }
  const pxRel = p.release.kind === "px_ema" ? E[p.release.span] : null;
  const normalPx = p.normal.kind === "px_ema" ? E[p.normal.span] : null;

  const out: GateSeries = {
    name: p.name,
    state: new Array<RegimeState>(n), exit_path: new Array<string>(n).fill(""), half_lot: new Array<boolean>(n).fill(false),
    episode: new Array<number>(n).fill(0), days_in_correction: new Array<number>(n).fill(0), enter_cond: enterCond,
    enter_streak: new Array<number>(n).fill(0), exit_streak: new Array<number>(n).fill(0),
    sig_a: new Array<boolean>(n).fill(false), sig_b: new Array<boolean>(n).fill(false),
    sig_c: new Array<boolean>(n).fill(false), sig_d: new Array<boolean>(n).fill(false),
    released_via: new Array<string>(n).fill(""),
  };

  let st: RegimeState = "NORMAL";
  let enterStreak = 0;
  let exitStreak = 0;
  let inDays = 0;
  let low = Infinity;
  let lowI = 0;
  let maxvol = 0;
  let hl = false;
  let ep = 0;
  let via = "";
  for (let t = 0; t < n; t++) {
    enterStreak = enterCond[t] ? enterStreak + 1 : 0;
    if (st === "CORRECTION") {
      inDays++;
      if (c[t] < low) {
        low = c[t];
        lowI = t;
      }
      if (!Number.isNaN(ind.vol20[t])) maxvol = Math.max(maxvol, ind.vol20[t]);
      const a = ind.vol10[t] < ind.vol20[t] && ind.vol20[t] <= C.volContractRatio * maxvol;
      const b = t - lowI >= C.higherLowDays && c[t] > ind.sma20[t];
      const cc = ind.thrust[t];
      const d = sigD[t];
      out.sig_a[t] = a;
      out.sig_b[t] = b;
      out.sig_c[t] = cc;
      out.sig_d[t] = d;
      let ok: boolean;
      let path: string;
      if (p.release.kind === "ema_extra") {
        ok = Number(a) + Number(b) + Number(cc) + Number(d) >= C.exitK;
        path = d ? "EMA_CONFIRMED" : "SIGNALS";
      } else {
        ok = pxRel![t] < c[t] && t - lowI >= C.higherLowDays;
        path = "PX_EMA";
      }
      exitStreak = ok ? exitStreak + 1 : 0;
      if (exitStreak >= C.exitPersist) {
        st = "RECOVERING";
        out.exit_path[t] = path;
        via = path;
        hl = false;
      } else if (inDays >= C.maxDeferral) {
        st = "RECOVERING";
        out.exit_path[t] = "TIME_RELEASE";
        via = "TIME_RELEASE";
        hl = true;
      }
    } else {
      let canEnter = enterStreak >= C.enterPersist; // reentry_lockout is 0 in both gates
      if (canEnter && st === "RECOVERING" && !(c[t] < low)) canEnter = false; // reentry_rule "lower_low"
      if (canEnter) {
        st = "CORRECTION";
        ep++;
        inDays = 0;
        low = c[t];
        lowI = t;
        maxvol = Number.isNaN(ind.vol20[t]) ? 0 : ind.vol20[t];
        exitStreak = 0;
        hl = false;
        via = "";
      } else if (
        st === "RECOVERING" &&
        (normalPx ? c[t] > normalPx[t] : c[t] > ind.sma50[t])
      ) {
        st = "NORMAL";
        hl = false;
        via = "";
      }
    }
    out.state[t] = st;
    out.half_lot[t] = hl && st === "RECOVERING";
    out.episode[t] = st === "CORRECTION" ? ep : 0;
    out.days_in_correction[t] = st === "CORRECTION" ? inDays + 1 : 0;
    out.enter_streak[t] = enterStreak;
    out.exit_streak[t] = st === "CORRECTION" ? exitStreak : 0;
    out.released_via[t] = st === "RECOVERING" ? via : "";
  }
  return out;
}


// ---------------------------------------------------------------------------------------------------------------------
// run-length helper and snapshot of the latest day
// ---------------------------------------------------------------------------------------------------------------------
/** Consecutive sessions, ending at index `t`, for which `state` has held its value at `t` (1 on the day a state begins). */
export function daysInState<T>(state: readonly T[], t: number): number {
  let k = 1;
  while (t - k >= 0 && state[t - k] === state[t]) k++;
  return k;
}

export interface GateSnapshot {
  name: string;
  state: RegimeState;
  /** Raw regime.py exit_path: non-empty only on the release day. */
  exit_path: string;
  /** How the current RECOVERING spell began (EMA_CONFIRMED / SIGNALS / PX_EMA / TIME_RELEASE); "" otherwise. */
  released_via: string;
  half_lot: boolean;
  /** Consecutive closes the gate has been in its current state (1 on the first day). */
  days_in_state: number;
  /** Consecutive CORRECTION (risk-off) closes including today; 0 outside CORRECTION. */
  days_in_correction: number;
  episode: number;
  signals: Record<string, boolean | number>;
}

export interface RegimeSnapshot {
  as_of: string;
  bars: number;
  warmup_ok: boolean;
  e3: GateSnapshot;
  x100: GateSnapshot;
  momentum: { state: MomentumState; rsi14: number | null; roc20: number | null };
  levels: {
    spy_close: number;
    ema100: number | null;
    ema10: number | null;
    ema50: number | null;
    ema20: number | null;
    sma50: number | null;
    sma20: number | null;
    dd_from_252d_high: number | null;
    vol20: number | null;
    breadth50: number | null;
    breadth20: number | null;
  };
  breadth: { above_sma50: number; above_sma20: number; of: number };
  sectors_missing: string[];
}

const num = (v: number): number | null => (Number.isFinite(v) ? v : null);

export function gateSnap(ind: Indicators, g: GateSeries, t: number): GateSnapshot {
  const signals: Record<string, boolean | number> = {
    entry_signal: g.enter_cond[t],
    enter_streak: g.enter_streak[t],
    exit_streak: g.exit_streak[t],
    trend_vol_or_breadth: ind.volatile[t] || ind.selling[t],
    volatile: ind.volatile[t],
    selling_pressure: ind.selling[t],
  };
  if (g.name === "E3") {
    Object.assign(signals, { exit_vol_contract: g.sig_a[t], exit_higher_low: g.sig_b[t], exit_breadth_thrust: g.sig_c[t], exit_ema_cross: g.sig_d[t] });
  }
  return {
    name: g.name, state: g.state[t], exit_path: g.exit_path[t], released_via: g.released_via[t], half_lot: g.half_lot[t],
    days_in_state: daysInState(g.state, t), days_in_correction: g.days_in_correction[t], episode: g.episode[t], signals,
  };
}

export interface RegimeSeries {
  ind: Indicators;
  e3: GateSeries;
  x100: GateSeries;
}

export function computeRegimeSeries(input: RegimeInput): RegimeSeries {
  const ind = computeIndicators(input);
  return { ind, e3: runGate(ind, E3_PARAMS), x100: runGate(ind, X100_PARAMS) };
}

/** Latest-day regime. Needs at least WARMUP_BARS of history, otherwise the state may differ from a full replay (throws). */
export function latestRegime(input: RegimeInput, opts: { minBars?: number } = {}): RegimeSnapshot {
  const need = opts.minBars ?? WARMUP_BARS;
  if (input.spy.length < need) throw new Error(`need >= ${need} SPY bars for a warmed-up regime, got ${input.spy.length}`);
  const { ind, e3, x100 } = computeRegimeSeries(input);
  const t = input.spy.length - 1;
  const m = ind.momentum;
  return {
    as_of: input.dates[t],
    bars: input.spy.length,
    warmup_ok: input.spy.length >= WARMUP_BARS,
    e3: gateSnap(ind, e3, t),
    x100: gateSnap(ind, x100, t),
    momentum: { state: m.state[t], rsi14: num(m.rsi14[t]), roc20: num(m.roc20[t]) },
    levels: {
      spy_close: ind.c[t],
      ema100: num(ind.ema[100][t]),
      ema10: num(ind.ema[10][t]),
      ema50: num(ind.ema[50][t]),
      ema20: num(ind.ema[20][t]),
      sma50: num(ind.sma50[t]),
      sma20: num(ind.sma20[t]),
      dd_from_252d_high: num(ind.dd[t]),
      vol20: num(ind.vol20[t]),
      breadth50: num(ind.breadth50[t]),
      breadth20: num(ind.breadth20[t]),
    },
    breadth: { above_sma50: ind.above50[t], above_sma20: ind.above20[t], of: ind.avail[t] },
    sectors_missing: ind.sectorsMissingLast,
  };
}
