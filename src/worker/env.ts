export interface Env {
  RISK_GATE_KV: KVNamespace;
  /** Secrets */
  ALPACA_API_KEY_ID: string;
  ALPACA_API_SECRET_KEY: string;
  RISK_GATE_TOKEN: string;
  /** Optional vars */
  ALPACA_FEED?: string;
  TREASURY_YEARS?: string;
}
