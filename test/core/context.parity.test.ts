import {
  baaZ, computeContext, creditGateC, creditGateCh, downsideVol21, expandingMedian, ffillOnto,
  gateMachine, hygIefRatio, parseFredCsv, rv21, splicePrefix, volMult, type GateState,
} from "../../src/core/context.ts";
import { describePrivate, loadPrivate } from "../helpers/private.ts";
import { syntheticVolPrefix } from "../helpers/synthetic.ts";

// Golden fixture from the reference backtest's scripts/export_regime_fixture.py --context (backtest/src/backtest/candidates.py, full 2005-2025 history).
// Private fixture (risk-gate-fixtures repository); without it the describePrivate blocks are skipped and these values are unused.
const fx: any = loadPrivate("market-regime-context-golden.json") ?? { dates: [], spy: [], hyg: [], ief: [], golden: {} };
const dates: string[] = fx.dates;
const nan = (a: (number | null)[]) => a.map((v) => (v === null ? NaN : v));
const spy = nan(fx.spy);
const hyg = nan(fx.hyg);
const ief = nan(fx.ief);
const g = fx.golden;
const NAMES: GateState[] = ["NORMAL", "CORRECTION", "RECOVERING"];

function close(got: number, want: number | null, label: string, t: number, tol = 1e-9) {
  if (want === null) {
    if (!Number.isNaN(got)) throw new Error(`${label}[${dates[t]}]: expected missing, got ${got}`);
    return;
  }
  if (!(Math.abs(got - want) <= tol * Math.max(1, Math.abs(want)))) throw new Error(`${label}[${dates[t]}]: ${got} vs ${want}`);
}

describePrivate("parity with candidates.py (context golden fixture)", () => {
  it("fixture is what we think it is", () => {
    expect(dates.length).toBe(spy.length);
    expect(dates[0]).toBe("2005-06-01");
    expect(dates[dates.length - 1] >= "2025-12-01").toBe(true);
    expect(fx.baa.value.length).toBeGreaterThan(5000);
  });

  it("rv21 and downside_vol21 match every day", () => {
    const a = rv21(spy);
    const b = downsideVol21(spy);
    for (let t = 0; t < dates.length; t++) {
      close(a[t], g.rv21[t], "rv21", t);
      close(b[t], g.downside_vol21[t], "downside_vol21", t);
    }
    expect(a.filter((v) => Number.isFinite(v)).length).toBe(g.rv21.filter((v: number | null) => v !== null).length);
  });

  it("A1 / A2 multipliers (expanding median, >= 252 observations) match every day and exercise the clip", () => {
    const a1 = volMult(spy, "total").mult;
    const a2 = volMult(spy, "downside").mult;
    for (let t = 0; t < dates.length; t++) {
      close(a1[t], g.mult_a1[t], "mult_a1", t);
      close(a2[t], g.mult_a2[t], "mult_a2", t);
    }
    expect(a1.filter((m) => m < 1 - 1e-9).length).toBeGreaterThan(1000);
    expect(a2.filter((m) => m < 0.5).length).toBeGreaterThan(50);
    expect(a1.slice(0, 250).every((m) => m === 1)).toBe(true); // warm-up -> full lot
  });

  const z = ffillOnto(dates, fx.baa.date, baaZ(fx.baa.value));
  it("BAA10Y z (horizon mode, ffill limit 5 onto the SPY calendar) matches every day", () => {
    let defined = 0;
    for (let t = 0; t < dates.length; t++) {
      close(z[t], g.baa_z[t], "baa_z", t);
      if (!Number.isNaN(z[t])) defined++;
    }
    expect(defined).toBeGreaterThan(4000);
  });

  it("gate C (BAA10Y) and gate C-h (HYG/IEF vs SMA50): state, half lot and episode match every day", () => {
    const c = creditGateC(spy, z);
    const { hi, sma50 } = hygIefRatio(hyg, ief);
    const h = creditGateCh(spy, hi, sma50);
    for (let t = 0; t < dates.length; t++) {
      if (NAMES.indexOf(c.state[t]) !== g.c_state[t]) throw new Error(`C[${dates[t]}] state ${c.state[t]} != ${NAMES[g.c_state[t]]}`);
      if (c.half[t] !== g.c_half[t]) throw new Error(`C[${dates[t]}] half`);
      if (c.episode[t] !== g.c_episode[t]) throw new Error(`C[${dates[t]}] episode`);
      if (NAMES.indexOf(h.state[t]) !== g.ch_state[t]) throw new Error(`C-h[${dates[t]}] state ${h.state[t]} != ${NAMES[g.ch_state[t]]}`);
      if (h.half[t] !== g.ch_half[t]) throw new Error(`C-h[${dates[t]}] half`);
      if (h.episode[t] !== g.ch_episode[t]) throw new Error(`C-h[${dates[t]}] episode`);
    }
    // the pin cannot pass vacuously
    for (const gate of [c, h]) {
      expect(gate.state).toContain("CORRECTION");
      expect(gate.state).toContain("RECOVERING");
      expect(gate.path).toContain("SIGNALS");
    }
    expect(c.path).toContain("TIME_RELEASE");
    expect(c.half.some(Boolean)).toBe(true);
    console.log(`context parity: ${dates.length} days compared (rv21, downside vol, A1, A2, BAA10Y z, gate C, gate C-h), 0 mismatches`);
  });

  it("computeContext on the full fixture reproduces the golden values on its last day", () => {
    const t = dates.length - 1;
    const ctx = computeContext({ dates, spy, hyg, ief, baa: fx.baa });
    expect(ctx.vol_mult!.a1).toBeCloseTo(g.mult_a1[t], 9);
    expect(ctx.vol_mult!.a2).toBeCloseTo(g.mult_a2[t], 9);
    expect(ctx.credit!.z).toBeCloseTo(g.baa_z[t], 9);
    const NEW = ["RISK_ON", "RISK_OFF", "RISK_ON_STAGED"];
    expect(NEW.indexOf(ctx.credit!.state!)).toBe(g.c_state[t]);
    expect(NEW.indexOf(ctx.credit!.hyg_ief_state!)).toBe(g.ch_state[t]);
    expect(ctx.credit!.risk_off).toBe(g.c_state[t] === 1);
    expect(ctx.notes).toEqual([]);
  });
});

describePrivate("live parity: SPY prefix + a later history window reproduces the full-history multiplier", () => {
  const prefix = loadPrivate<{ dates: string[]; close: number[] }>("vol-prefix.json")!;
  it("the prefix file is the 2005-2016 cache and starts where the fixture starts", () => {
    expect(prefix).not.toBeNull();
    expect(prefix.dates[0]).toBe("2005-06-01");
    expect(prefix.dates[prefix.dates.length - 1]).toBe("2016-12-30");
    expect(prefix.dates.slice(0, 50)).toEqual(dates.slice(0, 50));
    const cut = dates.indexOf("2016-12-30");
    for (let i = 0; i <= cut; i++) close(prefix.close[i], spy[i], "prefix", i, 1e-12);
  });

  it("splice at 2016-01-04 (Alpaca's start) with a rescaled live series gives the full-history A1 / A2 on the last 600 days", () => {
    const cut = dates.indexOf("2016-01-04");
    const scale = 1.0173; // the live series is a different adjustment level; log returns are scale-invariant
    const live = { dates: dates.slice(cut), close: spy.slice(cut).map((v) => v * scale) };
    const sp = splicePrefix(prefix, live);
    expect(sp.spliced).toBe(true);
    expect(sp.dates).toEqual(dates);
    const a1 = volMult(sp.close, "total").mult;
    const a2 = volMult(sp.close, "downside").mult;
    const w1 = volMult(spy, "total").mult;
    const w2 = volMult(spy, "downside").mult;
    for (let t = dates.length - 600; t < dates.length; t++) {
      close(a1[t], w1[t], "spliced a1", t, 1e-7);
      close(a2[t], w2[t], "spliced a2", t, 1e-7);
    }
  });

  it("without the prefix the expanding median is shorter-history and does differ (the reason for pinning it)", () => {
    const cut = dates.indexOf("2016-01-04");
    const only = volMult(spy.slice(cut), "total").mult;
    const full = volMult(spy, "total").mult;
    let maxDiff = 0;
    for (let k = 0; k < only.length; k++) maxDiff = Math.max(maxDiff, Math.abs(only[k] - full[cut + k]));
    expect(maxDiff).toBeGreaterThan(0.01);
  });

});

describe("splicePrefix (synthetic prefix)", () => {
  const prefix = syntheticVolPrefix();
  it("refuses to anchor without a common date", () => {
    const r = splicePrefix(prefix, { dates: ["2030-01-02", "2030-01-03"], close: [1, 2] });
    expect(r.spliced).toBe(false);
    expect(r.dates).toEqual(["2030-01-02", "2030-01-03"]);
  });

  it("rescales the prefix at the first common date so log returns across the join are exact", () => {
    const i = prefix.dates.indexOf("2016-01-04");
    const live = { dates: prefix.dates.slice(i), close: prefix.close.slice(i).map((v) => v * 1.5) };
    const r = splicePrefix(prefix, live);
    expect(r.spliced).toBe(true);
    expect(r.dates).toEqual(prefix.dates);
    for (let k = 1; k < r.close.length; k++) expect(Math.log(r.close[k] / r.close[k - 1])).toBeCloseTo(Math.log(prefix.close[k] / prefix.close[k - 1]), 10);
  });
});

describe("helpers", () => {
  it("expandingMedian waits for min_periods and handles even/odd counts", () => {
    expect(expandingMedian([1, 3, 2, 10], 3).map((v) => (Number.isNaN(v) ? null : v))).toEqual([null, null, 2, 2.5]);
    expect(expandingMedian([NaN, 4, 1, 9], 2).map((v) => (Number.isNaN(v) ? null : v))).toEqual([null, null, 2.5, 4]);
  });

  it("volMult: warm-up and zero vol give a full lot; a spike is scaled down", () => {
    const flat = new Array(300).fill(100);
    expect(volMult(flat, "total").mult.every((m) => m === 1)).toBe(true);
    const c = [100];
    for (let i = 1; i < 400; i++) c.push(c[i - 1] * (1 + (i % 2 ? 0.001 : -0.001)));
    for (let i = 400; i < 430; i++) c.push(c[i - 1] * (1 + (i % 2 ? 0.03 : -0.03)));
    const m = volMult(c, "total").mult;
    expect(m[m.length - 1]).toBeLessThan(0.2);
  });

  it("ffillOnto fills at most 5 rows and leaves NaN beyond", () => {
    const idx = ["2020-01-02", "2020-01-03", "2020-01-06", "2020-01-07", "2020-01-08", "2020-01-09", "2020-01-10", "2020-01-13"];
    const out = ffillOnto(idx, ["2020-01-02"], [7]);
    expect(out.slice(0, 6)).toEqual([7, 7, 7, 7, 7, 7]);
    expect(Number.isNaN(out[6])).toBe(true);
  });

  it("gateMachine: CORRECTION, signal release after two closes, time cap with a half lot", () => {
    const close = new Array(40).fill(100);
    const enter = close.map((_, t) => t === 2);
    const release = close.map((_, t) => t >= 6 && t <= 7);
    const g1 = gateMachine(close, enter, release, close.map(() => false));
    expect(g1.state[2]).toBe("CORRECTION");
    expect(g1.state[7]).toBe("RECOVERING");
    expect(g1.path[7]).toBe("SIGNALS");
    const g2 = gateMachine(close, enter, close.map(() => false), close.map(() => false));
    expect(g2.path[22]).toBe("TIME_RELEASE");
    expect(g2.half[22]).toBe(true);
  });

  it("parseFredCsv drops '.' and blank observations and accepts either header", () => {
    const r = parseFredCsv("observation_date,BAA10Y\n2020-01-01,.\n2020-01-02,2.10\n2020-01-03,\n2020-01-06,2.2\n");
    expect(r).toEqual({ date: ["2020-01-02", "2020-01-06"], value: [2.1, 2.2] });
  });
});

