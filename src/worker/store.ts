// KV layout (binding RISK_GATE_KV):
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

export const EMPTY_HEALTH: Health = { last_computed_date: null, last_computed_at: null, last_run: null, last_skip: null, last_error: null };
export const panelKey = (date: string) => `panel:${date}`;

export async function readHealth(kv: KVNamespace): Promise<Health> {
  try {
    return { ...EMPTY_HEALTH, ...((await kv.get<Health>("meta:health", "json")) ?? {}) };
  } catch {
    return { ...EMPTY_HEALTH };
  }
}

/** Skip reasons that fire every day by design (two crons for EST / EDT, weekends) and so must not overwrite a meaningful `last_skip`. */
export const ROUTINE_SKIPS = new Set(["before_close", "already_computed", "weekend"]);

export async function recordRun(kv: KVNamespace, run: RunRecord): Promise<void> {
  const h = await readHealth(kv);
  h.last_run = run;
  if (run.outcome === "computed") {
    h.last_computed_date = run.date;
    h.last_computed_at = run.at;
  } else if (run.outcome === "error") h.last_error = run;
  else if (!ROUTINE_SKIPS.has(run.reason)) h.last_skip = run;
  await kv.put("meta:health", JSON.stringify(h));
}

export async function savePanel(kv: KVNamespace, panel: Panel): Promise<void> {
  await kv.put(panelKey(panel.as_of), JSON.stringify(panel));
  const latest = await kv.get<Panel>("panel:latest", "json").catch(() => null);
  if (!latest || latest.as_of <= panel.as_of) await kv.put("panel:latest", JSON.stringify(panel));
}
