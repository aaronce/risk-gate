// Bundles the Node entry (CLI + HTTP server + scheduler) into one self-contained file, dist/node/cli.mjs: no node_modules at runtime.
// (Production does not run TypeScript through Node's type stripping; it runs this bundle.)
import { chmodSync } from "node:fs";
import { build } from "esbuild";

await build({
  entryPoints: ["src/node/bin.ts"],
  outfile: "dist/node/cli.mjs",
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  legalComments: "none",
  banner: { js: "#!/usr/bin/env node" },
  logLevel: "info",
});
chmodSync("dist/node/cli.mjs", 0o755);
