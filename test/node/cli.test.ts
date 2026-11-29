import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { run, USAGE, type Io } from "../../src/node/cli.ts";
import { formatPanel } from "../../src/node/format.ts";
import { handle } from "../../src/service/router.ts";
import { navhistXlsx, realFeeds, seededStore } from "../helpers/feeds.ts";
import { memoryStore, mockFetch, TEST_CONFIG } from "../helpers/mock-fetch.ts";
import { VOL_PREFIX_KEY } from "../../src/service/vol-prefix.ts";
import { syntheticVolPrefix } from "../helpers/synthetic.ts";

const feeds = realFeeds();
const NOW = new Date("2025-12-31T21:05:00Z"); // 16:05 ET on the last fixture session
const ENV = { ALPACA_API_KEY_ID: "test-key", ALPACA_API_SECRET_KEY: "test-secret" };

function mkIo(over: Partial<Io> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const store = seededStore();
  const io: Io = { out: (s) => out.push(s), err: (s) => err.push(s), env: { ...ENV }, isTTY: false, fetchFn: mockFetch(feeds, {}, navhistXlsx), now: () => NOW, store, ...over };
  return { io, out, err, store };
}

describe("usage and exit codes", () => {
  it("--help and --version exit 0; no command, an unknown command or option exit 2", async () => {
    let t = mkIo();
    expect(await run(["--help"], t.io)).toBe(0);
    expect(t.out.join("\n")).toBe(USAGE.trimEnd());
    t = mkIo();
    expect(await run(["--version"], t.io)).toBe(0);
    expect(t.out[0]).toMatch(/^\d+\.\d+\.\d+$/);
    for (const argv of [[], ["frobnicate"], ["latest", "--bogus"], ["panel"], ["panel", "2025-13-45"], ["compute", "--date", "soon"], ["latest", "--json", "--pretty"], ["latest", "extra"]]) {
      t = mkIo();
      expect(await run(argv, t.io), argv.join(" ")).toBe(2);
      expect(t.err.join("\n")).toMatch(/Usage: risk-gate/);
    }
  });
});

describe("compute", () => {
  it("fetches, builds, stores (panel, latest, health) and prints raw JSON when piped", async () => {
    const t = mkIo();
    expect(await run(["compute"], t.io)).toBe(0);
    const p = JSON.parse(t.out.join("\n"));
    expect(p.as_of).toBe("2025-12-31");
    expect(Object.keys(p.indicators).length).toBe(10);
    expect(((await t.store.get("panel:latest")) as any).as_of).toBe("2025-12-31");
    expect(await t.store.get("panel:2025-12-31")).not.toBeNull();
    expect(((await t.store.get("meta:health")) as any).last_computed_date).toBe("2025-12-31");
  });

  it("--date computes that session; --no-store leaves the store untouched; --pretty prints the table", async () => {
    const t = mkIo();
    expect(await run(["compute", "--date", "2025-06-13", "--no-store", "--pretty"], t.io)).toBe(0);
    const text = t.out.join("\n");
    expect(text).toMatch(/risk-gate panel as of 2025-06-13/);
    expect(text).toMatch(/INDICATOR\s+STATE\s+KEY VALUE\s+AS-OF/);
    expect(text).toMatch(/e3_trend\s+RISK_/);
    expect(text).toMatch(/no combined verdict/);
    expect(await t.store.get("panel:latest")).toBeNull();
  });

  it("a session with no SPY bar is an error (exit 1); missing Alpaca keys is an error before any fetch", async () => {
    let t = mkIo();
    expect(await run(["compute", "--date", "2025-07-04"], t.io)).toBe(1);
    expect(t.err.join()).toMatch(/no SPY bar on 2025-07-04/);
    const log: string[] = [];
    t = mkIo({ env: {}, fetchFn: mockFetch(feeds, { log }) });
    expect(await run(["compute"], t.io)).toBe(1);
    expect(t.err.join()).toMatch(/ALPACA_API_KEY_ID, ALPACA_API_SECRET_KEY/);
    expect(log).toEqual([]);
  });

  it("an SPY outage exits 1 and is recorded in health; other feeds failing only adds notes", async () => {
    let t = mkIo({ fetchFn: mockFetch(feeds, { fail: ["data.alpaca.markets"] }, navhistXlsx) });
    expect(await run(["compute"], t.io)).toBe(1);
    expect(((await t.store.get("meta:health")) as any).last_error.reason).toMatch(/SPY bars/);
    t = mkIo({ fetchFn: mockFetch(feeds, { fail: ["fred.stlouisfed.org"] }, navhistXlsx) });
    expect(await run(["compute"], t.io)).toBe(0);
    const p = JSON.parse(t.out.join("\n"));
    expect(p.indicators.vix_term).toBeNull();
    expect(p.notes.join()).toMatch(/FRED/);
  });

  it("--remote is rejected for compute (usage error)", async () => {
    const t = mkIo();
    expect(await run(["compute", "--remote", "https://x.example"], t.io)).toBe(2);
  });
});

describe("reading stored panels", () => {
  it("latest / panel / health / schema from the local store", async () => {
    const t = mkIo();
    expect(await run(["latest"], t.io)).toBe(1); // nothing yet
    expect(t.err.join()).toMatch(/run `risk-gate compute`/);
    await run(["compute", "--no-store"], mkIo().io);
    const c = mkIo({ store: t.store });
    await run(["compute"], c.io);
    for (const argv of [["latest"], ["panel", "2025-12-31"]]) {
      const r = mkIo({ store: t.store });
      expect(await run(argv, r.io)).toBe(0);
      expect(JSON.parse(r.out.join("\n")).as_of).toBe("2025-12-31");
    }
    let r = mkIo({ store: t.store });
    expect(await run(["panel", "2025-12-30"], r.io)).toBe(1);
    r = mkIo({ store: t.store, isTTY: true });
    expect(await run(["health"], r.io)).toBe(0);
    expect(r.out.join("\n")).toMatch(/last computed\s+2025-12-31/);
    r = mkIo({ store: t.store });
    expect(await run(["health", "--json"], r.io)).toBe(0);
    expect(JSON.parse(r.out.join("\n"))).toMatchObject({ status: "ok", last_computed_date: "2025-12-31" });
    r = mkIo();
    expect(await run(["schema"], r.io)).toBe(0);
    expect(Object.keys(JSON.parse(r.out.join("\n")).indicators).length).toBe(10);
  });

  it("pretty is the default on a terminal and --json forces indented JSON", async () => {
    const t = mkIo();
    await run(["compute", "--no-store"], mkIo().io);
    await run(["compute"], t.io);
    let r = mkIo({ store: t.store, isTTY: true });
    await run(["latest"], r.io);
    expect(r.out.join("\n")).toMatch(/INDICATOR/);
    r = mkIo({ store: t.store, isTTY: true });
    await run(["latest", "--json"], r.io);
    expect(r.out[0].startsWith("{\n")).toBe(true);
  });

  it("--data-dir reads and writes files in that directory", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rg-cli-"));
    try {
      const t = mkIo({ store: undefined });
      expect(await run(["compute", "--data-dir", dir], t.io)).toBe(0);
      expect(fs.readdirSync(dir).sort()).toEqual(["meta-health.json", "panel-2025-12-31.json", "panel-latest.json"]);
      const r = mkIo({ store: undefined });
      expect(await run(["latest", "--data-dir", dir], r.io)).toBe(0);
      expect(JSON.parse(r.out.join("")).as_of).toBe("2025-12-31");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("--remote (a deployed instance)", () => {
  // the remote is the shared router over an in-memory store: exactly what a Worker or container serves
  const server = async () => {
    const store = seededStore();
    await run(["compute"], mkIo({ store }).io);
    const calls: { url: string; auth: string | null }[] = [];
    const fetchFn = (async (u: string, init?: RequestInit) => {
      calls.push({ url: String(u), auth: new Headers(init?.headers).get("authorization") });
      return handle(new Request(String(u), init), { store, config: TEST_CONFIG });
    }) as unknown as typeof fetch;
    return { fetchFn, calls };
  };

  it("latest, panel, health and schema over HTTP with the token from a flag or the environment", async () => {
    const { fetchFn, calls } = await server();
    let r = mkIo({ fetchFn });
    expect(await run(["latest", "--remote", "https://rg.example/", "--token", "test-token"], r.io)).toBe(0);
    expect(JSON.parse(r.out.join("")).as_of).toBe("2025-12-31");
    expect(calls[0]).toEqual({ url: "https://rg.example/v1/latest", auth: "Bearer test-token" });
    r = mkIo({ fetchFn, env: { RISK_GATE_URL: "https://rg.example", RISK_GATE_TOKEN: "test-token" } });
    expect(await run(["panel", "2025-12-31"], r.io)).toBe(0);
    r = mkIo({ fetchFn, env: { RISK_GATE_URL: "https://rg.example" } });
    expect(await run(["health"], r.io)).toBe(0); // /health is open
    expect(JSON.parse(r.out.join("")).last_computed_date).toBe("2025-12-31");
    r = mkIo({ fetchFn, env: { RISK_GATE_URL: "https://rg.example", RISK_GATE_TOKEN: "test-token" } });
    expect(await run(["schema"], r.io)).toBe(0);
  });

  it("a wrong token, a missing panel and a dead host are exit 1 with a short message", async () => {
    const { fetchFn } = await server();
    let r = mkIo({ fetchFn });
    expect(await run(["latest", "--remote", "https://rg.example", "--token", "bad"], r.io)).toBe(1);
    expect(r.err.join()).toMatch(/HTTP 401/);
    r = mkIo({ fetchFn });
    expect(await run(["panel", "2020-01-02", "--remote", "https://rg.example", "--token", "test-token"], r.io)).toBe(1);
    expect(r.err.join()).toMatch(/HTTP 404/);
    r = mkIo({ fetchFn: (async () => { throw new Error("ECONNREFUSED"); }) as any });
    expect(await run(["health", "--remote", "https://rg.example"], r.io)).toBe(1);
    expect(r.err.join()).toMatch(/ECONNREFUSED/);
    r = mkIo({ fetchFn });
    expect(await run(["health", "--remote", "ftp://x"], r.io)).toBe(1);
  });
});

describe("formatPanel", () => {
  it("shows every indicator on its own row (null ones as n/a), the notes, and no combined verdict row", () => {
    const text = formatPanel({ as_of: "2026-01-02", computed_at: "t", indicators: { e3_trend: { state: "RISK_OFF", value: { spy_close: 400, days_in_state: 3 }, as_of: "2026-01-02" }, credit: null, drawdown: { value: { drawdown_252d: 0.1 }, as_of: "2026-01-02" } }, notes: ["credit unavailable: x"] });
    expect(text).toMatch(/e3_trend\s+RISK_OFF\s+SPY 400.00, 3d in state\s+2026-01-02/);
    expect(text).toMatch(/credit\s+n\/a\s+\(unavailable, see notes\)/);
    expect(text).toMatch(/drawdown\s+-\s+10.0% below 252d high/);
    expect(text).toMatch(/- credit unavailable: x/);
    expect(text).not.toMatch(/composite|overall|verdict:/i);
  });
});

describe("vol-prefix", () => {
  let dir: string;
  beforeEach(() => void (dir = fs.mkdtempSync(path.join(os.tmpdir(), "rg-vp-"))));
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (name: string, v: unknown) => {
    const f = path.join(dir, name);
    fs.writeFileSync(f, typeof v === "string" ? v : JSON.stringify(v));
    return f;
  };

  it("set writes a valid file into the data store; show reports presence without the data", async () => {
    const f = write("p.json", syntheticVolPrefix());
    const store = memoryStore();
    let t = mkIo({ store });
    expect(await run(["vol-prefix", "show"], t.io)).toBe(0);
    expect(JSON.parse(t.out.join(""))).toMatchObject({ present: false });
    expect(await run(["vol-prefix", "set", f], t.io)).toBe(0);
    expect(t.out.join("\n")).toMatch(/vol prefix stored in .*\(\d+ rows, 2005-06-01 to 2016-12-30\)/);
    expect(((await store.get(VOL_PREFIX_KEY)) as any).dates.length).toBe(syntheticVolPrefix().dates.length);
    t = mkIo({ store });
    expect(await run(["vol-prefix", "show"], t.io)).toBe(0);
    expect(t.out.join("")).not.toContain("close");
    expect(JSON.parse(t.out.join(""))).toMatchObject({ present: true, first_date: "2005-06-01", last_date: "2016-12-30" });
  });

  it("set into a real data dir creates config-vol-prefix.json", async () => {
    const f = write("p.json", syntheticVolPrefix());
    const t = mkIo({ store: undefined });
    expect(await run(["vol-prefix", "set", f, "--data-dir", path.join(dir, "data")], t.io)).toBe(0);
    expect(fs.existsSync(path.join(dir, "data", "config-vol-prefix.json"))).toBe(true);
  });

  it("rejects a missing file, bad JSON, a bad shape and bad usage with exit 2 (nothing stored)", async () => {
    const short = write("short.json", { dates: ["2005-06-01"], close: [1] });
    const junk = write("junk.json", "{nope");
    for (const argv of [["vol-prefix", "set", path.join(dir, "nope.json")], ["vol-prefix", "set", junk], ["vol-prefix", "set", short], ["vol-prefix", "set"], ["vol-prefix"], ["vol-prefix", "frob"]]) {
      const store = memoryStore();
      const t = mkIo({ store });
      expect(await run(argv, t.io), argv.join(" ")).toBe(2);
      expect(await store.get(VOL_PREFIX_KEY)).toBeNull();
    }
  });

  it("set --remote PUTs the file with the bearer token; a wrong token is exit 1", async () => {
    const f = write("p.json", syntheticVolPrefix());
    const store = memoryStore();
    const calls: { url: string; method?: string; auth: string | null }[] = [];
    const fetchFn = (async (u: string, init?: RequestInit) => {
      calls.push({ url: String(u), method: init?.method, auth: new Headers(init?.headers).get("authorization") });
      return handle(new Request(String(u), init), { store, config: TEST_CONFIG });
    }) as unknown as typeof fetch;
    let t = mkIo({ fetchFn });
    expect(await run(["vol-prefix", "set", f, "--remote", "https://rg.example/", "--token", "test-token"], t.io)).toBe(0);
    expect(calls[0]).toEqual({ url: "https://rg.example/v1/config/vol-prefix", method: "PUT", auth: "Bearer test-token" });
    expect(((await store.get(VOL_PREFIX_KEY)) as any).dates.length).toBeGreaterThan(2000);
    t = mkIo({ fetchFn });
    expect(await run(["vol-prefix", "set", f, "--remote", "https://rg.example", "--token", "bad"], t.io)).toBe(1);
    expect(t.err.join()).toMatch(/HTTP 401/);
    t = mkIo({ fetchFn });
    expect(await run(["vol-prefix", "show", "--remote", "https://rg.example", "--token", "test-token"], t.io)).toBe(0);
    expect(JSON.parse(t.out.join(""))).toMatchObject({ present: true });
  });

  it("compute reads the stored prefix: volatility present after set, null with a note before", async () => {
    const f = write("p.json", syntheticVolPrefix());
    const store = memoryStore();
    let t = mkIo({ store });
    expect(await run(["compute", "--no-store"], t.io)).toBe(0);
    expect(JSON.parse(t.out.join("")).indicators.volatility).toBeNull();
    await run(["vol-prefix", "set", f], mkIo({ store }).io);
    t = mkIo({ store });
    expect(await run(["compute", "--no-store"], t.io)).toBe(0);
    expect(JSON.parse(t.out.join("")).indicators.volatility).not.toBeNull();
  });
});
