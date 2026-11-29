import { readFileSync } from "node:fs";
import * as path from "node:path";
import { describePrivate, loadPrivate } from "../helpers/private.ts";
import { ffillOnto, type GateState } from "../../src/core/context.ts";
import { computeIndicators, SECTOR_ETFS, type RegimeInput } from "../../src/core/regime.ts";
import { drawdown, gateB, gateD1, gateF, maskGap, netCreationFlow, rollingZ, yieldShockZ } from "../../src/core/extras.ts";

// Goldens from the reference backtest's scripts/export_riskgate_panel_fixture.py (Python candidates.py / riskgate_inputs.py).
// Private fixtures (risk-gate-fixtures repository); without them the describePrivate blocks are skipped. panel-breadth-golden.json stays public.
const fx: any = loadPrivate("panel-extras-golden.json") ?? { dates: [], spy: [], golden: {} };
const dates: string[] = fx.dates;
const g = fx.golden;
const NAMES: GateState[] = ["NORMAL", "CORRECTION", "RECOVERING"];
const nan = (a: (number | null)[]) => a.map((v) => (v === null ? NaN : v));
const spy: number[] = fx.spy;

function close(got: number, want: number | null, label: string, t: number, tol = 1e-8) {
  if (want === null) {
    if (!Number.isNaN(got)) throw new Error(`${label}[${dates[t]}]: expected missing, got ${got}`);
    return;
  }
  if (!(Math.abs(got - want) <= tol * Math.max(1, Math.abs(want)))) throw new Error(`${label}[${dates[t]}]: ${got} vs ${want}`);
}

function compareSeries(label: string, got: number[], want: (number | null)[]) {
  let defined = 0;
  for (let t = 0; t < dates.length; t++) {
    close(got[t], want[t], label, t);
    if (want[t] !== null) defined++;
  }
  return defined;
}

function compareGate(label: string, got: ReturnType<typeof gateB>, want: { state: number[]; half: boolean[]; episode: number[] }) {
  for (let t = 0; t < dates.length; t++) {
    if (NAMES.indexOf(got.state[t]) !== want.state[t]) throw new Error(`${label}[${dates[t]}] state ${got.state[t]} != ${NAMES[want.state[t]]}`);
    if (got.half[t] !== want.half[t]) throw new Error(`${label}[${dates[t]}] half`);
    if (got.episode[t] !== want.episode[t]) throw new Error(`${label}[${dates[t]}] episode`);
  }
  return dates.length;
}

const results: string[] = [];

describePrivate("parity: B (VIX / VIX3M), D1 (30y yield shock), F (SPY flow), drawdown", () => {
  it("fixture is what we think it is", () => {
    expect(dates[0] >= "2015-01-01").toBe(true);
    expect(dates[dates.length - 1] >= "2025-12-01").toBe(true);
    expect(spy.length).toBe(dates.length);
  });

  it("B: VIX/VIX3M ratio (no forward fill) and the gate state, half lot and episode match every day", () => {
    const onCal = (s: { date: string[]; value: number[] }) => {
      const m = new Map(s.date.map((d, i) => [d, s.value[i]] as const));
      return dates.map((d) => (m.has(d) ? m.get(d)! : NaN));
    };
    const vx = onCal(fx.vix);
    const v3 = onCal(fx.vix3m);
    const ratio = vx.map((v, i) => v / v3[i]);
    compareSeries("vix_ratio", ratio, g.vix_ratio);
    const gate = gateB(spy, ratio);
    const n = compareGate("B", gate, g.b);
    expect(gate.state).toContain("CORRECTION");
    expect(gate.state).toContain("RECOVERING");
    expect(gate.half.some(Boolean) || gate.path.includes("TIME_RELEASE")).toBe(true);
    results.push(`B: ${n} days compared, 0 mismatches`);
  });

  const o = fx.dgs30;
  const mm = maskGap(o.date, o.value);
  const keep = mm.map((v: number, i: number) => (Number.isNaN(v) ? -1 : i)).filter((i: number) => i >= 0);
  const y30 = maskGap(dates, ffillOnto(dates, keep.map((i: number) => o.date[i]), keep.map((i: number) => mm[i]), 5));
  const z30 = yieldShockZ(y30);

  it("D1: yield on the SPY calendar (mask, ffill 5), 20d change, z and the gate match every day", () => {
    compareSeries("y30", y30, g.y30);
    compareSeries("d20", y30.map((v, i) => (i >= 20 ? v - y30[i - 20] : NaN)), g.d20);
    const defined = compareSeries("z30", z30, g.z30);
    expect(defined).toBeGreaterThan(2000);
    const gate = gateD1(spy, z30);
    const n = compareGate("D1", gate, g.d1);
    expect(gate.state).toContain("CORRECTION");
    expect(gate.state).toContain("RECOVERING");
    expect(gate.path).toContain("TIME_RELEASE");
    results.push(`D1: ${n} days compared, 0 mismatches`);
  });

  it("maskGap blanks FRED's discontinued 30-year window", () => {
    const r = maskGap(["2002-02-15", "2002-02-18", "2004-06-01", "2006-02-08", "2006-02-09"], [5, 5, 5, 5, 5]);
    expect(r.map((v) => (Number.isNaN(v) ? null : v))).toEqual([5, null, null, null, 5]);
  });

  it("F: net-creation flow (1-session lag), its z and the gate match every day", () => {
    const nav = { date: fx.navhist.date, nav: fx.navhist.nav, shares: fx.navhist.shares, tna: fx.navhist.tna };
    const flow = netCreationFlow(dates, nav);
    compareSeries("flow", flow, g.flow);
    const zf = rollingZ(flow);
    const defined = compareSeries("zf", zf, g.zf);
    expect(defined).toBeGreaterThan(2000);
    const gate = gateF(spy, zf);
    const n = compareGate("F", gate, g.f);
    expect(gate.state).toContain("CORRECTION");
    expect(gate.state).toContain("RECOVERING");
    results.push(`F: ${n} days compared, 0 mismatches`);
  });

  it("drawdown (252d, min_periods 1) matches every day", () => {
    const dd = drawdown(spy);
    const defined = compareSeries("drawdown", dd, g.drawdown);
    expect(defined).toBe(dates.length);
    expect(dd.every((v) => v >= 0)).toBe(true);
    results.push(`drawdown: ${dates.length} days compared, 0 mismatches`);
  });

  it("reports the number of days compared", () => {
    console.log(results.join("\n"));
  });
});

describePrivate("parity: breadth counts on the regime fixture's calendar", () => {
  const regime = loadPrivate("market-regime-golden.json")!;
  const bf = JSON.parse(readFileSync(path.join(import.meta.dirname, "../fixtures/panel-breadth-golden.json"), "utf8"));
  const input: RegimeInput = { dates: regime.dates, spy: regime.spy.close, sectors: regime.sectors };

  it("above-SMA50, above-SMA20 counts, denominator and drawdown match every day", () => {
    expect(bf.dates).toEqual(regime.dates);
    const ind = computeIndicators(input);
    for (let t = 0; t < bf.dates.length; t++) {
      if (ind.above50[t] !== bf.golden.above50[t]) throw new Error(`above50[${bf.dates[t]}] ${ind.above50[t]} vs ${bf.golden.above50[t]}`);
      if (ind.above20[t] !== bf.golden.above20[t]) throw new Error(`above20[${bf.dates[t]}] ${ind.above20[t]} vs ${bf.golden.above20[t]}`);
      if (ind.avail[t] !== bf.golden.avail[t]) throw new Error(`avail[${bf.dates[t]}] ${ind.avail[t]} vs ${bf.golden.avail[t]}`);
    }
    const dd = drawdown(regime.spy.close);
    for (let t = 0; t < bf.dates.length; t++) close(dd[t], bf.golden.drawdown[t], "drawdown", t);
    expect(Math.max(...bf.golden.avail)).toBe(SECTOR_ETFS.length);
    expect(new Set(bf.golden.above50).size).toBeGreaterThan(8);
    console.log(`breadth + drawdown: ${bf.dates.length} days compared, 0 mismatches`);
  });
});

describePrivate("warm-up: D1 and F started cold on a short window reproduce the full-history latest-day state", () => {
  // The Worker holds only ~3 years of Treasury rows (TREASURY_YEARS) and ~1,500 navhist rows; these gates have no 20-year history. Sample every
  // 5th end date from 2018 and replay D1 / F from W sessions earlier (the z-scores need 272 rows, so W = 2 years leaves ~230 rows of state memory).
  const o = fx.dgs30;
  const navFull = fx.navhist;
  const full = { d1: gateD1(spy, yieldShockZ(g.y30)), f: gateF(spy, g.zf) };
  const start = dates.findIndex((d) => d >= "2018-01-01");

  for (const years of [2, 3]) {
    it(`a cold replay over the last ${years} years matches on every sampled end date`, () => {
      const W = Math.round(252 * years);
      let n = 0;
      for (let t = start; t < dates.length; t += 5) {
        const lo = Math.max(0, t - W);
        const dd = dates.slice(lo, t + 1);
        const cl = spy.slice(lo, t + 1);
        const keep = o.date.map((d: string, i: number) => (d >= dd[0] ? i : -1)).filter((i: number) => i >= 0);
        const y = maskGap(dd, ffillOnto(dd, keep.map((i: number) => o.date[i]), keep.map((i: number) => o.value[i]), 5));
        const a = gateD1(cl, yieldShockZ(y));
        const ks = navFull.date.map((d: string, i: number) => (d >= dd[0] ? i : -1)).filter((i: number) => i >= 0);
        const nav = { date: ks.map((i: number) => navFull.date[i]), nav: ks.map((i: number) => navFull.nav[i]), shares: ks.map((i: number) => navFull.shares[i]), tna: ks.map((i: number) => navFull.tna[i]) };
        const b = gateF(cl, rollingZ(netCreationFlow(dd, nav)));
        const last = cl.length - 1;
        if (a.state[last] !== full.d1.state[t] || a.half[last] !== full.d1.half[t]) throw new Error(`D1 differs on ${dates[t]} with a ${years}-year window`);
        if (b.state[last] !== full.f.state[t] || b.half[last] !== full.f.half[t]) throw new Error(`F differs on ${dates[t]} with a ${years}-year window`);
        n++;
      }
      console.log(`warm-up ${years}y: D1 and F, ${n} end dates, 0 mismatches`);
      expect(n).toBeGreaterThan(100);
    });
  }
});
