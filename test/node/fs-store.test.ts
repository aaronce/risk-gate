import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { FsStore } from "../../src/node/fs-store.ts";
import { panelKey, readHealth, recordRun, savePanel } from "../../src/service/store.ts";

let dir: string;
beforeEach(() => void (dir = fs.mkdtempSync(path.join(os.tmpdir(), "rg-store-"))));
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("FsStore", () => {
  it("round-trips JSON, creates the directory, and reads a missing key as null", async () => {
    const s = new FsStore(path.join(dir, "nested", "data"));
    expect(await s.get("panel:latest")).toBeNull();
    await s.put("panel:latest", { as_of: "2026-11-20", n: [1, 2] });
    expect(await s.get("panel:latest")).toEqual({ as_of: "2026-11-20", n: [1, 2] });
    expect(fs.readdirSync(path.join(dir, "nested", "data"))).toEqual(["panel-latest.json"]);
  });

  it("stores the vol prefix key as its own file", async () => {
    const s = new FsStore(dir);
    await s.put("config:vol-prefix", { dates: ["2005-06-01"], close: [1] });
    expect(fs.readdirSync(dir)).toEqual(["config-vol-prefix.json"]);
    expect(await s.get("config:vol-prefix")).toEqual({ dates: ["2005-06-01"], close: [1] });
  });

  it("writes atomically: no temp files remain, concurrent writers never leave a partial file", async () => {
    const s = new FsStore(dir);
    const big = (i: number) => ({ i, pad: "x".repeat(200_000) });
    await Promise.all(Array.from({ length: 20 }, (_, i) => s.put("meta:health", big(i))));
    expect(fs.readdirSync(dir)).toEqual(["meta-health.json"]);
    const v = (await s.get<{ i: number; pad: string }>("meta:health"))!;
    expect(v.pad.length).toBe(200_000);
  });

  it("a failed write leaves the previous value and no temp file", async () => {
    const s = new FsStore(dir);
    await s.put("panel:2026-11-20", { ok: true });
    const circular: any = {};
    circular.self = circular;
    await expect(s.put("panel:2026-11-20", circular)).rejects.toThrow();
    expect(await s.get("panel:2026-11-20")).toEqual({ ok: true });
    expect(fs.readdirSync(dir)).toEqual(["panel-2026-11-20.json"]);
  });

  it("treats a corrupt file as absent and replaces it on the next write", async () => {
    const s = new FsStore(dir);
    fs.writeFileSync(path.join(dir, "panel-latest.json"), "{not json");
    expect(await s.get("panel:latest")).toBeNull();
    await s.put("panel:latest", { a: 1 });
    expect(await s.get("panel:latest")).toEqual({ a: 1 });
  });

  it("rejects keys that could escape the directory", async () => {
    const s = new FsStore(dir);
    for (const bad of ["../x", "a/b", "a\\b", "", "panel:..", "a b", "x\0y"]) await expect(s.put(bad, 1), bad).rejects.toThrow(/invalid store key/);
  });

  it("works under the shared run / panel bookkeeping (same keys as the KV backend)", async () => {
    const s = new FsStore(dir);
    const panel: any = { schema_version: 1, as_of: "2026-11-20", computed_at: "x", indicators: {}, notes: [] };
    await savePanel(s, panel);
    await savePanel(s, { ...panel, as_of: "2026-11-19" }); // an older day never moves latest backwards
    await recordRun(s, { at: "t", trigger: "cron", outcome: "computed", reason: "ok", date: "2026-11-20" });
    expect(((await s.get("panel:latest")) as any).as_of).toBe("2026-11-20");
    expect(await s.get(panelKey("2026-11-19"))).not.toBeNull();
    expect((await readHealth(s)).last_computed_date).toBe("2026-11-20");
    expect(fs.readdirSync(dir).sort()).toEqual(["meta-health.json", "panel-2026-11-19.json", "panel-2026-11-20.json", "panel-latest.json"]);
  });
});
