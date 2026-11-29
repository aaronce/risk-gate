// Context fields and the research-shortlist gates: A vol-scaled lot multipliers (A1 / A2) and credit gates C (BAA10Y z) and C-h (HYG/IEF).
// Pure TypeScript port of backtest/src/backtest/candidates.py, ported unchanged from the reference implementation's TypeScript port
// (parity-pinned by the private market-regime-context-golden.json fixture). Study: backtest/reports/regime_gate_study.md, section
// "Research shortlist backtest (A vol-scaled lots, B VIX term structure, C credit)".
//
//   A1 / A2   mult = min(1, target / vol): vol = rv21 (A1) or downside vol (A2); target = EXPANDING median of the same vol series
//             (>= 252 valid observations; before that, or when vol is 0, mult = 1.0)
//   C         BAA10Y z-score (252d mean; sd of 252-day changes, "horizon" reading) -> gate_machine: enter z > 1 (1 close), release
//             z < 0.5 (2 closes), normalise z < 1, 20-session time cap with a half lot, lower_low re-entry
//   C-h       HYG/IEF below its 50-day SMA: enter (1 close), release above (2 closes), normalise above
//
// The expanding median needs long history: Alpaca's daily SPY history starts in 2016, the backtest's in 2005, so the operator-provided 2005-2016
// prefix (stored under config:vol-prefix, see README: Volatility prefix) is spliced in front of the live bars (splicePrefix), rescaled at the first common date.
// If you change anything here you MUST re-verify the golden fixtures (see CLAUDE.md, "Parity fixtures").
import { toRiskState, type RiskState } from "./labels.ts";

export type GateState = "NORMAL" | "CORRECTION" | "RECOVERING";
type Series = number[]; // NaN = missing

export const SQRT252 = Math.sqrt(252);
export const VOL_MIN_HIST = 252;
export const BAA_WIN = 252;
export const FFILL_LIMIT = 5;

// ---------------------------------------------------------------------------------------------------------------------
// numeric helpers (pandas semantics)
// ---------------------------------------------------------------------------------------------------------------------
export const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
export const std1 = (v: number[]) => {
  const m = mean(v);
  return Math.sqrt(v.reduce((a, b) => a + (b - m) * (b - m), 0) / (v.length - 1));
};

/** pandas rolling(win, min_periods=win): NaN unless every value in the window is present; windowed over rows, NaN-skipping count. */
export function rollingFull(x: Series, win: number, f: (vals: number[]) => number): Series {
  const out = new Array<number>(x.length).fill(NaN);
  for (let t = win - 1; t < x.length; t++) {
    const vals: number[] = [];
    for (let k = t - win + 1; k <= t; k++) if (!Number.isNaN(x[k])) vals.push(x[k]);
    if (vals.length >= win) out[t] = f(vals);
  }
  return out;
}

const logReturns = (close: Series): Series => close.map((v, t) => (t === 0 ? NaN : Math.log(v) - Math.log(close[t - 1])));

/** candidates.rv21: sqrt(252) * sample stdev of the last 21 daily log returns. */
export function rv21(close: Series): Series {
  return rollingFull(logReturns(close), 21, std1).map((v) => v * SQRT252);
}

/** candidates.downside_vol21: sqrt(252 * mean(min(r, 0)^2)) over the last 21 daily log returns. */
export function downsideVol21(close: Series): Series {
  const sq = logReturns(close).map((r) => (Number.isNaN(r) ? NaN : Math.min(r, 0) ** 2));
  return rollingFull(sq, 21, mean).map((v) => Math.sqrt(252 * v));
}

/** pandas expanding(min_periods=minHist).median(): NaN until `minHist` non-NaN values have been seen. */
export function expandingMedian(x: Series, minHist = VOL_MIN_HIST): Series {
  const sorted: number[] = [];
  const out = new Array<number>(x.length).fill(NaN);
  for (let t = 0; t < x.length; t++) {
    if (!Number.isNaN(x[t])) {
      let lo = 0;
      let hi = sorted.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (sorted[mid] < x[t]) lo = mid + 1;
        else hi = mid;
      }
      sorted.splice(lo, 0, x[t]);
    }
    if (sorted.length >= minHist) {
      const h = sorted.length >> 1;
      out[t] = sorted.length % 2 ? sorted[h] : (sorted[h - 1] + sorted[h]) / 2;
    }
  }
  return out;
}

export interface VolMultSeries {
  vol: Series;
  target: Series;
  mult: Series;
}

/** candidates.vol_mult (floor 0): undefined warm-up or zero vol -> 1.0 (full lot). */
export function volMult(close: Series, kind: "total" | "downside", minHist = VOL_MIN_HIST): VolMultSeries {
  const vol = kind === "total" ? rv21(close) : downsideVol21(close);
  const target = expandingMedian(vol, minHist);
  const mult = vol.map((v, t) => {
    if (!(v > 0) || Number.isNaN(target[t])) return 1.0;
    return Math.min(1, target[t] / v);
  });
  return { vol, target, mult };
}

/** candidates.baa_z mode "horizon": z = (x - mean of last 252 obs) / sd of the last 252 252-observation changes (needs 504 obs). */
export function baaZ(x: Series, win = BAA_WIN): Series {
  const m = rollingFull(x, win, mean);
  const ch = x.map((v, t) => (t >= win ? v - x[t - win] : NaN));
  const sd = rollingFull(ch, win, std1);
  return x.map((v, t) => (sd[t] > 0 ? (v - m[t]) / sd[t] : NaN));
}

/**
 * pandas `s.reindex(idx.union(s.index)).ffill(limit=5).reindex(idx)`: `obsDates`/`obsValues` are the observations (dates ascending),
 * `idx` the target calendar. The limit counts ROWS of the union index (as pandas does), not sessions.
 */
export function ffillOnto(idx: string[], obsDates: string[], obsValues: number[], limit = FFILL_LIMIT): Series {
  const obs = new Map<string, number>();
  obsDates.forEach((d, i) => obs.set(d, obsValues[i]));
  const union = [...new Set([...idx, ...obsDates])].sort();
  const filled = new Map<string, number>();
  let last = NaN;
  let run = 0;
  for (const d of union) {
    if (obs.has(d)) {
      last = obs.get(d)!;
      run = 0;
      filled.set(d, last);
    } else if (!Number.isNaN(last) && run < limit) {
      run++;
      filled.set(d, last);
    } else {
      run++; // beyond the limit pandas leaves NaN; the run keeps growing
      filled.set(d, NaN);
    }
  }
  return idx.map((d) => filled.get(d) ?? NaN);
}

// ---------------------------------------------------------------------------------------------------------------------
// candidates.gate_machine (enter_persist, exit_persist, max_deferral 20, lower_low)
// ---------------------------------------------------------------------------------------------------------------------
export interface GateMachineSeries {
  state: GateState[];
  half: boolean[];
  path: string[];
  episode: number[];
}

export function gateMachine(
  close: Series, enter: boolean[], release: boolean[], normal: boolean[],
  opts: { enterPersist?: number; exitPersist?: number; maxDeferral?: number } = {},
): GateMachineSeries {
  const enterPersist = opts.enterPersist ?? 1;
  const exitPersist = opts.exitPersist ?? 2;
  const maxDeferral = opts.maxDeferral ?? 20;
  const n = close.length;
  const out: GateMachineSeries = {
    state: new Array<GateState>(n), half: new Array<boolean>(n).fill(false), path: new Array<string>(n).fill(""), episode: new Array<number>(n).fill(0),
  };
  let st: GateState = "NORMAL";
  let enterStreak = 0;
  let exitStreak = 0;
  let inDays = 0;
  let ep = 0;
  let low = Infinity;
  let hl = false;
  for (let t = 0; t < n; t++) {
    enterStreak = enter[t] ? enterStreak + 1 : 0;
    if (st === "CORRECTION") {
      inDays++;
      if (close[t] < low) low = close[t];
      exitStreak = release[t] ? exitStreak + 1 : 0;
      if (exitStreak >= exitPersist) {
        st = "RECOVERING";
        out.path[t] = "SIGNALS";
        hl = false;
      } else if (inDays >= maxDeferral) {
        st = "RECOVERING";
        out.path[t] = "TIME_RELEASE";
        hl = true;
      }
    } else {
      let canEnter = enterStreak >= enterPersist;
      if (canEnter && st === "RECOVERING" && !(close[t] < low)) canEnter = false; // lower_low
      if (canEnter) {
        st = "CORRECTION";
        ep++;
        inDays = 0;
        low = close[t];
        exitStreak = 0;
        hl = false;
      } else if (st === "RECOVERING" && normal[t]) {
        st = "NORMAL";
        hl = false;
      }
    }
    out.state[t] = st;
    out.half[t] = hl && st === "RECOVERING";
    out.episode[t] = st === "CORRECTION" ? ep : 0;
  }
  return out;
}

const gt = (a: number, b: number) => a > b; // NaN compares false, as np.nan_to_num(..., nan=0).astype(bool) does
const lt = (a: number, b: number) => a < b;

/** Gate C (BAA10Y z): enter z > 1, release z < 0.5, normal z < 1; persist 1 / 2. */
export function creditGateC(close: Series, z: Series): GateMachineSeries {
  return gateMachine(close, z.map((v) => gt(v, 1.0)), z.map((v) => lt(v, 0.5)), z.map((v) => lt(v, 1.0)), { enterPersist: 1, exitPersist: 2 });
}

/** HYG/IEF ratio on the SPY calendar and its 50-day SMA (NaN where either leg is missing). */
export function hygIefRatio(hyg: Series, ief: Series): { hi: Series; sma50: Series } {
  const hi = hyg.map((h, t) => h / ief[t]);
  return { hi, sma50: rollingFull(hi, 50, mean) };
}

/** Gate C-h: HYG/IEF below its 50-day SMA enters, above releases (2 closes) and normalises. */
export function creditGateCh(close: Series, hi: Series, sma50: Series): GateMachineSeries {
  return gateMachine(close, hi.map((v, t) => lt(v, sma50[t])), hi.map((v, t) => gt(v, sma50[t])), hi.map((v, t) => gt(v, sma50[t])), { enterPersist: 1, exitPersist: 2 });
}

// ---------------------------------------------------------------------------------------------------------------------
// snapshot of the latest day
// ---------------------------------------------------------------------------------------------------------------------
export interface CreditSnapshot {
  /** Latest BAA10Y observation (percent) carried onto the as_of date, and the date it was observed. */
  baa10y: number | null;
  baa10y_obs_date: string | null;
  z: number | null;
  /** Gate C state (RISK_ON / RISK_OFF / RISK_ON_STAGED; mapped from the core NORMAL / CORRECTION / RECOVERING at the boundary). */
  state: RiskState | null;
  risk_off: boolean | null;
  half_lot: boolean | null;
  hyg_ief_below_sma50: boolean | null;
  /** HYG/IEF adjusted-close ratio and its 50-day SMA on the as_of date. */
  hyg_ief_ratio: number | null;
  hyg_ief_sma50: number | null;
  /** Gate C-h state. */
  hyg_ief_state: RiskState | null;
}
export interface VolMultSnapshot {
  a1: number | null;
  a2: number | null;
  rv21: number | null;
  downside_vol21: number | null;
  target_rv21: number | null;
  target_downside_vol21: number | null;
  /** SPY closes behind the expanding median (prefix + live). */
  history_bars: number;
}
export interface ContextSnapshot {
  vol_mult: VolMultSnapshot | null;
  credit: CreditSnapshot | null;
  /** Anything that was unavailable or degraded; never empty when a block above is null. */
  notes: string[];
}

const fin = (v: number): number | null => (Number.isFinite(v) ? v : null);

/** Pure core: all inputs aligned to `dates` (SPY calendar). `baa` = FRED observations (dates ascending, '.' already dropped). */
export function computeContext(input: {
  dates: string[];
  spy: Series;
  hyg?: Series | null;
  ief?: Series | null;
  baa?: { date: string[]; value: number[] } | null;
}): ContextSnapshot {
  const notes: string[] = [];
  const n = input.dates.length;
  const t = n - 1;
  let vm: VolMultSnapshot | null = null;
  let credit: CreditSnapshot | null = null;
  if (n === 0) return { vol_mult: null, credit: null, notes: ["no SPY bars"] };

  try {
    const a1 = volMult(input.spy, "total");
    const a2 = volMult(input.spy, "downside");
    vm = {
      a1: fin(a1.mult[t]), a2: fin(a2.mult[t]), rv21: fin(a1.vol[t]), downside_vol21: fin(a2.vol[t]),
      target_rv21: fin(a1.target[t]), target_downside_vol21: fin(a2.target[t]), history_bars: n,
    };
    if (Number.isNaN(a1.target[t])) notes.push(`vol-mult: fewer than ${VOL_MIN_HIST} vol observations (${n} bars), multipliers default to 1.0`);
  } catch (err) {
    notes.push(`vol-mult unavailable: ${String((err as any)?.message ?? err)}`);
  }

  let z: number | null = null;
  let cState: GateState | null = null;
  let cHalf: boolean | null = null;
  let baaVal: number | null = null;
  let baaDate: string | null = null;
  if (input.baa && input.baa.value.length) {
    try {
      const zObs = baaZ(input.baa.value);
      const zSeries = ffillOnto(input.dates, input.baa.date, zObs);
      const xSeries = ffillOnto(input.dates, input.baa.date, input.baa.value);
      z = fin(zSeries[t]);
      baaVal = fin(xSeries[t]);
      for (let i = input.baa.date.length - 1; i >= 0; i--) {
        if (input.baa.date[i] <= input.dates[t]) {
          baaDate = input.baa.date[i];
          break;
        }
      }
      if (z === null) notes.push(`credit C: BAA10Y z undefined for ${input.dates[t]} (latest FRED observation ${baaDate ?? "none"}, need 504 observations and a value within ${FFILL_LIMIT} rows)`);
      else {
        const g = creditGateC(input.spy, zSeries);
        cState = g.state[t];
        cHalf = g.half[t];
      }
    } catch (err) {
      notes.push(`credit C unavailable: ${String((err as any)?.message ?? err)}`);
    }
  } else {
    notes.push("credit C unavailable: no BAA10Y observations (FRED fetch failed or empty)");
  }

  let below: boolean | null = null;
  let hiRatio: number | null = null;
  let hiSma: number | null = null;
  let chState: GateState | null = null;
  if (input.hyg && input.ief) {
    try {
      const { hi, sma50 } = hygIefRatio(input.hyg, input.ief);
      if (Number.isFinite(hi[t]) && Number.isFinite(sma50[t])) {
        below = hi[t] < sma50[t];
        hiRatio = hi[t];
        hiSma = sma50[t];
        chState = creditGateCh(input.spy, hi, sma50).state[t];
      } else {
        notes.push("credit C-h: HYG/IEF ratio or its 50-day SMA missing for as_of (series too short or a leg has no bar)");
      }
    } catch (err) {
      notes.push(`credit C-h unavailable: ${String((err as any)?.message ?? err)}`);
    }
  } else {
    notes.push("credit C-h unavailable: no HYG/IEF bars");
  }

  if (z !== null || baaVal !== null || below !== null) {
    credit = {
      baa10y: baaVal, baa10y_obs_date: baaDate, z, state: cState === null ? null : toRiskState(cState), risk_off: cState === null ? null : cState === "CORRECTION",
      half_lot: cHalf, hyg_ief_below_sma50: below, hyg_ief_ratio: hiRatio, hyg_ief_sma50: hiSma, hyg_ief_state: chState === null ? null : toRiskState(chState),
    };
  }
  return { vol_mult: vm, credit, notes };
}


// ---------------------------------------------------------------------------------------------------------------------
// vol prefix splice and FRED CSV
// ---------------------------------------------------------------------------------------------------------------------
export interface VolPrefix {
  dates: string[];
  close: number[];
}

/**
 * Splice the prefix in front of the live bars: prefix dates strictly before the first live date, rescaled by
 * live[first common date] / prefix[first common date] (a constant factor, so log returns across the join are exact). With no common
 * date the prefix cannot be anchored and is NOT used (returns spliced=false).
 */
export function splicePrefix(prefix: VolPrefix | null, live: { dates: string[]; close: number[] }): { dates: string[]; close: number[]; spliced: boolean } {
  if (!prefix || !live.dates.length) return { ...live, spliced: false };
  const pIdx = new Map(prefix.dates.map((d, i) => [d, i] as const));
  const k = live.dates.findIndex((d) => pIdx.has(d));
  if (k < 0) return { ...live, spliced: false };
  const common = live.dates[k];
  const scale = live.close[k] / prefix.close[pIdx.get(common)!];
  const head: number[] = [];
  const headDates: string[] = [];
  for (let i = 0; i < prefix.dates.length && prefix.dates[i] < live.dates[0]; i++) {
    headDates.push(prefix.dates[i]);
    head.push(prefix.close[i] * scale);
  }
  return { dates: [...headDates, ...live.dates], close: [...head, ...live.close], spliced: true };
}

/** FRED fredgraph.csv: header row, then `date,value`; '.' / blank values (holidays) are dropped, as candidates.read_fred(...).dropna(). */
export function parseFredCsv(text: string): { date: string[]; value: number[] } {
  const date: string[] = [];
  const value: number[] = [];
  for (const line of text.split(/\r?\n/).slice(1)) {
    const [d, v] = line.split(",");
    if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d) || v === undefined || v.trim() === "" || v.trim() === ".") continue;
    const x = Number(v);
    if (Number.isFinite(x)) {
      date.push(d);
      value.push(x);
    }
  }
  return { date, value };
}
