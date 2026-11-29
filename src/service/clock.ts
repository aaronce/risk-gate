// New York wall-clock helpers (DST-correct through Intl, no tz library).
export interface EtClock {
  /** YYYY-MM-DD in America/New_York */
  date: string;
  /** 0 = Sunday .. 6 = Saturday */
  weekday: number;
  /** minutes since local midnight */
  minutes: number;
}

const DOW: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

export function etClock(now: Date): EtClock {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(now);
  const g = (t: string) => parts.find((p) => p.type === t)!.value;
  return { date: `${g("year")}-${g("month")}-${g("day")}`, weekday: DOW[g("weekday")], minutes: Number(g("hour")) * 60 + Number(g("minute")) };
}

export const isWeekday = (weekday: number) => weekday >= 1 && weekday <= 5;
/** Regular NYSE close; early-close days (13:00) are also past this by the time the cron runs. */
export const MARKET_CLOSE_MINUTES = 16 * 60;

export const isIsoDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
export const isoDow = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
export const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
