// Panel assembly: a bundle of daily series in, a versioned panel object out. Pure; no I/O, no clock (the caller passes `computedAt`).
//
// There is deliberately NO combined verdict anywhere in the output. Each indicator stands on its own with its raw values, a state where
// the indicator has a threshold rule, and a one-line evidence label from the backtests. A missing input makes the indicator `null` and adds
// an entry to `notes`; nothing is ever defaulted to risk-on.
import { computeContext, ffillOnto, splicePrefix, FFILL_LIMIT, type VolPrefix, type GateMachineSeries } from "./context.ts";
import { EVIDENCE } from "./evidence.ts";
import { drawdown, gateB, gateD1, gateF, maskGap, netCreationFlow, rollingZ, yieldShockZ, type Navhist } from "./extras.ts";
import { toRiskState, type RiskState } from "./labels.ts";
import {
  FETCH_BARS, SECTOR_ETFS, WARMUP_BARS, daysInState, latestRegime, type GateSnapshot, type MomentumState, type RegimeInput, type RegimeSnapshot,
} from "./regime.ts";

export const SCHEMA_VERSION = 1;

/** A dated series: ascending ISO dates (YYYY-MM-DD) and aligned numeric values. */
export interface DailySeries {
  date: string[];
  value: number[];
}

export interface SeriesBundle {
  /** SPY adjusted daily closes, ascending. Required: without it no panel can be built. */
  spy: DailySeries;
  /** The 11 sector SPDR ETFs' adjusted closes, keyed by symbol. A missing ETF makes breadth and the trend gates degrade (see notes). */
  sectors: Record<string, DailySeries | undefined>;
  hyg: DailySeries | null;
  ief: DailySeries | null;
  /** FRED VIXCLS / VXVCLS (the latest observation is normally one session behind SPY). */
  vix: DailySeries | null;
  vix3m: DailySeries | null;
  /** FRED BAA10Y observations (percent). */
  baa10y: DailySeries | null;
  /** 30-year Treasury par yield (percent), from the Treasury daily CSV. */
  dgs30: DailySeries | null;
  /** State Street SPY navhist (shares outstanding, NAV, total net assets), ascending by date. */
  navhist: Navhist | null;
  /** The SPY 2005-2016 prefix for the volatility multiplier's expanding median (operator-provided, not bundled); null withholds `volatility`. */
  volPrefix: VolPrefix | null;
  /** Fetch / parse problems already seen by the caller (adapters fail open); copied into the panel's notes. */
  notes?: string[];
}

export interface Indicator<V extends Record<string, unknown> = Record<string, unknown>> {
  /** Present only where the indicator has a threshold rule. RISK_ON / RISK_OFF / RISK_ON_STAGED, or the momentum words. */
  state?: RiskState | MomentumState | null;
  value: V;
  evidence: string;
  source: string[];
  /** The date of the newest observation this indicator used (may precede the panel's `as_of` for lagged feeds). */
  as_of: string;
}

export interface Panel {
  schema_version: 1;
  /** SPY's latest bar date: the session the panel describes. */
  as_of: string;
  computed_at: string;
  indicators: {
    e3_trend: Indicator | null;
    x100_trend: Indicator | null;
    momentum: Indicator | null;
    volatility: Indicator | null;
    breadth: Indicator | null;
    drawdown: Indicator | null;
    vix_term: Indicator | null;
    credit: Indicator | null;
    yield_30y: Indicator | null;
    spy_flows: Indicator | null;
  };
  /** Degraded or unavailable inputs, one line each. Never empty when an indicator above is null. */
  notes: string[];
}

const fin = (v: number | undefined): number | null => (v !== undefined && Number.isFinite(v) ? v : null);
const rnd = (v: number | null, dp = 6): number | null => (v === null ? null : Number(v.toFixed(dp)));

/** Map a series onto a calendar by exact date (NaN where absent): no forward fill (pandas reindex). */
function onCalendar(dates: string[], s: DailySeries | null | undefined): number[] | null {
  if (!s) return null;
  const m = new Map<string, number>();
  s.date.forEach((d, i) => m.set(d, s.value[i]));
  return dates.map((d) => (m.has(d) ? m.get(d)! : NaN));
}

/** Newest observation date at or before `asOf`. */
function lastObsDate(dates: string[], asOf: string): string | null {
  for (let i = dates.length - 1; i >= 0; i--) if (dates[i] <= asOf) return dates[i];
  return null;
}

function gateView(g: GateMachineSeries, t: number): { state: RiskState; half_lot: boolean; days_in_state: number; episode: number } {
  return { state: toRiskState(g.state[t]), half_lot: g.half[t], days_in_state: daysInState(g.state, t), episode: g.episode[t] };
}

function trendIndicator(snap: RegimeSnapshot, g: GateSnapshot, which: "e3" | "x100"): Indicator {
  const lv = snap.levels;
  const base = {
    half_lot: g.half_lot, days_in_state: g.days_in_state, days_in_risk_off: g.days_in_correction, episode: g.episode,
    exit_path: g.exit_path, released_via: g.released_via, spy_close: lv.spy_close,
  };
  const s = g.signals;
  const value =
    which === "e3"
      ? {
          ...base, ema20: rnd(lv.ema20), ema50: rnd(lv.ema50), sma50: rnd(lv.sma50), entry_signal: s.entry_signal, volatile: s.volatile,
          selling_pressure: s.selling_pressure,
          exit_signals: g.state === "CORRECTION"
            ? { vol_contract: s.exit_vol_contract, higher_low: s.exit_higher_low, breadth_thrust: s.exit_breadth_thrust, ema_cross: s.exit_ema_cross }
            : null,
        }
      : { ...base, ema100: rnd(lv.ema100), ema10: rnd(lv.ema10), entry_signal: s.entry_signal };
  return {
    state: toRiskState(g.state),
    value,
    evidence: which === "e3" ? EVIDENCE.e3_trend : EVIDENCE.x100_trend,
    source: ["Alpaca SPY daily bars (adjustment=all)", ...(which === "e3" ? ["Alpaca sector SPDR ETF daily bars (breadth)"] : [])],
    as_of: snap.as_of,
  };
}

export interface BuildOptions {
  /** ISO timestamp recorded as `computed_at`. */
  computedAt: string;
  /** Bars used for the trend gates; defaults to FETCH_BARS. */
  trendBars?: number;
}

/** Build the panel as of SPY's latest bar. Throws only when SPY itself is unusable. */
export function buildPanel(b: SeriesBundle, opts: BuildOptions): Panel {
  const notes: string[] = [...(b.notes ?? [])];
  const ind: Panel["indicators"] = {
    e3_trend: null, x100_trend: null, momentum: null, volatility: null, breadth: null, drawdown: null, vix_term: null, credit: null, yield_30y: null, spy_flows: null,
  };
  if (!b.spy || b.spy.date.length < 2) throw new Error("no SPY bars: cannot build a panel");
  const asOf = b.spy.date[b.spy.date.length - 1];

  // ---- trend gates, momentum, breadth, drawdown: live SPY + sector ETFs on the last `trendBars` sessions
  const nTrend = Math.min(opts.trendBars ?? FETCH_BARS, b.spy.date.length);
  const tDates = b.spy.date.slice(-nTrend);
  const tSpy = b.spy.value.slice(-nTrend);
  const missingSectors = SECTOR_ETFS.filter((s) => !b.sectors[s] || b.sectors[s]!.date.length === 0);
  let snap: RegimeSnapshot | null = null;
  if (missingSectors.length) {
    notes.push(`trend gates, momentum and breadth unavailable: no bars for sector ETF(s) ${missingSectors.join(", ")}`);
  } else if (nTrend < WARMUP_BARS) {
    notes.push(`trend gates unavailable: ${nTrend} SPY bars, need >= ${WARMUP_BARS} for a warmed-up state`);
  } else {
    try {
      const sectors: RegimeInput["sectors"] = {};
      for (const s of SECTOR_ETFS) sectors[s] = onCalendar(tDates, b.sectors[s]!)!.map((v) => (Number.isNaN(v) ? null : v));
      snap = latestRegime({ dates: tDates, spy: tSpy, sectors });
      if (snap.sectors_missing.length) notes.push(`sector ETF(s) without a bar on ${asOf}: ${snap.sectors_missing.join(", ")} (breadth denominator shrinks)`);
    } catch (err) {
      notes.push(`trend gates unavailable: ${String((err as Error)?.message ?? err)}`);
    }
  }
  if (snap) {
    ind.e3_trend = trendIndicator(snap, snap.e3, "e3");
    ind.x100_trend = trendIndicator(snap, snap.x100, "x100");
    ind.momentum = {
      state: snap.momentum.state,
      value: { rsi14: rnd(snap.momentum.rsi14), roc20: rnd(snap.momentum.roc20), spy_close: snap.levels.spy_close },
      evidence: EVIDENCE.momentum,
      source: ["Alpaca SPY daily bars (adjustment=all)"],
      as_of: snap.as_of,
    };
    const bd = snap.breadth;
    ind.breadth = {
      value: {
        above_sma50: bd.above_sma50, above_sma20: bd.above_sma20, of: bd.of,
        share_above_sma50: rnd(snap.levels.breadth50), share_above_sma20: rnd(snap.levels.breadth20),
        selling_pressure: snap.e3.signals.selling_pressure, // E3's entry input: <= 3 of 11 above SMA50
        breadth_thrust: snap.e3.signals.exit_breadth_thrust, // meaningful while E3 is risk-off; false otherwise
      },
      evidence: EVIDENCE.breadth,
      source: ["Alpaca sector SPDR ETF daily bars (adjustment=all)"],
      as_of: snap.as_of,
    };
  }
  {
    // drawdown needs only SPY itself
    const dd = drawdown(tSpy);
    const t = tSpy.length - 1;
    let hi = -Infinity;
    for (let k = Math.max(0, t - 251); k <= t; k++) hi = Math.max(hi, tSpy[k]);
    ind.drawdown = {
      value: { drawdown_252d: rnd(fin(dd[t])), high_252d: rnd(hi), spy_close: tSpy[t], beyond_entry_threshold: (dd[t] ?? 0) >= 0.06 - 1e-9 },
      evidence: EVIDENCE.drawdown,
      source: ["Alpaca SPY daily bars (adjustment=all)"],
      as_of: asOf,
    };
  }

  // ---- long calendar: the prefix spliced in front of the live SPY bars (as the reference implementation does)
  const sp = splicePrefix(b.volPrefix, { dates: b.spy.date, close: b.spy.value });
  if (b.volPrefix && !sp.spliced) notes.push("vol prefix not anchored (no common date with live SPY bars): expanding median uses live history only");
  // Without the prefix the volatility multipliers would be computed against a shorter-history median (a different number), so the indicator is
  // withheld rather than shown. The other indicators run on the live history exactly as before.
  if (!b.volPrefix) notes.push("volatility unavailable: volatility multipliers need the SPY history prefix; see README: Volatility prefix");
  const dates = sp.dates;
  const t = dates.length - 1;
  const hyg = onCalendar(dates, b.hyg);
  const ief = onCalendar(dates, b.ief);
  const ctx = computeContext({
    dates, spy: sp.close, hyg, ief,
    baa: b.baa10y ? { date: b.baa10y.date.filter((d) => d <= asOf), value: b.baa10y.value.filter((_, i) => b.baa10y!.date[i] <= asOf) } : null,
  });
  notes.push(...ctx.notes);

  if (ctx.vol_mult && b.volPrefix) {
    const v = ctx.vol_mult;
    ind.volatility = {
      value: {
        rv21: rnd(v.rv21), downside_vol21: rnd(v.downside_vol21), target_rv21: rnd(v.target_rv21), target_downside_vol21: rnd(v.target_downside_vol21),
        a1_mult: rnd(v.a1), a2_mult: rnd(v.a2), history_bars: v.history_bars,
      },
      evidence: EVIDENCE.volatility,
      source: ["Alpaca SPY daily bars (adjustment=all)", "SPY 2005-2016 history prefix (expanding-median target)"],
      as_of: asOf,
    };
  }
  if (ctx.credit) {
    const c = ctx.credit;
    const chOk = c.hyg_ief_state !== null;
    ind.credit = {
      state: c.state,
      value: {
        baa10y: rnd(c.baa10y), baa10y_obs_date: c.baa10y_obs_date, z: rnd(c.z), half_lot: c.half_lot,
        hyg_ief: chOk
          ? { ratio: rnd(c.hyg_ief_ratio), sma50: rnd(c.hyg_ief_sma50), below_sma50: c.hyg_ief_below_sma50, state: c.hyg_ief_state }
          : null,
      },
      evidence: EVIDENCE.credit,
      source: ["FRED BAA10Y", "Alpaca HYG and IEF daily bars (adjustment=all)"],
      as_of: c.baa10y_obs_date ?? asOf,
    };
  }

  // ---- B: VIX / VIX3M term structure (no forward fill, as in the backtest; FRED lags SPY by a session, so the machine stops at the last
  //      session where both series have a value)
  if (b.vix && b.vix3m) {
    const vx = onCalendar(dates, b.vix)!;
    const v3 = onCalendar(dates, b.vix3m)!;
    let tb = t;
    while (tb >= 0 && !(Number.isFinite(vx[tb]) && Number.isFinite(v3[tb]) && v3[tb] > 0)) tb--;
    if (tb < 0 || t - tb > 5) {
      notes.push(`vix_term unavailable: no VIX and VIX3M pair within 5 sessions of ${asOf} (latest ${tb >= 0 ? dates[tb] : "none"})`);
    } else {
      const ratio = vx.slice(0, tb + 1).map((v, i) => v / v3[i]);
      const g = gateB(sp.close.slice(0, tb + 1), ratio);
      const gv = gateView(g, tb);
      if (tb < t) notes.push(`vix_term as of ${dates[tb]}: FRED VIXCLS / VXVCLS lag SPY by ${t - tb} session(s)`);
      ind.vix_term = {
        state: gv.state,
        value: { vix: rnd(vx[tb], 4), vix3m: rnd(v3[tb], 4), ratio: rnd(ratio[tb]), backwardation: ratio[tb] > 1, half_lot: gv.half_lot, days_in_state: gv.days_in_state, episode: gv.episode },
        evidence: EVIDENCE.vix_term,
        source: ["FRED VIXCLS", "FRED VXVCLS"],
        as_of: dates[tb],
      };
    }
  } else {
    notes.push("vix_term unavailable: no VIX / VIX3M observations (FRED fetch failed or empty)");
  }

  // ---- D1: 30-year Treasury yield shock
  if (b.dgs30 && b.dgs30.date.length) {
    try {
      const o = b.dgs30;
      const mm = maskGap(o.date, o.value);
      const keep = mm.map((v, i) => (Number.isNaN(v) ? -1 : i)).filter((i) => i >= 0);
      const y = maskGap(dates, ffillOnto(dates, keep.map((i) => o.date[i]), keep.map((i) => mm[i]), FFILL_LIMIT));
      const z = yieldShockZ(y);
      const d20 = y.map((v, i) => (i >= 20 ? v - y[i - 20] : NaN));
      const obsDate = lastObsDate(o.date, asOf);
      if (!Number.isFinite(y[t])) {
        notes.push(`yield_30y unavailable: no 30-year yield within ${FFILL_LIMIT} rows of ${asOf} (latest observation ${obsDate ?? "none"})`);
      } else {
        const g = gateD1(sp.close, z);
        const zok = Number.isFinite(z[t]);
        if (!zok) notes.push(`yield_30y: z undefined for ${asOf} (needs 272 daily observations; have ${o.date.length}), state withheld`);
        const gv = gateView(g, t);
        ind.yield_30y = {
          state: zok ? gv.state : null,
          value: { dgs30: rnd(y[t], 4), change_20d: rnd(fin(d20[t]), 4), z: rnd(fin(z[t])), half_lot: zok ? gv.half_lot : null, days_in_state: zok ? gv.days_in_state : null, obs_date: obsDate },
          evidence: EVIDENCE.yield_30y,
          source: ["US Treasury daily par yield curve (30 Yr)"],
          as_of: obsDate ?? asOf,
        };
        if (obsDate && obsDate < asOf) notes.push(`yield_30y uses the ${obsDate} observation (Treasury CSV not yet updated for ${asOf})`);
      }
    } catch (err) {
      notes.push(`yield_30y unavailable: ${String((err as Error)?.message ?? err)}`);
    }
  } else {
    notes.push("yield_30y unavailable: no Treasury 30-year observations");
  }

  // ---- F: SPY net-creation flow (State Street navhist)
  if (b.navhist && b.navhist.date.length) {
    try {
      const navLast = b.navhist.date[b.navhist.date.length - 1];
      if (t >= 1 && navLast < dates[t - 1]) notes.push(`spy_flows: navhist is stale (latest row ${navLast}, previous session ${dates[t - 1]}); the flow understates recent creations`);
      const flow = netCreationFlow(dates, b.navhist);
      const z = rollingZ(flow);
      if (!Number.isFinite(z[t])) {
        notes.push(`spy_flows unavailable: flow z undefined for ${asOf} (navhist covers ${b.navhist.date[0]}..${b.navhist.date[b.navhist.date.length - 1]}; needs ~290 sessions of shares / NAV / TNA)`);
      } else {
        const g = gateF(sp.close, z);
        const gv = gateView(g, t);
        ind.spy_flows = {
          state: gv.state,
          value: { flow_20d: rnd(fin(flow[t]), 8), z: rnd(z[t]), half_lot: gv.half_lot, days_in_state: gv.days_in_state, navhist_last_date: b.navhist.date[b.navhist.date.length - 1] },
          evidence: EVIDENCE.spy_flows,
          source: ["State Street SPY navhist (shares outstanding, NAV, total net assets), 1-session publication lag"],
          as_of: b.navhist.date[b.navhist.date.length - 1],
        };
      }
    } catch (err) {
      notes.push(`spy_flows unavailable: ${String((err as Error)?.message ?? err)}`);
    }
  } else {
    notes.push("spy_flows unavailable: no State Street navhist data");
  }

  return { schema_version: 1, as_of: asOf, computed_at: opts.computedAt, indicators: ind, notes };
}
