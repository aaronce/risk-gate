// Alpaca market data REST v2, daily bars (read-only; never the trading API). Matches the reference backtest's data fetch:
// `timeframe=1Day`, `adjustment=all` (split/dividend adjusted), the feed left to Alpaca's default unless ALPACA_FEED is set.
// `https://data.alpaca.markets/v2/stocks/{symbol}/bars`, paginated with `page_token`.
import type { DailySeries } from "../core/panel.ts";
import { fetchOk, type FetchFn } from "./http.ts";

export const ALPACA_DATA_URL = "https://data.alpaca.markets";
const MAX_PAGES = 20;

export interface AlpacaConfig {
  keyId: string;
  secret: string;
  /** "sip" | "iex"; unset = Alpaca's default for the account (what the reference implementation's SDK call does). */
  feed?: string;
  /** Test hook / alternative host. */
  baseUrl?: string;
}

interface BarsPage {
  bars: { t: string; c: number }[] | null;
  next_page_token?: string | null;
}

/** Daily adjusted closes for one symbol from `start` (YYYY-MM-DD) to now, ascending, one per ET session date. */
export async function fetchAlpacaCloses(fetchFn: FetchFn, cfg: AlpacaConfig, symbol: string, start: string, end?: string): Promise<DailySeries> {
  if (!cfg.keyId || !cfg.secret) throw new Error(`Alpaca ${symbol}: ALPACA_API_KEY_ID / ALPACA_API_SECRET_KEY not set`);
  const date: string[] = [];
  const value: number[] = [];
  const seen = new Set<string>();
  let token: string | null | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const q = new URLSearchParams({ timeframe: "1Day", start, limit: "10000", adjustment: "all", sort: "asc" });
    if (end) q.set("end", end);
    if (cfg.feed) q.set("feed", cfg.feed);
    if (token) q.set("page_token", token);
    const url = `${cfg.baseUrl ?? ALPACA_DATA_URL}/v2/stocks/${encodeURIComponent(symbol)}/bars?${q}`;
    const init = { headers: { "APCA-API-KEY-ID": cfg.keyId, "APCA-API-SECRET-KEY": cfg.secret, accept: "application/json" } };
    let res: Response;
    try {
      res = await fetchOk(fetchFn, url, init, 25_000, `Alpaca ${symbol}`);
    } catch (err) {
      // one retry for a transient 429 / 5xx
      if (!/HTTP (429|5\d\d)/.test(String((err as Error).message))) throw err;
      await new Promise((r) => setTimeout(r, 400));
      res = await fetchOk(fetchFn, url, init, 25_000, `Alpaca ${symbol}`);
    }
    const body = (await res.json()) as BarsPage;
    for (const b of body.bars ?? []) {
      const d = String(b.t).slice(0, 10); // daily bars are stamped at the ET session open expressed in UTC: the first 10 chars are the session date
      if (seen.has(d) || !Number.isFinite(b.c)) continue;
      seen.add(d);
      date.push(d);
      value.push(b.c);
    }
    token = body.next_page_token;
    if (!token) break;
  }
  if (!date.length) throw new Error(`Alpaca ${symbol}: no bars returned`);
  return { date, value };
}
