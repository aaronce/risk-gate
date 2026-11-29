// In-process scheduler for the Node server: a once-a-minute check that runs the daily compute in the 16:05 / 16:20 / 16:35
// America/New_York weekday slots (the later two pick up a daily bar the data API published late). The compute itself is idempotent per date
// (runDaily skips a day that is already stored), so a restart or a repeated slot is harmless.
import { etClock, isWeekday, MARKET_CLOSE_MINUTES } from "../service/clock.ts";
import { runDaily, type DailyResult, type ServiceContext } from "../service/daily.ts";
import { panelKey } from "../service/store.ts";

/** Minutes after local midnight (New York) of the daily slots: 16:05, 16:20, 16:35. */
export const SLOTS = [16 * 60 + 5, 16 * 60 + 20, 16 * 60 + 35];
/** A slot still fires this many minutes late (a delayed timer tick), then is considered missed. */
const GRACE_MINUTES = 10;

/** The slot (minutes) that is due at `now`, or null. Pure. */
export function dueSlot(now: Date): { date: string; slot: number } | null {
  const et = etClock(now);
  if (!isWeekday(et.weekday)) return null;
  for (const slot of SLOTS) if (et.minutes >= slot && et.minutes < slot + GRACE_MINUTES) return { date: et.date, slot };
  return null;
}

export interface SchedulerOptions {
  ctx: ServiceContext;
  now?: () => Date;
  log?: (line: string) => void;
  intervalMs?: number;
  /** Injected for tests. */
  run?: typeof runDaily;
}

export interface Scheduler {
  start(): Promise<void>;
  /** One check (what the timer calls every minute). Exposed for tests. */
  tick(): Promise<DailyResult | null>;
  stop(): Promise<void>;
}

export function createScheduler(o: SchedulerOptions): Scheduler {
  const now = o.now ?? (() => new Date());
  const log = o.log ?? (() => undefined);
  const run = o.run ?? runDaily;
  const fired = new Set<string>();
  let timer: NodeJS.Timeout | null = null;
  let inflight: Promise<unknown> = Promise.resolve();
  let stopped = false;

  const compute = async (at: Date, why: string): Promise<DailyResult | null> => {
    const job = run(o.ctx, { trigger: "cron", now: at }).then(
      (r) => {
        log(`scheduler ${why}: ${r.outcome} ${r.reason}${r.date ? ` (${r.date})` : ""}`);
        return r;
      },
      (err) => {
        log(`scheduler ${why}: error ${String((err as Error)?.message ?? err)}`);
        return null;
      },
    );
    inflight = inflight.then(() => job);
    return job;
  };

  const tick = async (): Promise<DailyResult | null> => {
    if (stopped) return null;
    const at = now();
    const due = dueSlot(at);
    if (!due) return null;
    const id = `${due.date}@${due.slot}`;
    if (fired.has(id)) return null;
    fired.add(id);
    if (fired.size > 50) fired.delete(fired.values().next().value as string);
    // the later slots only matter when the earlier ones did not store today's panel
    if (due.slot !== SLOTS[0] && (await o.ctx.store.get(panelKey(due.date))) !== null) return null;
    return compute(at, `slot ${Math.floor(due.slot / 60)}:${String(due.slot % 60).padStart(2, "0")} ET`);
  };

  return {
    async start() {
      stopped = false;
      timer = setInterval(() => void tick(), o.intervalMs ?? 60_000);
      timer.unref?.();
      const at = now();
      const et = etClock(at);
      // catch-up: started after the close with no panel for today (a restart or a deploy at 16:10 must not wait for the next slot)
      if (isWeekday(et.weekday) && et.minutes >= MARKET_CLOSE_MINUTES && (await o.ctx.store.get(panelKey(et.date))) === null) await compute(at, "startup catch-up");
    },
    tick,
    async stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
      await inflight.catch(() => undefined);
    },
  };
}
