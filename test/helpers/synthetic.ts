// Deterministic synthetic feeds (no fs, no network) for the workerd test project: a seeded random-walk market with the right shape
// (weekday sessions, 2016 onward, FRED lagging a session). Values are plausible, not real; the core's correctness is pinned by the golden
// fixtures in the Node project, these tests are about the Worker's orchestration, auth and storage.
import type { DailySeries } from "../../src/core/panel.ts";
import type { Feeds } from "./mock-fetch.ts";
import { SECTOR_ETFS } from "../../src/core/regime.ts";

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function weekdays(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) {
    const d = new Date(t);
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

const walk = (dates: string[], seed: number, start: number, drift: number, vol: number): DailySeries => {
  const r = rng(seed);
  let x = start;
  return { date: dates, value: dates.map(() => (x *= 1 + drift + vol * (r() + r() + r() - 1.5))) };
};

/** Feeds through `last` (inclusive). VIX / VIX3M stop one session earlier, as FRED does. */
export function syntheticFeeds(last: string): Feeds {
  const dates = weekdays("2016-01-04", last);
  const sectors: Record<string, DailySeries> = {};
  SECTOR_ETFS.forEach((s, i) => (sectors[s] = walk(dates, 100 + i, 50, 0.0004, 0.01)));
  const lagged = dates.slice(0, -1);
  const vix = walk(lagged, 7, 16, 0, 0.03);
  const vix3m = { date: lagged, value: vix.value.map((v) => v * 1.08) };
  const baa = walk(dates, 8, 2.2, 0, 0.004);
  const dgs30 = walk(dates, 9, 3.0, 0, 0.004);
  const nav = dates.slice(-1500, -1);
  const shares = walk(nav, 10, 9e8, 0.0001, 0.002);
  return {
    spy: walk(dates, 1, 200, 0.0005, 0.01),
    hyg: walk(dates, 2, 80, 0.0001, 0.003),
    ief: walk(dates, 3, 100, 0.0001, 0.003),
    sectors, vix, vix3m, baa10y: baa, dgs30,
    navhist: { date: nav, nav: nav.map(() => 400), shares: shares.value, tna: shares.value.map((s) => s * 400) },
  };
}
