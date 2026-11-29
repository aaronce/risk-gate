import { createScheduler, dueSlot, SLOTS } from "../../src/node/scheduler.ts";
import type { DailyResult } from "../../src/service/daily.ts";
import { memoryStore, TEST_CONFIG } from "../helpers/mock-fetch.ts";

const at = (iso: string) => new Date(iso);
// 2026-11-20 is a Friday (EST: 16:05 ET = 21:05 UTC). 2026-06-18 is a Thursday (EDT: 16:05 ET = 20:05 UTC).
describe("dueSlot", () => {
  it("fires at 16:05, 16:20 and 16:35 New York time in winter and summer, and not an hour early or late", () => {
    expect(SLOTS).toEqual([965, 980, 995]);
    expect(dueSlot(at("2026-11-20T21:05:30Z"))).toEqual({ date: "2026-11-20", slot: 965 });
    expect(dueSlot(at("2026-11-20T21:20:00Z"))).toEqual({ date: "2026-11-20", slot: 980 });
    expect(dueSlot(at("2026-11-20T21:35:59Z"))).toEqual({ date: "2026-11-20", slot: 995 });
    expect(dueSlot(at("2026-06-18T20:05:00Z"))).toEqual({ date: "2026-06-18", slot: 965 });
    expect(dueSlot(at("2026-11-20T20:05:00Z"))).toBeNull(); // 15:05 ET
    expect(dueSlot(at("2026-06-18T21:05:00Z"))).toBeNull(); // 17:05 ET
    expect(dueSlot(at("2026-11-20T21:04:59Z"))).toBeNull();
    expect(dueSlot(at("2026-11-20T21:16:00Z"))).toBeNull(); // between slots (grace over)
  });
  it("is quiet on weekends", () => {
    expect(dueSlot(at("2026-11-21T21:05:00Z"))).toBeNull();
    expect(dueSlot(at("2026-11-22T21:05:00Z"))).toBeNull();
  });
});

describe("scheduler", () => {
  const result: DailyResult = { at: "", trigger: "cron", outcome: "computed", reason: "ok", date: "2026-11-20", panelDate: "2026-11-20" };
  const mk = (clock: { t: Date }) => {
    const calls: Date[] = [];
    const ctx = { store: memoryStore(), config: TEST_CONFIG };
    const run = (async (_c: unknown, o: { now?: Date }) => {
      calls.push(o.now!);
      return result;
    }) as any;
    return { ctx, calls, sch: createScheduler({ ctx, now: () => clock.t, run, intervalMs: 3_600_000 }) };
  };

  it("runs the daily compute once per slot, however many ticks land in the grace window", async () => {
    const clock = { t: at("2026-11-20T21:05:10Z") };
    const { sch, calls } = mk(clock);
    await sch.tick();
    clock.t = at("2026-11-20T21:06:10Z");
    await sch.tick();
    expect(calls.length).toBe(1);
    await sch.stop();
  });

  it("the 16:20 and 16:35 retries run only while today's panel is missing", async () => {
    const clock = { t: at("2026-11-20T21:20:00Z") };
    const { sch, calls, ctx } = mk(clock);
    await sch.tick();
    expect(calls.length).toBe(1); // nothing stored: retry
    await ctx.store.put("panel:2026-11-20", { as_of: "2026-11-20" });
    clock.t = at("2026-11-20T21:35:00Z");
    await sch.tick();
    expect(calls.length).toBe(1); // stored: the 16:35 slot is a no-op
    await sch.stop();
  });

  it("does nothing outside the slots or after stop()", async () => {
    const clock = { t: at("2026-11-20T15:00:00Z") };
    const { sch, calls } = mk(clock);
    await sch.tick();
    clock.t = at("2026-11-20T21:05:00Z");
    await sch.stop();
    await sch.tick();
    expect(calls).toEqual([]);
  });

  it("start() catches up after the close when today's panel is missing, but not before the close, on weekends, or when stored", async () => {
    for (const [iso, expected, stored] of [
      ["2026-11-20T21:30:00Z", 1, false], ["2026-11-20T20:30:00Z", 0, false], ["2026-11-21T21:30:00Z", 0, false], ["2026-11-20T21:30:00Z", 0, true],
    ] as const) {
      const clock = { t: at(iso) };
      const { sch, calls, ctx } = mk(clock);
      if (stored) await ctx.store.put("panel:2026-11-20", {});
      await sch.start();
      expect(calls.length, `${iso} stored=${stored}`).toBe(expected);
      await sch.stop();
    }
  });

  it("an error in the compute is logged, not thrown", async () => {
    const logs: string[] = [];
    const ctx = { store: memoryStore(), config: TEST_CONFIG };
    const sch = createScheduler({ ctx, now: () => at("2026-11-20T21:05:00Z"), log: (l) => logs.push(l), run: (async () => { throw new Error("boom"); }) as any });
    await expect(sch.tick()).resolves.toBeNull();
    expect(logs.join()).toMatch(/boom/);
    await sch.stop();
  });
});
