import type { Store } from "../../src/service/store.ts";
// Pure (no fs) test helpers shared by the Node and workerd test projects: a mocked `fetch` serving the live feeds' formats
// (Alpaca bars JSON with pagination, FRED CSV, Treasury CSV, State Street xlsx bytes) from a `Feeds` object, and an in-memory KV.
import { SECTOR_ETFS } from "../../src/core/regime.ts";
import type { DailySeries } from "../../src/core/panel.ts";
import type { Navhist } from "../../src/core/extras.ts";

export interface Feeds {
  spy: DailySeries;
  hyg: DailySeries;
  ief: DailySeries;
  sectors: Record<string, DailySeries>;
  vix: DailySeries;
  vix3m: DailySeries;
  baa10y: DailySeries;
  dgs30: DailySeries;
  navhist: Navhist;
}

// ---------------------------------------------------------------------------------------------------------------------
// mocked fetch
// ---------------------------------------------------------------------------------------------------------------------
export interface MockOptions {
  /** hosts (or URL substrings) that answer HTTP 503 */
  fail?: string[];
  /** URL substrings that never answer (rejects as a timeout) */
  hang?: string[];
  /** Alpaca page size, to exercise pagination */
  pageSize?: number;
  /** records every URL requested */
  log?: string[];
  /** truncate SPY (and everything else) to bars on or before this date */
  spyThrough?: string;
}

const csvFred = (id: string, s: DailySeries, since: string) => `observation_date,${id}\n${s.date.map((d, i) => (d >= since ? `${d},${s.value[i]}` : null)).filter(Boolean).join("\n")}\n`;

function treasuryCsv(s: DailySeries, year: string): string {
  const head = '"Date","1 Mo","1.5 Month","2 Mo","3 Mo","4 Mo","6 Mo","1 Yr","2 Yr","3 Yr","5 Yr","7 Yr","10 Yr","20 Yr","30 Yr"';
  const rows = s.date
    .map((d, i) => [d, s.value[i]] as const)
    .filter(([d]) => d.startsWith(year))
    .reverse() // Treasury lists the newest day first
    .map(([d, v]) => `"${d.slice(5, 7)}/${d.slice(8, 10)}/${d.slice(0, 4)}",4.1,4.1,4.1,4.1,4.1,4.1,4.1,4.1,4.1,4.1,4.1,4.1,4.1,${v}`);
  return [head, ...rows].join("\n") + "\n";
}

export function mockFetch(f: Feeds, opts: MockOptions = {}, xlsx: Uint8Array | null = null): typeof fetch {
  const through = opts.spyThrough;
  const clip = (s: DailySeries): DailySeries => {
    if (!through) return s;
    const n = s.date.findIndex((d) => d > through);
    return n < 0 ? s : { date: s.date.slice(0, n), value: s.value.slice(0, n) };
  };
  const bars: Record<string, DailySeries> = { SPY: clip(f.spy), HYG: clip(f.hyg), IEF: clip(f.ief) };
  for (const s of SECTOR_ETFS) bars[s] = clip(f.sectors[s]);
  const pageSize = opts.pageSize ?? 1000;
  // response bodies are memoised per URL so repeated runs (the CPU measurement) cost only what the Worker itself would spend parsing them
  const memo = new Map<string, string>();
  const text = (key: string, make: () => string) => {
    let v = memo.get(key);
    if (v === undefined) memo.set(key, (v = make()));
    return v;
  };
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    opts.log?.push(url);
    if (opts.hang?.some((h) => url.includes(h))) throw Object.assign(new Error("The operation was aborted due to timeout"), { name: "TimeoutError" });
    if (opts.fail?.some((h) => url.includes(h))) return new Response("service unavailable", { status: 503 });
    const u = new URL(url);
    if (u.hostname === "data.alpaca.markets") {
      const h = new Headers(init?.headers);
      if (h.get("APCA-API-KEY-ID") !== "test-key") return new Response("forbidden", { status: 403 });
      const sym = decodeURIComponent(u.pathname.split("/")[3]);
      const s = bars[sym];
      if (!s) return new Response("not found", { status: 404 });
      const start = u.searchParams.get("start") ?? "0000";
      const from = Number(u.searchParams.get("page_token") ?? 0);
      const idx = s.date.map((d, i) => i).filter((i) => s.date[i] >= start);
      const page = idx.slice(from, from + pageSize);
      const next = from + pageSize < idx.length ? String(from + pageSize) : null;
      const body = text(url, () => JSON.stringify({ bars: page.map((i) => ({ t: `${s.date[i]}T05:00:00Z`, o: s.value[i], h: s.value[i], l: s.value[i], c: s.value[i], v: 1, n: 1, vw: s.value[i] })), symbol: sym, next_page_token: next }));
      return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.hostname === "fred.stlouisfed.org") {
      const id = u.searchParams.get("id")!;
      const since = u.searchParams.get("cosd") ?? "0000";
      const src = id === "VIXCLS" ? f.vix : id === "VXVCLS" ? f.vix3m : id === "BAA10Y" ? f.baa10y : null;
      return src ? new Response(text(url, () => csvFred(id, clip(src), since)), { status: 200 }) : new Response("bad id", { status: 400 });
    }
    if (u.hostname === "home.treasury.gov") {
      const year = u.pathname.split("/").slice(-2)[0];
      return new Response(text(url, () => treasuryCsv(clip(f.dgs30), year)), { status: 200 });
    }
    if (u.hostname === "www.ssga.com") return xlsx ? new Response(xlsx, { status: 200 }) : new Response("not found", { status: 404 });
    return new Response("unexpected host " + u.hostname, { status: 500 });
  }) as typeof fetch;
}

export const TEST_ENV = { ALPACA_API_KEY_ID: "test-key", ALPACA_API_SECRET_KEY: "test-secret", RISK_GATE_TOKEN: "test-token" };
export const TEST_CONFIG = { token: "test-token", alpacaKeyId: "test-key", alpacaSecret: "test-secret" };

/** An in-memory Store (JSON round trip, like every real backend) for Node tests. */
export function memoryStore(initial: Record<string, unknown> = {}): Store & { dump(): Map<string, string> } {
  const m = new Map<string, string>(Object.entries(initial).map(([k, v]) => [k, JSON.stringify(v)]));
  return {
    async get<T>(key: string) {
      const v = m.get(key);
      return v === undefined ? null : (JSON.parse(v) as T);
    },
    async put(key: string, value: unknown) {
      m.set(key, JSON.stringify(value));
    },
    dump: () => m,
  };
}
