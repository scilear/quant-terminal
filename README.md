# Quant Terminal

A free trading terminal that runs on your own computer: charts, 87 indicators, 13 drawing tools, alerts, a screener, a heatmap, seasonals, earnings and dividend calendars, news, company financials, a strategy tester with quant checks, bar replay and paper trading. No account, no subscription, no ads, no limit on indicators per chart.

It's one small Node.js app with no dependencies. Your watchlists, drawings, alerts and paper account are plain files in the `data` folder, on your machine.

## Install

**With an AI coding agent (easiest).** Paste the setup prompt into Claude Code or Codex. It checks your machine, installs this, tests it, opens it in your browser and sets up your watchlist. It takes a couple of minutes.

**By hand.**

1. Install Node.js 18 or newer from [nodejs.org](https://nodejs.org) (the LTS version is fine).
2. Get the code: `git clone https://github.com/LewisWJackson/quant-terminal.git`, or download the ZIP from GitHub and unzip it.
3. In that folder, run:

```bash
npm run doctor
```

```bash
npm start
```

There's no `npm install` step. Next time, double-click `start.command` (Mac), `start.bat` (Windows) or run `./start.sh` (Linux).

## What's in it

| You get | Notes |
|---|---|
| 15 chart types | Candles, hollow candles, bars, Heikin Ashi, line, line with markers, step, area, baseline, columns, Renko, line break, range bars, Kagi, point & figure |
| Spreads and ratios | Type `BTCUSDT/ETHUSDT`, `AAPL - MSFT` or `SPY*2` to chart one symbol against another |
| Any timeframe | 1m to 1M plus custom ones like 7m, 2h, 3D, 2W. 1-second bars on Binance crypto |
| Up to 16 charts at once | 1, 2, 3, 4, 6, 8 or 16 charts, with a link group for **Symbol**, **Timeframe**, **Range** and **Cursor**. Range linking keeps charts on the same timeframe panned and zoomed together; it only follows your own wheel and drag, never a render or a live tick |
| 87 built-in indicators, no cap per chart | Moving averages, RSI, MACD, Bollinger, Ichimoku, Supertrend, VWAP and anchored VWAP, session and visible-range volume profiles, ADX, pivots, volume tools, candlestick patterns and more. A TradingView-style settings dialog with Inputs, Style and Visibility tabs: per-plot colour, line style and width, and filled zones between any two indicator lines with one colour or two that switch depending on which line is above. Changes preview live on the chart and revert if you close the dialog, and “Save as default” makes your settings the starting point for every new copy of that indicator |
| Indicators on indicators, any timeframe | Build one indicator on another's output (an SMA of RSI), or show a higher timeframe's value (daily RSI on a 1h chart) without look-ahead |
| Price scale menu | Right-click the axis for Auto (refits the data), invert scale, regular, percent, indexed to 100 or logarithmic, and move the axis to the left or right. Which side it sits on, and how it is scaled, is remembered per chart. Separators you drag between stacked panes keep their heights when you re-apply indicator settings |
| Volume profile | Visible-range profile with point of control and value area |
| Extended hours | One-click **ETH** button (or Settings) to include pre-market from 04:00 and post-market to 20:00 New York on US charts, with live updates during those sessions |
| Your own indicators | Write one in the Indicator editor tab, or ask your AI agent to add a file to `custom/` |
| 13 drawing tools | Trend line, ray, extended line, horizontal line and ray, vertical line, parallel channel, rectangle, fib retracement, measure, long and short position, text |
| Alerts | Up to 5 price or indicator conditions (all or any), or price crossing a drawn trend line, ray or horizontal line. Checked every 15 seconds on your machine. Desktop pop-up, sound, and an optional Discord, Slack or Telegram webhook |
| Strategy tester | Rule builder or JSON, fees and slippage, stop loss, take profit, trailing stop, long and short, equity curve, trade list, CSV export |
| Bar replay | Pick a start bar, then step or play forward at 0.5x to 10x, on one chart or every chart in the layout. Paper trade while it plays, in a separate practice account |
| Screener | Crypto (Binance USDT pairs), US stocks and US ETFs, with a technical filter such as RSI below 30 |
| Heatmap | The 200 largest US companies by sector, or the 100 most traded crypto pairs |
| Paper trading | Market, limit and stop orders, bracket stop and target, positions and P&L |
| Calendars | Economic events by impact, plus US earnings and dividends for the next five trading days |
| News and financials | Headlines for crypto and US stocks; income statement, balance sheet, cash flow, ratios and key stats for US companies |
| Seasonals | Each year's path from 1 January, the average year, and a monthly returns table |
| Also | Compare symbols, log scale, chart image download, CSV export of bars and indicator values, light and dark themes |

## Where the data comes from

All free and public, with automatic fallbacks:

| Market | Sources | Limits |
|---|---|---|
| Crypto | Binance, then Binance's market-data mirror, Binance.US, Coinbase, Kraken | Live. If Binance is blocked where you are, Coinbase and Kraken take over |
| US stocks, ETFs, NDX | Yahoo when reachable, Nasdaq's public API | About 10 years of daily history. Intraday bars are saved as you use the app, so history deepens over time |
| Forex | Yahoo, then Kraken | Kraken gives the last 720 bars per timeframe |
| Indices, futures, non-US stocks | Yahoo (type `YAHOO:^FTSE`, `YAHOO:GC=F`, `YAHOO:VOD.L`) | Only when Yahoo isn't rate limiting your connection |
| Economic calendar | Forex Factory's weekly feed | This week only |

### Extended hours

US charts are regular-session by default (09:30-16:00 New York). Turn on **Settings → Extended hours → Include pre/post market** to chart pre-market from 04:00 and post-market to 20:00, with the same live updates as the regular session. Yahoo and TWS supply the pre/post bars; Nasdaq's free feed is regular hours only, and the chart says so when it has to fall back there.

Both session views share one stored file per symbol and timeframe: pre/post bars fetched while the toggle is on stay on disk and are simply filtered out when it is off, so switching back and forth costs nothing.

### Saved intraday history

Free feeds only hand out a shallow intraday window — Yahoo caps 5-minute bars at 60 days, Nasdaq serves today only, Kraken stops at 720 bars. Every intraday download is merged into `data/intraday/<SYMBOL>_<timeframe>.json`, so the chart shows everything the terminal has ever seen for that symbol, not just what one request returns. Overlapping downloads are de-duplicated (the newest copy of a bar wins), and when a feed is down the stored bars keep the chart populated.

Retention defaults to 90 days (or 20,000 bars, whichever comes first) per symbol and timeframe. Change it with `QT_INTRADAY_KEEP_DAYS` and `QT_INTRADAY_MAX_BARS`, or delete a file to start that series over.

`npm run doctor` tells you which sources work from your connection.

## Your own indicators

Each custom indicator is a JavaScript file in `custom/`. This one is included as an example:

```js
export default {
  name: 'EMA ribbon squeeze',
  overlay: true,
  inputs: [{ key: 'fast', label: 'Fast EMA', type: 'int', default: 8 }, { key: 'slow', label: 'Slow EMA', type: 'int', default: 34 }],
  outputs: [{ key: 'fast', label: 'Fast', kind: 'line', color: '#26a69a' }, { key: 'slow', label: 'Slow', kind: 'line', color: '#ef5350' }],
  calc(bars, p, ta) {
    const close = ta.source(bars, 'close');
    return { fast: ta.ema(close, p.fast), slow: ta.ema(close, p.slow) };
  },
};
```

`ta` has `sma, ema, rma, wma, hma, rsi, atr, stdev, highest, lowest, crossover, crossunder, source` and `compute(id, bars, params)` for any built-in indicator. Return `markers` to put arrows or labels on the chart.

### Bundled example: DIY Custom Strategy Builder

`custom/diy-custom-strategy-builder.js` is a single-file port of the Pine "DIY Custom Strategy Builder [ZP]". One leading indicator sets the signal (38 choices: Range Filter, RQK, Supertrend, Half Trend, Ichimoku/SuperIchi, MACD, DMI, Stochastic, TSI, TDFI, QQE, Hull and the rest), any number of confirmation filters must agree, and a signal stays valid for a configurable number of candles. Alternate mode takes longs and shorts in turn.

It draws its own overlays in the same bundle: five configurable MAs, range filter line, Supertrend, Half Trend, Ichimoku cloud, Bollinger bands, VWAP bands, Parabolic SAR, Williams fractals and daily pivots, with the cloud and band fills on by default. Long/short arrows feed the Strategy Tester through hidden `longEntry` / `shortEntry` series, and the "DIY builder (Range Filter + RQK)" preset is in the tester's Examples list.

Box-based drawings from the original (supply/demand POI, fair value gaps, liquidity zones, session shading, Fibonacci retracements and the dashboard table) are not included: a custom indicator can only return chart series and markers, not arbitrary boxes or labels.

## Strategy format

The tester, alerts and screener share one rule format, so an AI agent can write strategies for you:

```json
{
  "indicators": { "fast": { "id": "ema", "params": { "length": 9 } }, "slow": { "id": "ema", "params": { "length": 21 } } },
  "entryLong": [{ "left": "fast", "op": "crossesAbove", "right": "slow" }],
  "exitLong": [{ "left": "fast", "op": "crossesBelow", "right": "slow" }],
  "stopLossPct": 5, "feePct": 0.1, "slippagePct": 0.05
}
```

Entry conditions must all be true. Exits need all of theirs too, unless you set `"exitMatch": "any"` to exit on whichever one fires first. `"maxBarsInTrade": 10` closes a trade after 10 bars if nothing else has.

`"spreadPct"` is the bid to ask spread: buys fill at the ask, sells at the bid, and stops trigger on that side (the tester's Live spread button reads it from Binance, Coinbase or Kraken). `"intrabar"` sets how stops and targets fill inside a bar: `"worst"` (stop first when a bar touches both, the default), `"ohlc"` (TradingView's path: open, the nearer of high and low, the other, close) or `"magnifier"` (the real lower-timeframe bars inside each bar, like TradingView's bar magnifier).

Operators: `>`, `<`, `>=`, `<=`, `crossesAbove`, `crossesBelow`, `crosses`. Operands: a number, a price field (`close`, `high`, `hl2`...), an indicator key, or `key.output` such as `macd.signal`. Signals use a bar's close and fill at the next bar's open.

A backtest shows how rules did on past prices. It doesn't tell you whether the result was luck.

## Pine Script support (planned)

Quant Terminal has **no Pine Script interpreter** today. Strategy-indicator scripts are hand-ported into `public/lib/indicators.js` and exposed to the Strategy Tester through hidden `longEntry` / `shortEntry` series.

**Decision (kept for now): [PineTS](https://github.com/LuxAlgo/PineTS) is the chosen route if arbitrary Pine Script is wanted.** Notes:

- **Why PineTS.** TypeScript runtime that transpiles native Pine v5/v6 and runs it in Node *and* the browser (browser ESM build ships), so it fits this stack. Supports `indicator()` and `strategy()` (broker emulator), `request.security()` (MTF), and exposes `plots` as plain JS. Only three dependencies (acorn/astring), and its built-in providers aren't needed because the terminal already has OHLCV from `/api/candles`.
- **Don't clone TradingView's engine.** Pine Script and its runtime are TradingView's IP; the docs are public but the compiler/runtime are not, and the ToS don't permit copying. Reimplementing the series model, `na`, repainting, MTF and the broker emulator by hand is months of work for imperfect parity.
- **Licence.** PineTS is dual-licensed **AGPL-3.0 / commercial**. Free for personal, research and internal/local use; the copyleft only applies if the terminal is **distributed** or offered as a **network service**, in which case the whole app must be AGPL or a commercial licence bought. If distribution ever matters, the MIT-licensed [`pine-transpiler`](https://github.com/Opus-Aether-AI/pine-transpiler) (Pine v5/v6 → JS, zero deps) is the permissive fallback.
- **Integration sketch.** Add a "Pine" tab; vendor the browser build into `public/lib/` (keep it local, no CDN); run the pasted script on the active chart's bars; map `plots` to Lightweight Charts and `strategy()` trades to the existing tester markers/stats. Keep the hand-ported indicators as they are — they're exact and dependency-free.
- **Caveats.** PineTS labels native v6 support "experimental", and its broker fills can differ slightly from TradingView's emulator. Not affiliated with TradingView.

## Works with PTQ

If you run [PTQ](https://www.part-timequant.com/) on the same computer (`ptq serve`), Quant Terminal finds it automatically:

- **Check with PTQ** appears under every strategy tester result. It sends the rules to PTQ, which backtests them on its own engine and checks whether the result was luck: walk-forward, overfitting (PBO), deflated Sharpe and higher costs. The strategy is saved in your PTQ.
- **The PTQ tab** shows your PTQ account, positions, armed strategies and recent orders, with a button that stops all PTQ trading.
- **Trading it** happens in PTQ. Connect your account in PTQ, then arm the strategy on the command line (`ptq arm-strategy <id> --max-notional 100`). PTQ shows what you're agreeing to before anything trades.

Quant Terminal never sees your PTQ licence key or your exchange keys, never places an order and never arms a strategy. It can only make PTQ do less: engage its stop, or disarm a strategy. It reads the lease `ptq activate` saved on this computer and talks to PTQ on `127.0.0.1:8787` (set `PTQ_URL` to change that). PTQ's builder takes SMA, EMA, RSI, ATR, ROC, standard deviation, Bollinger Bands, MACD, Donchian highs and lows and volume; anything else is refused with the reason rather than approximated.

## Commands

| Command | What it does |
|---|---|
| `npm start` | Start and open your browser (http://localhost:3777, or the next free port) |
| `npm run serve` | Start without opening a browser |
| `npm run doctor` | Check Node and which data sources you can reach |
| `npm test` | Offline tests (indicators, backtester, server) |
| `npm run smoke` | Start the server and check it serves live data |
| `PTQ_URL=http://127.0.0.1:8787 npm start` | Point the PTQ connector somewhere else |
| `npm run compare -- BTCUSDT 1D 2026-10-10` | Print indicator values for one bar, to check against another charting tool |

`PORT=4000 npm start` picks a port. `HOST=0.0.0.0 npm start` lets a phone on your home network open it (only do that on a network you trust).

## Limits

- It runs on your computer. Close the laptop and alerts stop.
- No broker connection. Paper trading only, on purpose.
- Free data: crypto is strong, US stocks are daily-first, and non-US markets depend on Yahoo.
- No social feed, no mobile app, no cloud sync.

## Licence and credits

MIT for this project's code. The chart engine is TradingView's open-source [Lightweight Charts](https://github.com/tradingview/lightweight-charts) (Apache 2.0), and the chart keeps TradingView's attribution logo as its licence asks. Quant Terminal isn't affiliated with or endorsed by TradingView, Inc. See `NOTICE`.

Nothing here is financial advice.
