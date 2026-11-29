# risk-gate: repository conventions

A daily market risk-on / risk-off **indicator panel**, runnable as a CLI, an HTTP service / container (Railway or any Docker host) and a Cloudflare Worker. Read `README.md` first. Key facts:

- **No composite verdict, ever.** Each indicator is reported separately (raw values, a state only where the indicator has a threshold rule, a one-line evidence label). Do not add a combined on/off field, score, or vote.
- **A missing input makes that indicator `null` with an entry in `notes`. Never default to risk-on.** Adapters fail open (a failed feed nulls its own indicators); only SPY itself is fatal.
- Layout:
  - `src/core/` pure functions (no I/O, no clock, no `fetch`).
  - `src/adapters/` one file per feed (`fetch`, timeout, injectable).
  - `src/service/` runtime-agnostic (the optional SPY prefix is read through the Store, `vol-prefix.ts`, never bundled): the `Store` interface (`get`/`put` JSON by key; keys `panel:latest`, `panel:YYYY-MM-DD`, `meta:health`), `Config`, the request router (web-standard `Request` / `Response`), `runDaily`, `computePanel`, auth, clock. It must not import from `src/worker/` or `src/node/`, or touch `process`, `KVNamespace` or `node:*`.
  - `src/worker/` Cloudflare entry: `KvStore`, config from bindings, the cron hook (thin adapter).
  - `src/node/` Node 22 entries: `FsStore` (atomic temp-file + rename), the in-process scheduler (16:05 / 16:20 / 16:35 ET weekdays + startup catch-up), `server.ts` (`node:http`, no framework), `cli.ts` (`run(argv, io)`, injectable for tests), `bin.ts` (bundle entry).
  - `test/core` and `test/node` run in Node, `test/worker` runs in workerd. Routes and auth live only in `src/service/router.ts`; never fork them per runtime.
- Three deploy targets: Cloudflare Workers Builds (build `npm run build`, deploy `npx wrangler deploy`), the `Dockerfile` / `railway.json` container (one replica: filesystem store + in-process scheduler; bundle built by `npm run build:node` with esbuild, production runs the bundle, never Node type stripping), and the CLI. There is no CI compute beyond `.github/workflows/ci.yml` (typecheck + tests), and nothing in this repo should call a Cloudflare, Railway or GitHub API with credentials. Never call the live Alpaca API from tests or scripts: tests stub `fetch`.
- This repository is public. Do not commit secrets, personal names or emails, absolute local paths, account ids, vendor data files or third-party-derived series (build test workbooks synthetically, see `test/helpers/xlsx.ts`; the raw golden fixtures and the SPY prefix live in the private `risk-gate-fixtures` repository) or the names of any private repository other than `risk-gate-fixtures`. Data sources and their terms: `THIRD_PARTY_DATA.md`.

## Parity fixtures (the rule)

The core is a port of a Python backtest (the reference implementation, `backtest/src/backtest/` there). Golden fixtures pin it and are produced by that backtest's exporter scripts. **The raw ones are derived from third-party data, so they live in the private `risk-gate-fixtures` repository, not here**; only `panel-breadth-golden.json` (derived counts) stays in `test/fixtures/`. Link the private ones with `git clone` of that repository next to this one, then `npm run fixtures:link` (copies into the gitignored `test/fixtures/private/`; `RISK_GATE_FIXTURES_DIR` overrides the checkout). Without them the parity blocks (`describePrivate` in `test/helpers/private.ts`) are skipped and the rest of the suite runs on synthetic data; CI checks the private repo out when the secret `FIXTURES_READ_TOKEN` is set. Never commit anything under `test/fixtures/private/`.

| Fixture (private repo path) | Produced by (reference backtest) | Pins |

|---|---|---|
| `fixtures/market-regime-golden.json` | `scripts/export_regime_fixture.py` | E3, X100a-M10, M_mkt, shared indicators |
| `fixtures/market-regime-context-golden.json` | `scripts/export_regime_fixture.py --context` | A1 / A2, BAA10Y z, gates C and C-h |
| `fixtures/panel-extras-golden.json` (private), `test/fixtures/panel-breadth-golden.json` (public) | `scripts/export_riskgate_panel_fixture.py` | gate B (VIX term), D1, F, drawdown, breadth counts |
| `data/vol-prefix.json` (private) | `scripts/export_regime_fixture.py --vol-prefix` | the 2005-2016 SPY prefix for the volatility multiplier; not bundled: operators upload it at runtime (`config:vol-prefix`, README: Volatility prefix) |

The xlsx parser is tested on a synthetic workbook built by `test/helpers/xlsx.ts` (no vendor file is stored); `spy_flows` parity comes from the extras golden.

**Any change to an indicator's definition, threshold, window or input handling must update the fixtures from the reference backtest's exporters in the same change**, and the parity tests must pass
against the regenerated files. Do not edit a fixture by hand, and do not loosen a parity tolerance to make a test pass: if the TypeScript and the Python disagree, one of them is wrong. If a Python reference
function changes upstream, re-run the exporters (`export_riskgate_panel_fixture.py --out-dir <the fixtures checkout>/fixtures`; the two regime fixtures and the prefix via `export_regime_fixture.py`), commit the result to `risk-gate-fixtures` (the breadth golden to this repo), then `npm run fixtures:link` and run the tests.

A new indicator needs: a Python reference (or an existing one), an exporter section, a golden, a parity test, an entry in `src/core/schema.ts`, an evidence label in `src/core/evidence.ts` with a comment citing the study section, and a `README.md` row.

## Evidence labels

`src/core/evidence.ts` holds the one-line labels. Keep them short and faithful to the studies (the reference backtest's regime-gate study), including negative results; cite the study section in the comment. If a study is re-run
and a verdict changes, change the label.

## Conventions

- TypeScript strict; ES modules; import with the `.ts` extension. Pin exact dependency versions (no ranges) and pick versions at least two weeks old. `.npmrc` sets `legacy-peer-deps=true` on purpose (the pinned test tooling needs it).
- `npm test` (all three projects) and `npm run typecheck` must pass before a commit; `npm run build` runs both and is the Workers Builds build command. `npm run build:node` bundles the CLI/server to `dist/node/cli.mjs`.
- `docs/example-panel*.json` are generated by the tests from the fixtures; refresh with `UPDATE_EXAMPLE=1 npx vitest run --project core test/core/panel.test.ts`.
- Secrets (`ALPACA_API_KEY_ID`, `ALPACA_API_SECRET_KEY`, `RISK_GATE_TOKEN`) only as platform secrets / service variables or in a gitignored `.dev.vars` / `.env`; never in `wrangler.toml`, the Dockerfile or `railway.json`.
- Set `WRANGLER_SEND_METRICS=false` for local wrangler runs if you do not want telemetry.
- Do not put model or assistant identifiers in code, docs or comments.
