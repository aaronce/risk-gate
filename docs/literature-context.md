# Literature context

The panel is research context, not trading advice. This note summarises what published work says about each indicator and how much of it was read in
full. It does not change any evidence label or any computation. Sources are cited by author, year and title only. Status: **F** = full text read,
**P** = partly read or working-paper version only, **N** = not accessible (context only). Several F items are working-paper versions, so journal-version
numbers may differ, and some garbled table cells were not quoted.

## Caveat on the in-house backtests

E3 was chosen as the best of many correlated variants (roughly 40 to 75 tried) on one 2007-2025 history dominated by three crises. That is a known selection
effect: the data-snooping literature (White 2000 "A Reality Check for Data Snooping" F; Hansen 2005 "A Test for Superior Predictive Ability" F; Bailey and
Lopez de Prado "The Deflated Sharpe Ratio" F; Harvey and Liu 2015 "Backtesting" F; Harvey, Liu and Zhu 2016 "...and the Cross-Section of Expected Returns" F)
says the best variant must be judged against the distribution of the maximum over all variants tried. McLean and Pontiff 2016 "Does Academic Research Destroy
Stock Return Predictability?" (F) report out-of-sample decay for published predictors, larger for price-only ones (cross-sectional, so the transfer is by
analogy). The exact discount for E3 is to be quantified by a forthcoming study; no figure is given here.

## Per indicator

**Trend gates (`e3_trend`, `x100_trend`).** Faber 2013 "A Quantitative Approach to Tactical Asset Allocation" (F), Clare, Seaton, Smith and Thomas 2013
"Breaking into the Blackbox" (F), Zakamulin's anatomy and revisiting papers on moving-average timing (F), Neely, Rapach, Tu and Zhou "Forecasting the Equity
Risk Premium: The Role of Technical Indicators" (F, working paper), Huang, Li, Wang and Zhou 2020 on time-series momentum (F), Moskowitz, Ooi and Pedersen
2012 "Time Series Momentum" (F) and Hurst, Ooi and Pedersen "A Century of Evidence on Trend-Following Investing" (F) agree on the shape: trend rules on one
equity index cut volatility and sidestep slow bears while average return is roughly unchanged, and the real-time statistical edge is weak. The large
headline numbers come from long-short multi-asset futures, not a long-only gate on one index. Daniel and Moskowitz "Momentum Crashes" (F, working paper)
explain why a quality- or trend-tilted stock picker lags in post-bear rebounds. No paper read tests a trend gate on new single-stock entries. Goyal, Welch
and Zafirov 2024 "A Comprehensive 2022 Look at the Empirical Performance of Equity Premium Prediction" (P) finds the technical-indicator signal worked in
2008-09 and underperformed afterwards.

**Momentum (RSI14 / ROC20) and drawdown.** One-month index lookbacks are not significant (Moskowitz et al.; Huang et al.) and 10-50 day rules lose after
costs (Clare et al.). No academic test of RSI as an index timing signal was found. The drawdown field has no direct test; adjacent evidence is that stop-type
exits lower a trend rule's Sharpe (Clare et al.).

**Volatility (A1 / A2).** Moreira and Muir 2017 "Volatility-Managed Portfolios" (F, working paper), Harvey et al. 2018 "The Impact of Volatility Targeting"
(F), Cederburg, O'Doherty, Wang and Yan 2020 "On the Performance of Volatility-Managed Portfolios" (F), Bongaerts, Kang and van Dijk 2020 "Conditional
Volatility Targeting" (F), Wang and Yan 2021 on downside volatility scaling (F) and Kassa, Wang and Yan 2023 (F): in sample, scaling raises the market's
Sharpe and trims the left tail; in real time the Sharpe gain is small or insignificant, while tail trimming is the robust effect. A conditional variant that
acts only in the top volatility quintile fares best. Nothing found studies scaling single-stock lot size by market volatility; Kaminski and Lo 2014 (stop
losses) was not accessible (N).

**VIX term (`vix_term`, B).** Johnson 2011 "Risk Premia and the VIX Term Structure" (F, working paper), Simon and Campasano 2012 "The VIX Futures Basis" (F),
Fassas and Hourvouliades 2019 "VIX Futures as a Market Timing Indicator" (F), Bollerslev and Zhou (F) and Bekaert and Hoerova "The VIX, the Variance Premium
and Stock Market Volatility" (F, working paper). The literature direction is contested: one paper finds backwardation followed by higher returns, another
finds lower returns that disappears once Oct 2008 to Jun 2009 is removed. Backwardation looks like a high-VIX symptom. No paper tests VIX/VIX3M > 1 as an
equity gate.

**Credit (`credit`, C and C-h).** Goyal and Welch 2008 "A Comprehensive Look at the Empirical Performance of Equity Premium Prediction" (F),
Gilchrist and Zakrajsek "Credit Spreads and Business Cycle Fluctuations" (F, working paper) and Lopez-Salido, Stein and Zakrajsek "Credit-Market Sentiment
and the Business Cycle" (F, working paper): default spreads predict output and recessions, not equity returns; the excess bond premium is the informative
series and the raw rating-bucket spread is not. Favara et al. on the excess bond premium and recession risk (P). C fires on an elevated BAA10Y z-score, so it
is structurally late. For HYG/IEF (C-h) no published test exists; its label rests on in-house evidence alone.

**30-year yield (`yield_30y`, D1), provisional.** Campbell and Ammer 1993 "What Moves the Stock and Bond Markets?", Campbell, Pflueger and Viceira "Monetary
Policy Drivers of Bond and Equity Risks", Campbell, Sunderam and Viceira, Baele, Bekaert and Inghelbrecht, Bernanke and Kuttner 2005 and an AQR note on the
changing stock-bond correlation were all only partly read (P). They agree that the sign of stock-bond comovement is a slow regime, so a yield rise is
equity-negative mainly when the correlation is positive (inflation-driven). A BIS 2023 article and a late-2026 Fed note were not accessible (N).

**SPY flows (`spy_flows`, F).** Edelen and Warner (F, working paper), Ben-Rephael, Kandel and Wohl 2012 "Measuring Investor Sentiment with Mutual Fund
Flows" (F) and Brown, Davies and Ringgenberg 2021 "ETF Arbitrage, Non-Fundamental Demand, and Return Predictability" (F body; appendix not obtained):
flows follow returns, aggregate flows do not predict returns, and exchange-type flows reverse over months, so the published sign is contrarian (outflows
precede higher returns). Brown et al. avoid daily ETF creation data as unreliable (T versus T+1 accounting, delays of several days, arbitrage pressure) and
recommend monthly measurement. Their cross-sectional result does not map directly onto a market-level flag.

**Breadth, provisional.** The only relative read, Hong, Torous and Valkanov 2002 "Do Industries Lead Stock Markets?" (P, working paper), concerns industry
leads, not a count of sectors above a moving average. Tse 2015, Rapach et al. 2019, Zaremba et al. 2021 and the original Zweig material were not accessible
or are vendor-only (N). The breadth thrust (at least 7 of 11 above SMA20 after at most 3 of 11) copies a Zweig construction, is an untested heuristic on 11
cap-weighted units that move in 9 percentage-point steps, and its denominator changed during the backtest (XLRE 2015, XLC 2018).

## Combining signals

Welch and Goyal 2008 (F), Goyal, Welch and Zafirov 2024 (P) and Campbell and Thompson 2008 "Predicting Excess Stock Returns Out of Sample" (F, working paper
version) find that fitted combinations of timing signals failed out of sample, and the one equal-weight consensus that worked stopped working after the
mid-1970s. This is why the panel reports no composite. Where combining helps at all, the published support is for shrinkage and equal weights.

## Guidance for consumers

- Do not fit weights across fields.
- Prefer pre-committed, unweighted partial actions (for example half lots) over fitted or continuous rules.
- Treat fields whose evidence label starts with "Failed" as context only, and never treat a risk-off state of `spy_flows` or `vix_term` as a reason to defer on its own.
- Evidence labels in the API are unchanged by this note; the in-house studies remain the source of those labels.

## What the literature argues against

Fitted composites of timing signals; more EMA, SMA or crossover variants (each enlarges the search that must be priced); promoting the RSI momentum state;
re-testing B, C or C-h in their current form; re-specifying breadth around industry leads; further "defer after weakness" overlays on E3.
