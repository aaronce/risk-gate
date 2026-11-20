// State Street SPY navhist workbook: daily NAV, shares outstanding and total net assets (newest row first), published with a lag of about
// one session (the last row is normally the previous trading day). This is the source of indicator F.
// URL and format verified in backtest/reports/riskgate_bonds_flows_review.md (section 4, data sources).
import type { Navhist } from "../core/extras.ts";
import { fetchBytes, type FetchFn } from "./http.ts";
import { readXlsxPrefix } from "./xlsx.ts";

export const SSGA_SPY_NAVHIST_URL = "https://www.ssga.com/library-content/products/fund-data/etfs/us/navhist-us-en-spy.xlsx";
const MONTHS: Record<string, string> = { jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06", jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12" };

/** "19-Nov-2026" or an Excel serial day number to YYYY-MM-DD; null when it is neither. */
export function toIsoDate(v: string | number | null): string | null {
  if (typeof v === "number") return Number.isFinite(v) && v > 20000 && v < 80000 ? new Date(Math.round((v - 25569) * 86400000)).toISOString().slice(0, 10) : null;
  if (typeof v !== "string") return null;
  const m = /^(\d{1,2})-([A-Za-z]{3})[a-z]*-(\d{4})$/.exec(v.trim());
  if (!m || !MONTHS[m[2].toLowerCase()]) return null;
  return `${m[3]}-${MONTHS[m[2].toLowerCase()]}-${m[1].padStart(2, "0")}`;
}

/**
 * Parse the workbook bytes: locate the header row ("Date", "NAV", "Shares Outstanding", "Total Net Assets"), then read data rows until the
 * first row without a parseable date (the disclaimer block). At most `maxRows` rows (newest first) are returned, ascending.
 */
export async function parseNavhistXlsx(bytes: Uint8Array, maxRows = 1500): Promise<Navhist> {
  // ~240 bytes per data row in the sheet XML, plus the title rows
  const { rows } = await readXlsxPrefix(bytes, { maxSheetBytes: Math.max(20_000, maxRows * 260 + 12_000) });
  let cols: { date: string; nav: string; shares: string; tna: string } | null = null;
  const out: { d: string; nav: number; sh: number; tna: number }[] = [];
  for (const r of rows) {
    if (!cols) {
      const byText = (re: RegExp) => r.cells.find((c) => typeof c.value === "string" && re.test(c.value.trim()))?.col;
      const date = byText(/^date$/i);
      const nav = byText(/^nav$/i);
      const shares = byText(/^shares outstanding$/i);
      const tna = byText(/^total net assets$/i);
      if (date && nav && shares && tna) cols = { date, nav, shares, tna };
      continue;
    }
    const get = (col: string) => r.cells.find((c) => c.col === col)?.value ?? null;
    const d = toIsoDate(get(cols.date));
    if (!d) {
      if (out.length) break; // end of the data block
      continue;
    }
    const nav = Number(get(cols.nav));
    const sh = Number(get(cols.shares));
    const tna = Number(get(cols.tna));
    out.push({ d, nav: Number.isFinite(nav) ? nav : NaN, sh: Number.isFinite(sh) ? sh : NaN, tna: Number.isFinite(tna) ? tna : NaN });
    if (out.length >= maxRows) break;
  }
  if (!cols) throw new Error('SPY navhist: header row ("Date", "NAV", "Shares Outstanding", "Total Net Assets") not found');
  if (!out.length) throw new Error("SPY navhist: no data rows");
  out.sort((a, b) => (a.d < b.d ? -1 : 1));
  return { date: out.map((r) => r.d), nav: out.map((r) => r.nav), shares: out.map((r) => r.sh), tna: out.map((r) => r.tna) };
}

export async function fetchSpyNavhist(fetchFn: FetchFn, maxRows = 1500): Promise<Navhist> {
  const bytes = await fetchBytes(fetchFn, SSGA_SPY_NAVHIST_URL, undefined, 30_000, "State Street SPY navhist");
  return parseNavhistXlsx(bytes, maxRows);
}
