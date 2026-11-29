// Access to the private golden fixtures (the risk-gate-fixtures repository, linked in by `npm run fixtures:link`).
// They are derived from third-party market data and are not in this repository. When they are absent the parity tests are skipped and the
// rest of the suite runs on synthetic data.
import * as fs from "node:fs";
import * as path from "node:path";
import { describe, it } from "vitest";

export const PRIVATE_DIR = path.join(import.meta.dirname, "../fixtures/private");
export const PRIVATE_FILES = ["market-regime-golden.json", "market-regime-context-golden.json", "panel-extras-golden.json", "vol-prefix.json"] as const;
export type PrivateFile = (typeof PRIVATE_FILES)[number];

/** The parsed fixture, or null when the file is not present. */
export function loadPrivate<T = any>(name: PrivateFile): T | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(PRIVATE_DIR, name), "utf8")) as T;
  } catch {
    return null;
  }
}

/** True only when every private file is present (a partial link counts as absent: the parity tests need all of them). */
export const HAVE_PRIVATE = PRIVATE_FILES.every((f) => fs.existsSync(path.join(PRIVATE_DIR, f)));

export const SKIP_REASON = "skipped: private fixtures not present (see README: Running the full parity suite)";

/**
 * `describe` for tests that need the private fixtures. When they are absent the body is NOT run (it may read fixture values while the suite is
 * collected) and a single skipped test carries the reason, so the report says what was skipped and why.
 */
export function describePrivate(name: string, fn: () => void): void {
  if (HAVE_PRIVATE) describe(name, fn);
  else describe.skip(name, () => it.skip(SKIP_REASON, () => undefined));
}
