# risk-gate

risk-gate publishes a **daily market risk-on / risk-off indicator panel** for US equities. After each US close it fetches public market data, computes a
set of regime indicators (trend gates on SPY, momentum, volatility, breadth, drawdown, VIX term structure, credit, the 30-year yield, SPY fund flows),
and reports **each indicator as its own value**: raw numbers, a per-indicator state where that indicator has a threshold rule, and a one-line evidence
label from the backtests that motivated it. It runs as a **command-line tool**, as an **HTTP service**, and as a **Railway-deployable container**; the same
code also deploys as a Cloudflare Worker.

> **Disclaimer.** risk-gate is for informational and research purposes only. It is **not investment advice**, not a recommendation to buy or sell any
> security, and not a trading signal service. It is provided "as is", **without warranty of any kind** (see [LICENSE](LICENSE)). The evidence labels
> summarise historical backtests; backtests are not guarantees, several indicators are reported *because they failed* their tests, and past behaviour
> does not predict future results. You are responsible for your own decisions and for your data rights ([THIRD_PARTY_DATA.md](THIRD_PARTY_DATA.md)).

**What this is not.**
- It is **not a single risk-on/off switch.** There is deliberately no combined verdict, score or vote: the studies found no combination that beat its parts,
  and which indicators to trust is the consumer's judgement.
- It is not a data vendor. It holds no market data of its own; you supply your own Alpaca market-data keys and the other feeds are public downloads.
- It is not a trading system: it never places orders and needs no trading permission.
- It does not default to "risk-on" when data is missing. A feed that is down nulls its own indicators and adds a line to `notes`.

Contents: [Quick start](#quick-start) | [Indicators](#indicators) | [Output](#output) | [API](#api) | [CLI](#cli) | [Consumer notes](#consumer-notes) | [Terminology](#terminology) |
[Configuration](#configuration) | [Volatility prefix](#volatility-prefix) | [Deploy on Railway](#deploy-on-railway) | [Docker](#docker) | [Cloudflare Worker](#cloudflare-worker) | [Data feeds](#data-feeds-and-lags) | [Parity and tests](#parity-and-tests)

## Quick start

You need Node 22+ and your own [Alpaca](https://alpaca.markets) market-data keys (a free paper account is enough; only `data.alpaca.markets` is used).

**CLI**

```bash
git clone https://github.com/aaronce/risk-gate && cd risk-gate
npm ci && npm run build:node
export ALPACA_API_KEY_ID=...  ALPACA_API_SECRET_KEY=...
node dist/node/cli.mjs compute --pretty        # fetch, compute, print a table, store under ./data
node dist/node/cli.mjs latest --json           # read the stored panel back
# or `npm link` once and use `risk-gate compute`
```

**HTTP service (local)**

```bash
export RISK_GATE_TOKEN=$(openssl rand -hex 32)
npm start                                       # builds, then serves on :8080 with the daily scheduler
curl -fsS localhost:8080/health
curl -fsS -H "Authorization: Bearer $RISK_GATE_TOKEN" localhost:8080/v1/latest
```

The `volatility` indicator also needs a one-time upload of the SPY history prefix; until then it is `null` and every other indicator works (see [Volatility prefix](#volatility-prefix)).

**Docker**: see [Docker](#docker). **Railway**: see [Deploy on Railway](#deploy-on-railway). **Cloudflare Worker**: see [Cloudflare Worker](#cloudflare-worker).

## Indicators

State vocabulary for the gates: `RISK_ON`, `RISK_OFF`, `RISK_ON_STAGED` (released from risk-off but not yet normalised; `half_lot: true` after a
20-session time release). Every gate uses the same machine: enter, release after a number of consecutive closes, force a release after 20 sessions
in risk-off, and re-enter from the staged state only on a new low (`lower_low`). Evidence labels are the strings the API returns; the study
sections are in the reference backtest's regime-gate study (see [Parity and tests](#parity-and-tests)).

| Indicator | What it reports | State rule | Evidence label |
|---|---|---|---|
| `e3_trend` | E3: SPY EMA trend gate with a volatility / breadth qualifier | enter on 2 closes: close < EMA50, EMA20 < EMA50, >= 6% below the 252d high, and (volatile or selling pressure); release on 2 closes with >= 2 of 4 exit signals; normal above SMA50 | Chosen post hoc from ~288 variants; beats no gate (SPA p = 0.01) but not the plain SMA gate (SPA vs E0 p = 0.10); +3.1 pp/yr vs placebo; no per-trade benefit |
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
      "evidence": "Chosen post hoc from ~288 variants; beats no gate (SPA p = 0.01) but not the plain SMA gate (SPA vs E0 p = 0.10); +3.1 pp/yr vs placebo; no per-trade benefit",
      "source": ["Alpaca SPY daily bars (adjustment=all)", "Alpaca sector SPDR ETF daily bars (breadth)"],
      "as_of": "2022-06-16"
    },
    "volatility": {
      "value": { "rv21": 0.314928, "downside_vol21": 0.276385, "target_rv21": 0.129328, "target_downside_vol21": 0.085491,
                 "a1_mult": 0.410659, "a2_mult": 0.309317, "history_bars": 4292 },
      "evidence": "Confirms as a lot-size scaler (shallower drawdown, small timing gain) but trails E3 by 1.1-1.5 pp/yr; not adopted as a gate",
      "source": ["Alpaca SPY daily bars (adjustment=all)", "SPY 2005-2016 history prefix (expanding-median target)"],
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

All endpoints return JSON and are identical on every runtime (Worker, Node server, container). Everything except `/health` needs
`Authorization: Bearer <RISK_GATE_TOKEN>` (compared in constant time; an unset token rejects every request).

| Endpoint | Description | Cache-Control |
|---|---|---|
| `GET /health` (no auth) | `last_computed_date`, `last_computed_at`, `last_run`, `last_skip`, `last_error` | `no-store` |
| `GET /v1/latest` | the newest panel (404 until the first run) | `private, max-age=60` |
| `GET /v1/panel/YYYY-MM-DD` | the stored panel for a session (404 if none, 400 if malformed) | `private, max-age=3600` |
| `GET /v1/schema` | description of every indicator, field, state rule, evidence label and source (the **panel field reference**; the source is [`src/core/schema.ts`](src/core/schema.ts)) | `private, max-age=3600` |
| `PUT /v1/config/vol-prefix` | upload the SPY history prefix the `volatility` indicator needs (JSON `{dates, close, meta?}`, body up to 1 MB). 204 stored, 400 invalid, 413 too large; see [Volatility prefix](#volatility-prefix) | `no-store` |
| `GET /v1/config/vol-prefix` | `{present, first_date, last_date, rows}`; never returns the data | `no-store` |
| `POST /v1/recompute?date=YYYY-MM-DD` | manual backfill or retry: computes that session from the live feeds and overwrites its stored panel (never moves `panel:latest` backwards). 422 with a reason when it cannot (weekend, future, no SPY bar, today before the close), 502 on an upstream error. Without `date` it behaves like the scheduler (skips if today is already stored). | `no-store` |

```bash
export RISK_GATE_URL=https://your-service.example      # Railway domain, Worker URL, or http://localhost:8080
export RISK_GATE_TOKEN=...                              # the token you set at deploy time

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

## CLI

`risk-gate <command> [options]` (`dist/node/cli.mjs` after `npm run build:node`; `npm link` or `npm install -g .` puts `risk-gate` on your PATH).

| Command | What it does |
|---|---|
| `compute [--date YYYY-MM-DD] [--json\|--pretty] [--no-store]` | fetch the feeds, build the panel, print it, store it in the data directory (unless `--no-store`). `--date` backfills a session |
| `latest` / `panel <YYYY-MM-DD>` | print a stored panel (local data dir, or a deployed instance with `--remote`) |
| `schema` | print the field reference as JSON |
| `health` | last run / skip / error record |
| `vol-prefix set <file> [--remote URL --token T]` / `vol-prefix show` | validate and store the SPY history prefix in the data directory, or on a deployment (`PUT /v1/config/vol-prefix`); `show` reports presence only. See [Volatility prefix](#volatility-prefix) |
| `serve` | the HTTP server plus the daily scheduler (what the container runs) |
| `--help`, `--version` | |

Output: `--json` prints the raw panel; `--pretty` prints a table of indicator, state, key value and as-of; the default is the table on a terminal and JSON when piped.
`--remote <url>` (or `RISK_GATE_URL`) with `--token` (or `RISK_GATE_TOKEN`) makes `latest`, `panel`, `health` and `schema` call a deployed instance instead of the local data
directory (prefer the environment variable for the token: a flag is visible in process listings). Exit codes: **0** ok, **1** error (feed, network, auth, not found), **2** usage.

## Consumer notes

- Check `as_of` against the session you care about, and `notes` for degraded inputs, before using a value. A `null` indicator means "unknown", never "risk-on".
- The panel describes the close of `as_of`; it would govern an order placed for the **next** session.
- One way a consumer might use the panel (the reference implementation's convention; yours may differ): E3 as the primary gate, X100a-M10 as a second opinion, and
  `RISK_OFF` defers a new single-stock buy until release, `RISK_ON_STAGED` with `half_lot` allows only half a lot, anything else buys full size. That mapping is the
  consumer's; this service only reports states.
- The A1 / A2 multipliers are lot-size scalers (`lot x multiplier`), not gates.
- Do not fit weights across fields: every fitted combination of timing signals in the literature failed out of sample. Prefer pre-committed, unweighted
  partial actions (for example half lots), and treat fields whose evidence label starts with "Failed" as context only. See [Literature context](#literature-context).

## Literature context

The panel is research context, not trading advice. This section summarises what the published literature says about each indicator and how much of it was
read in full. It changes no evidence label and no behaviour. "Full" means the full text was read; "partial" means only part was read or only a working paper;
a verdict marked provisional rests on partly read or inaccessible sources. Detail and source lists: [`docs/literature-context.md`](docs/literature-context.md).

| Indicator | What the literature says | Read |
|---|---|---|
| `e3_trend`, `x100_trend` | Trend rules on an equity index cut variance and slow bear markets; no statistically reliable return edge once parameters are chosen in real time. Never tested on single-stock entry. | Full |
| `momentum` (RSI / ROC) | One-month lookbacks are not significant; no support for RSI as an index timing signal found. | Full (no RSI paper exists in the set) |
| `drawdown` | No standalone test; adjacent evidence is that stop-type exits lower a trend rule's Sharpe. | Full (adjacent only) |
| `volatility` (A1 / A2) | Scaling by inverse volatility trims tails; real-time Sharpe gains for the market are small or insignificant. Nothing found on scaling single-stock lot size. | Full |
| `vix_term` (B) | Direction is contested: one paper finds backwardation followed by higher returns, another lower returns that vanishes without the 2008-09 crisis. No paper tests VIX/VIX3M as a gate. | Full |
| `credit` (C) | Spreads predict output and recessions, not equity returns; the excess bond premium is the informative series, not the raw BAA10Y level. | Full |
| `credit` (C-h, HYG/IEF) | No published test. | None |
| `yield_30y` (D1) | The effect of a yield rise on equities depends on the stock-bond correlation regime. Provisional. | Partial |
| `spy_flows` (F) | Published sign is contrarian: heavy outflows are followed by higher returns. Daily ETF creation data is unreliable; monthly measurement is recommended (Brown-Davies-Ringgenberg). | Full |
| `breadth` | The breadth thrust is an untested Zweig-style heuristic on 11 cap-weighted units whose denominator changed during the backtest (XLRE 2015, XLC 2018). Provisional. | Partial |

**Selection effect.** E3 was the best of many correlated variants tried on one 2007-2025 history dominated by a few crisis episodes. The literature says
such a margin must be discounted for the search. The exact discount is to be quantified by a forthcoming study; this document gives no figure.

**What the literature argues against:** fitted composites of timing signals; further EMA / SMA / crossover variants (each enlarges the search); promoting
the RSI momentum state; more "defer after weakness" overlays; reading risk-off flow, VIX-backwardation or variance-premium states as reasons to sell.

## Terminology

The backtest uses `NORMAL` / `CORRECTION` / `RECOVERING`. This service publishes the risk-on / risk-off names only:

| Backtest name | Published state | Meaning |
|---|---|---|
| `NORMAL` | `RISK_ON` | no active risk-off episode |
| `CORRECTION` | `RISK_OFF` | inside a risk-off episode (at most 20 sessions before a time release) |
| `RECOVERING` | `RISK_ON_STAGED` | released but not yet normalised; `half_lot` marks a time release |

Other backtest terms: `TIME_RELEASE` = the 20-session forced release (half lot); `lower_low` = from the staged state, re-entry needs a close below the prior low;
`M_mkt` = the `momentum` indicator; `A1` / `A2` = `volatility.a1_mult` / `a2_mult`; `B` = `vix_term`; `C` / `C-h` = `credit`; `D1` = `yield_30y`; `F` = `spy_flows`.

## Configuration

All runtimes read the same settings (Worker: secrets and `[vars]`; Node and container: environment variables).

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `ALPACA_API_KEY_ID`, `ALPACA_API_SECRET_KEY` | yes (compute, serve) | | your Alpaca market-data keys |
| `RISK_GATE_TOKEN` | yes (serve, Worker) | | bearer token for `/v1/*`; generate one with `openssl rand -hex 32` |
| `ALPACA_FEED` | no | unset (Alpaca's default for your plan, as the reference backtest's bar fetch does) | `sip` or `iex` |
| `TREASURY_YEARS` | no | `3` | calendar years of Treasury CSV fetched for the 30-year yield (1-6, one request per year). Two years already reproduced the full-history D1 state on every sampled date; see the warm-up tests |
| `PORT` | no | `8080` | Node server port (listens on `0.0.0.0`) |
| `RISK_GATE_DATA_DIR` | no | `./data` (`/data` in the image) | where the filesystem store writes |
| `RISK_GATE_SCHEDULER` | no | on | `off` disables the in-process timer (serve stored panels only) |
| `TZ` | no | | not used: the schedule is always America/New_York |

## Volatility prefix

The `volatility` indicator (rv21, downside vol and the A1 / A2 lot multipliers) divides today's realised volatility by the **expanding median** of its own history. Alpaca's daily
history starts in 2016, so the reference backtest's 2005-2016 SPY closes are spliced in front of the live bars (`splicePrefix`, rescaled at the first common date). That prefix is
third-party-derived market data, so it is **not part of this repository or of the image**: the operator provides it once per deployment and it is stored under the key
`config:vol-prefix` (a file in the data directory on the Node server and container, a KV key on the Worker).

- **Absent:** `volatility` is `null` and `notes` says `volatility unavailable: volatility multipliers need the SPY history prefix; see README: Volatility prefix`. Nothing else is
  affected and nothing defaults to risk-on. (The other indicators then run on the live history from 2016; gate B's `days_in_state` can read shorter than with the prefix.)
- **Format:** JSON `{"dates": ["2005-06-01", ...], "close": [..], "meta": {..}}`: strictly ascending ISO dates, finite positive closes, equal lengths, at least 2,000 rows, at most 1 MB.
  Maintainers get the file from the private fixtures repository (`data/vol-prefix.json`); see [Running the full parity suite](#running-the-full-parity-suite-maintainers).
- **Check it:** `GET /v1/config/vol-prefix` (or `risk-gate vol-prefix show`) returns `{present, first_date, last_date, rows}` and never the data. The server logs one line at start-up:
  `vol prefix: present (2918 rows, ...)` or `vol prefix: ABSENT, ...`.

Provide it after deploying (the next compute picks it up; to refresh already-stored panels, `POST /v1/recompute?date=`):

```bash
# any deployment (Railway, Docker, Worker): the CLI validates the file locally, then PUTs it
risk-gate vol-prefix set vol-prefix.json --remote https://<your-service> --token "$RISK_GATE_TOKEN"
# the same with curl
curl -fsS -X PUT -H "Authorization: Bearer $RISK_GATE_TOKEN" -H "content-type: application/json" \
  --data-binary @vol-prefix.json "$RISK_GATE_URL/v1/config/vol-prefix" -w "%{http_code}\n"      # 204
# a local data directory (no server involved)
risk-gate vol-prefix set vol-prefix.json --data-dir ./data
# Cloudflare Worker, directly into KV (needs a wrangler login; --remote targets the deployed namespace, not the local simulator)
npx wrangler kv key put --binding RISK_GATE_KV config:vol-prefix --path vol-prefix.json --remote
```

(`--remote` on the CLI also reads `RISK_GATE_URL` / `RISK_GATE_TOKEN` from the environment, which makes `vol-prefix set` go to the deployment when `RISK_GATE_URL` is exported.)
On Railway the file lives in the `/data` volume, so it survives redeploys; without a volume, upload it again after each deploy.

## Deploy on Railway

The container runs one process: the HTTP server plus an in-process scheduler that computes the panel at **16:05 America/New_York** on weekdays and retries at **16:20 and
16:35** (a delayed Alpaca daily bar is picked up; each day is computed once). It also computes on startup if today's panel is missing and the market has closed. Panels are
kept as JSON files in a volume.

1. **New project from the GitHub repo.** Railway dashboard > New Project > Deploy from GitHub repo > pick your fork of this repository. Railway reads `railway.json` and builds
   the `Dockerfile`; the healthcheck path is `/health`.
2. **Add a Volume** to the service (right-click the service > Attach volume, or Cmd/Ctrl-K > "volume") and set the **mount path to `/data`**.
   Railway mounts volumes as root while the image runs as the unprivileged `node` user, so also set the service variable **`RAILWAY_RUN_UID=0`** (otherwise the server stops at
   start-up with "data directory ... is not writable").
3. **Set the three secrets** as service variables (Variables tab): `ALPACA_API_KEY_ID`, `ALPACA_API_SECRET_KEY`, `RISK_GATE_TOKEN` (`openssl rand -hex 32`).
   Optional: `ALPACA_FEED` (`iex` or `sip`), `TREASURY_YEARS`, `TZ` (ignored by the schedule; only affects log timestamps). `RISK_GATE_DATA_DIR=/data` is already the image default.
4. **Generate a domain** (Settings > Networking > Generate Domain). Railway injects `PORT`; the server honours it.
5. **Upload the volatility prefix** (once; see [Volatility prefix](#volatility-prefix)):
   `risk-gate vol-prefix set vol-prefix.json --remote https://<your-service>.up.railway.app --token "$RISK_GATE_TOKEN"`.
6. **Check it:**

```bash
export RISK_GATE_URL=https://<your-service>.up.railway.app
export RISK_GATE_TOKEN=...                       # the value you set in step 3
curl -fsS "$RISK_GATE_URL/health"                # open endpoint, {"status":"ok",...}
curl -s -o /dev/null -w "%{http_code}\n" "$RISK_GATE_URL/v1/latest"                                   # 401 without the token
curl -fsS -X POST -H "Authorization: Bearer $RISK_GATE_TOKEN" \
  "$RISK_GATE_URL/v1/recompute?date=<last trading day>" | jq .as_of                                   # first panel without waiting for 16:05 ET
curl -fsS -H "Authorization: Bearer $RISK_GATE_TOKEN" "$RISK_GATE_URL/v1/config/vol-prefix"          # {"present":true,...} once uploaded
curl -fsS -H "Authorization: Bearer $RISK_GATE_TOKEN" "$RISK_GATE_URL/v1/latest" | jq .indicators.e3_trend.state
```

**Run exactly one replica.** The filesystem store and the in-process scheduler assume a single process: do not scale the service above 1 replica (`railway.json` sets
`numReplicas: 1`), and do not mount the same volume into two services. Redeploys briefly stop the service; the startup catch-up fills any missed session, and `POST /v1/recompute?date=` backfills any day.
Without a volume the panels are lost on every redeploy (the next run recomputes only the newest day).

## Docker

```bash
docker build -t risk-gate .
docker run --rm -p 8080:8080 -v risk-gate-data:/data \
  -e ALPACA_API_KEY_ID -e ALPACA_API_SECRET_KEY -e RISK_GATE_TOKEN risk-gate
```

The image is a two-stage build on `node:22.23-slim`: the first stage bundles the Node entry with esbuild; the final stage contains only that single file (the bundle has no
runtime dependencies, so there is no `node_modules`), runs as the unprivileged `node` user, exposes `8080`, writes to `/data` (mount a volume there; Railway rejects the Docker `VOLUME` instruction), and has a `HEALTHCHECK` against `/health`.
Without the three required variables it exits at start-up naming the missing ones. With a named volume Docker initialises `/data` with the right ownership; with a bind mount, make
the directory writable by uid 1000. The image contains no market data: upload the volatility prefix after the first start ([Volatility prefix](#volatility-prefix)).

## Cloudflare Worker

The Worker entry (`src/worker/index.ts`) is a thin adapter over the same router and daily run, with Workers KV as the store and two cron triggers. You need a Cloudflare account on the
**Workers Paid plan** (see [Workers plan](#workers-plan-cloudflare-only)), an Alpaca account, and this repository on GitHub. Nothing in the repository deploys itself: Cloudflare Workers
Builds builds and deploys from GitHub.

1. **Create the KV namespace** and put its id in `wrangler.toml` (replace `REPLACE_WITH_KV_NAMESPACE_ID`; the id is not a secret):
   ```bash
   npx wrangler kv namespace create RISK_GATE_KV
   ```
   The binding name must stay `RISK_GATE_KV`.
2. **Set the secrets** (Dashboard > Workers & Pages > risk-gate > Settings > Variables and Secrets, or `wrangler secret put`): `ALPACA_API_KEY_ID`, `ALPACA_API_SECRET_KEY`, `RISK_GATE_TOKEN`.
   Workers Builds needs the Worker to exist before secrets can be attached: connect the repository first (step 3), then add the secrets.
3. **Connect Workers Builds to the repository:** Dashboard > Workers & Pages > Create > Import a repository, production branch `main`. Build command **`npm run build`**
   (typecheck and tests, so a type error or parity mismatch fails before deploy), deploy command **`npx wrangler deploy`**. The install step runs `npm ci`; `.npmrc` sets
   `legacy-peer-deps=true`, which the pinned test-tool versions need.
4. **Upload the volatility prefix** once: `npx wrangler kv key put --binding RISK_GATE_KV config:vol-prefix --path vol-prefix.json --remote`, or `risk-gate vol-prefix set vol-prefix.json --remote $RISK_GATE_URL --token $RISK_GATE_TOKEN` (see [Volatility prefix](#volatility-prefix)). Until then `volatility` is `null`.
5. **Check it:** `curl $RISK_GATE_URL/health`; to avoid waiting for the first cron, `curl -X POST -H "Authorization: Bearer $RISK_GATE_TOKEN" "$RISK_GATE_URL/v1/recompute?date=<last trading day>"`.

The two crons, `5 21 * * 1-5` and `5 20 * * 1-5` (UTC), put one run at 16:05 ET under both EST and EDT. The handler checks the New York clock itself, so the run that fires at the wrong
local time is a harmless skip, and a day is never computed from a partial bar. Local development: `npx wrangler dev --test-scheduled` (secrets in `.dev.vars`, see `.dev.vars.example`);
`npm run bundle-check` runs `wrangler deploy --dry-run` (no credentials needed).

### What a scheduled run does (every runtime)

1. Weekday? After 16:00 ET? Not already computed for today's date? Otherwise record a skip (`weekend`, `before_close`, `already_computed`) and stop.
2. Fetch all feeds in parallel (about 21 requests), build the panel.
3. If SPY's newest bar date is not today's New York date (a market holiday, or the data API has not published the close yet), record a skip and store nothing.
4. Write `panel:YYYY-MM-DD` and `panel:latest` (only if not older than the current latest), then `meta:health`.

An upstream failure of SPY is recorded as `last_error` in `/health`; the next scheduler slot or a `POST /v1/recompute` retries it. Routine skips do not overwrite `last_skip`.

## Data feeds and lags

| Feed | Used for | Notes |
|---|---|---|
| Alpaca market data v2 daily bars, `adjustment=all` | SPY, 11 sector SPDRs (XLK XLF XLV XLY XLP XLE XLI XLB XLU XLRE XLC), HYG, IEF | paginated; SPY / HYG / IEF from 2016 (Alpaca's history start; the operator-provided 2005-2016 SPY prefix covers the volatility multiplier's expanding median, see [Volatility prefix](#volatility-prefix)), sectors ~1,300 calendar days |
| FRED `fredgraph.csv` (no key) | `VIXCLS`, `VXVCLS`, `BAA10Y` | **FRED publishes VIX / VIX3M with a one-day lag**: `vix_term.as_of` is the previous session and `notes` says so. The VIX/VIX3M machine stops at the last session where both exist rather than treating the missing day as "no signal" |
| US Treasury daily par yield CSV | 30 Yr column | normally fresher than FRED; if today's row is not out yet the last yield is carried (up to 5 rows) and `yield_30y.value.obs_date` shows it |
| State Street SPY `navhist` xlsx | shares outstanding, NAV, total net assets | the last row is normally the previous trading day; the flow formula applies a further 1-session lag, so today's row is never used |

**Alpaca recent-data caveat.** Some Alpaca plans restrict very recent data (the SIP feed on free data subscriptions is delayed 15 minutes). A 16:05 ET run may therefore
not see today's daily bar yet; the run then records `latest_spy_bar_<date>_not_<today>` as a skip and stores nothing. If that happens in practice, set `ALPACA_FEED=iex`, or add a later
cron (for example `20 21 * * 1-5` and `20 20 * * 1-5`: the run is idempotent per date, so extra crons cost nothing), or call `POST /v1/recompute?date=`.
The Node server already retries at 16:20 and 16:35 ET.

### spy_flows and the xlsx parser

State Street publishes the SPY history only as an `.xlsx` workbook. No parsing library is used. `src/adapters/xlsx.ts` is a ~150-line reader: it reads the ZIP central
directory, inflates the two needed parts with the platform's native `DecompressionStream("deflate-raw")`, and scans the XML for cells. The sheet is newest-first, so only a prefix
of the sheet is inflated (the stream is cancelled once enough rows are read; 1,500 rows is about 400 KB of XML out of 1.3 MB). It handles shared strings, inline strings, numeric
cells and both `d-Mon-yyyy` text dates and Excel serial dates; it does not handle ZIP64, encryption or multi-sheet navigation. It is tested against a small synthetic workbook that the test helper builds (`test/helpers/xlsx.ts`; no vendor file is stored in this repository). If State Street changes the layout (the header row must contain `Date`, `NAV`,
`Shares Outstanding`, `Total Net Assets`), `spy_flows` becomes `null` with a note, and nothing else is affected.

## Workers plan (Cloudflare only)

This section applies only to the Worker deployment; the Node server and container have no such limit.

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

`npm test` runs three Vitest projects: `core` (plain Node, the pure functions against large golden fixtures, the adapters and the daily run), `node` (the filesystem store, scheduler,
HTTP server and CLI) and `worker` (inside workerd through `@cloudflare/vitest-plugin`: real KV binding, routes, auth, the scheduled handler). All outbound `fetch` is stubbed; nothing
touches the network. `npm run typecheck` runs `tsc`; CI runs both on every push and pull request. Without the private parity fixtures (see below) the parity blocks report as
skipped (`skipped: private fixtures not present`) and everything else runs on deterministic synthetic data.

The indicator core is a port of a Python backtest (the reference implementation). Golden fixtures are produced by that backtest's exporter scripts and, because they are derived from third-party data, are kept in a **private** repository (`risk-gate-fixtures`), not here; each indicator's
TypeScript must reproduce them exactly (tolerance 1e-8 relative on floats, exact on states, half-lot flags and episode ids). Only `test/fixtures/panel-breadth-golden.json` (derived counts) is public
(see [THIRD_PARTY_DATA.md](THIRD_PARTY_DATA.md)).

| Indicator | Reference function | Fixture (all but the breadth one are in the private repository) | Days compared | Mismatches |
|---|---|---|---|---|
| `e3_trend`, `x100_trend`, `momentum`, shared indicators | `regime.py`, `momentum.py` | `market-regime-golden.json` | 2,262 | 0 |
| `volatility` (rv21, downside vol, A1, A2), `credit` (BAA10Y z, gate C, gate C-h) | `candidates.py` | `market-regime-context-golden.json` | 5,180 | 0 |
| `vix_term` (B) | `candidates.gate_machine` on FRED VIX / VIX3M | `panel-extras-golden.json` | 2,766 | 0 |
| `yield_30y` (D1) | `riskgate_inputs.py` | `panel-extras-golden.json` | 2,766 | 0 |
| `spy_flows` (F) | `riskgate_inputs.py` | `panel-extras-golden.json` | 2,766 | 0 |
| `breadth` (counts and denominator) | `regime.compute_regime` expressions, cross-checked against its `breadth50` / `breadth20` | `panel-breadth-golden.json` | 2,262 | 0 |
| `drawdown` | `riskgate_inputs.drawdown` | `panel-extras-golden.json`, `panel-breadth-golden.json` | 2,766 + 2,262 | 0 |

Also tested: the warm-up window for the trend gates (500 bars reproduces a full-history replay on every sampled date), a cold start of D1 / F on 2-3 years of data (0 mismatches over 403 sampled end
dates 2018-2025), the vol-prefix splice, the adapters (pagination, retries, timeouts, CSV and xlsx formats), every missing-input path, the daily run's skip / idempotence / DST logic, the
scheduler's slots, and the HTTP surface on both runtimes. The `spy_flows` parity comes from the extras golden; the xlsx parser is tested on a synthetic workbook.

**Regenerating the fixtures.** Any change to an indicator's definition updates the fixtures from the reference backtest's exporters in the same change (see [CONTRIBUTING.md](CONTRIBUTING.md)).
If you do not have the reference backtest or the private fixtures, you can still run the rest of the suite; you just cannot run the parity blocks or regenerate the goldens.

### Running the full parity suite (maintainers)

The parity tests need the private `risk-gate-fixtures` repository (the three golden files and the SPY history prefix). With read access:

```bash
git clone <private risk-gate-fixtures URL> ../risk-gate-fixtures     # next to this repository
npm run fixtures:link                                                # copies into test/fixtures/private/ (gitignored)
npm test                                                             # parity blocks now run; 0 skipped
```

`RISK_GATE_FIXTURES_DIR=/path/to/checkout npm run fixtures:link` uses a different checkout; re-run it after pulling the private repository. Never commit `test/fixtures/private/`
(it is gitignored). To regenerate a golden, run the reference backtest's exporter and commit the result to `risk-gate-fixtures`, then link and run the tests.
CI checks the private repository out when the repository secret `FIXTURES_READ_TOKEN` (a read-only token) is set; forks and pull requests without it simply skip the parity blocks.

Not covered by parity, by design: the HTTP adapters against the live services (never the live Alpaca API from tests), and the live feeds' own revisions.

## License

[MIT](LICENSE) for the code. Data you fetch remains subject to its providers' terms: [THIRD_PARTY_DATA.md](THIRD_PARTY_DATA.md). Security reports: [SECURITY.md](SECURITY.md).
