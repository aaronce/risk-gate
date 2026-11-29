// Copies the private golden fixtures and the SPY history prefix from a sibling checkout of the private risk-gate-fixtures repository into
// test/fixtures/private/ (gitignored). Default checkout: ../risk-gate-fixtures; override with RISK_GATE_FIXTURES_DIR.
// Plain copies, not symlinks: they work the same on every OS and in CI. Re-run after pulling the private repository.
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const src = resolve(process.env.RISK_GATE_FIXTURES_DIR || join(root, "..", "risk-gate-fixtures"));
const dest = join(root, "test", "fixtures", "private");

const FILES = [
  ["fixtures/market-regime-golden.json", "market-regime-golden.json"],
  ["fixtures/market-regime-context-golden.json", "market-regime-context-golden.json"],
  ["fixtures/panel-extras-golden.json", "panel-extras-golden.json"],
  ["data/vol-prefix.json", "vol-prefix.json"],
];

if (!existsSync(src)) {
  console.error(`fixtures:link: no fixtures checkout at ${src}\nClone the private risk-gate-fixtures repository next to this one, or set RISK_GATE_FIXTURES_DIR.`);
  process.exit(1);
}
const missing = FILES.filter(([from]) => !existsSync(join(src, from))).map(([from]) => from);
if (missing.length) {
  console.error(`fixtures:link: ${src} is missing: ${missing.join(", ")}`);
  process.exit(1);
}
mkdirSync(dest, { recursive: true });
for (const [from, to] of FILES) copyFileSync(join(src, from), join(dest, to));
console.log(`fixtures:link: copied ${FILES.length} files from ${src} into test/fixtures/private/`);
