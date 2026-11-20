import { buildPanel } from "../../src/core/panel.ts";
import { computePanel } from "../../src/worker/compute.ts";
import type { Env } from "../../src/worker/env.ts";
import { navhistXlsx, realBundle, realFeeds } from "../helpers/feeds.ts";
import { TEST_ENV, memoryKv, mockFetch } from "../helpers/mock-fetch.ts";

// CPU time of the scheduled compute path on realistic data sizes (see README, "Workers plan"). Node's process.cpuUsage() counts every
// thread of the process (V8 GC helpers, the zlib thread pool), so these numbers are an upper bound for the same work in workerd.
// The first call of a fresh process includes JIT warm-up (a cold isolate); later calls are warm.
const cpuMs = (t: NodeJS.CpuUsage) => (t.user + t.system) / 1000;
const env = { RISK_GATE_KV: memoryKv(), ...TEST_ENV } as unknown as Env;

describe("CPU time of the compute path", () => {
  it("measures buildPanel (pure) and the whole fetch+parse+build path, cold then warm", async () => {
    const feeds = realFeeds();
    const fetchFn = mockFetch(feeds, {}, navhistXlsx);
    const now = new Date("2025-12-31T21:05:00Z");

    // sizes behind the numbers
    const sizes = {
      spy_bars: feeds.spy.date.length, sector_bars_each: feeds.sectors.XLK.date.length, hyg_bars: feeds.hyg.date.length,
      fred_vix_rows: feeds.vix.date.length, fred_baa_rows: feeds.baa10y.date.length, treasury_rows: feeds.dgs30.date.length, navhist_rows_parsed: 1500,
    };

    let t0 = process.cpuUsage();
    const first = await computePanel(env, { fetchFn, now });
    const coldAll = cpuMs(process.cpuUsage(t0));
    const warmAll: number[] = [];
    for (let i = 0; i < 5; i++) {
      t0 = process.cpuUsage();
      await computePanel(env, { fetchFn, now });
      warmAll.push(cpuMs(process.cpuUsage(t0)));
    }

    const bundle = realBundle();
    const warmBuild: number[] = [];
    for (let i = 0; i < 5; i++) {
      t0 = process.cpuUsage();
      buildPanel(bundle, { computedAt: now.toISOString() });
      warmBuild.push(cpuMs(process.cpuUsage(t0)));
    }
    const med = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
    const summary = {
      sizes,
      fetch_parse_build_cold_ms: Math.round(coldAll),
      fetch_parse_build_warm_median_ms: Math.round(med(warmAll)),
      buildPanel_only_warm_median_ms: Math.round(med(warmBuild)),
    };
    console.log("CPU " + JSON.stringify(summary));
    expect(first.indicators.e3_trend).not.toBeNull();
    // regression guard, generous: the Paid plan allows 30 s of CPU per invocation by default
    expect(coldAll).toBeLessThan(5000);
  });
});
