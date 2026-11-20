// Types the `cloudflare:workers` `env` the Worker tests see (merged into workers-types' empty Cloudflare.Env). Keep in step with src/worker/env.ts.
declare namespace Cloudflare {
  interface Env {
    RISK_GATE_KV: KVNamespace;
    ALPACA_API_KEY_ID: string;
    ALPACA_API_SECRET_KEY: string;
    RISK_GATE_TOKEN: string;
    ALPACA_FEED?: string;
    TREASURY_YEARS?: string;
  }
}
