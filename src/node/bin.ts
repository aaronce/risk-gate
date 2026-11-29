// Entry point of the bundled CLI (dist/node/cli.mjs).
import { run } from "./cli.ts";

process.exitCode = await run(process.argv.slice(2));
