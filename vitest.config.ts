import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Two projects: the pure core runs in plain Node (fast, big fixtures); the Worker handlers run inside workerd.
export default defineConfig({
  test: {
    projects: [
      {
        test: { name: "core", include: ["test/core/**/*.test.ts"], environment: "node", globals: true, testTimeout: 60_000 },
      },
      {
        test: { name: "node", include: ["test/node/**/*.test.ts"], environment: "node", globals: true, testTimeout: 60_000 },
      },
      {
        plugins: [
          cloudflareTest({
            wrangler: { configPath: "./wrangler.toml" },
            miniflare: {
              bindings: { ALPACA_API_KEY_ID: "test-key", ALPACA_API_SECRET_KEY: "test-secret", RISK_GATE_TOKEN: "test-token" },
            },
          }),
        ],
        test: { name: "worker", include: ["test/worker/**/*.test.ts"], globals: true, testTimeout: 60_000 },
      },
    ],
  },
});
