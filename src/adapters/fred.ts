// FRED fredgraph.csv (no API key): VIXCLS, VXVCLS, BAA10Y. FRED publishes VIX / VIX3M with a one-session lag, so the newest observation is
// normally the previous trading day; the panel says so in `notes`. A missing '.' observation (holiday) is dropped, as the backtest does.
import { parseFredCsv } from "../core/context.ts";
import type { DailySeries } from "../core/panel.ts";
import { fetchText, type FetchFn } from "./http.ts";

export const FRED_URL = "https://fred.stlouisfed.org/graph/fredgraph.csv";

export async function fetchFredSeries(fetchFn: FetchFn, id: string, since: string, minRows = 1): Promise<DailySeries> {
  const text = await fetchText(fetchFn, `${FRED_URL}?id=${encodeURIComponent(id)}&cosd=${since}`, undefined, 20_000, `FRED ${id}`);
  const p = parseFredCsv(text);
  if (p.value.length < minRows) throw new Error(`FRED ${id}: only ${p.value.length} observations (need ${minRows})`);
  return { date: p.date, value: p.value };
}
