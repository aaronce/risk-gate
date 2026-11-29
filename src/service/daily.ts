// The scheduled / manual compute: decide whether to run, run it, store it, record what happened. Idempotent per date.
import type { FetchFn } from "../adapters/http.ts";
import { etClock, isIsoDate, isoDow, isWeekday, MARKET_CLOSE_MINUTES } from "./clock.ts";
import { computePanel, NoBarError } from "./compute.ts";
import type { Config } from "./config.ts";
import { panelKey, recordRun, savePanel, type RunRecord, type Store } from "./store.ts";

/** Everything the runtime-agnostic service needs: where to keep data, the configuration, and (optionally) a fetch to use for the feeds. */
export interface ServiceContext {
  store: Store;
  config: Config;
  fetchFn?: FetchFn;
  /** Test hook: the clock used to stamp uploads (default: the real one). */
  now?: () => Date;
}

export interface DailyOptions {
  fetchFn?: FetchFn;
  now?: Date;
  trigger: "cron" | "manual";
  /** Manual backfill / retry: describe this session instead of today. Skips the already-computed check (it overwrites). */
  date?: string;
}

export interface DailyResult extends RunRecord {
  panelDate: string | null;
}

/**
 * Cron path (no `date`): computes only when it is a weekday, the New York clock is past the 16:00 close, SPY's newest bar is today's date
 * and the day is not already stored. Anything else records a skip. Errors are recorded and swallowed (a failed run must not leave the
 * scheduled event retried into a duplicate write).
 */
export async function runDaily(ctx: ServiceContext, o: DailyOptions): Promise<DailyResult> {
  const { store, config } = ctx;
  const now = o.now ?? new Date();
  const fetchFn = o.fetchFn ?? ctx.fetchFn ?? fetch;
  const et = etClock(now);
  const at = now.toISOString();
  const done = async (outcome: RunRecord["outcome"], reason: string, date: string | null): Promise<DailyResult> => {
    const rec: RunRecord = { at, trigger: o.trigger, outcome, reason, date };
    await recordRun(store, rec);
    return { ...rec, panelDate: outcome === "computed" ? date : null };
  };

  const target = o.date ?? et.date;
  if (o.date) {
    if (!isIsoDate(o.date) || !isWeekday(isoDow(o.date))) return done("skipped", "date_not_a_weekday", o.date);
    if (o.date > et.date) return done("skipped", "date_in_future", o.date);
  } else if (!isWeekday(et.weekday)) {
    return done("skipped", "weekend", target);
  }
  if (target === et.date && et.minutes < MARKET_CLOSE_MINUTES) return done("skipped", "before_close", target);
  if (!o.date && (await store.get(panelKey(target))) !== null) return done("skipped", "already_computed", target);

  try {
    const panel = await computePanel(config, { fetchFn, now, asOf: o.date, store });
    if (panel.as_of !== target) {
      // cron path: SPY's newest bar is not today's (holiday, or the data API has not published the close yet)
      return done("skipped", `latest_spy_bar_${panel.as_of}_not_${target}`, target);
    }
    await savePanel(store, panel);
    return done("computed", panel.notes.length ? `ok_with_${panel.notes.length}_notes` : "ok", panel.as_of);
  } catch (err) {
    if (err instanceof NoBarError) return done("skipped", `no_spy_bar_${target}`, target);
    return done("error", String((err as Error)?.message ?? err).slice(0, 300), target);
  }
}
