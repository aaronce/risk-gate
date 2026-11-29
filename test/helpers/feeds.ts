// Node-only test helpers: feeds built from the private golden fixtures (real SPY / sector / HYG / IEF / FRED / Treasury / State Street data,
// 2005-2025) when they are linked in (`npm run fixtures:link`), and from deterministic synthetic feeds when they are not. Either way the result
// is a SeriesBundle (for the pure core) and a mocked `fetch` (for the adapters and the daily run). Assertions that depend on real values live
// only in describePrivate blocks.
import { addDays } from "../../src/service/clock.ts";
import type { DailySeries, SeriesBundle } from "../../src/core/panel.ts";
import { SECTOR_ETFS } from "../../src/core/regime.ts";
import { VOL_PREFIX_KEY } from "../../src/service/vol-prefix.ts";
import { buildNavhistXlsx } from "./xlsx.ts";
import { HAVE_PRIVATE, loadPrivate } from "./private.ts";
import { memoryStore } from "./mock-fetch.ts";
import { syntheticFeeds, syntheticVolPrefix } from "./synthetic.ts";

/** Present only with the private fixtures linked; the tests that read these are inside describePrivate. */
export const regimeFx: any = loadPrivate("market-regime-golden.json");
export const contextFx: any = loadPrivate("market-regime-context-golden.json");
export const extrasFx: any = loadPrivate("panel-extras-golden.json");
/** The SPY 2005-2016 prefix the volatility indicator needs: the real one when linked, a synthetic one otherwise. */
export const volPrefix: { meta?: Record<string, unknown>; dates: string[]; close: number[] } = loadPrivate("vol-prefix.json") ?? syntheticVolPrefix();
/** An in-memory store that already holds the prefix, as after `risk-gate vol-prefix set` / PUT /v1/config/vol-prefix. */
export const seededStore = () => memoryStore({ [VOL_PREFIX_KEY]: volPrefix });

/** The newest session the feeds cover (the last session of the 2005-2025 fixtures; the synthetic feeds end on the same date). */
export const LAST_DATE: string = contextFx ? contextFx.dates[contextFx.dates.length - 1] : "2025-12-31";
const synthetic = HAVE_PRIVATE ? null : syntheticFeeds(LAST_DATE);

/** A State Street style workbook built from the last rows of the navhist series (no vendor file is stored). */
const NAV_ROWS = 1600;
const navSrc = extrasFx ? extrasFx.navhist : synthetic!.navhist;
export const navhistRows = navSrc.date.slice(-NAV_ROWS).map((date: string, i: number) => {
  const k = navSrc.date.length - Math.min(NAV_ROWS, navSrc.date.length) + i;
  return { date, nav: navSrc.nav[k], shares: navSrc.shares[k], tna: navSrc.tna[k] };
});
export const navhistXlsx = buildNavhistXlsx(navhistRows);

const nn = (a: (number | null)[]) => a.map((v) => (v === null ? NaN : v));
const pick = (dates: string[], vals: number[], from: string, to = "9999-12-31"): DailySeries => {
  const date: string[] = [];
  const value: number[] = [];
  dates.forEach((d, i) => {
    if (d >= from && d <= to && Number.isFinite(vals[i])) {
      date.push(d);
      value.push(vals[i]);
    }
  });
  return { date, value };
};

import type { Feeds } from "./mock-fetch.ts";
export type { Feeds };

/** All feeds exactly as the live adapters would deliver them for a run on `LAST_DATE` (Alpaca history from 2016, FRED VIX one session behind). */
export function realFeeds(opts: { fredLag?: boolean } = {}): Feeds {
  if (synthetic) return synthetic; // private fixtures absent: deterministic synthetic feeds with the same shape (FRED VIX already a session behind)
  const lag = opts.fredLag ?? true;
  const to = LAST_DATE;
  const spy = pick(contextFx.dates, nn(contextFx.spy), "2016-01-01");
  const hyg = pick(contextFx.dates, nn(contextFx.hyg), "2016-01-01");
  const ief = pick(contextFx.dates, nn(contextFx.ief), "2016-01-01");
  const sectors: Record<string, DailySeries> = {};
  for (const s of SECTOR_ETFS) sectors[s] = pick(regimeFx.dates, nn(regimeFx.sectors[s]), "2017-01-01");
  const upto = (o: { date: string[]; value: number[] }, end: string): DailySeries => pick(o.date, o.value, "0000-01-01", end);
  const end = lag ? addDays(to, -1) : to;
  return {
    spy, hyg, ief, sectors,
    vix: upto(extrasFx.vix, end), vix3m: upto(extrasFx.vix3m, end), baa10y: upto(contextFx.baa, to), dgs30: upto(extrasFx.dgs30, to),
    navhist: { date: extrasFx.navhist.date, nav: extrasFx.navhist.nav, shares: extrasFx.navhist.shares, tna: extrasFx.navhist.tna },
  };
}

export function realBundle(opts: { fredLag?: boolean } = {}): SeriesBundle {
  const f = realFeeds(opts);
  return {
    spy: f.spy, sectors: f.sectors, hyg: f.hyg, ief: f.ief, vix: f.vix, vix3m: f.vix3m, baa10y: f.baa10y, dgs30: f.dgs30, navhist: f.navhist,
    volPrefix, notes: [],
  };
}


export { memoryStore, TEST_CONFIG } from "./mock-fetch.ts";

/** The bundle a run on `asOf` would have seen: every series cut at `asOf`, FRED VIX / VIX3M one session behind. */
export function realBundleAsOf(asOf: string): SeriesBundle {
  const b = realBundle({ fredLag: false });
  const cut = (s: DailySeries | null, strict = false): DailySeries | null => {
    if (!s) return s;
    const keep = s.date.map((d) => (strict ? d < asOf : d <= asOf));
    return { date: s.date.filter((_, i) => keep[i]), value: s.value.filter((_, i) => keep[i]) };
  };
  const sectors: SeriesBundle["sectors"] = {};
  for (const [k, v] of Object.entries(b.sectors)) sectors[k] = cut(v!)!;
  const n = b.navhist!;
  const k = n.date.findIndex((d) => d >= asOf);
  return {
    ...b, spy: cut(b.spy)!, sectors, hyg: cut(b.hyg), ief: cut(b.ief), vix: cut(b.vix, true), vix3m: cut(b.vix3m, true), baa10y: cut(b.baa10y), dgs30: cut(b.dgs30),
    navhist: { date: n.date.slice(0, k), nav: n.nav.slice(0, k), shares: n.shares.slice(0, k), tna: n.tna.slice(0, k) },
  };
}
