import * as fs from "node:fs";
import * as path from "node:path";
import { buildPanel, type Panel, type SeriesBundle } from "../../src/core/panel.ts";
import { SCHEMA } from "../../src/core/schema.ts";
import { EVIDENCE } from "../../src/core/evidence.ts";
import { LAST_DATE, contextFx, extrasFx, realBundle, realBundleAsOf, regimeFx } from "../helpers/feeds.ts";
import { describePrivate } from "../helpers/private.ts";

const NOW = "2025-12-31T21:05:00.000Z";
const bundle = (over: Partial<SeriesBundle> = {}): SeriesBundle => ({ ...realBundle(), ...over });
const build = (b: SeriesBundle): Panel => buildPanel(b, { computedAt: NOW });
const idx = (d: string[], date: string) => d.indexOf(date);

describePrivate("panel on real data (golden fixtures as feeds)", () => {
  const panel = build(bundle());
  const I = panel.indicators;

  it("has the ten indicators, all populated, versioned, and no composite verdict anywhere", () => {
    expect(panel.schema_version).toBe(1);
    expect(panel.as_of).toBe(LAST_DATE);
    expect(Object.keys(I).sort()).toEqual(["breadth", "credit", "drawdown", "e3_trend", "momentum", "spy_flows", "vix_term", "volatility", "x100_trend", "yield_30y"]);
    for (const [k, v] of Object.entries(I)) expect(v, k).not.toBeNull();
    const text = JSON.stringify(panel);
    expect(text).not.toMatch(/composite|overall|verdict|consensus|combined/i);
    expect(Object.keys(panel).sort()).toEqual(["as_of", "computed_at", "indicators", "notes", "schema_version"]);
  });

  it("every indicator carries evidence, sources and as_of; gates carry a state, raw-number indicators do not", () => {
    for (const [k, v] of Object.entries(I)) {
      expect(v!.evidence.length, k).toBeGreaterThan(20);
      expect(v!.evidence, k).not.toMatch(/\n/);
      expect(v!.source.length, k).toBeGreaterThan(0);
      expect(v!.as_of, k).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    for (const k of ["volatility", "breadth", "drawdown"] as const) expect("state" in I[k]!, k).toBe(false);
    for (const k of ["e3_trend", "x100_trend", "momentum", "vix_term", "credit", "yield_30y", "spy_flows"] as const) expect(I[k]!.state, k).toBeTruthy();
    expect(I.e3_trend!.evidence).toBe(EVIDENCE.e3_trend);
  });

  it("agrees with the Python goldens on the last day (trend gates, momentum, breadth, drawdown, A1/A2, C, B, D1, F inputs)", () => {
    const t = regimeFx.dates.length - 1;
    const NEW = ["RISK_ON", "RISK_OFF", "RISK_ON_STAGED"];
    const OLD = ["NORMAL", "CORRECTION", "RECOVERING"];
    expect(I.e3_trend!.state).toBe(NEW[OLD.indexOf(regimeFx.golden.e3.state[t])]);
    expect(I.x100_trend!.state).toBe(NEW[OLD.indexOf(regimeFx.golden.x100.state[t])]);
    expect(I.e3_trend!.value.half_lot).toBe(regimeFx.golden.e3.half_lot[t]);
    expect(I.momentum!.state).toBe(regimeFx.golden.common.m_mkt[t]);
    expect(I.momentum!.value.rsi14 as number).toBeCloseTo(regimeFx.golden.common.rsi14[t], 5);
    expect(I.momentum!.value.roc20 as number).toBeCloseTo(regimeFx.golden.common.roc20[t], 5);

    const bf = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "../fixtures/panel-breadth-golden.json"), "utf8"));
    const bt = bf.dates.length - 1;
    expect(I.breadth!.value).toMatchObject({ above_sma50: bf.golden.above50[bt], above_sma20: bf.golden.above20[bt], of: bf.golden.avail[bt] });
    expect(I.drawdown!.value.drawdown_252d as number).toBeCloseTo(bf.golden.drawdown[bt], 5);

    const c = contextFx.dates.length - 1;
    expect(I.volatility!.value.a1_mult as number).toBeCloseTo(contextFx.golden.mult_a1[c], 5);
    expect(I.volatility!.value.a2_mult as number).toBeCloseTo(contextFx.golden.mult_a2[c], 5);
    expect(I.credit!.value.z as number).toBeCloseTo(contextFx.golden.baa_z[c], 5);
    expect(I.credit!.state).toBe(NEW[contextFx.golden.c_state[c]]);

    const e = extrasFx.dates.length - 1;
    const g = extrasFx.golden;
    expect(I.yield_30y!.value.z as number).toBeCloseTo(g.z30[e], 5);
    expect(I.yield_30y!.value.dgs30 as number).toBeCloseTo(g.y30[e], 3);
    expect(I.spy_flows!.value.z as number).toBeCloseTo(g.zf[e], 5);
    const eb = idx(extrasFx.dates, "2025-12-30"); // FRED lags a session: B is as of the previous day
    expect(I.vix_term!.as_of).toBe("2025-12-30");
    expect(I.vix_term!.value.ratio as number).toBeCloseTo(g.vix_ratio[eb], 5);
    expect(I.vix_term!.state).toBe(NEW[g.b.state[eb]]);
    expect(panel.notes.some((n) => /vix_term as of 2025-12-30/.test(n))).toBe(true);
  });

  it("the spliced-history gates (B, D1, F, C) agree with the full-history goldens on the last day", () => {
    const e = extrasFx.dates.length - 1;
    const eb = idx(extrasFx.dates, "2025-12-30");
    const NEW = ["RISK_ON", "RISK_OFF", "RISK_ON_STAGED"];
    expect(I.yield_30y!.state).toBe(NEW[extrasFx.golden.d1.state[e]]);
    expect(I.spy_flows!.state).toBe(NEW[extrasFx.golden.f.state[e]]);
    expect(I.vix_term!.state).toBe(NEW[extrasFx.golden.b.state[eb]]);
  });

  it("states are in the new vocabulary only", () => {
    const allowed = new Set(["RISK_ON", "RISK_OFF", "RISK_ON_STAGED", "NEGATIVE", "NEUTRAL", "TURNING", "POSITIVE"]);
    for (const v of Object.values(I)) if (v && v.state) expect(allowed.has(v.state as string)).toBe(true);
    expect(JSON.stringify(panel)).not.toMatch(/"(NORMAL|CORRECTION|RECOVERING)"/);
  });

  it("every value key the panel emits is documented in the schema, and every schema indicator is in the panel", () => {
    expect(Object.keys(SCHEMA.indicators).sort()).toEqual(Object.keys(I).sort());
    for (const [k, v] of Object.entries(I)) {
      const documented = Object.keys((SCHEMA.indicators as Record<string, { value: Record<string, string> }>)[k].value);
      for (const key of Object.keys(v!.value)) expect(documented, `${k}.${key}`).toContain(key);
      expect((SCHEMA.indicators as Record<string, { evidence: string }>)[k].evidence).toBe(v!.evidence);
    }
  });

  it("matches the committed example (docs/example-panel.json); UPDATE_EXAMPLE=1 rewrites it", () => {
    const file = path.join(import.meta.dirname, "../../docs/example-panel.json");
    const text = JSON.stringify(panel, null, 2) + "\n";
    if (process.env.UPDATE_EXAMPLE) fs.writeFileSync(file, text);
    expect(fs.readFileSync(file, "utf8")).toBe(text);
  });
});

describePrivate("panel in a drawdown (2022-06-16, a bear-market low)", () => {
  const panel = build(realBundleAsOf("2022-06-16"));

  it("shows risk-off states on their own, with no composite, matching the full-history goldens", () => {
    const I = panel.indicators;
    const t = regimeFx.dates.indexOf("2022-06-16");
    const NEW = ["RISK_ON", "RISK_OFF", "RISK_ON_STAGED"];
    const OLD = ["NORMAL", "CORRECTION", "RECOVERING"];
    expect(panel.as_of).toBe("2022-06-16");
    expect(I.e3_trend!.state).toBe(NEW[OLD.indexOf(regimeFx.golden.e3.state[t])]);
    expect(I.x100_trend!.state).toBe(NEW[OLD.indexOf(regimeFx.golden.x100.state[t])]);
    expect(I.momentum!.state).toBe(regimeFx.golden.common.m_mkt[t]);
    const c = contextFx.dates.indexOf("2022-06-16");
    expect(I.credit!.state).toBe(NEW[contextFx.golden.c_state[c]]);
    const states = [I.e3_trend, I.x100_trend, I.vix_term, I.credit, I.yield_30y, I.spy_flows].map((x) => x!.state);
    expect(states).toContain("RISK_OFF"); // at least one indicator is risk-off...
    expect(new Set(states).size).toBeGreaterThan(1); // ...and they do not all agree: the panel keeps them apart
    expect(I.e3_trend!.value.days_in_risk_off as number).toBeGreaterThanOrEqual(0);
  });

  it("matches the committed stress example (docs/example-panel-2022-06-16.json); UPDATE_EXAMPLE=1 rewrites it", () => {
    const file = path.join(import.meta.dirname, "../../docs/example-panel-2022-06-16.json");
    const text = JSON.stringify({ ...panel, computed_at: "2022-06-16T20:05:00.000Z" }, null, 2) + "\n";
    if (process.env.UPDATE_EXAMPLE) fs.writeFileSync(file, text);
    expect(fs.readFileSync(file, "utf8")).toBe(text);
  });
});

describe("the SPY history prefix is an optional input", () => {
  const notesOf = (p: Panel) => p.notes.join("\n");
  it("without it volatility is null with a note and every other indicator is computed exactly as before", () => {
    const withPrefix = build(realBundle());
    const without = build({ ...realBundle(), volPrefix: null });
    expect(withPrefix.indicators.volatility).not.toBeNull();
    expect(without.indicators.volatility).toBeNull();
    expect(notesOf(without)).toMatch(/volatility unavailable: volatility multipliers need the SPY history prefix; see README: Volatility prefix/);
    // gate B counts days_in_state from the start of the calendar, so it can read shorter without the 2005-2016 history; nothing else moves
    const strip = (p: Panel) => JSON.parse(JSON.stringify({ ...p.indicators, volatility: null, vix_term: { ...p.indicators.vix_term, value: { ...p.indicators.vix_term!.value, days_in_state: null } } }));
    expect(strip(without)).toEqual(strip(withPrefix));
  });

  describePrivate("on the real series", () => {
    it("the other indicators are identical without the prefix (only volatility is withheld)", () => {
      const withPrefix = build(realBundle());
      const without = build({ ...realBundle(), volPrefix: null });
      for (const k of Object.keys(withPrefix.indicators) as (keyof Panel["indicators"])[]) {
        if (k !== "volatility") expect(without.indicators[k], k).toEqual(withPrefix.indicators[k]);
      }
    });
  });

  it("with it there is no such note", () => {
    expect(notesOf(build(realBundle()))).not.toMatch(/history prefix/);
  });
});

describe("a missing input nulls its indicator with a note and is never defaulted to risk-on", () => {
  const notesOf = (p: Panel) => p.notes.join("\n");

  it("no VIX: vix_term null, everything else intact", () => {
    const p = build(bundle({ vix: null }));
    expect(p.indicators.vix_term).toBeNull();
    expect(notesOf(p)).toMatch(/vix_term unavailable/);
    expect(p.indicators.e3_trend).not.toBeNull();
  });

  it("VIX feed older than 5 sessions: vix_term null with the date of the latest pair", () => {
    const b = realBundle();
    const cut = (s: { date: string[]; value: number[] }) => ({ date: s.date.filter((d) => d <= "2025-12-10"), value: s.value.filter((_, i) => s.date[i] <= "2025-12-10") });
    const p = build({ ...b, vix: cut(b.vix!), vix3m: cut(b.vix3m!) });
    expect(p.indicators.vix_term).toBeNull();
    expect(notesOf(p)).toMatch(/no VIX and VIX3M pair within 5 sessions.*2025-12-10/);
  });

  it("no Treasury data: yield_30y null; no navhist: spy_flows null", () => {
    const p = build(bundle({ dgs30: null, navhist: null }));
    expect(p.indicators.yield_30y).toBeNull();
    expect(p.indicators.spy_flows).toBeNull();
    expect(notesOf(p)).toMatch(/yield_30y unavailable/);
    expect(notesOf(p)).toMatch(/spy_flows unavailable/);
  });

  it("too little Treasury history: the level is shown but the state is withheld (null, not RISK_ON)", () => {
    const b = realBundle();
    const keep = b.dgs30!.date.length - 120;
    const p = build({ ...b, dgs30: { date: b.dgs30!.date.slice(keep), value: b.dgs30!.value.slice(keep) } });
    expect(p.indicators.yield_30y).not.toBeNull();
    expect(p.indicators.yield_30y!.state).toBeNull();
    expect(p.indicators.yield_30y!.value.z).toBeNull();
    expect(notesOf(p)).toMatch(/yield_30y: z undefined/);
  });

  it("no BAA10Y: credit C state is null (not RISK_ON) while HYG/IEF (C-h) survives; no HYG: C survives, C-h null", () => {
    const noBaa = build(bundle({ baa10y: null }));
    expect(noBaa.indicators.credit!.state).toBeNull();
    expect((noBaa.indicators.credit!.value.hyg_ief as { state: string }).state).toMatch(/^RISK_/);
    expect(notesOf(noBaa)).toMatch(/credit C unavailable/);
    const noHyg = build(bundle({ hyg: null }));
    expect(noHyg.indicators.credit!.state).toMatch(/^RISK_/);
    expect(noHyg.indicators.credit!.value.hyg_ief).toBeNull();
    const none = build(bundle({ baa10y: null, hyg: null }));
    expect(none.indicators.credit).toBeNull();
  });

  it("a missing sector ETF nulls the trend gates, momentum and breadth with one note; drawdown and volatility survive", () => {
    const b = realBundle();
    const p = build({ ...b, sectors: { ...b.sectors, XLK: undefined } });
    for (const k of ["e3_trend", "x100_trend", "momentum", "breadth"] as const) expect(p.indicators[k], k).toBeNull();
    expect(p.indicators.drawdown).not.toBeNull();
    expect(p.indicators.volatility).not.toBeNull();
    expect(notesOf(p)).toMatch(/sector ETF\(s\) XLK/);
  });

  it("fewer than 500 SPY bars: trend gates unavailable", () => {
    const b = realBundle();
    const n = 300;
    const p = build({ ...b, spy: { date: b.spy.date.slice(-n), value: b.spy.value.slice(-n) } });
    expect(p.indicators.e3_trend).toBeNull();
    expect(notesOf(p)).toMatch(/need >= 500/);
  });

  it("no SPY: throws (nothing to describe)", () => {
    expect(() => build({ ...realBundle(), spy: { date: [], value: [] } })).toThrow(/no SPY bars/);
  });

  it("stale navhist (older than the previous session) is flagged", () => {
    const b = realBundle();
    const n = b.navhist!;
    const keep = n.date.findIndex((d) => d > "2025-12-26");
    const p = build({ ...b, navhist: { date: n.date.slice(0, keep), nav: n.nav.slice(0, keep), shares: n.shares.slice(0, keep), tna: n.tna.slice(0, keep) } });
    expect(notesOf(p)).toMatch(/navhist.*stale|stale.*navhist/i);
  });

  it("notes passed in by the caller (adapter failures) are carried through", () => {
    const p = build(bundle({ notes: ["FRED VIXCLS unavailable: HTTP 503"] }));
    expect(p.notes[0]).toBe("FRED VIXCLS unavailable: HTTP 503");
  });
});
