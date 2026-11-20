// Types the `cloudflare:workers` / `cloudflare:test` env the Worker tests see.
declare namespace Cloudflare {
  interface Env extends import("../src/worker/env.ts").Env {}
}
