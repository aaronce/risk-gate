# risk-gate

A small Cloudflare Worker that publishes a **daily market risk-on / risk-off indicator panel** for US equities.

Every indicator the research behind it tested is reported **as its own value**: raw numbers, a per-indicator state where that indicator has a
threshold rule, and a one-line evidence label from the backtests. **There is deliberately no single combined on/off verdict.** The studies found
no combination that beat its parts, and which indicators to trust is a judgement for the consumer.

- Computed once per trading day, after the close (16:05 America/New_York), and stored in Workers KV.
- Read over a small bearer-token JSON API.
- Pure TypeScript core, pinned bit-for-bit to the Python backtest by golden fixtures.
- All feeds fail open: a feed that is down nulls its own indicators and adds a line to `notes`. Nothing is ever defaulted to risk-on.

Contents: [Indicators](#indicators) | [Output](#output) | [API](#api) | [Consumer notes](#consumer-notes) | [Terminology](#terminology) | [Setup](#setup) |
[Configuration](#configuration) | [Data feeds](#data-feeds-and-lags) | [Workers plan](#workers-plan) | [Parity and tests](#parity-and-tests)

## Indicators

State vocabulary for the gates: `RISK_ON`, `RISK_OFF`, `RISK_ON_STAGED` (released from risk-off but not yet normalised; `half_lot: true` after a
20-session time release). Every gate uses the same machine: enter, release after a number of consecutive closes, force a release after 20 sessions
in risk-off, and re-enter from the staged state only on a new low (`lower_low`). Evidence labels are the strings the API returns; the study
sections are in `backtest/reports/regime_gate_study.md` of the trading repository.

| Indicator | What it reports | State rule | Evidence label |
|---|---|---|---|
| `e3_trend` | E3: SPY EMA trend gate with a volatility / breadth qualifier | enter on 2 closes: close < EMA50, EMA20 < EMA50, >= 6% below the 252d high, and (volatile or selling pressure); release on 2 closes with >= 2 of 4 exit signals; normal above SMA50 | Best portfolio result in backtest (+3.1 pp/yr vs timing placebo); no per-trade benefit; chosen post hoc, unconfirmed out of sample |
| `x100_trend` | X100a-M10: SPY close vs EMA100 / EMA10 | enter on 2 closes: close < EMA100 and >= 6% below the 252d high; release on 2 closes above EMA10 after a 5-session higher low; normal above EMA100 | Only variant passing all four per-signal criteria, marginally; worse than E3 in the portfolio sim (-1.4 pp/yr) |
| `momentum` | M_mkt: Wilder RSI14 and 20-day ROC of SPY | `NEGATIVE` / `NEUTRAL` / `TURNING` / `POSITIVE` (RSI 40 / 50 / 35 thresholds) | Standalone momentum gate passed per-signal criteria, but the gain is deferral per se (time cap); adds nothing over E3 / X100 |
| `volatility` | SPY rv21, downside vol, and the A1 / A2 lot multipliers `min(1, expanding-median target / vol)` | none (raw numbers) | Confirms as a lot-size scaler (shallower drawdown, small timing gain) but trails E3 by 1.1-1.5 pp/yr; not adopted as a gate |
| `breadth` | how many of the 11 sector SPDRs close above their SMA50 / SMA20 | none (E3's `selling_pressure` and `breadth_thrust` flags are echoed) | Input to E3 (selling pressure, breadth thrust); not tested standalone |
| `drawdown` | SPY drawdown from its 252-session closing high | none (`beyond_entry_threshold` = at least 6%) | Entry filter inside E3 / X100 (>= 6% below 252d high); not tested standalone |
| `vix_term` | candidate B: VIX / VIX3M | enter on 1 close with ratio > 1 (backwardation); release on 2 closes < 1 | Failed: frequent false releases (58 of 100 followed by a new SPY low) and worst drawdown of any policy |
| `credit` | gate C: BAA10Y spread z-score; gate C-h: HYG/IEF vs its 50-day SMA (`value.hyg_ief`) | C: enter on 1 close with z > 1, release on 2 closes z < 0.5. C-h: enter below the SMA, release above it on 2 closes | Failed: late, 83% time-cap releases, helps 2008 / 2022 only; HYG/IEF proxy gated 31% of days (over budget) |
| `yield_30y` | candidate D1: 30-year Treasury yield level, 20-day change and its z-score | enter on 1 close with z > 2; release on 2 closes z < 1 | Near miss as E3 overlay (+1.2 pp, 0.8 SD, not significant); standalone rarely fires and missed the Oct 2023 spike |
| `spy_flows` | candidate F: SPY net creations / redemptions over 20 sessions (z-score), one session publication lag | enter on 1 close with z < -1.5 (heavy net redemptions); release on 2 closes z > -0.5 | Failed standalone: blind in 2008, costs V-shaped rebounds; no overlay beat E3 |

How to read the evidence: the studies tested each gate on 2007-2025 data against pre-registered criteria. "No per-trade benefit" means the gated
entries did not stop out less than the ungated ones by more than one standard error. "Failed" means the candidate did not meet its pre-registered
criteria. Several indicators are reported because they are cheap context, not because they were adopted. `GET /v1/schema` returns every field's
definition as JSON.

## Output

`schema_version: 1`. Example (abbreviated; full panels are in [`docs/example-panel.json`](docs/example-panel.json), a quiet day, and
[`docs/example-panel-2022-06-16.json`](docs/example-panel-2022-06-16.json), a bear-market low where the indicators disagree; both are generated from the
golden fixtures by the test suite, which fails if they go stale):

```json
{
  "schema_version": 1,
  "as_of": "2022-06-16",
  "computed_at": "2022-06-16T20:05:00.000Z",
  "indicators": {
    "e3_trend": {
      "state": "RISK_OFF",
      "value": { "half_lot": false, "days_in_state": 4, "days_in_risk_off": 4, "episode": 6, "exit_path": "", "released_via": "",
                 "spy_close": 345.2025, "ema20": 372.517087, "ema50": 385.27187, "sma50": 388.428676,
                 "entry_signal": true, "volatile": true, "selling_pressure": true, "exit_signals": { "vol_contract": false, "higher_low": false, "breadth_thrust": false, "ema_cross": false } },
      "evidence": "Best portfolio result in backtest (+3.1 pp/yr vs timing placebo); no per-trade benefit; chosen post hoc, unconfirmed out of sample",
      "source": ["Alpaca SPY daily bars (adjustment=all)", "Alpaca sector SPDR ETF daily bars (breadth)"],
      "as_of": "2022-06-16"
    },
    "volatility": {
      "value": { "rv21": 0.314928, "downside_vol21": 0.276385, "target_rv21": 0.129328, "target_downside_vol21": 0.085491,
                 "a1_mult": 0.410659, "a2_mult": 0.309317, "history_bars": 4292 },
      "evidence": "Confirms as a lot-size scaler (shallower drawdown, small timing gain) but trails E3 by 1.1-1.5 pp/yr; not adopted as a gate",
      "source": ["Alpaca SPY daily bars (adjustment=all)", "pinned SPY 2005-2016 prefix (expanding-median target)"],
      "as_of": "2022-06-16"
    },
    "...": "... (momentum, breadth, drawdown, vix_term, credit, yield_30y, spy_flows: see docs/) ..."
  },
  "notes": ["vix_term as of 2022-06-15: FRED VIXCLS / VXVCLS lag SPY by 1 session(s)"]
}
```

- `as_of` is SPY's latest bar date. Each indicator's own `as_of` is the newest observation it used (FRED VIX / VIX3M lag by a session, and State Street's flow file lags by about one).
- `state` is **absent** for indicators with no threshold rule (`volatility`, `breadth`, `drawdown`) and `null` when a gate's state cannot be determined (for example a z-score without enough history).
- An indicator is `null` when its inputs are unavailable; `notes` says why. There is no composite field anywhere.
- Numbers are rounded to 6 decimals.

## API

All endpoints return JSON. Everything except `/health` needs `Authorization: Bearer <RISK_GATE_TOKEN>` (compared in constant time; an unset secret rejects every request).

| Endpoint | Description | Cache-Control |
|---|---|---|
| `GET /v1/latest` | the newest panel (404 until the first run) | `private, max-age=60` |
| `GET /v1/panel/YYYY-MM-DD` | the stored panel for a session (404 if none, 400 if malformed) | `private, max-age=3600` |
| `GET /v1/schema` | description of every indicator, field, state rule, evidence label and source | `private, max-age=3600` |
| `GET /health` (no auth) | `last_computed_date`, `last_computed_at`, `last_run`, `last_skip`, `last_error` | `no-store` |
| `POST /v1/recompute?date=YYYY-MM-DD` | manual backfill or retry: computes that session from the live feeds and overwrites its stored panel (never moves `panel:latest` backwards). 422 with a reason when it cannot (weekend, future, no SPY bar, today before the close), 502 on an upstream error. Without `date` it behaves like the cron (skips if today is already stored). | `no-store` |

```bash
export RISK_GATE_URL=https://risk-gate.<your-subdomain>.workers.dev
export RISK_GATE_TOKEN=...   # the secret you set at setup

# the newest panel, and just E3 + the credit and 30-year-yield states
curl -fsS -H "Authorization: Bearer $RISK_GATE_TOKEN" "$RISK_GATE_URL/v1/latest" \
  | jq '{as_of, e3: .indicators.e3_trend.state, credit: .indicators.credit.state, yield_30y: .indicators.yield_30y.state, notes}'

# a past session, and the schema
curl -fsS -H "Authorization: Bearer $RISK_GATE_TOKEN" "$RISK_GATE_URL/v1/panel/2026-11-18"
curl -fsS -H "Authorization: Bearer $RISK_GATE_TOKEN" "$RISK_GATE_URL/v1/schema" | jq '.indicators | keys'

# backfill / retry a session
curl -fsS -X POST -H "Authorization: Bearer $RISK_GATE_TOKEN" "$RISK_GATE_URL/v1/recompute?date=2026-11-18" | jq .as_of

# is it alive?
curl -fsS "$RISK_GATE_URL/health"
```

## Consumer notes

- Check `as_of` against the session you care about, and `notes` for degraded inputs, before using a value. A `null` indicator means "unknown", never "risk-on".
- The panel describes the close of `as_of`; it would govern an order placed for the **next** session.
- The trading system that this was extracted from used E3 as its primary shadow gate, X100a-M10 as a second opinion, and mapped a gate state to an action as:
  `RISK_OFF` defers a new single-stock buy until release, `RISK_ON_STAGED` with `half_lot` allows only half a lot, anything else buys full size. That mapping is the
  consumer's; this service only reports states.
- The A1 / A2 multipliers are lot-size scalers (`lot x multiplier`), not gates.

## Terminology

The backtest and the trading repository's internal code use `NORMAL` / `CORRECTION` / `RECOVERING`. This service publishes the risk-on / risk-off names only:

| Backtest name | Published state | Meaning |
|---|---|---|
| `NORMAL` | `RISK_ON` | no active risk-off episode |
| `CORRECTION` | `RISK_OFF` | inside a risk-off episode (at most 20 sessions before a time release) |
| `RECOVERING` | `RISK_ON_STAGED` | released but not yet normalised; `half_lot` marks a time release |

Other backtest terms: `TIME_RELEASE` = the 20-session forced release (half lot); `lower_low` = from the staged state, re-entry needs a close below the prior low;
`M_mkt` = the `momentum` indicator; `A1` / `A2` = `volatility.a1_mult` / `a2_mult`; `B` = `vix_term`; `C` / `C-h` = `credit`; `D1` = `yield_30y`; `F` = `spy_flows`.

## Setup

You need a Cloudflare account on the **Workers Paid plan** (see [Workers plan](#workers-plan)), an Alpaca account (paper is fine; market-data keys only), and this repository on GitHub.
Nothing in the repository deploys itself: Cloudflare Workers Builds builds and deploys from GitHub.

1. **Create the KV namespace** and put its id in `wrangler.toml` (replace `REPLACE_WITH_KV_NAMESPACE_ID`):
   ```bash
   npx wrangler kv namespace create RISK_GATE_KV
   ```
   Commit the id (it is not a secret). The binding name must stay `RISK_GATE_KV`.
2. **Set the secrets** (Dashboard: Workers & Pages > risk-gate > Settings > Variables and Secrets, or `wrangler secret put`):
   - `ALPACA_API_KEY_ID`, `ALPACA_API_SECRET_KEY`: Alpaca market-data keys. Only the market data API (`data.alpaca.markets`) is used; no orders, no account endpoints.
   - `RISK_GATE_TOKEN`: the bearer token your consumers send. Generate one: `openssl rand -hex 32`.
   Workers Builds needs the Worker to exist before secrets can be attached: create it by connecting the repository first (step 3), then add the secrets.
3. **Connect Workers Builds to the repository:** Dashboard > Workers & Pages > Create > Import a repository > `aaronce/risk-gate`, production branch `main`.
   - Root directory: `/`
   - **Build command: `npm run build`** (runs `npm run typecheck && npm run test`, so a type error or a parity mismatch fails the build before anything is deployed)
   - **Deploy command: `npx wrangler deploy`**
   - The install step runs `npm ci`; `.npmrc` sets `legacy-peer-deps=true`, which the pinned test-tool versions need.
   Every push to `main` then builds, tests, and deploys. The cron triggers in `wrangler.toml` are applied by the deploy.
4. **Check it:** `curl $RISK_GATE_URL/health` returns `{"status":"ok",...}`. To avoid waiting for the first cron, run
   `curl -X POST -H "Authorization: Bearer $RISK_GATE_TOKEN" "$RISK_GATE_URL/v1/recompute?date=<last trading day>"`.

The two crons, `5 21 * * 1-5` and `5 20 * * 1-5` (UTC), put one run at 16:05 ET under both EST (21:05 UTC) and EDT (20:05 UTC). The handler checks the New York
clock itself, so the run that fires at the wrong local time (15:05 ET in winter, 17:05 ET in summer) is a harmless skip, and a day is never computed from a
partial bar.

Local development: `npm install`, `npm test`, `npm run typecheck`, `npx wrangler dev --test-scheduled` (put the secrets in `.dev.vars`, see `.dev.vars.example`).
`npm run bundle-check` runs `wrangler deploy --dry-run` (needs no credentials).

### What a scheduled run does

1. Weekday? After 16:00 ET? Not already computed for today's date? Otherwise record a skip (`weekend`, `before_close`, `already_computed`) and stop.
2. Fetch all feeds in parallel (about 21 subrequests), build the panel.
3. If SPY's newest bar date is not today's New York date (a market holiday, or the data API has not published the close yet), record a skip and store nothing.
4. Write `panel:YYYY-MM-DD` and `panel:latest` (only if not older than the current latest), then `meta:health`.

An upstream failure of SPY is recorded as `last_error` in `/health` (the run is not retried automatically: the next cron or a `POST /v1/recompute` does it).
Routine skips do not overwrite `last_skip`, so it only ever shows something that needs a look.

## Configuration

Secrets are listed above. Optional plain variables (`wrangler.toml` `[vars]` or the dashboard):

| Variable | Default | Purpose |
|---|---|---|
| `ALPACA_FEED` | unset (Alpaca's default for your plan, exactly as the trading system's bar fetch does) | `sip` or `iex` |
| `TREASURY_YEARS` | `3` | calendar years of Treasury CSV fetched for the 30-year yield (1-6, one request per year). Two years already reproduced the full-history D1 state on every sampled date; see the warm-up tests |

## Data feeds and lags

| Feed | Used for | Notes |
|---|---|---|
| Alpaca market data v2 daily bars, `adjustment=all` | SPY, 11 sector SPDRs (XLK XLF XLV XLY XLP XLE XLI XLB XLU XLRE XLC), HYG, IEF | paginated; SPY / HYG / IEF from 2016 (Alpaca's history start; the pinned 2005-2016 SPY prefix covers the volatility multiplier's expanding median), sectors ~1,300 calendar days |
| FRED `fredgraph.csv` (no key) | `VIXCLS`, `VXVCLS`, `BAA10Y` | **FRED publishes VIX / VIX3M with a one-day lag**: `vix_term.as_of` is the previous session and `notes` says so. The VIX/VIX3M machine stops at the last session where both exist rather than treating the missing day as "no signal" |
| US Treasury daily par yield CSV | 30 Yr column | normally fresher than FRED; if today's row is not out yet the last yield is carried (up to 5 rows) and `yield_30y.value.obs_date` shows it |
| State Street SPY `navhist` xlsx | shares outstanding, NAV, total net assets | the last row is normally the previous trading day; the flow formula applies a further 1-session lag, so today's row is never used |

**Alpaca recent-data caveat.** Some Alpaca plans restrict very recent data (the SIP feed on free data subscriptions is delayed 15 minutes). A 16:05 ET run may therefore
not see today's daily bar yet; the run then records `latest_spy_bar_<date>_not_<today>` as a skip and stores nothing. If that happens in practice, set `ALPACA_FEED=iex`, or add a later
cron (for example `20 21 * * 1-5` and `20 20 * * 1-5`: the run is idempotent per date, so extra crons cost nothing), or call `POST /v1/recompute?date=`.

### spy_flows and the xlsx parser

State Street publishes the SPY history only as an `.xlsx` workbook. No parsing library is used. `src/adapters/xlsx.ts` is a ~150-line reader: it reads the ZIP central
directory, inflates the two needed parts with the platform's native `DecompressionStream("deflate-raw")`, and scans the XML for cells. The sheet is newest-first, so only a prefix
of the sheet is inflated (the stream is cancelled once enough rows are read; 1,500 rows is about 400 KB of XML out of 1.3 MB). It handles shared strings, inline strings, numeric
cells and both `d-Mon-yyyy` text dates and Excel serial dates; it does not handle ZIP64, encryption or multi-sheet navigation. It is tested against the real workbook (every parsed NAV,
share count and total-net-assets value matches the Python-cleaned file over 900+ overlapping days). If State Street changes the layout (the header row must contain `Date`, `NAV`,
`Shares Outstanding`, `Total Net Assets`), `spy_flows` becomes `null` with a note, and nothing else is affected.

## Workers plan

**The scheduled compute needs the Paid plan.** The Free plan allows 10 ms of CPU time per invocation; the Paid plan's default is 30 s (configurable up to 5 minutes, `[limits] cpu_ms`).
Measured on realistic data sizes (`test/core/cpu.test.ts`: SPY / HYG / IEF 2,514 bars, sector ETFs 2,262 bars each, VIX / VIX3M 2,941 rows each, BAA10Y 5,749 rows, Treasury 2,897 rows,
1,500 navhist rows; Node on the build machine, `process.cpuUsage()` over all threads, so an upper bound for workerd):

| Path | CPU time |
|---|---|
| fetch + JSON / CSV / xlsx parse + build panel, first call in a fresh process (cold JIT) | about 340 ms |
| the same, warm | about 160 ms |
| `buildPanel` alone, warm | about 120 ms (rolling windows over the 5,500-bar spliced SPY history dominate) |
| xlsx parse, 1,500 rows, warm | about 13-22 ms |

So the run is roughly 15-35 times the Free plan's 10 ms and about 1% of the Paid plan's default 30 s. (Cloudflare's published limits were not re-verified from this environment; confirm the
current Free CPU limit and the cron-trigger allowance on the plan page before relying on a different plan.) Subrequests per run: about 21 (1 SPY page, 11 sectors, HYG, IEF, 3 FRED, 3 Treasury, 1 State Street), under the Free
plan's 50. Workers Builds has its own build-minute allowance; the build (typecheck plus about 120 tests) takes roughly 10-20 s. Bundle size (`wrangler deploy --dry-run`): **140 KiB, 42 KiB gzipped**.

## Parity and tests

`npm test` runs two Vitest projects: `core` (plain Node, the pure functions against large golden fixtures) and `worker` (inside workerd through `@cloudflare/vitest-plugin`: real KV binding,
routes, auth, the scheduled handler; all outbound `fetch` is stubbed, nothing touches the network). `npm run typecheck` runs `tsc`.

Golden fixtures (in `test/fixtures/`) come from the Python backtest in the trading repository; each indicator's TypeScript must reproduce them exactly (tolerance 1e-8 relative on floats, exact on states, half-lot flags and episode ids):

| Indicator | Reference | Fixture | Days compared | Mismatches |
|---|---|---|---|---|
| `e3_trend`, `x100_trend`, `momentum`, shared indicators | `regime.py`, `momentum.py` | `market-regime-golden.json` | 2,262 | 0 |
| `volatility` (rv21, downside vol, A1, A2), `credit` (BAA10Y z, gate C, gate C-h) | `candidates.py` | `market-regime-context-golden.json` | 5,180 | 0 |
| `vix_term` (B) | `candidates.gate_machine` on FRED VIX / VIX3M | `panel-extras-golden.json` | 2,766 | 0 |
| `yield_30y` (D1) | `riskgate_inputs.py` | `panel-extras-golden.json` | 2,766 | 0 |
| `spy_flows` (F) | `riskgate_inputs.py` | `panel-extras-golden.json` | 2,766 | 0 |
| `breadth` (counts and denominator) | `regime.compute_regime` expressions, cross-checked against its `breadth50` / `breadth20` | `panel-breadth-golden.json` | 2,262 | 0 |
| `drawdown` | `riskgate_inputs.drawdown` | `panel-extras-golden.json`, `panel-breadth-golden.json` | 2,766 + 2,262 | 0 |

Also tested: the warm-up window for the trend gates (500 bars reproduces a full-history replay on every sampled date), a cold start of D1 / F on 2-3 years of data (0 mismatches over 403 sampled end dates 2018-2025), the vol-prefix splice, the
adapters (pagination, retries, timeouts, CSV and xlsx formats), every missing-input path, the daily run's skip / idempotence / DST logic, and the HTTP surface.

**Regenerating the fixtures.** `market-regime-golden.json` and `market-regime-context-golden.json` are copies of the trading repository's own fixtures (`src/trading/__fixtures__/`); the others come from
`backtest/scripts/export_riskgate_panel_fixture.py` in the trading repository (run it with the backtest `.venv`; it reads cached data only and takes `--out-dir` pointing here). See `CLAUDE.md`
for the rule: any change to an indicator's definition updates the fixtures from the exporter in the same change.

Not covered by parity, by design: the HTTP adapters against the live services (no credentials here, and never the live Alpaca API from tests), and the live feeds' own revisions.
