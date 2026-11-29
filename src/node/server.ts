// Node HTTP server: node:http only, no framework. It adapts node requests to the shared web-standard router (src/service/router.ts), so the
// routes, auth and responses are the Worker's, byte for byte. It also owns the in-process scheduler (src/node/scheduler.ts).
import * as fs from "node:fs";
import * as http from "node:http";
import type { ServiceContext } from "../service/daily.ts";
import { handle } from "../service/router.ts";
import { readVolPrefix, summarizeVolPrefix, VOL_PREFIX_MAX_BYTES } from "../service/vol-prefix.ts";
import { loadSettings, missingSettings } from "./config.ts";
import { FsStore } from "./fs-store.ts";
import { createScheduler, type Scheduler } from "./scheduler.ts";


/** Only PUT /v1/config/vol-prefix reads a body; anything larger than its limit is refused with 413 before the router sees it. */
const MAX_BODY_BYTES = VOL_PREFIX_MAX_BYTES;

/** A node:http request listener around the shared router. */
export function createListener(ctx: ServiceContext, log: (line: string) => void = () => undefined): http.RequestListener {
  return async (req, res) => {
    try {
      const host = req.headers.host ?? "localhost";
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(", ") : v);
      // read the body (bounded); only PUT /v1/config/vol-prefix uses it, every other endpoint ignores it
      const chunks: Buffer[] = [];
      let size = 0;
      let tooBig = false;
      for await (const chunk of req) {
        if ((size += (chunk as Buffer).length) > MAX_BODY_BYTES) {
          tooBig = true;
          break;
        }
        chunks.push(chunk as Buffer);
      }
      if (tooBig) {
        res.writeHead(413, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", connection: "close" });
        res.end(JSON.stringify({ error: `body exceeds ${MAX_BODY_BYTES} bytes` }));
        return;
      }
      const hasBody = req.method !== "GET" && req.method !== "HEAD";
      const webReq = new Request(new URL(req.url ?? "/", `http://${host}`), { method: req.method, headers, ...(hasBody ? { body: Buffer.concat(chunks) } : {}) });
      const out = await handle(webReq, ctx);
      const body = Buffer.from(await out.arrayBuffer());
      const h: Record<string, string> = {};
      out.headers.forEach((v, k) => (h[k] = v));
      h["content-length"] = String(body.length);
      res.writeHead(out.status, h);
      res.end(req.method === "HEAD" ? undefined : body);
    } catch (err) {
      log(`request error: ${String((err as Error)?.message ?? err)}`);
      if (!res.headersSent) res.writeHead(500, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify({ error: "internal error" }));
    }
  };
}

export interface RunningServer {
  server: http.Server;
  scheduler: Scheduler | null;
  port: number;
  close(): Promise<void>;
}

export interface StartOptions {
  ctx: ServiceContext;
  port: number;
  host?: string;
  /** false in tests that exercise only the HTTP surface */
  scheduler?: boolean;
  log?: (line: string) => void;
}

export async function startServer(o: StartOptions): Promise<RunningServer> {
  const log = o.log ?? (() => undefined);
  const server = http.createServer(createListener(o.ctx, log));
  server.keepAliveTimeout = 5_000;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(o.port, o.host ?? "0.0.0.0", () => resolve());
  });
  const port = (server.address() as { port: number }).port;
  const scheduler = o.scheduler === false ? null : createScheduler({ ctx: o.ctx, log });
  if (scheduler) void scheduler.start().catch((err) => log(`scheduler start error: ${String((err as Error)?.message ?? err)}`));
  return {
    server, scheduler, port,
    async close() {
      await scheduler?.stop();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeIdleConnections?.();
        setTimeout(() => server.closeAllConnections?.(), 5_000).unref();
      });
    },
  };
}

/** One startup line: whether the volatility prefix is present (the indicator is null without it). */
export async function volPrefixStatusLine(ctx: ServiceContext): Promise<string> {
  const p = summarizeVolPrefix(await readVolPrefix(ctx.store));
  return p.present
    ? `vol prefix: present (${p.rows} rows, ${p.first_date} to ${p.last_date})`
    : "vol prefix: ABSENT, the volatility indicator will be null until it is uploaded (risk-gate vol-prefix set <file>, or PUT /v1/config/vol-prefix; see README: Volatility prefix)";
}

/** `risk-gate serve`: settings from the environment, SIGTERM / SIGINT shutdown. Resolves to a process exit code once stopped. */
export async function serveFromEnv(env: Record<string, string | undefined> = process.env, log: (line: string) => void = (l) => console.log(l)): Promise<number> {
  const s = loadSettings(env);
  const missing = missingSettings(s.config, { token: true, alpaca: true });
  if (missing.length) {
    console.error(`risk-gate: cannot start, missing required environment variable(s): ${missing.join(", ")}`);
    return 1;
  }
  try {
    fs.mkdirSync(s.dataDir, { recursive: true });
    fs.accessSync(s.dataDir, fs.constants.W_OK);
  } catch (err) {
    console.error(`risk-gate: data directory ${s.dataDir} is not writable (${(err as NodeJS.ErrnoException).code ?? err}). On Railway a volume is mounted as root: set RAILWAY_RUN_UID=0 on the service, or chown the directory to the container user.`);
    return 1;
  }
  const ctx: ServiceContext = { store: new FsStore(s.dataDir), config: s.config };
  const schedulerOff = /^(off|0|false|no)$/i.test(env.RISK_GATE_SCHEDULER ?? "");
  const running = await startServer({ ctx, port: s.port, log, scheduler: !schedulerOff });
  if (schedulerOff) log("scheduler disabled (RISK_GATE_SCHEDULER=off): serving stored panels only");
  log(`risk-gate listening on 0.0.0.0:${running.port}, data dir ${s.dataDir}`);
  log(await volPrefixStatusLine(ctx));
  return new Promise<number>((resolve) => {
    let closing = false;
    const stop = (sig: string) => {
      if (closing) return;
      closing = true;
      log(`${sig} received, shutting down`);
      running.close().then(() => resolve(0), () => resolve(1));
    };
    process.once("SIGTERM", () => stop("SIGTERM"));
    process.once("SIGINT", () => stop("SIGINT"));
  });
}
