# Contributing

Thanks for helping. A few rules keep the project honest.

## Before you open a pull request

```bash
npm ci
npm run typecheck
npm test
```

All three must pass (`npm run build` runs typecheck and tests). Tests never touch the network: every outbound `fetch` is stubbed, and tests
must never call the live Alpaca API.

The golden parity fixtures are derived from third-party data and live in a private repository, so a plain checkout runs the suite with the
parity blocks reported as skipped (`skipped: private fixtures not present`) and everything else on synthetic data. Maintainers with access
link them in (`npm run fixtures:link`, see README: "Running the full parity suite") and expect 0 skipped. Both states must pass.

## Rules that are not negotiable

- **No composite verdict.** Each indicator is reported separately. Do not add a combined on/off field, score or vote.
- **A missing input makes that indicator `null` with a line in `notes`. Never default to risk-on.** Feeds fail open (a failed feed nulls only its
  own indicators); only SPY itself is fatal.
- **Parity fixtures.** The indicator core in `src/core/` is a port of a Python backtest and is pinned by golden fixtures (private, see above).
  Any change to an indicator's definition, threshold, window or input handling must regenerate the fixtures with the reference exporter in
  the same change, and the parity tests must pass against the regenerated files. Do not edit a fixture by hand and do not loosen a tolerance to
  make a test pass: if the TypeScript and the Python disagree, one of them is wrong. If you do not have the reference backtest and the private
  fixtures, open an issue describing the change instead of a pull request that edits indicators.
- **Pure core.** `src/core/` has no I/O, clock or `fetch`; `src/adapters/` has one file per feed with an injectable `fetch`; `src/service/` is
  runtime-agnostic; `src/worker/` and `src/node/` are the two runtime adapters.
- **No data you do not have the right to redistribute.** Do not commit vendor files or market series, and nothing under `test/fixtures/private/` (gitignored).
  Test workbooks and feeds are built synthetically (`test/helpers/xlsx.ts`, `test/helpers/synthetic.ts`).
- Pin exact dependency versions, at least two weeks old.

## Style

TypeScript strict, ES modules, import with the `.ts` extension. Keep comments short and factual. Do not put secrets, personal names or
machine-specific paths in code, docs or fixtures.
