import { etClock } from "../../src/service/clock.ts";

describe("New York clock", () => {
  it("16:05 ET is 21:05 UTC in winter (EST) and 20:05 UTC in summer (EDT)", () => {
    expect(etClock(new Date("2025-12-31T21:05:00Z"))).toEqual({ date: "2025-12-31", weekday: 3, minutes: 16 * 60 + 5 });
    expect(etClock(new Date("2025-12-31T20:05:00Z"))).toEqual({ date: "2025-12-31", weekday: 3, minutes: 15 * 60 + 5 });
    expect(etClock(new Date("2026-07-15T20:05:00Z"))).toEqual({ date: "2026-07-15", weekday: 3, minutes: 16 * 60 + 5 });
    expect(etClock(new Date("2026-07-15T21:05:00Z"))).toEqual({ date: "2026-07-15", weekday: 3, minutes: 17 * 60 + 5 });
  });
  it("uses the New York date, not the UTC date", () => {
    expect(etClock(new Date("2026-01-06T02:30:00Z")).date).toBe("2026-01-05"); // 21:30 ET Monday
    expect(etClock(new Date("2026-01-06T02:30:00Z")).weekday).toBe(1);
  });
  it("handles the DST switch days (2026-03-08 spring forward, 2026-11-01 fall back)", () => {
    expect(etClock(new Date("2026-03-09T20:05:00Z")).minutes).toBe(16 * 60 + 5); // Monday after the change: EDT
    expect(etClock(new Date("2026-11-02T21:05:00Z")).minutes).toBe(16 * 60 + 5); // Monday after fall-back: EST
  });
});
