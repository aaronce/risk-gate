import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { FsStore } from "../../src/node/fs-store.ts";
import { serveFromEnv, startServer, volPrefixStatusLine, type RunningServer } from "../../src/node/server.ts";
import { VOL_PREFIX_KEY } from "../../src/service/vol-prefix.ts";
import { realFeeds, navhistXlsx, volPrefix } from "../helpers/feeds.ts";
import { syntheticVolPrefix } from "../helpers/synthetic.ts";
import { mockFetch, TEST_CONFIG } from "../helpers/mock-fetch.ts";

const feeds = realFeeds();
let dir: string;
let srv: RunningServer;
const url = (p: string) => `http://127.0.0.1:${srv.port}${p}`;
const auth = { authorization: `Bearer ${TEST_CONFIG.token}` };

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "rg-srv-"));
  const fetchFn = mockFetch(feeds, {}, navhistXlsx);
  const store = new FsStore(dir);
  await store.put(VOL_PREFIX_KEY, volPrefix);
  srv = await startServer({ ctx: { store, config: TEST_CONFIG, fetchFn }, port: 0, host: "127.0.0.1", scheduler: false });
});
afterEach(async () => {
  await srv.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("node HTTP server (same router and auth as the Worker)", () => {
  it("GET /health is open and uncached", async () => {
    const r = await fetch(url("/health"));
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(await r.json()).toMatchObject({ status: "ok", schema_version: 1, last_computed_date: null });
    expect((await fetch(url("/health"), { method: "POST" })).status).toBe(405);
  });

  it("/v1/* needs the bearer token: 401 with WWW-Authenticate for none / wrong / non-bearer", async () => {
    for (const p of ["/v1/latest", "/v1/schema", "/v1/panel/2025-12-31"]) {
      for (const headers of [{}, { authorization: "Bearer nope" }, { authorization: "Basic dGVzdA==" }]) {
        const r = await fetch(url(p), { headers: headers as Record<string, string> });
        expect(r.status, p).toBe(401);
        expect(r.headers.get("www-authenticate")).toBe("Bearer");
      }
    }
    expect((await fetch(url("/v1/recompute"), { method: "POST" })).status).toBe(401);
  });

  it("serves the schema, 404s before the first panel, 400s a bad date, 404s unknown routes", async () => {
    const schema = await fetch(url("/v1/schema"), { headers: auth });
    expect(schema.status).toBe(200);
    expect(schema.headers.get("cache-control")).toBe("private, max-age=3600");
    expect(schema.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Object.keys(((await schema.json()) as any).indicators).length).toBe(10);
    expect((await fetch(url("/v1/latest"), { headers: auth })).status).toBe(404);
    expect((await fetch(url("/v1/panel/yesterday"), { headers: auth })).status).toBe(400);
    expect((await fetch(url("/nope"))).status).toBe(404);
    expect((await fetch(url("/v1/latest"), { method: "POST", headers: auth })).status).toBe(405);
  });

  it("POST /v1/recompute?date= computes from the (stubbed) feeds, writes files, and the read endpoints serve it", async () => {
    const r = await fetch(url("/v1/recompute?date=2025-06-13"), { method: "POST", headers: auth });
    expect(r.status).toBe(200);
    const p = (await r.json()) as any;
    expect(p.as_of).toBe("2025-06-13");
    expect(p.indicators.spy_flows).not.toBeNull();
    expect(fs.existsSync(path.join(dir, "panel-2025-06-13.json"))).toBe(true);
    const got = await fetch(url("/v1/panel/2025-06-13"), { headers: auth });
    expect(((await got.json()) as any).as_of).toBe("2025-06-13");
    expect(got.headers.get("cache-control")).toBe("private, max-age=3600");
    expect(((await (await fetch(url("/health"))).json()) as any).last_run).toMatchObject({ outcome: "computed", trigger: "manual" });
    const bad = await fetch(url("/v1/recompute?date=2025-06-14"), { method: "POST", headers: auth });
    expect(bad.status).toBe(422);
    expect(((await bad.json()) as any).reason).toBe("date_not_a_weekday");
  });

  it("PUT / GET /v1/config/vol-prefix over HTTP: 204, summary only, 400, 413, 401", async () => {
    const p = syntheticVolPrefix();
    const put = (body: string) => fetch(url("/v1/config/vol-prefix"), { method: "PUT", headers: { ...auth, "content-type": "application/json" }, body });
    expect((await fetch(url("/v1/config/vol-prefix"), { method: "PUT", body: "{}" })).status).toBe(401);
    expect((await put("{nope")).status).toBe(400);
    const big = await put(" ".repeat(1024 * 1024 + 10));
    expect(big.status).toBe(413);
    expect((await put(JSON.stringify(p))).status).toBe(204);
    expect(fs.existsSync(path.join(dir, "config-vol-prefix.json"))).toBe(true);
    const g = await fetch(url("/v1/config/vol-prefix"), { headers: auth });
    expect(await g.json()).toEqual({ present: true, first_date: p.dates[0], last_date: p.dates.at(-1), rows: p.dates.length });
    // the daily compute now reads it from the store
    const r = await fetch(url("/v1/recompute?date=2025-06-13"), { method: "POST", headers: auth });
    expect(((await r.json()) as any).indicators.volatility).not.toBeNull();
  });

  it("without the prefix the recompute has volatility null and a note", async () => {
    fs.rmSync(path.join(dir, "config-vol-prefix.json"), { force: true });
    const r = await fetch(url("/v1/recompute?date=2025-06-13"), { method: "POST", headers: auth });
    const p = (await r.json()) as any;
    expect(p.indicators.volatility).toBeNull();
    expect(p.notes.join("\n")).toMatch(/SPY history prefix/);
  });

  it("the startup status line says whether the prefix is present", async () => {
    const store = new FsStore(fs.mkdtempSync(path.join(os.tmpdir(), "rg-line-")));
    expect(await volPrefixStatusLine({ store, config: TEST_CONFIG })).toMatch(/^vol prefix: ABSENT/);
    await store.put(VOL_PREFIX_KEY, syntheticVolPrefix());
    expect(await volPrefixStatusLine({ store, config: TEST_CONFIG })).toMatch(/^vol prefix: present \(\d+ rows, 2005-06-01 to 2016-12-30\)/);
    fs.rmSync(store.dir, { recursive: true, force: true });
  });

  it("HEAD returns headers without a body", async () => {
    const r = await fetch(url("/health"), { method: "HEAD" });
    expect(r.status).toBe(200);
    expect(await r.text()).toBe("");
  });
});

describe("serve refuses to start without its secrets", () => {
  it("names every missing variable and exits non-zero without listening", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const code = await serveFromEnv({ PORT: "0" }, () => undefined);
    expect(code).toBe(1);
    const msg = String(err.mock.calls[0][0]);
    for (const k of ["ALPACA_API_KEY_ID", "ALPACA_API_SECRET_KEY", "RISK_GATE_TOKEN"]) expect(msg).toContain(k);
    err.mockRestore();
  });
});
