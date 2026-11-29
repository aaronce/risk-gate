// risk-gate command line: compute / latest / panel / schema / health / serve.
//
//   risk-gate compute [--date YYYY-MM-DD] [--json|--pretty] [--no-store]   fetch the feeds, build the panel, print it, store it in the data dir
//   risk-gate latest | panel <date> | health                               read the data dir, or a deployed instance with --remote
//   risk-gate schema                                                       the field reference (JSON)
//   risk-gate vol-prefix set <file> | show                                 store / inspect the SPY history prefix (locally, or on a deployment with --remote)
//   risk-gate serve                                                        the HTTP server + scheduler (what the container runs)
//
// Exit codes: 0 ok, 1 error (feed, network, auth, not found), 2 usage.
import { promises as fsp } from "node:fs";
import { parseArgs } from "node:util";
import pkg from "../../package.json";
import { SCHEMA } from "../core/schema.ts";
import { isIsoDate } from "../service/clock.ts";
import { computePanel, NoBarError } from "../service/compute.ts";
import { panelKey, readHealth, recordRun, savePanel, type Store } from "../service/store.ts";
import { readVolPrefix, summarizeVolPrefix, validateVolPrefix, VOL_PREFIX_MAX_BYTES, writeVolPrefix, type VolPrefixDoc } from "../service/vol-prefix.ts";
import { loadSettings, missingSettings } from "./config.ts";
import { formatHealth, formatPanel } from "./format.ts";
import { FsStore } from "./fs-store.ts";
import { remoteGet, remotePut, RemoteError } from "./remote.ts";
import { serveFromEnv } from "./server.ts";

export const USAGE = `risk-gate ${pkg.version}: daily market risk-on / risk-off indicator panel (no composite verdict)

Usage: risk-gate <command> [options]

Commands:
  compute            Fetch the feeds, build the panel, print it and store it in the data directory
  latest             Print the newest stored panel
  panel <YYYY-MM-DD> Print the stored panel for a session
  schema             Print the field reference as JSON
  health             Print the last run / skip / error record
  vol-prefix set <file>   Validate the SPY 2005-2016 prefix file and store it (data directory, or a deployment with --remote and --token)
  vol-prefix show         Say whether the prefix is stored (never prints the data)
  serve              Run the HTTP server and the daily scheduler

Options:
  --date YYYY-MM-DD  compute: describe this session instead of the newest SPY bar
  --no-store         compute: print only, do not write to the data directory
  --json             print raw JSON (default when stdout is not a terminal)
  --pretty           print a readable table (default on a terminal)
  --remote <url>     latest / panel / health / schema: ask a deployed instance (or env RISK_GATE_URL)
  --token <token>    bearer token for --remote (or env RISK_GATE_TOKEN; prefer the env var, a flag shows in process listings)
  --data-dir <dir>   data directory (or env RISK_GATE_DATA_DIR, default ./data)
  -h, --help         show this help
  -v, --version      show the version

Environment: ALPACA_API_KEY_ID, ALPACA_API_SECRET_KEY (compute, serve); RISK_GATE_TOKEN (serve; the API bearer token);
  PORT (default 8080); ALPACA_FEED; TREASURY_YEARS; RISK_GATE_SCHEDULER=off disables the daily timer in serve.
  The schedule is always America/New_York, whatever TZ is.
Exit codes: 0 ok, 1 error, 2 usage.
Informational and research use only; not investment advice.
`;

export interface Io {
  out: (s: string) => void;
  err: (s: string) => void;
  env: Record<string, string | undefined>;
  isTTY: boolean;
  fetchFn?: typeof fetch;
  now?: () => Date;
  /** Test hook: use this store instead of a filesystem one. */
  store?: Store;
}

const defaultIo = (): Io => ({
  out: (s) => process.stdout.write(`${s}\n`),
  err: (s) => process.stderr.write(`${s}\n`),
  env: process.env,
  isTTY: Boolean(process.stdout.isTTY),
});

class UsageError extends Error {}

export async function run(argv: string[], io: Io = defaultIo()): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        date: { type: "string" }, "no-store": { type: "boolean" }, json: { type: "boolean" }, pretty: { type: "boolean" },
        remote: { type: "string" }, token: { type: "string" }, "data-dir": { type: "string" },
        help: { type: "boolean", short: "h" }, version: { type: "boolean", short: "v" },
      },
    });
  } catch (e) {
    io.err(`risk-gate: ${(e as Error).message}\n\n${USAGE}`);
    return 2;
  }
  const { values: v, positionals } = parsed;
  if (v.help) return io.out(USAGE.trimEnd()), 0;
  if (v.version) return io.out(pkg.version), 0;
  const [cmd, ...rest] = positionals;
  if (!cmd) return io.err(USAGE.trimEnd()), 2;

  try {
    if (v.json && v.pretty) throw new UsageError("--json and --pretty are mutually exclusive");
    const pretty = v.pretty ? true : v.json ? false : io.isTTY;
    const printPanel = (p: unknown) => io.out(pretty ? formatPanel(p as any) : JSON.stringify(p, null, v.json ? 2 : undefined));
    const settings = loadSettings({ ...io.env, ...(v["data-dir"] ? { RISK_GATE_DATA_DIR: v["data-dir"] } : {}) });
    const remoteUrl = v.remote ?? io.env.RISK_GATE_URL;
    const remote = remoteUrl ? { url: remoteUrl, token: v.token ?? io.env.RISK_GATE_TOKEN, fetchFn: io.fetchFn } : null;
    const store = io.store ?? new FsStore(settings.dataDir);
    const noArgs = () => {
      if (rest.length) throw new UsageError(`unexpected argument: ${rest.join(" ")}`);
    };

    switch (cmd) {
      case "compute": {
        noArgs();
        if (remote) throw new UsageError("compute runs locally; --remote applies to latest, panel, health and schema");
        if (v.date !== undefined && !isIsoDate(v.date)) throw new UsageError("--date must be YYYY-MM-DD");
        const missing = missingSettings(settings.config, { alpaca: true });
        if (missing.length) {
          io.err(`risk-gate: compute needs ${missing.join(", ")} in the environment`);
          return 1;
        }
        const now = (io.now ?? (() => new Date()))();
        let panel;
        try {
          panel = await computePanel(settings.config, { fetchFn: io.fetchFn ?? fetch, now, asOf: v.date, store });
        } catch (e) {
          if (!(e instanceof NoBarError)) await safeRecord(store, now, "error", String((e as Error)?.message ?? e).slice(0, 300), v.date ?? null, !v["no-store"]);
          io.err(`risk-gate: ${String((e as Error)?.message ?? e)}`);
          return 1;
        }
        if (!v["no-store"]) {
          await savePanel(store, panel);
          await recordRun(store, { at: now.toISOString(), trigger: "manual", outcome: "computed", reason: panel.notes.length ? `ok_with_${panel.notes.length}_notes` : "ok", date: panel.as_of });
        }
        printPanel(panel);
        return 0;
      }
      case "latest":
      case "panel": {
        let date = "";
        if (cmd === "panel") {
          if (rest.length !== 1 || !isIsoDate(rest[0])) throw new UsageError("usage: risk-gate panel <YYYY-MM-DD>");
          date = rest[0];
        } else noArgs();
        const body = remote
          ? await remoteGet(remote, cmd === "latest" ? "/v1/latest" : `/v1/panel/${date}`)
          : await store.get(cmd === "latest" ? "panel:latest" : panelKey(date));
        if (body === null) {
          io.err(`risk-gate: no stored panel${date ? ` for ${date}` : ""} in ${settings.dataDir}; run \`risk-gate compute\` first`);
          return 1;
        }
        printPanel(body);
        return 0;
      }
      case "schema": {
        noArgs();
        io.out(JSON.stringify(remote ? await remoteGet(remote, "/v1/schema") : SCHEMA, null, 2));
        return 0;
      }
      case "health": {
        noArgs();
        const h = remote ? ((await remoteGet(remote, "/health")) as Record<string, unknown>) : { status: "ok", schema_version: SCHEMA.schema_version, ...(await readHealth(store)) };
        io.out(pretty ? formatHealth(h) : JSON.stringify(h, null, v.json ? 2 : undefined));
        return 0;
      }
      case "vol-prefix": {
        const [sub, file, ...more] = rest;
        if (sub === "show" && !file) {
          io.out(JSON.stringify(remote ? await remoteGet(remote, "/v1/config/vol-prefix") : summarizeVolPrefix(await readVolPrefix(store))));
          return 0;
        }
        if (sub !== "set" || !file || more.length) throw new UsageError("usage: risk-gate vol-prefix set <file> [--remote URL --token T] | risk-gate vol-prefix show");
        let text: string;
        try {
          text = await fsp.readFile(file, "utf8");
        } catch (e) {
          throw new UsageError(`cannot read ${file}: ${(e as NodeJS.ErrnoException).code ?? e}`);
        }
        if (Buffer.byteLength(text) > VOL_PREFIX_MAX_BYTES) throw new UsageError(`${file} exceeds ${VOL_PREFIX_MAX_BYTES} bytes`);
        let doc: unknown;
        try {
          doc = JSON.parse(text);
        } catch {
          throw new UsageError(`${file} is not valid JSON`);
        }
        const bad = validateVolPrefix(doc);
        if (bad) throw new UsageError(`${file}: ${bad}`);
        if (remote) {
          await remotePut(remote, "/v1/config/vol-prefix", text);
          io.out(`vol prefix uploaded to ${remote.url.replace(/\/+$/, "")} (${summarizeVolPrefix(doc as VolPrefixDoc).rows} rows)`);
        } else {
          const sum = await writeVolPrefix(store, doc as VolPrefixDoc, (io.now ?? (() => new Date()))().toISOString());
          io.out(`vol prefix stored in ${settings.dataDir} (${sum.rows} rows, ${sum.first_date} to ${sum.last_date})`);
        }
        return 0;
      }
      case "serve":
        noArgs();
        return await serveFromEnv({ ...io.env, ...(v["data-dir"] ? { RISK_GATE_DATA_DIR: v["data-dir"] } : {}) });
      default:
        throw new UsageError(`unknown command: ${cmd}`);
    }
  } catch (e) {
    if (e instanceof UsageError) {
      io.err(`risk-gate: ${e.message}\n\n${USAGE}`);
      return 2;
    }
    io.err(`risk-gate: ${e instanceof RemoteError ? e.message : String((e as Error)?.message ?? e)}`);
    return 1;
  }
}

async function safeRecord(store: Store, now: Date, outcome: "error", reason: string, date: string | null, enabled: boolean): Promise<void> {
  if (!enabled) return;
  try {
    await recordRun(store, { at: now.toISOString(), trigger: "manual", outcome, reason, date });
  } catch {
    /* recording is best effort */
  }
}
