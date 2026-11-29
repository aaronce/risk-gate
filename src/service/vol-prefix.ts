// The optional SPY history prefix for the volatility multiplier's expanding median (Alpaca's daily history starts in 2016; the reference
// backtest's starts in 2005). It is not bundled with the code: an operator uploads it once per deployment and it lives in the Store under
// `config:vol-prefix`. See README, "Volatility prefix".
import { isIsoDate } from "./clock.ts";
import type { Store } from "./store.ts";

export const VOL_PREFIX_KEY = "config:vol-prefix";
/** The 2005-2016 history is ~2,900 rows; fewer than this cannot be the prefix the expanding median needs. */
export const VOL_PREFIX_MIN_ROWS = 2000;
export const VOL_PREFIX_MAX_BYTES = 1024 * 1024;

export interface VolPrefixDoc {
  meta?: Record<string, unknown>;
  dates: string[];
  close: number[];
}
export interface VolPrefixSummary {
  present: boolean;
  first_date: string | null;
  last_date: string | null;
  rows: number;
}

/** Returns an error message, or null when `v` is a usable prefix: ascending ISO dates, finite positive closes, equal lengths, >= 2000 rows. */
export function validateVolPrefix(v: unknown): string | null {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return "body must be a JSON object with `dates` and `close` arrays";
  const { dates, close, meta } = v as Record<string, unknown>;
  if (!Array.isArray(dates) || !Array.isArray(close)) return "`dates` and `close` must be arrays";
  if (dates.length !== close.length) return "`dates` and `close` must have the same length";
  if (dates.length < VOL_PREFIX_MIN_ROWS) return `at least ${VOL_PREFIX_MIN_ROWS} rows are required (got ${dates.length})`;
  if (meta !== undefined && (typeof meta !== "object" || meta === null || Array.isArray(meta))) return "`meta` must be an object when present";
  for (let i = 0; i < dates.length; i++) {
    const d = dates[i];
    if (typeof d !== "string" || !isIsoDate(d)) return `dates[${i}] is not a YYYY-MM-DD date`;
    if (i > 0 && !(d > (dates[i - 1] as string))) return `dates must be strictly ascending (dates[${i}])`;
    const c = close[i];
    if (typeof c !== "number" || !Number.isFinite(c) || c <= 0) return `close[${i}] must be a finite positive number`;
  }
  return null;
}

/** Keeps only the known fields (so an upload cannot smuggle arbitrary data into the store). */
export function normalizeVolPrefix(v: VolPrefixDoc, uploadedAt?: string): VolPrefixDoc {
  const meta: Record<string, unknown> = {};
  if (v.meta) for (const [k, x] of Object.entries(v.meta)) if (typeof x === "string" || Array.isArray(x)) meta[k] = x;
  if (uploadedAt) meta.uploaded_at = uploadedAt;
  return { meta, dates: v.dates, close: v.close };
}

export function summarizeVolPrefix(v: VolPrefixDoc | null): VolPrefixSummary {
  if (!v) return { present: false, first_date: null, last_date: null, rows: 0 };
  return { present: true, first_date: v.dates[0] ?? null, last_date: v.dates[v.dates.length - 1] ?? null, rows: v.dates.length };
}

/** The stored prefix, or null when absent, unreadable or invalid (a bad value must never be spliced into the history). */
export async function readVolPrefix(store: Store): Promise<VolPrefixDoc | null> {
  try {
    const v = await store.get<VolPrefixDoc>(VOL_PREFIX_KEY);
    return v !== null && validateVolPrefix(v) === null ? v : null;
  } catch {
    return null;
  }
}

export async function writeVolPrefix(store: Store, v: VolPrefixDoc, uploadedAt?: string): Promise<VolPrefixSummary> {
  const err = validateVolPrefix(v);
  if (err) throw new Error(err);
  const doc = normalizeVolPrefix(v, uploadedAt);
  await store.put(VOL_PREFIX_KEY, doc);
  return summarizeVolPrefix(doc);
}
