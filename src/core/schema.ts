// Machine-readable description of the panel (served at GET /v1/schema). Keep in step with panel.ts: test/core/panel.test.ts checks that every
// `value` key the panel emits is documented here, and that every indicator listed here exists in the panel.
import { SCHEMA_VERSION } from "./panel.ts";
import { EVIDENCE } from "./evidence.ts";

const GATE_STATES = {
  values: ["RISK_ON", "RISK_OFF", "RISK_ON_STAGED"],
  meaning: {
    RISK_ON: "no active risk-off episode (backtest name NORMAL)",
    RISK_OFF: "inside a risk-off episode (backtest name CORRECTION); at most 20 sessions before a time release",
    RISK_ON_STAGED: "released from risk-off but not yet normalised (backtest name RECOVERING); half_lot = true after a 20-session time release",
  },
} as const;

interface IndicatorSchema {
  description: string;
  state: { values: readonly string[]; rule: string; meaning?: Record<string, string> } | null;
  value: Record<string, string>;
  evidence: string;
  source: string[];
}

const gateValue = {
  half_lot: "true while RISK_ON_STAGED after a time release (the backtest sized new lots at half)",
  days_in_state: "consecutive sessions the gate has been in its current state (1 on the first day)",
  episode: "risk-off episode counter; 0 outside RISK_OFF",
};

export const INDICATORS: Record<string, IndicatorSchema> = {
  e3_trend: {
    description: "E3: SPY EMA-trend gate with volatility / breadth qualifier and four release signals (primary shadow gate).",
    state: {
      ...GATE_STATES,
      rule: "enter risk-off on 2 closes of: close < EMA50, EMA20 < EMA50, >= 6% below the 252d high, and (volatile or selling pressure); release on 2 closes with >= 2 of 4 exit signals, or after 20 sessions (time release, half lot); normal once close > SMA50",
    },
    value: {
      ...gateValue,
      days_in_risk_off: "consecutive risk-off closes including today; 0 outside RISK_OFF",
      exit_path: "release path on the release day only (EMA_CONFIRMED / SIGNALS / TIME_RELEASE), otherwise empty",
      released_via: "how the current RISK_ON_STAGED spell began; empty otherwise",
      spy_close: "SPY adjusted close", ema20: "EMA20 of SPY", ema50: "EMA50 of SPY", sma50: "SMA50 of SPY",
      entry_signal: "today's raw entry condition (before the 2-close persistence)",
      volatile: "rv20 >= 22% or >= 1.5 x its 252d median", selling_pressure: "<= 3 of 11 sector ETFs above their SMA50",
      exit_signals: "object {vol_contract, higher_low, breadth_thrust, ema_cross} while RISK_OFF, else null",
    },
    evidence: EVIDENCE.e3_trend,
    source: ["Alpaca SPY daily bars (adjustment=all)", "Alpaca sector SPDR ETF daily bars (breadth)"],
  },
  x100_trend: {
    description: "X100a-M10: SPY price-vs-EMA gate (second opinion).",
    state: {
      ...GATE_STATES,
      rule: "enter risk-off on 2 closes with close < EMA100 and >= 6% below the 252d high; release on 2 closes above EMA10 after a 5-session higher low, or after 20 sessions (time release); normal once close > EMA100",
    },
    value: {
      ...gateValue,
      days_in_risk_off: "consecutive risk-off closes including today; 0 outside RISK_OFF",
      exit_path: "PX_EMA / TIME_RELEASE on the release day only, otherwise empty", released_via: "how the current RISK_ON_STAGED spell began; empty otherwise",
      spy_close: "SPY adjusted close", ema100: "EMA100 of SPY", ema10: "EMA10 of SPY", entry_signal: "today's raw entry condition (before the 2-close persistence)",
    },
    evidence: EVIDENCE.x100_trend,
    source: ["Alpaca SPY daily bars (adjustment=all)"],
  },
  momentum: {
    description: "M_mkt: SPY momentum state from Wilder RSI14 and the 20-day rate of change. Context, not a gate.",
    state: {
      values: ["NEGATIVE", "NEUTRAL", "TURNING", "POSITIVE"],
      rule: "NEGATIVE: RSI14 < 40 and ROC20 < 0; TURNING: RSI14 >= 50 after an RSI14 low < 35 within 20 sessions; POSITIVE: RSI14 >= 50 and ROC20 > 0 (not turning); else NEUTRAL",
    },
    value: { rsi14: "Wilder RSI, 14 sessions", roc20: "SPY close / close 20 sessions ago - 1", spy_close: "SPY adjusted close" },
    evidence: EVIDENCE.momentum,
    source: ["Alpaca SPY daily bars (adjustment=all)"],
  },
  volatility: {
    description:
      "SPY realised volatility and the A1 / A2 volatility lot multipliers. Raw numbers, no state. Null (with a note) until the SPY history prefix has been uploaded to the deployment (README: Volatility prefix).",
    state: null,
    value: {
      rv21: "sqrt(252) x stdev of the last 21 daily log returns", downside_vol21: "sqrt(252 x mean(min(r, 0)^2)) over 21 returns",
      target_rv21: "expanding median of rv21 (>= 252 observations; null before that)", target_downside_vol21: "expanding median of downside_vol21",
      a1_mult: "min(1, target_rv21 / rv21); 1.0 while the target is undefined", a2_mult: "min(1, target_downside_vol21 / downside_vol21); 1.0 while undefined",
      history_bars: "SPY closes behind the expanding median (operator-provided 2005-2016 prefix plus live bars)",
    },
    evidence: EVIDENCE.volatility,
    source: ["Alpaca SPY daily bars (adjustment=all)", "SPY 2005-2016 history prefix (expanding-median target)"],
  },
  breadth: {
    description: "Sector breadth: how many of the 11 sector SPDR ETFs close above their SMA50 / SMA20. Raw counts, no state.",
    state: null,
    value: {
      above_sma50: "ETFs above their SMA50", above_sma20: "ETFs above their SMA20", of: "ETFs with >= 50 bars (the denominator)",
      share_above_sma50: "above_sma50 / of", share_above_sma20: "above_sma20 / of",
      selling_pressure: "E3's entry input: share above SMA50 <= 3/11", breadth_thrust: "E3's release input (>= 7/11 above SMA20 after <= 3/11 within 10 sessions); only meaningful while E3 is RISK_OFF",
    },
    evidence: EVIDENCE.breadth,
    source: ["Alpaca sector SPDR ETF daily bars (adjustment=all)"],
  },
  drawdown: {
    description: "SPY drawdown from its trailing 252-session closing high. Raw number, no state.",
    state: null,
    value: {
      drawdown_252d: "1 - close / 252d high (>= 0)", high_252d: "the 252d closing high", spy_close: "SPY adjusted close",
      beyond_entry_threshold: "true when drawdown_252d >= 6% (the E3 / X100 entry filter)",
    },
    evidence: EVIDENCE.drawdown,
    source: ["Alpaca SPY daily bars (adjustment=all)"],
  },
  vix_term: {
    description: "Candidate B: VIX / VIX3M term-structure gate (FRED values lag SPY by one session).",
    state: { ...GATE_STATES, rule: "enter risk-off on 1 close with VIX/VIX3M > 1 (backwardation); release on 2 closes < 1, or after 20 sessions (time release); normal once < 1" },
    value: { vix: "VIX close", vix3m: "VIX3M close", ratio: "VIX / VIX3M", backwardation: "ratio > 1", ...gateValue },
    evidence: EVIDENCE.vix_term,
    source: ["FRED VIXCLS", "FRED VXVCLS"],
  },
  credit: {
    description: "Credit: gate C on the BAA10Y spread z-score, and gate C-h on HYG/IEF against its 50-day SMA.",
    state: {
      ...GATE_STATES,
      rule: "gate C: enter risk-off on 1 close with BAA10Y z > 1; release on 2 closes z < 0.5, or after 20 sessions (time release); normal once z < 1. z = (x - 252-obs mean) / sd of 252-obs changes",
    },
    value: {
      baa10y: "BAA10Y (percent), latest observation carried onto the as_of date", baa10y_obs_date: "date of that observation", z: "BAA10Y z-score (needs 504 observations)",
      half_lot: "gate C half-lot flag",
      hyg_ief: "object {ratio, sma50, below_sma50, state} for gate C-h (below its SMA50 = risk-off; release above on 2 closes), or null",
    },
    evidence: EVIDENCE.credit,
    source: ["FRED BAA10Y", "Alpaca HYG and IEF daily bars (adjustment=all)"],
  },
  yield_30y: {
    description: "Candidate D1: 30-year Treasury yield shock (z-score of the 20-day change).",
    state: { ...GATE_STATES, rule: "enter risk-off on 1 close with z > 2; release on 2 closes z < 1, or after 20 sessions (time release); normal once z < 1. z over the last 252 20-day changes" },
    value: {
      dgs30: "30-year par yield (percent), forward-filled up to 5 rows", change_20d: "yield change over 20 sessions (percentage points)", z: "z-score of the 20-day change",
      half_lot: "gate half-lot flag", days_in_state: "sessions in the current state", obs_date: "date of the newest Treasury observation used",
    },
    evidence: EVIDENCE.yield_30y,
    source: ["US Treasury daily par yield curve (30 Yr)"],
  },
  spy_flows: {
    description: "Candidate F: SPY net creations / redemptions over 20 sessions (z-score), one session publication lag. True flow for one fund, not aggregate fund flows.",
    state: { ...GATE_STATES, rule: "enter risk-off on 1 close with flow z < -1.5 (heavy net redemptions); release on 2 closes z > -0.5, or after 20 sessions; normal once z > -1.0" },
    value: {
      flow_20d: "sum over 20 sessions of (change in shares) x NAV, divided by total net assets 20 sessions earlier, lagged 1 session", z: "z-score of flow_20d over 252 sessions",
      half_lot: "gate half-lot flag", days_in_state: "sessions in the current state", navhist_last_date: "date of the newest State Street row",
    },
    evidence: EVIDENCE.spy_flows,
    source: ["State Street SPY navhist (shares outstanding, NAV, total net assets), 1-session publication lag"],
  },
};

export const SCHEMA = {
  schema_version: SCHEMA_VERSION,
  description:
    "Daily market risk-on / risk-off indicator panel. Every indicator is reported separately; there is deliberately no combined verdict. " +
    "A missing input gives null for that indicator and a line in `notes`; nothing is defaulted to risk-on. " +
    "`volatility` also needs the SPY history prefix, an operator-provided input (PUT /v1/config/vol-prefix); without it that indicator is null.",
  top_level: {
    schema_version: "integer; bumped on a breaking change", as_of: "SPY's latest bar date (YYYY-MM-DD): the session the panel describes",
    computed_at: "ISO timestamp of the computation", indicators: "object keyed by indicator name; each is an indicator object or null", notes: "one line per degraded or unavailable input",
  },
  indicator_object: {
    state: "present only where the indicator has a threshold rule; absent otherwise (null when the state cannot be determined)",
    value: "raw numbers (see each indicator)", evidence: "one line from the backtests", source: "data feeds used",
    as_of: "date of the newest observation used (may precede the panel's as_of for lagged feeds)",
  },
  state_vocabulary: { RISK_ON: "NORMAL", RISK_OFF: "CORRECTION", RISK_ON_STAGED: "RECOVERING" },
  indicators: INDICATORS,
} as const;
