import { computePanel } from "../../src/service/compute.ts";
import { runDaily } from "../../src/service/daily.ts";
import type { Config } from "../../src/service/config.ts";
import type { ServiceContext } from "../../src/service/daily.ts";
import { panelKey, readHealth } from "../../src/service/store.ts";
import { LAST_DATE, navhistXlsx, realFeeds, seededStore } from "../helpers/feeds.ts";
import { TEST_CONFIG, mockFetch } from "../helpers/mock-fetch.ts";

const feeds = realFeeds();
const fetchOk = (o = {}) => mockFetch(feeds, o, navhistXlsx);
const mkEnv = (extra: Partial<Config> = {}): ServiceContext => ({ store: seededStore(), config: { ...TEST_CONFIG, ...extra } });
const AFTER_CLOSE_EST = new Date("2025-12-31T21:05:00Z"); // 16:05 ET, Wednesday 2025-12-31 (the last fixture session)
const EARLY_EST = new Date("2025-12-31T20:05:00Z"); // the EDT-twin cron firing in winter: 15:05 ET, market still open

describe("computePanel (all feeds mocked, real data)", () => {
  it("fetches every feed and builds a full panel as of SPY's newest bar", async () => {
    const log: string[] = [];
    const p = await computePanel(mkEnv().config, { store: seededStore(), fetchFn: fetchOk({ log }), now: AFTER_CLOSE_EST });
    expect(p.as_of).toBe(LAST_DATE);
    for (const [k, v] of Object.entries(p.indicators)) expect(v, k).not.toBeNull();
    expect(log.length).toBeLessThanOrEqual(30); // Free plan allows 50 subrequests per invocation
    expect(log.some((u) => u.includes("data.alpaca.markets") && u.includes("/SPY/"))).toBe(true);
    expect(log.filter((u) => u.includes("treasury.gov")).length).toBe(3);
    expect(p.computed_at).toBe(AFTER_CLOSE_EST.toISOString());
  });

  it("fails open: each non-SPY feed down nulls only its indicators and adds a note", async () => {
    const cases: [string, string[]][] = [
      ["fred.stlouisfed.org", ["vix_term", "credit"]],
      ["treasury.gov", ["yield_30y"]],
      ["ssga.com", ["spy_flows"]],
    ];
    for (const [host, nulls] of cases) {
      const p = await computePanel(mkEnv().config, { store: seededStore(), fetchFn: fetchOk({ fail: [host] }), now: AFTER_CLOSE_EST });
      for (const n of nulls) {
        const ind = (p.indicators as Record<string, any>)[n];
        // credit keeps its HYG/IEF half when only BAA10Y is down
        if (n === "credit") expect(ind.state).toBeNull();
        else expect(ind, `${host} -> ${n}`).toBeNull();
      }
      expect(p.notes.length).toBeGreaterThan(0);
      expect(p.indicators.e3_trend).not.toBeNull();
    }
  });

  it("HYG / IEF / one sector down: nothing throws, the affected indicators degrade", async () => {
    const p = await computePanel(mkEnv().config, { store: seededStore(), fetchFn: fetchOk({ fail: ["/HYG/", "/XLU/"] }), now: AFTER_CLOSE_EST });
    expect(p.indicators.credit!.value.hyg_ief).toBeNull();
    expect(p.indicators.e3_trend).toBeNull();
    expect(p.notes.join("\n")).toMatch(/sector ETF XLU unavailable/);
    expect(p.indicators.volatility).not.toBeNull();
  });

  it("SPY down: the run throws (nothing to describe)", async () => {
    await expect(computePanel(mkEnv().config, { store: seededStore(), fetchFn: fetchOk({ fail: ["/SPY/"] }), now: AFTER_CLOSE_EST })).rejects.toThrow(/SPY bars/);
  });

  it("a hung feed times out as a note rather than hanging the run", async () => {
    const p = await computePanel(mkEnv().config, { store: seededStore(), fetchFn: fetchOk({ hang: ["treasury.gov"] }), now: AFTER_CLOSE_EST });
    expect(p.indicators.yield_30y).toBeNull();
    expect(p.notes.join("\n")).toMatch(/Treasury 30 Yr unavailable.*timeout/);
  });

  it("backfill: asOf cuts every feed at that date", async () => {
    const p = await computePanel(mkEnv().config, { store: seededStore(), fetchFn: fetchOk(), now: AFTER_CLOSE_EST, asOf: "2025-06-13" });
    expect(p.as_of).toBe("2025-06-13");
    expect(p.indicators.drawdown!.as_of).toBe("2025-06-13");
    await expect(computePanel(mkEnv().config, { store: seededStore(), fetchFn: fetchOk(), now: AFTER_CLOSE_EST, asOf: "2025-06-14" })).rejects.toThrow(/no SPY bar on 2025-06-14/); // a Saturday
  });
});

describe("runDaily", () => {
  it("computes after the close when SPY's newest bar is today, stores panel:<date> and panel:latest, records health", async () => {
    const env = mkEnv();
    const r = await runDaily(env, { trigger: "cron", now: AFTER_CLOSE_EST, fetchFn: fetchOk() });
    expect(r).toMatchObject({ outcome: "computed", date: LAST_DATE });
    const day = await env.store.get(panelKey(LAST_DATE));
    const latest = await env.store.get("panel:latest");
    expect(day).toEqual(latest);
    expect((day as any).as_of).toBe(LAST_DATE);
    const h = await readHealth(env.store);
    expect(h.last_computed_date).toBe(LAST_DATE);
    expect(h.last_run!.outcome).toBe("computed");
  });

  it("is idempotent per date: a second cron records a routine skip and does not refetch or overwrite", async () => {
    const env = mkEnv();
    await runDaily(env, { trigger: "cron", now: AFTER_CLOSE_EST, fetchFn: fetchOk() });
    const before = await env.store.get(panelKey(LAST_DATE));
    const log: string[] = [];
    const r = await runDaily(env, { trigger: "cron", now: new Date("2025-12-31T22:05:00Z"), fetchFn: fetchOk({ log }) });
    expect(r).toMatchObject({ outcome: "skipped", reason: "already_computed" });
    expect(log).toEqual([]);
    expect(await env.store.get(panelKey(LAST_DATE))).toEqual(before);
    expect((await readHealth(env.store)).last_skip).toBeNull(); // routine skips do not pose as problems
  });

  it("the cron that fires before 16:00 ET (the other DST offset) is a harmless skip: no fetch, nothing stored", async () => {
    const env = mkEnv();
    const log: string[] = [];
    const r = await runDaily(env, { trigger: "cron", now: EARLY_EST, fetchFn: fetchOk({ log }) });
    expect(r).toMatchObject({ outcome: "skipped", reason: "before_close" });
    expect(log).toEqual([]);
    expect(await env.store.get(panelKey(LAST_DATE))).toBeNull();
  });

  it("skips weekends without fetching", async () => {
    const env = mkEnv();
    const log: string[] = [];
    const r = await runDaily(env, { trigger: "cron", now: new Date("2026-01-03T21:05:00Z"), fetchFn: fetchOk({ log }) });
    expect(r).toMatchObject({ outcome: "skipped", reason: "weekend" });
    expect(log).toEqual([]);
  });

  it("records a skip when SPY's newest bar is not today's (holiday, or the close is not published yet) and stores nothing", async () => {
    const env = mkEnv();
    // the data API's newest bar is 2025-12-30 but the clock says 2025-12-31 after the close
    const r = await runDaily(env, { trigger: "cron", now: AFTER_CLOSE_EST, fetchFn: fetchOk({ spyThrough: "2025-12-30" }) });
    expect(r).toMatchObject({ outcome: "skipped", reason: "latest_spy_bar_2025-12-30_not_2025-12-31" });
    expect(await env.store.get("panel:latest")).toBeNull();
    const h = await readHealth(env.store);
    expect(h.last_skip!.reason).toMatch(/latest_spy_bar/);
    expect(h.last_computed_date).toBeNull();
  });

  it("an error (SPY down) is recorded, not thrown, and does not store a panel", async () => {
    const env = mkEnv();
    const r = await runDaily(env, { trigger: "cron", now: AFTER_CLOSE_EST, fetchFn: fetchOk({ fail: ["/SPY/"] }) });
    expect(r.outcome).toBe("error");
    expect(r.reason).toMatch(/SPY bars/);
    expect(await env.store.get("panel:latest")).toBeNull();
    expect((await readHealth(env.store)).last_error!.reason).toMatch(/SPY bars/);
  });

  it("a failed feed still stores a panel (degraded) and the run says how many notes it carries", async () => {
    const env = mkEnv();
    const r = await runDaily(env, { trigger: "cron", now: AFTER_CLOSE_EST, fetchFn: fetchOk({ fail: ["ssga.com"] }) });
    expect(r.outcome).toBe("computed");
    expect(r.reason).toMatch(/^ok_with_\d+_notes$/);
    expect(((await env.store.get("panel:latest")) as any).indicators.spy_flows).toBeNull();
  });

  it("manual backfill for a past date overwrites that date but never moves panel:latest backwards", async () => {
    const env = mkEnv();
    await runDaily(env, { trigger: "cron", now: AFTER_CLOSE_EST, fetchFn: fetchOk() });
    const r = await runDaily(env, { trigger: "manual", date: "2025-06-13", now: AFTER_CLOSE_EST, fetchFn: fetchOk() });
    expect(r).toMatchObject({ outcome: "computed", date: "2025-06-13" });
    expect(((await env.store.get(panelKey("2025-06-13"))) as any).as_of).toBe("2025-06-13");
    expect(((await env.store.get("panel:latest")) as any).as_of).toBe(LAST_DATE);
    // recompute of an already stored date overwrites (manual = explicit)
    const again = await runDaily(env, { trigger: "manual", date: "2025-06-13", now: AFTER_CLOSE_EST, fetchFn: fetchOk() });
    expect(again.outcome).toBe("computed");
  });

  it("manual runs reject non-trading dates, the future, and today before the close", async () => {
    const env = mkEnv();
    expect((await runDaily(env, { trigger: "manual", date: "2025-06-14", now: AFTER_CLOSE_EST, fetchFn: fetchOk() })).reason).toBe("date_not_a_weekday");
    expect((await runDaily(env, { trigger: "manual", date: "2026-01-02", now: AFTER_CLOSE_EST, fetchFn: fetchOk() })).reason).toBe("date_in_future");
    expect((await runDaily(env, { trigger: "manual", date: "2025-12-31", now: EARLY_EST, fetchFn: fetchOk() })).reason).toBe("before_close");
    expect((await runDaily(env, { trigger: "manual", date: "2025-06-16", now: AFTER_CLOSE_EST, fetchFn: fetchOk() })).outcome).toBe("computed"); // a Monday that exists in the data
    // a weekday the market was closed: no bar
    expect((await runDaily(env, { trigger: "manual", date: "2025-07-04", now: AFTER_CLOSE_EST, fetchFn: fetchOk() })).reason).toBe("no_spy_bar_2025-07-04");
  });
});
