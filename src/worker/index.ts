// risk-gate Cloudflare Worker entry: a thin adapter. The router, the daily run and the indicator core are shared with the Node server
// (src/service/, src/core/); this file only supplies the KV store, the configuration from the Worker bindings, and the cron hook.
//
//   scheduled  two crons (16:05 America/New_York under EST and EDT) -> compute the panel when SPY's newest bar is today's -> KV
//   fetch      the shared router (src/service/router.ts)
import type { Config } from "../service/config.ts";
import type { ServiceContext } from "../service/daily.ts";
import { runDaily } from "../service/daily.ts";
import { handle as route } from "../service/router.ts";
import type { Env } from "./env.ts";
import { KvStore } from "./kv-store.ts";

export function configFromEnv(env: Env): Config {
  return { token: env.RISK_GATE_TOKEN, alpacaKeyId: env.ALPACA_API_KEY_ID, alpacaSecret: env.ALPACA_API_SECRET_KEY, alpacaFeed: env.ALPACA_FEED, treasuryYears: env.TREASURY_YEARS };
}
const contextFor = (env: Env, fetchFn?: typeof fetch): ServiceContext => ({ store: new KvStore(env.RISK_GATE_KV), config: configFromEnv(env), fetchFn });

/** Handles one request. Exported for tests. */
export const handle = (req: Request, env: Env, fetchFn?: typeof fetch): Promise<Response> => route(req, contextFor(env, fetchFn));

export default {
  fetch: (req: Request, env: Env) => handle(req, env),
  async scheduled(event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    // scheduledTime is the intended fire instant: the New York clock check does not drift if the invocation is delayed
    ctx.waitUntil(runDaily(contextFor(env), { trigger: "cron", now: new Date(event.scheduledTime) }).then(() => undefined));
  },
} satisfies ExportedHandler<Env>;
