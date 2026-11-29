// Request router shared by every runtime (Cloudflare Worker, Node server). Web-standard Request / Response in and out; storage, configuration
// and fetch come in through the ServiceContext, so nothing here knows which runtime it runs on.
//
//   GET /health (open) | GET /v1/latest | GET /v1/panel/:date | GET /v1/schema | POST /v1/recompute?date=  (Bearer token)
//   PUT /v1/config/vol-prefix (upload the SPY history prefix) | GET /v1/config/vol-prefix (presence and span only, never the data)
import { SCHEMA } from "../core/schema.ts";
import { isAuthorized } from "./auth.ts";
import { isIsoDate } from "./clock.ts";
import { runDaily, type ServiceContext } from "./daily.ts";
import { panelKey, readHealth } from "./store.ts";
import { readVolPrefix, summarizeVolPrefix, validateVolPrefix, VOL_PREFIX_MAX_BYTES, writeVolPrefix, type VolPrefixDoc } from "./vol-prefix.ts";

const BASE_HEADERS = { "content-type": "application/json; charset=utf-8", "x-content-type-options": "nosniff" };

function json(body: unknown, status = 200, cache = "no-store", extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...BASE_HEADERS, "cache-control": cache, ...extra } });
}
const err = (status: number, message: string, extra: Record<string, string> = {}) => json({ error: message }, status, "no-store", extra);

/** Handles one request. Pure with respect to the runtime: the Worker and the Node server both call it. */
export async function handle(req: Request, ctx: ServiceContext): Promise<Response> {
  const { store, config } = ctx;
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";

  if (path === "/health") {
    if (req.method !== "GET" && req.method !== "HEAD") return err(405, "method not allowed", { allow: "GET, HEAD" });
    const h = await readHealth(store);
    return json({ status: "ok", schema_version: SCHEMA.schema_version, ...h }, 200, "no-store");
  }

  if (!path.startsWith("/v1/")) return err(404, "not found");
  if (!(await isAuthorized(req, config.token))) {
    return err(config.token ? 401 : 500, config.token ? "unauthorized" : "RISK_GATE_TOKEN is not configured", { "www-authenticate": "Bearer" });
  }

  if (path === "/v1/recompute") {
    if (req.method !== "POST") return err(405, "use POST", { allow: "POST" });
    const date = url.searchParams.get("date") ?? undefined;
    if (date !== undefined && !isIsoDate(date)) return err(400, "date must be YYYY-MM-DD");
    const r = await runDaily(ctx, { trigger: "manual", date });
    // a manual run without `date` is the cron path (skips if already computed); pass the date explicitly to overwrite
    if (r.outcome === "computed") {
      return json(await store.get(panelKey(r.panelDate!)), 200, "no-store");
    }
    return json({ outcome: r.outcome, reason: r.reason, date: r.date }, r.outcome === "error" ? 502 : 422);
  }

  if (path === "/v1/config/vol-prefix") {
    if (req.method === "PUT") {
      const declared = Number(req.headers.get("content-length") ?? 0);
      if (declared > VOL_PREFIX_MAX_BYTES) return err(413, `body exceeds ${VOL_PREFIX_MAX_BYTES} bytes`);
      const raw = new Uint8Array(await req.arrayBuffer());
      if (raw.byteLength > VOL_PREFIX_MAX_BYTES) return err(413, `body exceeds ${VOL_PREFIX_MAX_BYTES} bytes`);
      let doc: unknown;
      try {
        doc = JSON.parse(new TextDecoder().decode(raw));
      } catch {
        return err(400, "body is not valid JSON");
      }
      const bad = validateVolPrefix(doc);
      if (bad) return err(400, bad);
      await writeVolPrefix(store, doc as VolPrefixDoc, (ctx.now ?? (() => new Date()))().toISOString());
      return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
    }
    if (req.method !== "GET" && req.method !== "HEAD") return err(405, "method not allowed", { allow: "GET, HEAD, PUT" });
    return json(summarizeVolPrefix(await readVolPrefix(store)), 200, "no-store");
  }

  if (req.method !== "GET" && req.method !== "HEAD") return err(405, "method not allowed", { allow: "GET, HEAD" });

  if (path === "/v1/schema") return json(SCHEMA, 200, "private, max-age=3600");

  if (path === "/v1/latest") {
    const body = await store.get("panel:latest");
    return body === null ? err(404, "no panel computed yet") : json(body, 200, "private, max-age=60");
  }

  const m = /^\/v1\/panel\/([^/]+)$/.exec(path);
  if (m) {
    if (!isIsoDate(m[1])) return err(400, "date must be YYYY-MM-DD");
    const body = await store.get(panelKey(m[1]));
    // a stored past-date panel never changes unless recomputed by hand, so it may be cached for an hour
    return body === null ? err(404, `no panel for ${m[1]}`) : json(body, 200, "private, max-age=3600");
  }
  return err(404, "not found");
}

