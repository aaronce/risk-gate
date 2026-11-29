import { describePrivate, loadPrivate } from "../helpers/private.ts";
import {
  C, E3_PARAMS, SECTOR_ETFS, WARMUP_BARS, alignBars, computeRegimeSeries, ema, latestRegime, marketMomentum,
  runGate, computeIndicators, wilderRsi, REGIME_SYMBOLS, type RegimeInput, type Bar,
} from "../../src/core/regime.ts";

// Golden fixture from the reference backtest's scripts/export_regime_fixture.py (Python backtest/src/backtest/regime.py + momentum.py).
// The fixture lives in the private risk-gate-fixtures repository; without it the describePrivate blocks are skipped and these values are unused.
const fx: any = loadPrivate("market-regime-golden.json") ?? { dates: [], spy: { close: [] }, sectors: {}, golden: {}, meta: {} };
const dates: string[] = fx.dates;
const input: RegimeInput = { dates, spy: fx.spy.close, sectors: fx.sectors };
const g = fx.golden;
const SCORED = dates.findIndex((d) => d >= fx.meta.scored_from);

const NUMERIC_TOL = 1e-9;
function expectClose(got: number, want: number | null, label: string, t: number) {
  if (want === null) {
    if (!Number.isNaN(got)) throw new Error(`${label}[${dates[t]}]: expected missing, got ${got}`);
    return;
  }
  if (!(Math.abs(got - want) <= NUMERIC_TOL * Math.max(1, Math.abs(want)))) throw new Error(`${label}[${dates[t]}]: ${got} vs ${want}`);
}

describePrivate("parity with the Python backtest (golden fixture)", () => {
  const { ind, e3, x100 } = computeRegimeSeries(input);

  it("fixture is what we think it is", () => {
    expect(dates.length).toBe(fx.spy.close.length);
    expect(SCORED).toBeGreaterThan(250); // 2017 warm-up precedes the scored 2018-2025 window
    expect(dates[dates.length - 1] >= "2025-12-01").toBe(true);
    for (const s of SECTOR_ETFS) expect(fx.sectors[s].length).toBe(dates.length);
  });

  function compareGate(name: string, got: typeof e3, want: Record<string, any[]>, numericCols: Record<string, number[]>) {
    let compared = 0;
    for (let t = 0; t < dates.length; t++) {
      const where = `${name}[${dates[t]}]`;
      if (got.state[t] !== want.state[t]) throw new Error(`${where} state ${got.state[t]} != ${want.state[t]}`);
      if (got.exit_path[t] !== want.exit_path[t]) throw new Error(`${where} exit_path ${got.exit_path[t]} != ${want.exit_path[t]}`);
      if (got.half_lot[t] !== want.half_lot[t]) throw new Error(`${where} half_lot`);
      if (got.episode[t] !== want.episode[t]) throw new Error(`${where} episode`);
      for (const [col, series] of Object.entries(numericCols)) expectClose(series[t], want[col][t], `${name}.${col}`, t);
      compared++;
    }
    return compared;
  }

  it("E3: state, exit_path, half_lot, episode, signals and EMAs match every day", () => {
    const n = compareGate("E3", e3, g.e3, { ema_slow: ind.ema[50], ema_fast: ind.ema[20], ema_rel_fast: ind.ema[8], ema_rel_slow: ind.ema[21] });
    expect(n).toBe(dates.length);
    for (let t = 0; t < dates.length; t++) {
      // the exit-signal columns are only written inside CORRECTION in the Python as well
      expect([e3.sig_a[t], e3.sig_b[t], e3.sig_c[t], e3.sig_d[t]]).toEqual(
        [g.e3.exit_vol_contract[t], g.e3.exit_higher_low[t], g.e3.exit_breadth_thrust[t], g.e3.exit_ema_cross[t]],
      );
    }
  });

  it("X100a-M10: state, exit_path, half_lot, episode and EMA100 / EMA10 match every day", () => {
    const n = compareGate("X100", x100, g.x100, { px_ema_entry: ind.ema[100], px_ema_release: ind.ema[10] });
    expect(n).toBe(dates.length);
  });

  it("shared indicators (drawdown, vol20, breadth, flags) and M_mkt (RSI14, ROC20, state) match every day", () => {
    for (let t = 0; t < dates.length; t++) {
      expectClose(ind.dd[t], g.common.dd_from_high[t], "dd", t);
      expectClose(ind.vol20[t], g.common.vol20[t], "vol20", t);
      expectClose(ind.breadth50[t], g.common.breadth50[t], "breadth50", t);
      expectClose(ind.breadth20[t], g.common.breadth20[t], "breadth20", t);
      expectClose(ind.momentum.rsi14[t], g.common.rsi14[t], "rsi14", t);
      expectClose(ind.momentum.roc20[t], g.common.roc20[t], "roc20", t);
      expect(ind.volatile[t]).toBe(g.common.volatile[t]);
      expect(ind.selling[t]).toBe(g.common.selling_pressure[t]);
      expect(ind.momentum.state[t]).toBe(g.common.m_mkt[t]);
    }
  });

  it("days_in_correction counts consecutive CORRECTION closes (derived from the golden state column)", () => {
    for (const [gate, want] of [[e3, g.e3], [x100, g.x100]] as const) {
      let run = 0;
      for (let t = 0; t < dates.length; t++) {
        run = want.state[t] === "CORRECTION" ? run + 1 : 0;
        expect(gate.days_in_correction[t]).toBe(run);
      }
    }
  });

  it("exercises every branch it claims to pin (all states, release paths, half lots, momentum states)", () => {
    for (const w of [g.e3, g.x100]) {
      expect(new Set(w.state)).toEqual(new Set(["NORMAL", "CORRECTION", "RECOVERING"]));
      expect(w.exit_path).toContain("TIME_RELEASE");
      expect(w.half_lot).toContain(true);
    }
    expect(g.e3.exit_path).toContain("EMA_CONFIRMED");
    expect(g.x100.exit_path).toContain("PX_EMA");
    expect(new Set(g.common.m_mkt)).toEqual(new Set(["NEGATIVE", "NEUTRAL", "TURNING", "POSITIVE"]));
  });

  it("reports the number of days compared", () => {
    // 2018-2025 scored window; the 2017 warm-up days are compared too (both sides start cold on the same bar)
    const scored = dates.length - SCORED;
    expect(scored).toBeGreaterThan(1900);
    console.log(`parity: ${dates.length} days compared (${scored} in the 2018-2025 scored window), 0 mismatches`);
  });
});

describePrivate("warm-up: a cold replay over the last N bars reproduces the full-history latest-day state", () => {
  const full = computeRegimeSeries(input);

  it(`WARMUP_BARS (${WARMUP_BARS}) is enough on every 5th end date of the fixture that has that much history`, () => {
    let checked = 0;
    for (let t = WARMUP_BARS - 1; t < dates.length; t += 5) {
      const lo = t - WARMUP_BARS + 1;
      const sub: RegimeInput = {
        dates: dates.slice(lo, t + 1), spy: input.spy.slice(lo, t + 1),
        sectors: Object.fromEntries(SECTOR_ETFS.map((s) => [s, input.sectors[s].slice(lo, t + 1)])),
      };
      const snap = latestRegime(sub);
      const where = dates[t];
      expect([where, snap.e3.state, snap.e3.exit_path, snap.e3.half_lot]).toEqual([where, full.e3.state[t], full.e3.exit_path[t], full.e3.half_lot[t]]);
      expect([where, snap.x100.state, snap.x100.exit_path, snap.x100.half_lot]).toEqual([where, full.x100.state[t], full.x100.exit_path[t], full.x100.half_lot[t]]);
      expect([where, snap.momentum.state]).toEqual([where, full.ind.momentum.state[t]]);
      checked++;
    }
    expect(checked).toBeGreaterThan(300);
  }, 60_000);

  it("refuses fewer than WARMUP_BARS bars", () => {
    const sub: RegimeInput = {
      dates: dates.slice(-100), spy: input.spy.slice(-100),
      sectors: Object.fromEntries(SECTOR_ETFS.map((s) => [s, input.sectors[s].slice(-100)])),
    };
    expect(() => latestRegime(sub)).toThrow(/need >= 500/);
  });
});

describe("numeric helpers match pandas semantics", () => {
  it("ema is NaN until n observations, seeded with x0, adjust=False", () => {
    const e = ema([1, 2, 3, 4], 3);
    const a = 0.5;
    const y1 = 1, y2 = (1 - a) * y1 + a * 2, y3 = (1 - a) * y2 + a * 3, y4 = (1 - a) * y3 + a * 4;
    expect(e.slice(0, 2).every(Number.isNaN)).toBe(true);
    expect(e[2]).toBeCloseTo(y3, 12);
    expect(e[3]).toBeCloseTo(y4, 12);
  });

  it("wilderRsi: first value at index n from the simple-mean seed; flat-up series is 100, flat series 50", () => {
    const up = Array.from({ length: 20 }, (_, i) => 100 + i);
    const r = wilderRsi(up);
    expect(r.slice(0, 14).every(Number.isNaN)).toBe(true);
    expect(r[14]).toBe(100);
    expect(wilderRsi(new Array(20).fill(5))[14]).toBe(50);
    const mixed = [10, 11, 10.5, 11.5, 11, 12, 11.2, 11.9, 12.4, 12, 11.5, 12.2, 12.8, 12.1, 12.6];
    // hand: gains / losses over 14 changes
    const d = mixed.slice(1).map((v, i) => v - mixed[i]);
    const ag = d.filter((x) => x > 0).reduce((a, b) => a + b, 0) / 14;
    const al = d.filter((x) => x < 0).reduce((a, b) => a - b, 0) / 14;
    expect(wilderRsi(mixed)[14]).toBeCloseTo(100 - 100 / (1 + ag / al), 10);
  });

  it("M_mkt classification: NEGATIVE on a sustained slide, POSITIVE on a sustained climb, TURNING after oversold recovery", () => {
    const slide = Array.from({ length: 60 }, (_, i) => 200 - i);
    expect(marketMomentum(slide).state[59]).toBe("NEGATIVE");
    const climb = Array.from({ length: 60 }, (_, i) => 100 + i * 0.5 + (i % 2));
    expect(marketMomentum(climb).state[59]).toBe("POSITIVE");
    const v = [...slide.slice(0, 40), ...Array.from({ length: 30 }, (_, i) => slide[39] + i * 2.5)];
    const states = marketMomentum(v).state;
    expect(states).toContain("TURNING");
  });
});

describe("two-close persistence and lower_low on synthetic series", () => {
  // A hand-built market: long uptrend, then a crash and bounce. Sector ETFs follow SPY, so breadth turns weak with it.
  function build(closes: number[]): RegimeInput {
    const dts = closes.map((_, i) => new Date(Date.UTC(2020, 0, 1 + i)).toISOString().slice(0, 10));
    return { dates: dts, spy: closes, sectors: Object.fromEntries(SECTOR_ETFS.map((s) => [s, closes.slice()])) };
  }
  const up = Array.from({ length: 300 }, (_, i) => 100 * Math.pow(1.0008, i));
  const peak = up[up.length - 1];

  it("a single qualifying close does not enter CORRECTION; two consecutive do (X100: close < EMA100 and >= 6% off the high)", () => {
    const ind1 = computeIndicators(build([...up, peak * 0.9]));
    expect(runGate(ind1, { ...E3_PARAMS, entry: { kind: "px_ema_pure", span: 100 }, release: { kind: "px_ema", span: 10 }, normal: { kind: "px_ema", span: 100 }, name: "x" }).state.at(-1)).toBe("NORMAL");
    const ind2 = computeIndicators(build([...up, peak * 0.9, peak * 0.89]));
    const g2 = runGate(ind2, { ...E3_PARAMS, entry: { kind: "px_ema_pure", span: 100 }, release: { kind: "px_ema", span: 10 }, normal: { kind: "px_ema", span: 100 }, name: "x" });
    expect(g2.state.at(-1)).toBe("CORRECTION");
    expect(g2.days_in_correction.at(-1)).toBe(1);
    expect(g2.episode.at(-1)).toBe(1);
  });

  it("time cap: still in CORRECTION after maxDeferral sessions forces a half-lot TIME_RELEASE", () => {
    let px = peak * 0.9;
    const down = [px];
    for (let i = 0; i < 40; i++) down.push((px *= 0.998)); // keeps making new lows, so no higher-low release
    const g2 = runGate(computeIndicators(build([...up, ...down])), { ...E3_PARAMS, entry: { kind: "px_ema_pure", span: 100 }, release: { kind: "px_ema", span: 10 }, normal: { kind: "px_ema", span: 100 }, name: "x" });
    const i = g2.exit_path.indexOf("TIME_RELEASE");
    expect(i).toBeGreaterThan(0);
    expect(g2.state[i]).toBe("RECOVERING");
    expect(g2.half_lot[i]).toBe(true);
    expect(g2.days_in_correction[i - 1]).toBe(C.maxDeferral);
  });
});

describePrivate("alignBars", () => {
  const mk = (d: string, c: number): Bar => ({ t: `${d}T05:00:00Z`, c });
  const days = dates.slice(-WARMUP_BARS - 5);
  const bars: Record<string, Bar[]> = {};
  for (const s of REGIME_SYMBOLS) {
    const series = s === "SPY" ? input.spy : input.sectors[s];
    bars[s] = days.map((d) => ({ d, c: series[dates.indexOf(d)] })).filter((x) => x.c !== null).map((x) => mk(x.d, x.c as number));
  }

  it("aligns sector bars to SPY dates and leaves null where a sector has no bar", () => {
    const b2 = { ...bars, XLK: bars.XLK.slice(0, -1) };
    const a = alignBars(b2);
    expect(a.dates.length).toBe(days.length);
    expect(a.sectors.XLK.at(-1)).toBeNull();
    expect(a.sectors.XLF.at(-1)).not.toBeNull();
  });
});
