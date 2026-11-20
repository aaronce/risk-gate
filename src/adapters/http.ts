// Shared fetch helpers: every adapter takes an injectable `fetch`, uses a timeout, and throws a short Error the caller turns into a note
// (fail open: a failed feed nulls its indicator, it never fails the panel).
export type FetchFn = typeof fetch;

export const DEFAULT_TIMEOUT_MS = 20_000;
/** Some public hosts (ssga.com, treasury.gov) reject requests without a browser-like User-Agent. */
export const UA = "Mozilla/5.0 (compatible; risk-gate-worker/1.0)";

export async function fetchOk(fetchFn: FetchFn, url: string, init: RequestInit = {}, timeoutMs = DEFAULT_TIMEOUT_MS, label = url): Promise<Response> {
  let res: Response;
  try {
    res = await fetchFn(url, { ...init, headers: { "user-agent": UA, ...(init.headers ?? {}) }, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    throw new Error(`${label}: ${(err as Error)?.name === "TimeoutError" ? `timeout after ${timeoutMs} ms` : String((err as Error)?.message ?? err)}`);
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw new Error(`${label}: HTTP ${res.status}`);
  }
  return res;
}

export async function fetchText(fetchFn: FetchFn, url: string, init?: RequestInit, timeoutMs?: number, label?: string): Promise<string> {
  return (await fetchOk(fetchFn, url, init, timeoutMs, label)).text();
}

export async function fetchBytes(fetchFn: FetchFn, url: string, init?: RequestInit, timeoutMs?: number, label?: string): Promise<Uint8Array> {
  return new Uint8Array(await (await fetchOk(fetchFn, url, init, timeoutMs, label)).arrayBuffer());
}
