// risk-gate Worker: a daily market risk-on / risk-off indicator panel (no composite verdict).
//
//   scheduled  two crons (16:05 America/New_York under EST and EDT) -> compute the panel when SPY's newest bar is today's -> KV
//   fetch      GET /health (open) | GET /v1/latest | GET /v1/panel/:date | GET /v1/schema | POST /v1/recompute?date=  (Bearer RISK_GATE_TOKEN)
import { SCHEMA } from "../core/schema.ts";
import { isAuthorized } from "./auth.ts";
import { isIsoDate } from "./clock.ts";
import { runDaily } from "./daily.ts";
import type { Env } from "./env.ts";
import { panelKey, readHealth } from "./store.ts";

const BASE_HEADERS = { "content-type": "application/json; charset=utf-8", "x-content-type-options": "nosniff" };

function json(body: unknown, status = 200, cache = "no-store", extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...BASE_HEADERS, "cache-control": cache, ...extra } });
}
const err = (status: number, message: string, extra: Record<string, string> = {}) => json({ error: message }, status, "no-store", extra);

/** Handles one request. Exported for tests. */
export async function handle(req: Request, env: Env, fetchFn?: typeof fetch): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";

  if (path === "/health") {
    if (req.method !== "GET" && req.method !== "HEAD") return err(405, "method not allowed", { allow: "GET, HEAD" });
    const h = await readHealth(env.RISK_GATE_KV);
    return json({ status: "ok", schema_version: SCHEMA.schema_version, ...h }, 200, "no-store");
  }

  if (!path.startsWith("/v1/")) return err(404, "not found");
  if (!(await isAuthorized(req, env.RISK_GATE_TOKEN))) {
    return err(env.RISK_GATE_TOKEN ? 401 : 500, env.RISK_GATE_TOKEN ? "unauthorized" : "RISK_GATE_TOKEN is not configured", { "www-authenticate": "Bearer" });
  }

  if (path === "/v1/recompute") {
    if (req.method !== "POST") return err(405, "use POST", { allow: "POST" });
    const date = url.searchParams.get("date") ?? undefined;
    if (date !== undefined && !isIsoDate(date)) return err(400, "date must be YYYY-MM-DD");
    const r = await runDaily(env, { trigger: "manual", date, fetchFn });
    // a manual run without `date` is the cron path (skips if already computed); pass the date explicitly to overwrite
    if (r.outcome === "computed") {
      const stored = await env.RISK_GATE_KV.get(panelKey(r.panelDate!));
      return new Response(stored, { status: 200, headers: { ...BASE_HEADERS, "cache-control": "no-store" } });
    }
    return json({ outcome: r.outcome, reason: r.reason, date: r.date }, r.outcome === "error" ? 502 : 422);
  }

  if (req.method !== "GET" && req.method !== "HEAD") return err(405, "method not allowed", { allow: "GET, HEAD" });

  if (path === "/v1/schema") return json(SCHEMA, 200, "private, max-age=3600");

  if (path === "/v1/latest") {
    const body = await env.RISK_GATE_KV.get("panel:latest");
    return body === null ? err(404, "no panel computed yet") : new Response(body, { status: 200, headers: { ...BASE_HEADERS, "cache-control": "private, max-age=60" } });
  }

  const m = /^\/v1\/panel\/([^/]+)$/.exec(path);
  if (m) {
    if (!isIsoDate(m[1])) return err(400, "date must be YYYY-MM-DD");
    const body = await env.RISK_GATE_KV.get(panelKey(m[1]));
    // a stored past-date panel never changes unless recomputed by hand, so it may be cached for an hour
    return body === null ? err(404, `no panel for ${m[1]}`) : new Response(body, { status: 200, headers: { ...BASE_HEADERS, "cache-control": "private, max-age=3600" } });
  }
  return err(404, "not found");
}

export default {
  fetch: (req: Request, env: Env) => handle(req, env),
  async scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    // scheduledTime is the intended fire instant: the New York clock check does not drift if the invocation is delayed
    ctx.waitUntil(runDaily(env, { trigger: "cron", now: new Date(event.scheduledTime) }).then(() => undefined));
  },
} satisfies ExportedHandler<Env>;
