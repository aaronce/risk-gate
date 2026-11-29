// Runtime-agnostic configuration. The Worker builds it from its bindings (src/worker/index.ts), the Node entries from process.env
// (src/node/config.ts); the service code never reads an environment itself.
export interface Config {
  /** Bearer token the API requires on /v1/*. Empty = every authenticated request is refused (fail closed). */
  token: string;
  alpacaKeyId: string;
  alpacaSecret: string;
  /** "sip" | "iex"; unset = Alpaca's default for the account. */
  alpacaFeed?: string;
  /** Calendar years of Treasury CSV fetched for the 30-year yield (1-6, default 3). */
  treasuryYears?: string;
}
