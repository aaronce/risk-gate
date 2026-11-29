import { handle } from "../../src/service/router.ts";
import { computePanel } from "../../src/service/compute.ts";
import { VOL_PREFIX_KEY, VOL_PREFIX_MAX_BYTES, readVolPrefix, summarizeVolPrefix, validateVolPrefix } from "../../src/service/vol-prefix.ts";
import { navhistXlsx, realFeeds } from "../helpers/feeds.ts";
import { TEST_CONFIG, memoryStore, mockFetch } from "../helpers/mock-fetch.ts";
import { syntheticVolPrefix } from "../helpers/synthetic.ts";

const good = () => syntheticVolPrefix();
const NOW = new Date("2025-12-31T21:05:00Z");
const call = (store = memoryStore(), path = "/v1/config/vol-prefix", init: RequestInit = {}, token: string | null = "test-token") =>
  handle(new Request(`https://rg.test${path}`, { ...init, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(init.headers ?? {}) } }), { store, config: TEST_CONFIG, now: () => NOW });
const put = (body: unknown, store = memoryStore()) => call(store, "/v1/config/vol-prefix", { method: "PUT", body: typeof body === "string" ? body : JSON.stringify(body) });

describe("validateVolPrefix", () => {
  it("accepts the 2005-2016 shape", () => {
    expect(validateVolPrefix(good())).toBeNull();
    expect(good().dates.length).toBeGreaterThanOrEqual(2000);
  });
  it.each([
    ["not an object", [1, 2]],
    ["missing close", { dates: good().dates }],
    ["length mismatch", { ...good(), close: good().close.slice(1) }],
    ["too few rows", { dates: good().dates.slice(0, 1999), close: good().close.slice(0, 1999) }],
    ["descending dates", (() => { const g = good(); g.dates.reverse(); return g; })()],
    ["duplicate dates", (() => { const g = good(); g.dates[5] = g.dates[4]; return g; })()],
    ["bad date", (() => { const g = good(); g.dates[3] = "2005/06/07"; return g; })()],
    ["zero close", (() => { const g = good(); g.close[7] = 0; return g; })()],
    ["negative close", (() => { const g = good(); g.close[7] = -1; return g; })()],
    ["string close", (() => { const g = good() as any; g.close[7] = "101.2"; return g; })()],
    ["null close", (() => { const g = good() as any; g.close[7] = null; return g; })()],
  ])("rejects %s", (_n, v) => {
    expect(validateVolPrefix(v)).not.toBeNull();
  });
});

describe("PUT / GET /v1/config/vol-prefix", () => {
  it("requires the bearer token", async () => {
    expect((await call(memoryStore(), "/v1/config/vol-prefix", { method: "PUT", body: JSON.stringify(good()) }, null)).status).toBe(401);
    expect((await call(memoryStore(), "/v1/config/vol-prefix", {}, null)).status).toBe(401);
    expect((await call(memoryStore(), "/v1/config/vol-prefix", { method: "PUT", body: "{}" }, "wrong")).status).toBe(401);
  });

  it("GET reports absence, then presence and span, and never returns the data", async () => {
    const store = memoryStore();
    expect(await (await call(store)).json()).toEqual({ present: false, first_date: null, last_date: null, rows: 0 });
    const r = await put(good(), store);
    expect(r.status).toBe(204);
    expect(await r.text()).toBe("");
    const g = good();
    const res = await call(store);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ present: true, first_date: g.dates[0], last_date: g.dates.at(-1), rows: g.dates.length });
    expect(text).not.toContain("close");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("stores the known fields only, stamps meta.uploaded_at, and the stored value reads back", async () => {
    const store = memoryStore();
    await put({ ...good(), meta: { generator: "x", secret: { nested: 1 } }, extra: "dropped" }, store);
    const stored = (await store.get<any>(VOL_PREFIX_KEY))!;
    expect(Object.keys(stored).sort()).toEqual(["close", "dates", "meta"]);
    expect(stored.meta).toEqual({ generator: "x", uploaded_at: NOW.toISOString() });
    expect(summarizeVolPrefix(await readVolPrefix(store)).rows).toBe(good().dates.length);
  });

  it("400 for invalid JSON or an invalid shape (nothing is stored); 413 for an oversize body", async () => {
    const store = memoryStore();
    expect((await put("{not json", store)).status).toBe(400);
    const bad = await put({ ...good(), close: good().close.map(() => -1) }, store);
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as any).error).toMatch(/close\[0\]/);
    expect(await store.get(VOL_PREFIX_KEY)).toBeNull();
    const big = await put(" ".repeat(VOL_PREFIX_MAX_BYTES + 1), store);
    expect(big.status).toBe(413);
    expect(await store.get(VOL_PREFIX_KEY)).toBeNull();
    const declared = await call(store, "/v1/config/vol-prefix", { method: "PUT", body: "{}", headers: { "content-length": String(VOL_PREFIX_MAX_BYTES + 1) } });
    expect(declared.status).toBe(413);
  });

  it("other methods are 405", async () => {
    expect((await call(memoryStore(), "/v1/config/vol-prefix", { method: "POST", body: "{}" })).status).toBe(405);
    expect((await call(memoryStore(), "/v1/config/vol-prefix", { method: "DELETE" })).status).toBe(405);
  });

  it("a corrupt stored value reads as absent", async () => {
    const store = memoryStore({ [VOL_PREFIX_KEY]: { dates: ["2005-06-01"], close: [1] } });
    expect((await (await call(store)).json() as any).present).toBe(false);
  });
});

describe("computePanel and the stored prefix", () => {
  const feeds = realFeeds();
  const fetchFn = () => mockFetch(feeds, {}, navhistXlsx);

  it("without a stored prefix: volatility is null with the README pointer; every other indicator is still computed", async () => {
    const p = await computePanel(TEST_CONFIG, { fetchFn: fetchFn(), now: NOW, store: memoryStore() });
    expect(p.indicators.volatility).toBeNull();
    expect(p.notes.join("\n")).toMatch(/volatility multipliers need the SPY history prefix; see README: Volatility prefix/);
    for (const k of ["e3_trend", "x100_trend", "momentum", "breadth", "drawdown", "vix_term", "credit", "yield_30y", "spy_flows"] as const) expect(p.indicators[k], k).not.toBeNull();
  });

  it("with no store at all the behaviour is the same (fail open, never a default)", async () => {
    const p = await computePanel(TEST_CONFIG, { fetchFn: fetchFn(), now: NOW });
    expect(p.indicators.volatility).toBeNull();
  });

  it("after the upload the next compute has volatility and no note", async () => {
    const store = memoryStore();
    expect((await put(good(), store)).status).toBe(204);
    const p = await computePanel(TEST_CONFIG, { fetchFn: fetchFn(), now: NOW, store });
    expect(p.indicators.volatility).not.toBeNull();
    expect(p.indicators.volatility!.value.history_bars as number).toBeGreaterThan(2900);
    expect(p.notes.join("\n")).not.toMatch(/history prefix/);
  });
});
