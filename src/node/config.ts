// Configuration for the Node entries (CLI and server), read from environment variables. Nothing is read at import time.
import * as path from "node:path";
import type { Config } from "../service/config.ts";

export interface NodeSettings {
  config: Config;
  /** Directory the filesystem store writes to (RISK_GATE_DATA_DIR, default ./data). */
  dataDir: string;
  port: number;
}

export function loadSettings(env: Record<string, string | undefined> = process.env): NodeSettings {
  const port = Number(env.PORT ?? 8080);
  return {
    config: {
      token: env.RISK_GATE_TOKEN ?? "",
      alpacaKeyId: env.ALPACA_API_KEY_ID ?? "",
      alpacaSecret: env.ALPACA_API_SECRET_KEY ?? "",
      alpacaFeed: env.ALPACA_FEED || undefined,
      treasuryYears: env.TREASURY_YEARS || undefined,
    },
    dataDir: path.resolve(env.RISK_GATE_DATA_DIR || "./data"),
    port: Number.isInteger(port) && port >= 0 && port < 65536 ? port : 8080,
  };
}

/** Names of the required settings that are missing. `token` is needed to serve the API, the Alpaca keys to compute. */
export function missingSettings(c: Config, need: { token?: boolean; alpaca?: boolean }): string[] {
  const out: string[] = [];
  if (need.alpaca && !c.alpacaKeyId) out.push("ALPACA_API_KEY_ID");
  if (need.alpaca && !c.alpacaSecret) out.push("ALPACA_API_SECRET_KEY");
  if (need.token && !c.token) out.push("RISK_GATE_TOKEN");
  return out;
}
