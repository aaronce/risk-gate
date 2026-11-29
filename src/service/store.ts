// Storage layout, identical for every backend (Workers KV, filesystem):
//   panel:latest        the newest panel (JSON)
//   panel:YYYY-MM-DD    the panel for that session (JSON, kept indefinitely; ~3 KB each)
//   meta:health         last computed date, last run / skip / error (JSON)
import type { Panel } from "../core/panel.ts";

export interface RunRecord {
  at: string;
  trigger: "cron" | "manual";
  outcome: "computed" | "skipped" | "error";
  reason: string;
  date: string | null;
}
export interface Health {
  last_computed_date: string | null;
  last_computed_at: string | null;
  last_run: RunRecord | null;
  /** Last skip that was NOT routine (routine = the DST-twin cron firing early / late, or a repeat of an already computed day). */
  last_skip: RunRecord | null;
  last_error: RunRecord | null;
}

/** A tiny key -> JSON document store. Implementations: KvStore (src/worker/kv-store.ts), FsStore (src/node/fs-store.ts). */
export interface Store {
  /** The parsed JSON value, or null when the key is absent (or unreadable: a corrupt value must not take the service down). */
  get<T = unknown>(key: string): Promise<T | null>;
  /** Stores `value` serialised as JSON. */
  put(key: string, value: unknown): Promise<void>;
}

export const EMPTY_HEALTH: Health = { last_computed_date: null, last_computed_at: null, last_run: null, last_skip: null, last_error: null };
export const panelKey = (date: string) => `panel:${date}`;

export async function readHealth(store: Store): Promise<Health> {
  try {
    return { ...EMPTY_HEALTH, ...((await store.get<Health>("meta:health")) ?? {}) };
  } catch {
    return { ...EMPTY_HEALTH };
  }
}

/** Skip reasons that fire every day by design (two crons for EST / EDT, weekends) and so must not overwrite a meaningful `last_skip`. */
export const ROUTINE_SKIPS = new Set(["before_close", "already_computed", "weekend"]);

export async function recordRun(store: Store, run: RunRecord): Promise<void> {
  const h = await readHealth(store);
  h.last_run = run;
  if (run.outcome === "computed") {
    h.last_computed_date = run.date;
    h.last_computed_at = run.at;
  } else if (run.outcome === "error") h.last_error = run;
  else if (!ROUTINE_SKIPS.has(run.reason)) h.last_skip = run;
  await store.put("meta:health", h);
}

export async function savePanel(store: Store, panel: Panel): Promise<void> {
  await store.put(panelKey(panel.as_of), panel);
  const latest = await store.get<Panel>("panel:latest").catch(() => null);
  if (!latest || latest.as_of <= panel.as_of) await store.put("panel:latest", panel);
}
