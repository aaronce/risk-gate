# Third-party data

risk-gate contains no market data feed of its own. At run time it downloads public data from the sources below, and you are responsible for
having the right to use them. **The MIT license of this repository covers the code only; it grants no rights to any third-party data.**
**You must obtain your own data rights and comply with each provider's terms.**

| Source | Used for | Access | Terms |
|---|---|---|---|
| Alpaca Markets, market data API v2 (daily bars for SPY, the 11 sector SPDR ETFs, HYG, IEF) | most indicators | **your own Alpaca API keys** (market-data access; a free paper account works) supplied as `ALPACA_API_KEY_ID` / `ALPACA_API_SECRET_KEY`. The feed you can use (`iex` or `sip`) depends on your plan | Alpaca's market data and subscriber terms. Redistribution of the bars, and of anything that allows them to be reconstructed, may be restricted; check before exposing the output publicly |
| FRED (Federal Reserve Bank of St. Louis): series `VIXCLS`, `VXVCLS`, `BAA10Y` | `vix_term`, `credit` | public CSV download, no key | FRED's terms of use. The series are owned by their original publishers (Cboe for VIX / VXV, Moody's for BAA10Y) and carry those publishers' terms, which may restrict redistribution |
| US Department of the Treasury, daily par yield curve rates (30 Yr column) | `yield_30y` | public CSV download | US government data; see the Treasury's site policies |
| State Street Global Advisors, SPY fund history ("navhist") workbook | `spy_flows` | public download of the fund's published history | State Street's website terms. The workbook is **not** included in this repository |

## What is in this repository

- `test/fixtures/*.json` and `src/data/vol-prefix.json` contain **only derived numeric series** that the tests and the volatility multiplier
  need (rounded closes, ratios, state-machine outputs and the like), produced by an exporter from the reference backtest. They are not a
  data product and are not intended for any use other than running this project's tests and computing the panel.
- `test/fixtures/` holds no vendor file. The State Street workbook the parser reads is rebuilt synthetically by `test/helpers/xlsx.ts`.
- `docs/example-panel*.json` are outputs of the code on those derived series.

If you are a data owner and want something removed, please open an issue or use private vulnerability reporting (see `SECURITY.md`).

## Your responsibilities

- Obtain and keep your own credentials and data licences. Do not share your Alpaca keys.
- Check each provider's terms before publishing or redistributing the panel or the stored data, especially from a public deployment.
