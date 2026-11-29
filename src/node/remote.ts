// Calls a deployed risk-gate instance (Worker or container) over HTTP, for `latest` / `panel` / `health` / `schema` with --remote.
export interface RemoteOptions {
  url: string;
  token?: string;
  fetchFn?: typeof fetch;
}

export class RemoteError extends Error {}

export async function remoteGet(o: RemoteOptions, path: string): Promise<unknown> {
  const base = o.url.replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(base)) throw new RemoteError(`--remote must be an http(s) URL, got ${JSON.stringify(o.url)}`);
  let res: Response;
  try {
    res = await (o.fetchFn ?? fetch)(`${base}${path}`, {
      headers: { accept: "application/json", ...(o.token ? { authorization: `Bearer ${o.token}` } : {}) },
      signal: AbortSignal.timeout(20_000),
    });
  } catch (err) {
    throw new RemoteError(`request to ${base}${path} failed: ${String((err as Error)?.message ?? err)}`);
  }
  const text = await res.text();
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    /* non-JSON error page */
  }
  if (!res.ok) throw new RemoteError(`${path}: HTTP ${res.status}${(body as any)?.error ? ` (${(body as any).error})` : ""}`);
  if (body === null) throw new RemoteError(`${path}: response was not JSON`);
  return body;
}
