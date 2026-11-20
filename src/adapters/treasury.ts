// US Treasury daily par yield curve CSV, the "30 Yr" column. Verified identical to FRED DGS30 on all overlapping days and about one day
// fresher (backtest/reports/riskgate_bonds_flows_review.md, section 4 / data sources).
import type { DailySeries } from "../core/panel.ts";
import { fetchText, type FetchFn } from "./http.ts";

export const treasuryUrl = (year: number) =>
  `https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/${year}/all?type=daily_treasury_yield_curve&field_tdr_date_value=${year}&page&_format=csv`;

/** Split one CSV line honouring double quotes. */
function splitCsv(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') q = !q;
    else if (ch === "," && !q) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

/** Parse the Treasury CSV: header with "Date" and "30 Yr", dates as MM/DD/YYYY; blank cells (30 Yr not yet published) are skipped. */
export function parseTreasuryCsv(text: string, column = "30 Yr"): DailySeries {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "");
  if (!lines.length) throw new Error("Treasury CSV is empty");
  const head = splitCsv(lines[0]);
  const di = head.indexOf("Date");
  const ci = head.indexOf(column);
  if (di < 0 || ci < 0) throw new Error(`Treasury CSV has no "Date" / "${column}" column (header: ${head.slice(0, 4).join("|")}...)`);
  const rows: [string, number][] = [];
  for (const line of lines.slice(1)) {
    const f = splitCsv(line);
    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(f[di] ?? "");
    const v = f[ci] === undefined || f[ci] === "" ? NaN : Number(f[ci]);
    if (!m || !Number.isFinite(v)) continue;
    rows.push([`${m[3]}-${m[1]}-${m[2]}`, v]);
  }
  rows.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return { date: rows.map((r) => r[0]), value: rows.map((r) => r[1]) };
}

/** The current year and the previous `years - 1` calendar years, concatenated ascending (years that fail are skipped, the first error is returned in `errors`). */
export async function fetchTreasury30y(fetchFn: FetchFn, currentYear: number, years: number): Promise<{ series: DailySeries; errors: string[] }> {
  const errors: string[] = [];
  const all = new Map<string, number>();
  const results = await Promise.allSettled(
    Array.from({ length: years }, (_, k) => fetchText(fetchFn, treasuryUrl(currentYear - k), undefined, 20_000, `Treasury ${currentYear - k}`).then((t) => parseTreasuryCsv(t))),
  );
  for (const r of results) {
    if (r.status === "fulfilled") r.value.date.forEach((d, i) => all.set(d, r.value.value[i]));
    else errors.push(String((r.reason as Error)?.message ?? r.reason));
  }
  const dates = [...all.keys()].sort();
  if (!dates.length) throw new Error(`Treasury 30 Yr: no data (${errors.join("; ") || "empty"})`);
  return { series: { date: dates, value: dates.map((d) => all.get(d)!) }, errors };
}
