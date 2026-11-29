import { createExecutionContext, createScheduledController, waitOnExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import worker, { handle } from "../../src/worker/index.ts";
import { SCHEMA } from "../../src/core/schema.ts";
import { mockFetch } from "../helpers/mock-fetch.ts";
import { syntheticFeeds, syntheticVolPrefix } from "../helpers/synthetic.ts";

// Runs inside workerd (Miniflare): real KV binding, real Request / Response, real crypto. All outbound fetches are stubbed: nothing here
// reaches the network (and certainly not Alpaca).
const TOKEN = "test-token";
const feeds = syntheticFeeds("2026-11-20"); // a Friday; EST, so 16:05 ET = 21:05 UTC
const AFTER_CLOSE = Date.parse("2026-11-20T21:05:00Z");
const call = (path: string, init: RequestInit = {}, token: string | null = TOKEN, e = env) =>
  handle(new Request(`https://risk-gate.test${path}`, { ...init, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(init.headers ?? {}) } }), e as any, mockFetch(feeds));

beforeEach(async () => {
  vi.stubGlobal("fetch", () => {
    throw new Error("network access is disabled in tests");
  });
  // KV state is shared across tests in this file: start each one empty
  for (const { name } of (await env.RISK_GATE_KV.list()).keys) await env.RISK_GATE_KV.delete(name);
});
afterEach(() => vi.unstubAllGlobals());

const seedPanel = async (date = "2026-11-20") =>
  env.RISK_GATE_KV.put(`panel:${date}`, JSON.stringify({ schema_version: 1, as_of: date, computed_at: "x", indicators: {}, notes: [] }));

describe("GET /health", () => {
  it("is open (no token), uncached, and starts empty", async () => {
    const r = await call("/health", {}, null);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(await r.json()).toMatchObject({ status: "ok", schema_version: 1, last_computed_date: null, last_run: null, last_skip: null, last_error: null });
  });
  it("only allows GET / HEAD", async () => {
    expect((await call("/health", { method: "POST" }, null)).status).toBe(405);
  });
});

describe("auth on /v1/*", () => {
  for (const path of ["/v1/latest", "/v1/schema", "/v1/panel/2026-11-20"]) {
    it(`${path}: 401 without a token, with a wrong token, and with a non-bearer scheme`, async () => {
      for (const init of [{}, { headers: { authorization: "Basic dGVzdC10b2tlbg==" } }]) {
        const r = await call(path, init, null);
        expect(r.status).toBe(401);
        expect(r.headers.get("www-authenticate")).toBe("Bearer");
      }
      expect((await call(path, {}, "wrong")).status).toBe(401);
    });
  }
  it("POST /v1/recompute is protected too", async () => {
    expect((await call("/v1/recompute", { method: "POST" }, null)).status).toBe(401);
    expect((await call("/v1/recompute", { method: "POST" }, "nope")).status).toBe(401);
  });
  it("fails closed with a 500 when the token secret is not configured", async () => {
    const r = await call("/v1/latest", {}, "anything", { ...env, RISK_GATE_TOKEN: "" } as any);
    expect(r.status).toBe(500);
    expect(((await r.json()) as any).error).toMatch(/not configured/);
  });
});

describe("read endpoints", () => {
  it("/v1/latest: 404 before the first panel, then the stored JSON with a short private cache", async () => {
    expect((await call("/v1/latest")).status).toBe(404);
    await env.RISK_GATE_KV.put("panel:latest", JSON.stringify({ schema_version: 1, as_of: "2026-11-20", indicators: {}, notes: [] }));
    const r = await call("/v1/latest");
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("application/json");
    expect(r.headers.get("cache-control")).toBe("private, max-age=60");
    expect(r.headers.get("x-content-type-options")).toBe("nosniff");
    expect(((await r.json()) as any).as_of).toBe("2026-11-20");
  });

  it("/v1/panel/:date: stored panel, 404 for an unknown date, 400 for a malformed one", async () => {
    await seedPanel("2026-11-19");
    const ok = await call("/v1/panel/2026-11-19");
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("private, max-age=3600");
    expect(((await ok.json()) as any).as_of).toBe("2026-11-19");
    expect((await call("/v1/panel/2026-11-18")).status).toBe(404);
    for (const bad of ["latest", "2026-13-40", "20261119", "2026-11-19%00"]) expect((await call(`/v1/panel/${bad}`)).status, bad).toBe(400);
  });

  it("/v1/schema describes every indicator and the vocabulary", async () => {
    const r = await call("/v1/schema");
    expect(r.status).toBe(200);
    const s = (await r.json()) as typeof SCHEMA;
    expect(s.schema_version).toBe(1);
    expect(Object.keys(s.indicators).length).toBe(10);
    expect(s.state_vocabulary).toEqual({ RISK_ON: "NORMAL", RISK_OFF: "CORRECTION", RISK_ON_STAGED: "RECOVERING" });
    expect(JSON.stringify(s)).not.toMatch(/composite verdict:/);
  });

  it("unknown routes and wrong methods", async () => {
    expect((await call("/nope", {}, null)).status).toBe(404);
    expect((await call("/v1/nope")).status).toBe(404);
    expect((await call("/v1/latest", { method: "POST" })).status).toBe(405);
    expect((await call("/v1/recompute")).status).toBe(405);
  });
});

describe("POST /v1/recompute", () => {
  it("rejects a malformed date", async () => {
    expect((await call("/v1/recompute?date=yesterday", { method: "POST" })).status).toBe(400);
  });

  it("recomputes a past session from mocked feeds, stores it and returns the panel", async () => {
    vi.setSystemTime(AFTER_CLOSE);
    try {
      const r = await call("/v1/recompute?date=2026-11-12", { method: "POST" });
      expect(r.status).toBe(200);
      const p = (await r.json()) as any;
      expect(p.as_of).toBe("2026-11-12");
      expect(p.schema_version).toBe(1);
      expect(p.indicators.e3_trend.state).toMatch(/^RISK_/);
      expect(p.indicators.spy_flows).toBeNull(); // the mock serves no xlsx: that feed fails open
      expect(p.notes.join(" ")).toMatch(/State Street SPY navhist unavailable/);
      expect(((await (await call("/v1/panel/2026-11-12")).json()) as any).as_of).toBe("2026-11-12");
      expect(((await (await call("/health", {}, null)).json()) as any).last_run).toMatchObject({ outcome: "computed", trigger: "manual", date: "2026-11-12" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("answers 422 with the reason when the session cannot be computed (no SPY bar, future date)", async () => {
    vi.setSystemTime(AFTER_CLOSE);
    try {
      const holiday = await call("/v1/recompute?date=2026-11-26", { method: "POST" }); // Thanksgiving is in the future relative to the clock
      expect(holiday.status).toBe(422);
      expect(((await holiday.json()) as any).reason).toBe("date_in_future");
      const weekend = await call("/v1/recompute?date=2026-11-14", { method: "POST" });
      expect(((await weekend.json()) as any).reason).toBe("date_not_a_weekday");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("scheduled handler", () => {
  const fire = async (when: number, fetchFn: typeof fetch) => {
    vi.stubGlobal("fetch", fetchFn);
    const ctx = createExecutionContext();
    await worker.scheduled(createScheduledController({ scheduledTime: when, cron: "5 21 * * 1-5" }), env as any, ctx);
    await waitOnExecutionContext(ctx);
  };

  it("at 16:05 ET with today's SPY bar present: computes and stores panel:latest, /health reports it", async () => {
    await fire(AFTER_CLOSE, mockFetch(feeds));
    const latest = JSON.parse((await env.RISK_GATE_KV.get("panel:latest"))!);
    expect(latest.as_of).toBe("2026-11-20");
    expect(latest.indicators.e3_trend).not.toBeNull();
    const h = (await (await call("/health", {}, null)).json()) as any;
    expect(h.last_computed_date).toBe("2026-11-20");
    expect(h.last_run.trigger).toBe("cron");
  });

  it("the twin cron (an hour early in winter) and a weekend fire do nothing", async () => {
    const log: string[] = [];
    await fire(Date.parse("2026-11-20T20:05:00Z"), mockFetch(feeds, { log }));
    await fire(Date.parse("2026-11-21T21:05:00Z"), mockFetch(feeds, { log }));
    expect(log).toEqual([]);
    expect(await env.RISK_GATE_KV.get("panel:latest")).toBeNull();
  });

  it("running it twice does not recompute", async () => {
    await fire(AFTER_CLOSE, mockFetch(feeds));
    const first = await env.RISK_GATE_KV.get("panel:2026-11-20");
    const log: string[] = [];
    await fire(AFTER_CLOSE + 3600_000, mockFetch(feeds, { log }));
    expect(log).toEqual([]);
    expect(await env.RISK_GATE_KV.get("panel:2026-11-20")).toBe(first);
  });

  it("an upstream outage is recorded in /health, not thrown", async () => {
    await fire(AFTER_CLOSE, mockFetch(feeds, { fail: ["data.alpaca.markets"] }));
    const h = (await (await call("/health", {}, null)).json()) as any;
    expect(h.last_error.reason).toMatch(/SPY bars/);
    expect(h.last_computed_date).toBeNull();
  });
});

describe("/v1/config/vol-prefix (KV)", () => {
  it("PUT stores it under config:vol-prefix, GET reports the span only, a bad body is 400", async () => {
    const p = syntheticVolPrefix();
    expect((await call("/v1/config/vol-prefix", { method: "PUT", body: JSON.stringify(p) }, null)).status).toBe(401);
    expect((await call("/v1/config/vol-prefix", { method: "PUT", body: "{}" })).status).toBe(400);
    const r = await call("/v1/config/vol-prefix", { method: "PUT", body: JSON.stringify(p) });
    expect(r.status).toBe(204);
    expect(JSON.parse((await env.RISK_GATE_KV.get("config:vol-prefix"))!).dates.length).toBe(p.dates.length);
    expect(await (await call("/v1/config/vol-prefix")).json()).toEqual({ present: true, first_date: p.dates[0], last_date: p.dates.at(-1), rows: p.dates.length });
  });

  it("a recompute without the prefix has volatility null; after the upload it has volatility", async () => {
    let r = await call("/v1/recompute?date=2026-11-20", { method: "POST" });
    expect(((await r.json()) as any).indicators.volatility).toBeNull();
    await env.RISK_GATE_KV.put("config:vol-prefix", JSON.stringify(syntheticVolPrefix()));
    r = await call("/v1/recompute?date=2026-11-20", { method: "POST" });
    expect(((await r.json()) as any).indicators.volatility).not.toBeNull();
  });
});
