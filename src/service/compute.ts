// I/O glue: fetch every feed (all fail open except SPY), assemble the bundle and build the panel.
import { fetchAlpacaCloses, type AlpacaConfig } from "../adapters/alpaca.ts";
import { fetchFredSeries } from "../adapters/fred.ts";
import type { FetchFn } from "../adapters/http.ts";
import { fetchSpyNavhist } from "../adapters/ssga.ts";
import { fetchTreasury30y } from "../adapters/treasury.ts";
import type { Navhist } from "../core/extras.ts";
import { buildPanel, type DailySeries, type Panel, type SeriesBundle } from "../core/panel.ts";
import { SECTOR_ETFS } from "../core/regime.ts";
import { addDays } from "./clock.ts";
import type { Config } from "./config.ts";
import type { Store } from "./store.ts";
import { readVolPrefix } from "./vol-prefix.ts";

/** Live history requested for SPY / HYG / IEF: Alpaca's daily history starts in 2016 (the operator-provided prefix covers 2005-2016). */
export const LONG_START = "2016-01-01";
/** Calendar days of sector-ETF history (~900 sessions, above the 500-bar warm-up and the 800-bar window). */
export const SECTOR_LOOKBACK_DAYS = 1300;
/** FRED start for VIX / VIX3M (the vol prefix's first date) and BAA10Y (the context fixture's start). */
export const VIX_START = "2005-06-01";
export const BAA_START = "2003-01-01";

const cut = (s: DailySeries, asOf: string): DailySeries => {
  const n = s.date.findIndex((d) => d > asOf);
  return n < 0 ? s : { date: s.date.slice(0, n), value: s.value.slice(0, n) };
};
/** The row for `asOf` itself is not yet published at that session (State Street lags by about a session) and is never used by the 1-session-lagged flow. */
const cutNav = (n: Navhist, asOf: string): Navhist => {
  const k = n.date.findIndex((d) => d >= asOf);
  return k < 0 ? n : { date: n.date.slice(0, k), nav: n.nav.slice(0, k), shares: n.shares.slice(0, k), tna: n.tna.slice(0, k) };
};

export interface GatherOptions {
  fetchFn: FetchFn;
  /** Wall-clock now; used for lookback windows and the Treasury year. */
  now: Date;
  /** Describe the panel as of this date (backfill); default = the newest SPY bar. */
  asOf?: string;
  /** Where the optional `config:vol-prefix` lives. Without a store (or without a stored prefix) the volatility indicator is null with a note. */
  store?: Store;
}

export function alpacaConfig(config: Config): AlpacaConfig {
  return { keyId: config.alpacaKeyId, secret: config.alpacaSecret, feed: config.alpacaFeed || undefined };
}

/** Fetch every feed. SPY failure throws; any other failure becomes a note and a null feed. */
export async function gatherBundle(config: Config, o: GatherOptions): Promise<SeriesBundle> {
  const { fetchFn, now } = o;
  const cfg = alpacaConfig(config);
  const anchor = o.asOf ?? now.toISOString().slice(0, 10);
  const sectorStart = addDays(anchor, -SECTOR_LOOKBACK_DAYS);
  const years = Math.max(1, Math.min(6, Number(config.treasuryYears) || 3));
  const notes: string[] = [];

  const settle = async <T>(label: string, p: Promise<T>): Promise<T | null> => {
    try {
      return await p;
    } catch (err) {
      notes.push(`${label} unavailable: ${String((err as Error)?.message ?? err)}`);
      return null;
    }
  };

  const spyP = fetchAlpacaCloses(fetchFn, cfg, "SPY", LONG_START);
  const sectorP = SECTOR_ETFS.map((s) => settle(`sector ETF ${s}`, fetchAlpacaCloses(fetchFn, cfg, s, sectorStart)));
  const [spy, sectorsArr, hyg, ief, vix, vix3m, baa, tsy, nav] = await Promise.all([
    spyP.catch((err) => {
      throw new Error(`SPY bars: ${String((err as Error)?.message ?? err)}`);
    }),
    Promise.all(sectorP),
    settle("HYG bars", fetchAlpacaCloses(fetchFn, cfg, "HYG", LONG_START)),
    settle("IEF bars", fetchAlpacaCloses(fetchFn, cfg, "IEF", LONG_START)),
    settle("FRED VIXCLS", fetchFredSeries(fetchFn, "VIXCLS", VIX_START, 100)),
    settle("FRED VXVCLS", fetchFredSeries(fetchFn, "VXVCLS", VIX_START, 100)),
    settle("FRED BAA10Y", fetchFredSeries(fetchFn, "BAA10Y", BAA_START, 504)),
    settle("Treasury 30 Yr", fetchTreasury30y(fetchFn, Number(anchor.slice(0, 4)), years)),
    settle("State Street SPY navhist", fetchSpyNavhist(fetchFn, 1500)),
  ]);
  const volPrefix = o.store ? await readVolPrefix(o.store) : null;
  if (tsy?.errors.length) notes.push(...tsy.errors.map((e) => `Treasury partial: ${e}`));

  const asOf = o.asOf ?? spy.date[spy.date.length - 1];
  const sectors: SeriesBundle["sectors"] = {};
  SECTOR_ETFS.forEach((s, i) => {
    if (sectorsArr[i]) sectors[s] = cut(sectorsArr[i]!, asOf);
  });
  const spyCut = cut(spy, asOf);
  return {
    spy: spyCut,
    sectors,
    hyg: hyg && cut(hyg, asOf),
    ief: ief && cut(ief, asOf),
    vix: vix && cut(vix, asOf),
    vix3m: vix3m && cut(vix3m, asOf),
    baa10y: baa && cut(baa, asOf),
    dgs30: tsy && cut(tsy.series, asOf),
    navhist: nav && cutNav(nav, asOf),
    volPrefix,
    notes,
  };
}

/** Fetch and build. `asOf` (backfill) requires SPY to have a bar on that date. */
export async function computePanel(config: Config, o: GatherOptions): Promise<Panel> {
  const bundle = await gatherBundle(config, o);
  const last = bundle.spy.date[bundle.spy.date.length - 1];
  if (o.asOf && last !== o.asOf) throw new NoBarError(`no SPY bar on ${o.asOf} (latest on or before it: ${last ?? "none"})`);
  return buildPanel(bundle, { computedAt: o.now.toISOString() });
}

export class NoBarError extends Error {}
