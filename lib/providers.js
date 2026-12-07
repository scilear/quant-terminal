// Market data from free, keyless public sources, each with fallbacks.
//
//   Crypto  BINANCE:BTCUSDT   Binance -> Binance market-data mirror -> Binance.US -> Coinbase -> Kraken
//   Stocks  US:AAPL           Yahoo (when it isn't rate limiting you) -> Nasdaq public API,
//                             or your pick in Settings (including your own IB Gateway for intraday)
//   Forex   FX:EURUSD         Yahoo -> Kraken
//   Global  YAHOO:^FTSE       Yahoo only (indices, futures, non-US stocks)
//
// Symbols are "EXCHANGE:TICKER" strings, like TradingView's. resolve() turns what a person types
// ("btc", "aapl", "eurusd", "VOD.L") into one.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import tls from "node:tls";
import {
  parseTf,
  resample,
  nativeBase,
  isIntraday,
  trimPhantomWicks,
  usSessionAt,
} from "../public/lib/series.js";
import { twsCandles, probeTws } from "./tws.js";
import { intradaySeries } from "./intraday-store.js";

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
// Yahoo looks at how the TLS handshake is built, not at how often you ask. OpenSSL's default
// cipher order (AES-256 first) produces a ClientHello no browser sends, and Yahoo answers every
// request built that way with a bare HTTP 429 "Too Many Requests" — on the very first one, which
// reads like rate limiting but isn't. Chrome's order is served normally, so pin it here. Both
// fetch() and https.request start from tls.DEFAULT_CIPHERS, so this covers every provider call.
const CHROME_CIPHERS = [
  "TLS_AES_128_GCM_SHA256",
  "TLS_AES_256_GCM_SHA384",
  "TLS_CHACHA20_POLY1305_SHA256",
  "ECDHE-ECDSA-AES128-GCM-SHA256",
  "ECDHE-RSA-AES128-GCM-SHA256",
  "ECDHE-ECDSA-AES256-GCM-SHA384",
  "ECDHE-RSA-AES256-GCM-SHA384",
  "ECDHE-ECDSA-CHACHA20-POLY1305",
  "ECDHE-RSA-CHACHA20-POLY1305",
  "ECDHE-RSA-AES128-SHA",
  "ECDHE-RSA-AES256-SHA",
  "AES128-GCM-SHA256",
  "AES256-GCM-SHA384",
  "AES128-SHA",
  "AES256-SHA",
].join(":");
// Leave a cipher list the operator pinned on the command line alone.
if (
  !process.execArgv.some((a) => a.startsWith("--tls-cipher-list")) &&
  !/--tls-cipher-list/.test(process.env.NODE_OPTIONS || "")
)
  tls.DEFAULT_CIPHERS = CHROME_CIPHERS;
const TIMEOUT_MS = Number(process.env.QT_TIMEOUT_MS) || 10000;
const FIAT = ["USD", "EUR", "GBP", "JPY", "CHF", "CAD", "AUD", "NZD"];
const OFFLINE = process.env.QT_OFFLINE === "1";
// Spot metals, quoted like forex (XAUUSD). Yahoo's futures first; gold falls back to PAXG, a token
// backed one-to-one by gold, so the chart still loads when Yahoo is rate limiting.
const METALS = {
  XAUUSD: { name: "Gold / USD", word: "GOLD", yahoo: "GC=F", token: "PAXG" },
  XAGUSD: { name: "Silver / USD", word: "SILVER", yahoo: "SI=F" },
};
const here = path.dirname(fileURLToPath(import.meta.url));

// ---------- plumbing ----------
export const health = {};
function mark(name, ok, err) {
  health[name] = {
    ok,
    at: new Date().toISOString(),
    ...(err ? { error: String(err.message || err).slice(0, 200) } : {}),
  };
}

// A host that timed out or couldn't be reached is skipped for a minute, so a firewall that
// silently drops one provider costs one timeout, not one per chart, before the fallback runs.
const hostDownUntil = new Map();
const upstreamError = (message, status) =>
  Object.assign(new Error(message), { status, upstream: true });

async function getJson(url, headers = {}) {
  const host = new URL(url).host;
  if ((hostDownUntil.get(host) || 0) > Date.now())
    throw upstreamError(
      `${host} isn't reachable from here (trying again in a minute)`,
    );
  let res;
  try {
    res = await fetchJson(url, headers);
  } catch (e) {
    hostDownUntil.set(host, Date.now() + 60e3);
    const why =
      e.name === "TimeoutError" ? "timed out" : e.cause?.code || e.message;
    throw upstreamError(`${host} couldn't be reached (${why})`);
  }
  hostDownUntil.delete(host);
  if (!res.ok) {
    const e = upstreamError(`${host} returned HTTP ${res.status}`, res.status);
    throw e;
  }
  return res.json();
}

function fetchJson(url, headers) {
  return fetch(url, {
    headers: {
      "User-Agent": UA,
      Accept: "application/json, text/plain, */*",
      "Accept-Language": "en-US,en;q=0.9",
      ...headers,
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

const cache = new Map();
const CACHE_MAX = 400;
// Cache with in-flight de-duplication, so ten charts asking for the same thing make one request.
// Bounded: the oldest entries go first, so a long session can't grow memory without limit.
function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  const now = Date.now();
  if (hit && (hit.pending || now - hit.at < ttlMs)) return hit.promise;
  if (cache.size >= CACHE_MAX)
    for (const [k, v] of cache) {
      if (cache.size < CACHE_MAX * 0.9) break;
      if (!v.pending) cache.delete(k);
    }
  const promise = fn().then(
    (v) => {
      cache.set(key, { at: Date.now(), promise: Promise.resolve(v) });
      return v;
    },
    (e) => {
      cache.delete(key);
      throw e;
    },
  );
  cache.set(key, { at: now, pending: true, promise });
  return promise;
}

const ttlFor = (tf) => {
  const s = parseTf(tf).seconds;
  return s < 60 ? 1500 : s < 3600 ? 4000 : s < 86400 ? 15000 : 60000;
};

const MAJOR_CRYPTO = [
  "BTC",
  "ETH",
  "SOL",
  "XRP",
  "BNB",
  "DOGE",
  "ADA",
  "AVAX",
  "LINK",
  "DOT",
  "LTC",
  "BCH",
  "TRX",
  "XLM",
  "ATOM",
  "UNI",
  "NEAR",
  "APT",
  "ARB",
  "OP",
  "SUI",
  "PEPE",
  "SHIB",
  "AAVE",
  "ETC",
  "FIL",
  "HBAR",
  "ICP",
  "INJ",
  "TON",
  "XMR",
  "ZEC",
  "HYPE",
];
const badInput = (message) =>
  Object.assign(new Error(message), { status: 400 });

// ---------- symbol resolution ----------
let binanceSymbols = null; // Map ticker -> { base, quote }
export async function binanceSymbolMap() {
  if (OFFLINE)
    return new Map([
      ["BTCUSDT", { base: "BTC", quote: "USDT" }],
      ["ETHUSDT", { base: "ETH", quote: "USDT" }],
    ]);
  return cached("binance:symbols", 6 * 3600e3, async () => {
    const info = await binanceGet("/api/v3/exchangeInfo");
    binanceSymbols = new Map(
      info.symbols
        .filter((s) => s.status === "TRADING")
        .map((s) => [s.symbol, { base: s.baseAsset, quote: s.quoteAsset }]),
    );
    return binanceSymbols;
  }).catch(() => binanceSymbols || new Map());
}

let usTickers = null;
async function usTickerSet() {
  if (usTickers) return usTickers;
  try {
    const rows = await nasdaqScreener("stocks");
    usTickers = new Set(rows.map((r) => r.ticker));
  } catch {
    usTickers = new Set();
  }
  return usTickers;
}

// Spreads and ratios, like TradingView's BTCUSDT/ETHUSDT or AAPL - MSFT: one operator between two
// symbols (or a symbol and a number). Canonical id: "SPREAD:<id> <op> <id>", spaces around op.
const OP_SPLIT = [/^(.+?)\s*([/*])\s*(.+)$/, /^(.+?)\s+([+-])\s+(.+)$/];
const isNumStr = (x) => /^-?\d+(\.\d+)?$/.test(String(x).trim());
export function parseSpread(raw) {
  const s = String(raw || "")
    .trim()
    .toUpperCase();
  if (s.startsWith("SPREAD:")) {
    const m = /^SPREAD:(.+?) ([/*+-]) (.+)$/.exec(s);
    return m ? { a: m[1], op: m[2], b: m[3] } : null;
  }
  const fx = /^([A-Z]{3})\/([A-Z]{3})$/.exec(s);
  if (fx && FIAT.includes(fx[1]) && FIAT.includes(fx[2])) return null; // EUR/USD is a pair, not a ratio
  // SOL/USDT, BTC/USD: a quote currency on the right means a trading pair, not a ratio.
  if (/^[A-Z0-9]{2,12}\/(USDT|USDC|FDUSD|BUSD|USD)$/.test(s)) return null;
  for (const re of OP_SPLIT) {
    const m = re.exec(s);
    if (m && m[1].trim() && m[3].trim())
      return { a: m[1].trim(), op: m[2], b: m[3].trim() };
  }
  return null;
}

export async function resolve(raw) {
  let sp = parseSpread(raw);
  // ETH/BTC is Binance's ETHBTC pair when Binance lists it; otherwise it's a ratio.
  if (
    sp &&
    sp.op === "/" &&
    /^[A-Z0-9]{2,12}$/.test(sp.a) &&
    /^[A-Z0-9]{2,6}$/.test(sp.b) &&
    (await binanceSymbolMap()).has(sp.a + sp.b)
  )
    sp = null;
  if (sp) {
    if ([sp.a, sp.b].some((x) => parseSpread(x)))
      throw badInput("Use one operator per spread, like BTCUSDT/ETHUSDT");
    if (isNumStr(sp.a) && isNumStr(sp.b))
      throw badInput("A spread needs at least one symbol");
    const side = async (x) =>
      isNumStr(x) ? String(Number(x)) : (await resolve(x)).id;
    const [a, b] = await Promise.all([side(sp.a), side(sp.b)]);
    const id = `SPREAD:${a} ${sp.op} ${b}`;
    return { id, exchange: "SPREAD", ticker: `${a} ${sp.op} ${b}` };
  }
  const input = String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "");
  if (!input) throw badInput("Empty symbol");
  // Tickers go into upstream URLs, so only the characters real tickers use are allowed.
  // Yahoo's index tickers start with a caret ("^FTSE", "YAHOO:^FTSE"); stand it in for a letter
  // while the shape is checked, since no ticker starts with one otherwise.
  const shaped = input.replace(/^([A-Z0-9_]{1,20}:)?\^/, "$1A");
  if (!/^([A-Z0-9_]{1,20}:)?[A-Z0-9][A-Z0-9.\-_^=/]{0,29}$/.test(shaped))
    throw badInput(`"${String(raw).slice(0, 40)}" isn't a symbol`);
  if (input.includes(":")) {
    const [exchange, ticker] = input.split(":");
    return { id: `${exchange}:${ticker}`, exchange, ticker };
  }
  const fx = input.replace("/", "");
  if (
    /^[A-Z]{6}$/.test(fx) &&
    FIAT.includes(fx.slice(0, 3)) &&
    FIAT.includes(fx.slice(3))
  )
    return { id: `FX:${fx}`, exchange: "FX", ticker: fx };
  if (METALS[fx]) return { id: `FX:${fx}`, exchange: "FX", ticker: fx };
  if (/[=^.]/.test(input))
    return { id: `YAHOO:${input}`, exchange: "YAHOO", ticker: input };
  const bin = await binanceSymbolMap();
  if (!bin.size) {
    // Binance unreachable (blocked country, firewall): recognise crypto without its symbol list,
    // so the Coinbase and Kraken fallbacks still get the request.
    const pair = /^([A-Z0-9]{2,12})[-/]?(USDT|USDC|FDUSD)$/.exec(input);
    if (pair)
      return {
        id: `BINANCE:${pair[1]}${pair[2]}`,
        exchange: "BINANCE",
        ticker: `${pair[1]}${pair[2]}`,
      };
    const base = input.replace(/[-/]?USD$/, "");
    if (MAJOR_CRYPTO.includes(base))
      return {
        id: `BINANCE:${base}USDT`,
        exchange: "BINANCE",
        ticker: `${base}USDT`,
      };
  }
  const slashPair = /^([A-Z0-9]{2,12})\/([A-Z0-9]{2,6})$/.exec(input);
  if (slashPair && bin.has(slashPair[1] + slashPair[2]))
    return {
      id: `BINANCE:${slashPair[1]}${slashPair[2]}`,
      exchange: "BINANCE",
      ticker: `${slashPair[1]}${slashPair[2]}`,
    };
  if (bin.has(input))
    return { id: `BINANCE:${input}`, exchange: "BINANCE", ticker: input };
  const crypto = input.replace(/[-/]/g, "");
  if (bin.has(`${crypto}USDT`) && !(await usTickerSet()).has(input))
    return {
      id: `BINANCE:${crypto}USDT`,
      exchange: "BINANCE",
      ticker: `${crypto}USDT`,
    };
  if (/^[A-Z]{2,10}-USD$/.test(input))
    return { id: `COINBASE:${input}`, exchange: "COINBASE", ticker: input };
  return { id: `US:${input}`, exchange: "US", ticker: input };
}

export function kindOf(id) {
  const ex = id.split(":")[0];
  return ["BINANCE", "COINBASE", "KRAKEN"].includes(ex)
    ? "crypto"
    : ex === "FX"
      ? "fx"
      : ex === "US"
        ? "stock"
        : "global";
}

// ---------- Binance ----------
const BINANCE_HOSTS = [
  "https://api.binance.com",
  "https://data-api.binance.vision",
  "https://api.binance.us",
];
let binanceHostIdx = 0;
let binanceKnownGood = false;
async function binanceGet(p) {
  const order = BINANCE_HOSTS.map(
    (_, k) => (binanceHostIdx + k) % BINANCE_HOSTS.length,
  );
  // Until a host has answered, ask all of them at once but still prefer them in order
  // (binance.us is a separate exchange with its own prices, so it is the last resort).
  // A firewall that silently drops Binance then costs one timeout, not three.
  const early = binanceKnownGood
    ? null
    : order.map((idx) => getJson(BINANCE_HOSTS[idx] + p));
  early?.forEach((pr) => pr.catch(() => {}));
  let lastErr;
  for (let k = 0; k < order.length; k++) {
    const idx = order[k];
    try {
      const out = await (early ? early[k] : getJson(BINANCE_HOSTS[idx] + p));
      binanceHostIdx = idx;
      binanceKnownGood = true;
      mark("binance", true);
      return out;
    } catch (e) {
      lastErr = e;
      // 451/403 = blocked in your country; 400 = bad symbol (don't hop hosts for that).
      if (e.status === 400) throw e;
    }
  }
  binanceKnownGood = false;
  mark("binance", false, lastErr);
  throw lastErr;
}

const BINANCE_NATIVE = [
  "1s",
  "1m",
  "3m",
  "5m",
  "15m",
  "30m",
  "1h",
  "2h",
  "4h",
  "6h",
  "8h",
  "12h",
  "1D",
  "3D",
  "1W",
  "1M",
];
const binanceInterval = (tf) =>
  ({ "1D": "1d", "3D": "3d", "1W": "1w" })[tf] || tf;

async function binanceCandles(ticker, tf, limit) {
  const base = nativeBase(tf, BINANCE_NATIVE);
  if (!base) throw new Error(`Binance can't build a ${tf} chart`);
  const ratio = Math.max(
    1,
    Math.round(parseTf(tf).seconds / parseTf(base).seconds),
  );
  const want = Math.min(limit * ratio + ratio, 20000);
  const fetchBars = async () => {
    let out = [],
      endTime = null;
    while (out.length < want) {
      const n = Math.min(1000, want - out.length);
      const q = `/api/v3/klines?symbol=${encodeURIComponent(ticker)}&interval=${binanceInterval(base)}&limit=${n}${endTime ? `&endTime=${endTime}` : ""}`;
      const rows = await binanceGet(q);
      if (!rows.length) break;
      out = rows
        .map((k) => ({
          time: k[0] / 1000,
          open: +k[1],
          high: +k[2],
          low: +k[3],
          close: +k[4],
          volume: +k[5],
        }))
        .concat(out);
      endTime = rows[0][0] - 1;
      if (rows.length < n) break;
    }
    return out;
  };
  // Stored intraday history outlives the exchange's own window, and rides through an outage.
  const out = isIntraday(base)
    ? await intradaySeries(`BINANCE:${ticker}`, base, fetchBars)
    : await fetchBars();
  return base === tf ? out.slice(-limit) : resample(out, tf).slice(-limit);
}

// ---------- Coinbase ----------
const COINBASE_NATIVE = {
  "1m": 60,
  "5m": 300,
  "15m": 900,
  "1h": 3600,
  "6h": 21600,
  "1D": 86400,
};
async function coinbaseCandles(product, tf, limit) {
  const base = nativeBase(tf, Object.keys(COINBASE_NATIVE));
  if (!base) throw new Error(`Coinbase can't build a ${tf} chart`);
  const g = COINBASE_NATIVE[base];
  const ratio = Math.max(1, Math.round(parseTf(tf).seconds / g));
  const want = Math.min(limit * ratio, 1500);
  const fetchBars = async () => {
    let end = Math.floor(Date.now() / 1000),
      out = [];
    try {
      while (out.length < want) {
        const start = end - 300 * g;
        const rows = await getJson(
          `https://api.exchange.coinbase.com/products/${encodeURIComponent(product)}/candles?granularity=${g}&start=${new Date(start * 1000).toISOString()}&end=${new Date(end * 1000).toISOString()}`,
        );
        if (!rows.length) break;
        out = rows
          .map((r) => ({
            time: r[0],
            low: r[1],
            high: r[2],
            open: r[3],
            close: r[4],
            volume: r[5],
          }))
          .reverse()
          .concat(out);
        end = start;
      }
      mark("coinbase", true);
    } catch (e) {
      mark("coinbase", false, e);
      throw e;
    }
    return dedupe(out);
  };
  const out = isIntraday(base)
    ? await intradaySeries(`COINBASE:${product}`, base, fetchBars)
    : await fetchBars();
  return base === tf ? out.slice(-limit) : resample(out, tf).slice(-limit);
}

// ---------- Kraken ----------
const KRAKEN_NATIVE = {
  "1m": 1,
  "5m": 5,
  "15m": 15,
  "30m": 30,
  "1h": 60,
  "4h": 240,
  "1D": 1440,
};
const krakenAsset = (a) => (a === "BTC" ? "XBT" : a);

// Product lists for search. An exchange that doesn't answer just drops out of the results.
const coinbaseProducts = () =>
  cached(
    "coinbase:products",
    6 * 3600e3,
    async () =>
      new Set(
        (await getJson("https://api.exchange.coinbase.com/products"))
          .filter((p) => p.status === "online")
          .map((p) => p.id),
      ),
  ).catch(() => new Set());
// "BTCUSD" -> "XBTUSD": Kraken's own name for the pair, keyed by the names everyone else uses.
export const krakenPairMap = (result) =>
  new Map(
    Object.values(result)
      .filter((p) => p.wsname && p.status !== "delisted")
      .map((p) => {
        const [b, q] = p.wsname.split("/");
        return [`${{ XBT: "BTC", XDG: "DOGE" }[b] || b}${q}`, p.altname];
      }),
  );
const krakenPairs = () =>
  cached("kraken:pairs", 6 * 3600e3, async () => {
    const j = await getJson("https://api.kraken.com/0/public/AssetPairs");
    if (j.error?.length) throw new Error(j.error.join(", "));
    return krakenPairMap(j.result);
  }).catch(() => new Map());
async function krakenCandles(pair, tf, limit) {
  const base = nativeBase(tf, Object.keys(KRAKEN_NATIVE));
  if (!base) throw new Error(`Kraken can't build a ${tf} chart`);
  const fetchBars = async () => {
    const j = await getJson(
      `https://api.kraken.com/0/public/OHLC?pair=${encodeURIComponent(pair)}&interval=${KRAKEN_NATIVE[base]}`,
    );
    if (j.error?.length) throw new Error(`Kraken: ${j.error.join(", ")}`);
    const key = Object.keys(j.result).find((k) => k !== "last");
    const out = j.result[key].map((r) => ({
      time: r[0],
      open: +r[1],
      high: +r[2],
      low: +r[3],
      close: +r[4],
      volume: +r[6],
    }));
    mark("kraken", true);
    return out;
  };
  try {
    // Kraken caps its own feed at 720 bars; the stored copy keeps going past that.
    const out = isIntraday(base)
      ? await intradaySeries(`KRAKEN:${pair}`, base, fetchBars)
      : await fetchBars();
    return base === tf ? out.slice(-limit) : resample(out, tf).slice(-limit);
  } catch (e) {
    mark("kraken", false, e);
    throw e;
  }
}

// ---------- Yahoo ----------
let yahooDownUntil = 0;
const YAHOO_NATIVE = {
  "1m": ["1m", "7d"],
  "2m": ["2m", "60d"],
  "5m": ["5m", "60d"],
  "15m": ["15m", "60d"],
  "30m": ["30m", "60d"],
  "1h": ["60m", "730d"],
  "1D": ["1d", "20y"],
  "1W": ["1wk", "max"],
  "1M": ["1mo", "max"],
};
export const yahooAvailable = () => Date.now() > yahooDownUntil;

async function yahooCandles(
  symbol,
  tf,
  limit,
  adjust = true,
  extended = false,
  regularHoursOnly = false,
) {
  if (!yahooAvailable())
    throw new Error(
      "Yahoo is rate limiting this connection (retrying in a few minutes)",
    );
  const base = nativeBase(tf, Object.keys(YAHOO_NATIVE));
  if (!base) throw new Error(`Yahoo can't build a ${tf} chart`);
  const [interval, range] = YAHOO_NATIVE[base];
  // Pre/post trade bars are only an intraday thing; Yahoo ignores the flag on daily bars.
  const prePost = extended && isIntraday(base);
  let events;
  const fetchBars = async () => {
    let j;
    try {
      j = await getJson(
        `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=${interval}&range=${range}&includePrePost=${prePost ? "true" : "false"}&events=div%2Csplit`,
      );
    } catch (e) {
      if (e.status === 429) yahooDownUntil = Date.now() + 10 * 60e3;
      mark("yahoo", false, e);
      throw e;
    }
    const parsed = parseYahoo(j, base, adjust);
    mark("yahoo", true);
    events = parsed.events;
    return parsed;
  };
  // Intraday windows overlap between visits, so each download deepens the stored series. One
  // file per symbol/timeframe holds both session views; regular-hours viewers filter on the way
  // out, so turning extended hours off never costs the pre/post bars already saved.
  const out = isIntraday(base)
    ? await intradaySeries(`YAHOO:${symbol}`, base, fetchBars)
    : await fetchBars();
  // The regular-session filter is a US equity rule. Futures (NQ=F), FX and non-US stocks trade
  // outside 09:30-16:00 New York and must keep every bar Yahoo sends.
  const shown =
    isIntraday(base) && regularHoursOnly && !extended
      ? out.filter((b) => inRegularSession(b.time))
      : out;
  const bars = base === tf ? shown.slice(-limit) : resample(shown, tf).slice(-limit);
  // Events ride along on the array; the caller lifts them into the response.
  bars.events = events || out.events;
  return bars;
}

export function parseYahoo(j, tf, adjust = true) {
  const r = j?.chart?.result?.[0];
  if (!r)
    throw new Error(
      j?.chart?.error?.description || "Yahoo returned no data for that symbol",
    );
  const q = r.indicators?.quote?.[0] || {};
  // Yahoo's OHLC is already split-adjusted. adjclose is split- and dividend-adjusted, so the
  // ratio between them is the dividend adjustment for that bar; applying it gives a total-return
  // series. With adjust off, OHLC stays as Yahoo sends it (split-adjusted) and getCandles undoes
  // the splits so the chart shows the prices people actually saw at the time.
  const adj = r.indicators?.adjclose?.[0]?.adjclose || [];
  const off = r.meta?.gmtoffset || 0;
  const daily = !isIntraday(tf);
  // Intraday bars normally sit on the interval boundary, but the newest (still-forming) bar is
  // stamped with the last trade's time. That timestamp moves with every tick, so storing it as-is
  // makes each poll look like a brand-new bar and leaves a tail of tiny bars. Snap to the grid.
  const step = daily ? 0 : parseTf(tf).seconds;
  const out = [];
  (r.timestamp || []).forEach((t, i) => {
    if (q.close?.[i] == null || q.open?.[i] == null) return;
    const time = daily
      ? Math.floor((t + off) / 86400) * 86400
      : Math.floor(t / step) * step;
    const f = adjust && adj[i] != null && q.close[i] ? adj[i] / q.close[i] : 1;
    out.push({
      time,
      open: q.open[i] * f,
      high: q.high[i] * f,
      low: q.low[i] * f,
      close: q.close[i] * f,
      volume: q.volume?.[i] || 0,
    });
  });
  // Yahoo's zero-volume pre/post bars occasionally carry a phantom one-sided wick. Trim it at
  // the door; the intraday store applies the same rule to bars it already had on disk.
  const bars = dedupe(!daily ? trimPhantomWicks(out) : out);
  bars.events = parseActions(j);
  return bars;
}

// Dividends and splits Yahoo reports alongside the bars, in a small shape the browser can mark.
export function parseActions(j) {
  const events = j?.chart?.result?.[0]?.events || {};
  const splits = Object.values(events.splits || {})
    .map((s) => ({
      time: Number(s.date),
      ratio: Number(s.numerator) / Number(s.denominator || 1),
      label: s.splitRatio || `${s.numerator}:${s.denominator}`,
    }))
    .filter((s) => s.time > 0 && Number.isFinite(s.ratio) && s.ratio > 0)
    .sort((a, b) => a.time - b.time);
  const dividends = Object.values(events.dividends || {})
    .map((d) => ({ time: Number(d.date), amount: Number(d.amount) }))
    .filter((d) => d.time > 0 && Number.isFinite(d.amount) && d.amount > 0)
    .sort((a, b) => a.time - b.time);
  return { splits, dividends };
}

// Corporate actions for a US symbol when the bars came from Nasdaq (or TWS): Yahoo still knows
// the splits and dividends. Cached for hours; a Yahoo outage simply means no markers.
async function yahooActions(symbol) {
  if (!yahooAvailable()) return { splits: [], dividends: [] };
  return cached(`yahoo:actions:${symbol}`, 6 * 3600e3, async () => {
    try {
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=20y&includePrePost=false&events=div%2Csplit`;
      // The bars are already loaded from Nasdaq by now; a firewall that silently drops Yahoo
      // shouldn't hold the chart hostage, so give this side lookup its own short deadline.
      const j = await Promise.race([
        getJson(url),
        new Promise((resolve) => {
          const t = setTimeout(() => resolve(null), 3000);
          t.unref?.();
        }),
      ]);
      if (!j) return { splits: [], dividends: [] };
      mark("yahoo", true);
      return parseActions(j);
    } catch (e) {
      if (e.status === 429) yahooDownUntil = Date.now() + 10 * 60e3;
      mark("yahoo", false, e);
      return { splits: [], dividends: [] };
    }
  });
}

const dayStart = (t) => Math.floor(t / 86400) * 86400;

// Undo splits: Yahoo and Nasdaq quote history split-adjusted, so a bar from before a 4:1 split
// is a quarter of the price on the day. Multiplying by later split ratios restores it, and volume
// scales the same way (a pre-split day really did trade a quarter as many shares).
export function applySplits(candles, splits) {
  if (!candles.length || !splits?.length) return candles;
  const cuts = splits.map((s) => ({ at: dayStart(s.time), ratio: s.ratio }));
  return candles.map((b) => {
    let f = 1;
    for (const c of cuts) if (b.time < c.at) f *= c.ratio;
    if (f === 1) return b;
    return {
      ...b,
      open: b.open * f,
      high: b.high * f,
      low: b.low * f,
      close: b.close * f,
      volume: b.volume ? b.volume / f : b.volume,
    };
  });
}

// Adjust for dividends the way index providers do: each dividend lowers the prices before its
// ex-date by (close before the ex-date - dividend) / close before the ex-date. When the bars are
// split-adjusted (Nasdaq), the dividend has to be brought onto the same basis as the prices
// first, hence the split ratios.
export function adjustForDividends(candles, dividends, splits = []) {
  if (!candles.length || !dividends?.length) return candles;
  const splitCuts = (splits || []).map((s) => ({
    at: dayStart(s.time),
    ratio: s.ratio,
  }));
  const cuts = [];
  for (const d of dividends) {
    const at = dayStart(d.time);
    const j = candles.findIndex((b) => b.time >= at);
    if (j <= 0) continue; // before this window: nothing here to adjust
    const prev = candles[j - 1];
    let factor = 1;
    for (const s of splitCuts) if (s.at > at) factor *= s.ratio;
    const amount = d.amount / factor;
    if (!(prev.close > 0) || !(amount > 0)) continue;
    cuts.push({ at, f: Math.max(0.01, (prev.close - amount) / prev.close) });
  }
  if (!cuts.length) return candles;
  return candles.map((b) => {
    let f = 1;
    for (const c of cuts) if (b.time < c.at) f *= c.f;
    if (f === 1) return b;
    return {
      ...b,
      open: b.open * f,
      high: b.high * f,
      low: b.low * f,
      close: b.close * f,
    };
  });
}

// ---------- Nasdaq (US stocks, ETFs, NDX/COMP) ----------
const NQ = {
  Origin: "https://www.nasdaq.com",
  Referer: "https://www.nasdaq.com/",
};
const nqClass = new Map();
const num = (s) => {
  if (s == null) return 0;
  const v = parseFloat(String(s).replace(/[$,%\s]/g, ""));
  return Number.isFinite(v) ? v : 0;
};

async function nasdaqQuery(ticker, pathFn) {
  const classes = [nqClass.get(ticker), "stocks", "etf", "index"].filter(
    (c, i, a) => c && a.indexOf(c) === i,
  );
  let lastErr;
  for (const cls of classes) {
    try {
      const j = await getJson(pathFn(cls), NQ);
      if (j?.data) {
        nqClass.set(ticker, cls);
        mark("nasdaq", true);
        return { j, cls };
      }
      lastErr = new Error(
        j?.status?.bCodeMessage?.[0]?.errorMessage ||
          `Nasdaq has no data for ${ticker}`,
      );
    } catch (e) {
      lastErr = e;
    }
  }
  mark(
    "nasdaq",
    lastErr?.status ? false : true,
    lastErr?.status ? lastErr : null,
  );
  throw lastErr;
}

// US equity regular session: Monday-Friday, 09:30-16:00 New York. Stored intraday files hold
// both session views, so bars outside it must not leak into a regular-hours chart.
export function inRegularSession(t) {
  return usSessionAt(t) === "regular";
}
// Which US session the clock is in right now: pre (04:00-09:30), regular, post (16:00-20:00).
export function usSessionNow() {
  return usSessionAt(Math.floor(Date.now() / 1000));
}
// Nasdaq stamps intraday points with New York wall-clock time written as if it were UTC.
export function nyWallToUtc(ms) {
  const wallHour = new Date(ms).getUTCHours();
  for (const h of [4, 5]) {
    const utc = ms + h * 3600e3;
    const nyHour = Number(
      new Intl.DateTimeFormat("en-US", {
        timeZone: "America/New_York",
        hour: "numeric",
        hourCycle: "h23",
      }).format(new Date(utc)),
    );
    if (nyHour === wallHour) return utc;
  }
  return ms + 5 * 3600e3;
}

async function nasdaqToday(ticker) {
  const { j } = await nasdaqQuery(
    ticker,
    (cls) =>
      `https://api.nasdaq.com/api/quote/${encodeURIComponent(ticker)}/chart?assetclass=${cls}`,
  );
  const pts = (j.data.chart || []).filter((p) => {
    const d = new Date(p.x);
    const mins = d.getUTCHours() * 60 + d.getUTCMinutes();
    return mins >= 570 && mins < 960; // 09:30-16:00 New York
  });
  return { pts, volume: num(j.data.volume) };
}

async function nasdaqCandles(ticker, tf, limit, extended = false) {
  if (isIntraday(tf)) {
    // Nasdaq's free chart API is the regular session only; extended hours needs Yahoo or TWS.
    // The stored copy carries yesterday's sessions forward.
    const minute = await intradaySeries(`US:${ticker}`, "1m", async () => {
      const { pts } = await nasdaqToday(ticker);
      return pts.map((p) => {
        const t = Math.floor(nyWallToUtc(p.x) / 1000 / 60) * 60;
        return { time: t, open: p.y, high: p.y, low: p.y, close: p.y, volume: 0 };
      });
    });
    return resample(dedupe(minute), tf).slice(-limit);
  }
  const to = new Date();
  const from = new Date(Date.now() - 3653 * 86400e3); // Nasdaq serves up to ~10 years
  const fmt = (d) => d.toISOString().slice(0, 10);
  const { j } = await nasdaqQuery(
    ticker,
    (cls) =>
      `https://api.nasdaq.com/api/quote/${encodeURIComponent(ticker)}/historical?assetclass=${cls}&fromdate=${fmt(from)}&limit=9999&todate=${fmt(to)}`,
  );
  const rows = j.data.tradesTable?.rows || [];
  let daily = rows
    .map((r) => {
      const [m, d, y] = r.date.split("/").map(Number);
      return {
        time: Date.UTC(y, m - 1, d) / 1000,
        open: num(r.open),
        high: num(r.high),
        low: num(r.low),
        close: num(r.close),
        volume: num(r.volume),
      };
    })
    .filter((b) => b.close > 0)
    .reverse();
  daily = daily.map((b) =>
    b.open
      ? b
      : { ...b, open: b.close, high: b.high || b.close, low: b.low || b.close },
  );
  // Today's session isn't in the history table until the close, so build it from the intraday feed.
  try {
    const { pts, volume } = await nasdaqToday(ticker);
    if (pts.length) {
      const day = Math.floor(pts[0].x / 86400e3) * 86400;
      if (!daily.length || daily.at(-1).time < day) {
        const ys = pts.map((p) => p.y);
        daily.push({
          time: day,
          open: ys[0],
          high: Math.max(...ys),
          low: Math.min(...ys),
          close: ys.at(-1),
          volume,
        });
      }
    }
  } catch {
    /* history alone is fine */
  }
  return tf === "1D" ? daily.slice(-limit) : resample(daily, tf).slice(-limit);
}

export async function nasdaqScreener(kind = "stocks") {
  if (OFFLINE) return fixture("screener-us.json");
  return cached(`nq:screener:${kind}`, 60e3, async () => {
    // The full list (with sectors) is last-close data, so overlay live quotes on the 200 biggest.
    const full = await cached(`nq:screener-full:${kind}`, 6 * 3600e3, () =>
      getJson(
        `https://api.nasdaq.com/api/screener/${kind}?tableonly=true&limit=25&offset=0&download=true`,
        NQ,
      ),
    );
    const raw = full?.data?.rows || full?.data?.data?.rows || [];
    mark("nasdaq", true);
    const rows = raw
      .map((r) => ({
        ticker: r.symbol?.trim(),
        symbol: `US:${r.symbol?.trim()}`,
        name: r.name || r.companyName || "",
        price: num(r.lastsale ?? r.lastSalePrice),
        changePct: num(r.pctchange ?? r.percentageChange),
        volume: num(r.volume),
        marketCap: num(r.marketCap),
        sector: r.sector || (kind === "etf" ? "ETF" : ""),
        industry: r.industry || "",
        country: r.country || "",
        live: false,
      }))
      .filter((r) => r.ticker && !/[\^/]/.test(r.ticker));
    const top = [...rows]
      .sort((x, y) => y.marketCap - x.marketCap)
      .slice(0, 200);
    try {
      const live = await nasdaqLiveQuotes(
        top.map((r) => r.ticker),
        kind === "etf" ? "etf" : "stocks",
      );
      for (const r of top) {
        const l = live[r.ticker];
        if (l?.price)
          Object.assign(r, {
            price: l.price,
            changePct: l.changePct,
            volume: l.volume || r.volume,
            live: true,
          });
      }
    } catch {
      /* last-close data is still useful */
    }
    return rows;
  });
}

// Live quotes for US symbols, 20 per request.
async function nasdaqLiveQuotes(tickers, defaultClass) {
  const etfs = defaultClass
    ? new Set()
    : new Set(
        (await nasdaqScreener("etf").catch(() => [])).map((r) => r.ticker),
      );
  const out = {};
  const chunks = [];
  for (let i = 0; i < tickers.length; i += 20)
    chunks.push(tickers.slice(i, i + 20));
  await Promise.all(
    chunks.map(async (chunk) => {
      const qs = chunk
        .map((t) => {
          const cls =
            nqClass.get(t) ||
            defaultClass ||
            (etfs.has(t)
              ? "etf"
              : ["NDX", "COMP", "RUT", "DJI"].includes(t)
                ? "index"
                : "stocks");
          return `symbol=${encodeURIComponent(`${t.toLowerCase()}|${cls}`)}`;
        })
        .join("&");
      const j = await cached(`nq:wl:${qs}`, 5000, () =>
        getJson(`https://api.nasdaq.com/api/quote/watchlist?${qs}`, NQ),
      );
      for (const r of j?.data || [])
        out[r.symbol] = {
          price: num(r.lastSalePrice),
          change: num(r.netChange),
          changePct: num(r.percentageChange),
          prevClose: num(r.previousClosePrice),
          volume: num(r.volume),
          // "Pre Market" / "After Hours" during the extended sessions; the chart clock shows it.
          status: r.marketStatus,
        };
    }),
  );
  return out;
}

// ---------- public API ----------
const dedupe = (bars) => {
  const out = [];
  for (const b of bars) {
    if (out.length && b.time <= out.at(-1).time) {
      if (b.time === out.at(-1).time) out[out.length - 1] = b;
      continue;
    }
    out.push(b);
  }
  return out;
};

// ---------- intraday persistence ----------
// The merge/save/recall machinery lives in ./intraday-store.js so the TWS feed can share it.

function fixture(name) {
  return JSON.parse(
    readFileSync(path.join(here, "..", "test", "fixtures", name), "utf8"),
  );
}

async function tryChain(chain) {
  const errors = [];
  for (const [provider, fn] of chain) {
    try {
      const candles = await fn();
      if (candles.length) return { candles, provider, fallbacks: errors };
      errors.push(`${provider}: no data`);
    } catch (e) {
      errors.push(`${provider}: ${e.message}`);
    }
  }
  const err = new Error(
    `No source could load this chart. ${errors.join(" | ")}`,
  );
  err.status = 502;
  throw err;
}

function cryptoParts(ticker) {
  const m = /^(.+?)(USDT|USDC|FDUSD|USD|BTC|ETH|EUR|BNB)$/.exec(ticker);
  return m ? { base: m[1], quote: m[2] } : { base: ticker, quote: "USDT" };
}

async function spreadCandles(sym, tf, limit) {
  const { a, op, b } = parseSpread(sym.id);
  const side = async (x) =>
    isNumStr(x) ? { constant: Number(x) } : getCandles(x, tf, limit);
  const [ra, rb] = await Promise.all([side(a), side(b)]);
  const f = (x, y) =>
    op === "/" ? x / y : op === "*" ? x * y : op === "+" ? x + y : x - y;
  const combine = (ba, bb) => {
    const o = f(ba.open, bb.open),
      c = f(ba.close, bb.close);
    const pts = [o, c, f(ba.high, bb.high), f(ba.low, bb.low)].filter(
      Number.isFinite,
    );
    return {
      time: ba.time ?? bb.time,
      open: o,
      high: Math.max(...pts),
      low: Math.min(...pts),
      close: c,
      volume: 0,
    };
  };
  const k = (v) => ({ time: undefined, open: v, high: v, low: v, close: v });
  let candles;
  if (ra.constant !== undefined)
    candles = rb.candles.map((x) => combine(k(ra.constant), x));
  else if (rb.constant !== undefined)
    candles = ra.candles.map((x) => combine(x, k(rb.constant)));
  else {
    const byTime = new Map(rb.candles.map((x) => [x.time, x]));
    candles = ra.candles
      .filter((x) => byTime.has(x.time))
      .map((x) => combine(x, byTime.get(x.time)));
  }
  candles = candles.filter(
    (x) => Number.isFinite(x.open) && Number.isFinite(x.close),
  );
  if (!candles.length)
    throw Object.assign(
      new Error("The two symbols have no bars at the same times"),
      { status: 422 },
    );
  const from =
    [ra.provider, rb.provider].filter(Boolean).join(" + ") || "constant";
  return {
    symbol: sym.id,
    tf,
    provider: from,
    candles: candles.slice(-limit),
    notes: ["Spread built from both symbols' bars at matching times."],
  };
}

export async function getCandles(
  rawSymbol,
  tf = "1D",
  limit = 1500,
  wantSrc,
  adjust = true,
  extended = false,
  refresh = false,
) {
  try {
    parseTf(tf);
  } catch (e) {
    throw badInput(e.message);
  }
  limit = Math.max(10, Math.min(Number(limit) || 1500, 20000));
  const adjusted = !(
    adjust === false ||
    adjust === 0 ||
    ["0", "raw", "unadjusted", "false"].includes(String(adjust).toLowerCase())
  );
  // An explicit source just moves to the front; the rest stays as fallback,
  // so a chosen source being down never blanks the chart.
  const srcName =
    { nasdaq: "Nasdaq", yahoo: "Yahoo", ibkr: "TWS" }[
      String(wantSrc || "").toLowerCase()
    ] || null;
  const sym = await resolve(rawSymbol);
  if (sym.exchange === "SPREAD") return spreadCandles(sym, tf, limit);
  if (OFFLINE) {
    const bars = fixture("btc-1d.json");
    return {
      symbol: sym.id,
      tf,
      provider: "fixture",
      adjust: adjusted,
      candles:
        tf === "1D" ? bars.slice(-limit) : resample(bars, tf).slice(-limit),
      events: [],
      notes: [],
    };
  }
  // A manual "Refresh data" goes straight back to the provider: a zero TTL makes `cached` see
  // the stored entry as stale, and the fresh answer replaces it for the next chart request too.
  return cached(`candles:${sym.id}:${tf}:${limit}:${srcName || "auto"}:${adjusted ? "adj" : "raw"}:${extended ? "ext" : "rth"}`, refresh ? 0 : ttlFor(tf), async () => {
    const t = sym.ticker;
    const notes = [];
    let chain;
    if (sym.exchange === "BINANCE") {
      const { base, quote } = cryptoParts(t);
      const usdQuote = ["USDT", "USDC", "FDUSD", "USD"].includes(quote);
      chain = [["Binance", () => binanceCandles(t, tf, limit)]];
      if (usdQuote) {
        chain.push([
          "Coinbase",
          () => coinbaseCandles(`${base}-USD`, tf, limit),
        ]);
        chain.push([
          "Kraken",
          () => krakenCandles(`${krakenAsset(base)}USD`, tf, limit),
        ]);
      }
    } else if (sym.exchange === "COINBASE") {
      chain = [["Coinbase", () => coinbaseCandles(t, tf, limit)]];
    } else if (sym.exchange === "KRAKEN") {
      chain = [["Kraken", () => krakenCandles(t, tf, limit)]];
    } else if (sym.exchange === "FX" && METALS[t]) {
      const m = METALS[t];
      chain = [["Yahoo", () => yahooCandles(m.yahoo, tf, limit, adjusted)]];
      if (m.token)
        chain.push(
          ["Binance", () => binanceCandles(`${m.token}USDT`, tf, limit)],
          ["Coinbase", () => coinbaseCandles(`${m.token}-USD`, tf, limit)],
        );
    } else if (sym.exchange === "FX") {
      chain = [
        ["Yahoo", () => yahooCandles(`${t}=X`, tf, limit, adjusted)],
        ["Kraken", () => krakenCandles(t, tf, limit)],
      ];
    } else if (sym.exchange === "US") {
      const makers = {
        Yahoo: () => yahooCandles(t, tf, limit, adjusted, extended, true),
        Nasdaq: () => nasdaqCandles(t, tf, limit, extended),
        TWS: () => twsCandles(t, tf, limit, extended),
      };
      // The automatic order never changes; a Settings choice only cuts in line.
      const order = isIntraday(tf) ? ["Yahoo", "Nasdaq"] : ["Nasdaq", "Yahoo"];
      if (srcName && makers[srcName] && !order.includes(srcName))
        order.unshift(srcName);
      else if (srcName && order.includes(srcName))
        order.unshift(...order.splice(order.indexOf(srcName), 1));
      chain = order.map((name) => [name, makers[name]]);
    } else {
      chain = [["Yahoo", () => yahooCandles(t, tf, limit, adjusted)]];
    }
    const res = await tryChain(chain);
    // Plain words on the chart; the technical reason stays in the server log and /api/health.
    if (srcName && !chain.some(([n]) => n === srcName))
      notes.push(
        `${srcName} doesn't cover this symbol, so this chart uses ${res.provider}.`,
      );
    if (res.fallbacks.length) {
      const busy = [
        ...new Set(res.fallbacks.map((f) => String(f).split(":")[0].trim())),
      ];
      notes.push(
        `${busy.join(" and ")} ${busy.length > 1 ? "aren't" : "isn't"} answering right now, so this chart uses ${res.provider}.`,
      );
    }
    if (METALS[t] && res.provider !== "Yahoo")
      notes.push(
        `This chart follows ${METALS[t].token}, a token backed by real gold, until Yahoo's gold feed is back.`,
      );
    if (sym.exchange === "US" && res.provider === "Nasdaq" && isIntraday(tf))
      notes.push(
        "Nasdaq's free feed covers today only; earlier sessions come from bars this terminal has already saved.",
      );
    if (extended && sym.exchange === "US" && isIntraday(tf) && res.provider === "Nasdaq")
      notes.push(
        "Nasdaq's free feed is regular hours only, so no pre/post bars here. Yahoo or TWS can supply them.",
      );
    if (sym.exchange === "US" && isIntraday(tf) && !extended) {
      const session = usSessionNow();
      if (session === "pre" || session === "post")
        notes.push(
          `The market is in ${session === "pre" ? "pre-market" : "post-market"} trading, which is hidden. Turn on extended hours in Settings to chart it.`,
        );
    }
    if (res.provider === "Kraken")
      notes.push("Kraken's free feed shows the last 720 bars.");
    // Corporate actions: Yahoo ships them with its bars, Nasdaq needs a lookup (cached for hours).
    let candles = res.candles;
    let actions = res.candles.events || null;
    const splitAdjusted = res.provider === "Yahoo" || res.provider === "Nasdaq";
    if (!actions && splitAdjusted) actions = await yahooActions(t);
    if (actions) {
      if (!adjusted && splitAdjusted)
        candles = applySplits(candles, actions.splits);
      else if (adjusted && res.provider === "Nasdaq")
        candles = adjustForDividends(
          candles,
          actions.dividends,
          actions.splits,
        );
      if (
        !adjusted &&
        (actions.splits.length || actions.dividends.length)
      )
        notes.push(
          "Unadjusted prices. Dividends are marked D and splits S on the chart.",
        );
    }
    const events = actions
      ? [
          ...actions.dividends.map((d) => ({
            time: d.time,
            kind: "dividend",
            amount: d.amount,
          })),
          ...actions.splits.map((s) => ({
            time: s.time,
            kind: "split",
            ratio: s.ratio,
            label: s.label,
          })),
        ].sort((a, b) => a.time - b.time)
      : [];
    return {
      symbol: sym.id,
      tf,
      provider: res.provider,
      adjust: adjusted,
      candles,
      events,
      notes,
    };
  });
}

// Latest price and day change for a list of symbols (watchlists, paper trading, heatmaps).
export async function getQuotes(symbols) {
  const out = {};
  const resolved = await Promise.all(
    symbols.map((s) => resolve(s).catch(() => null)),
  );
  const binance = resolved
    .filter((r) => r?.exchange === "BINANCE")
    .map((r) => r.ticker);
  if (binance.length && !OFFLINE) {
    try {
      const rows = await cached(
        `binance:24h:${binance.sort().join(",")}`,
        3000,
        () =>
          binanceGet(
            `/api/v3/ticker/24hr?symbols=${encodeURIComponent(JSON.stringify(binance))}`,
          ),
      );
      for (const r of rows)
        out[`BINANCE:${r.symbol}`] = {
          price: +r.lastPrice,
          changePct: +r.priceChangePercent,
          volume: +r.quoteVolume,
        };
    } catch {
      /* fall through to candles */
    }
  }
  const us = resolved.filter((r) => r?.exchange === "US");
  if (us.length && !OFFLINE) {
    try {
      const live = await nasdaqLiveQuotes(us.map((r) => r.ticker));
      for (const r of us) if (live[r.ticker]) out[r.id] = live[r.ticker];
    } catch {
      /* fall through to candles */
    }
  }
  await Promise.all(
    resolved.map(async (r) => {
      if (!r || out[r.id]) return;
      try {
        const { candles } = await getCandles(r.id, "1D", 3);
        const last = candles.at(-1),
          prev = candles.at(-2);
        out[r.id] = {
          price: last.close,
          changePct: prev ? ((last.close - prev.close) / prev.close) * 100 : 0,
          volume: last.volume,
        };
      } catch (e) {
        out[r.id] = { error: e.message };
      }
    }),
  );
  return out;
}

// Live bid and ask for the tester's spread setting. Only the crypto exchanges publish one for free.
export async function getSpread(rawSymbol) {
  const sym = await resolve(rawSymbol);
  let bid, ask, source;
  if (sym.exchange === "BINANCE") {
    const r = await binanceGet(`/api/v3/ticker/bookTicker?symbol=${encodeURIComponent(sym.ticker)}`);
    [bid, ask, source] = [+r.bidPrice, +r.askPrice, "Binance"];
  } else if (sym.exchange === "COINBASE") {
    const r = await getJson(`https://api.exchange.coinbase.com/products/${encodeURIComponent(sym.ticker)}/ticker`);
    [bid, ask, source] = [+r.bid, +r.ask, "Coinbase"];
  } else if (sym.exchange === "KRAKEN") {
    const j = await getJson(`https://api.kraken.com/0/public/Ticker?pair=${encodeURIComponent(sym.ticker)}`);
    if (j.error?.length) throw new Error(`Kraken: ${j.error.join(", ")}`);
    const r = Object.values(j.result)[0];
    [bid, ask, source] = [+r.b[0], +r.a[0], "Kraken"];
  } else throw badInput("A live spread is only published for crypto (Binance, Coinbase and Kraken). Enter one by hand for this market.");
  if (!(bid > 0 && ask >= bid)) throw new Error(`${source} sent no usable bid and ask`);
  return { symbol: sym.id, bid, ask, spreadPct: (200 * (ask - bid)) / (ask + bid), source };
}

export async function search(q, source) {
  const query = String(q || "")
    .trim()
    .toUpperCase();
  if (!query) return [];
  // The autocomplete can ask for one kind of instrument. Without a filter every bucket is
  // searched, but the order below decides what a person sees first: a bare ticker is usually a
  // stock, so stocks lead and crypto trails instead of pushing the stock they meant down the list.
  const want = String(source || "")
    .trim()
    .toLowerCase();
  const all = !want || want === "all" || want === "any";
  const bucket = (...names) => all || names.includes(want);
  const wantStocks = bucket("stock", "stocks", "us", "nasdaq");
  const wantGlobal = bucket("global", "yahoo", "index", "indices", "futures");
  const wantFx = bucket("fx", "forex", "commodity", "commodities");
  const wantCrypto = bucket("crypto", "binance", "coinbase", "kraken");

  const stocks = [];
  const global = [];
  const fx = [];
  const metals = [];
  const crypto = [];

  if (wantFx)
    for (const [t, m] of Object.entries(METALS))
      if (
        query.length >= 2 &&
        (t.startsWith(query.replace("/", "")) || m.word.startsWith(query))
      )
        metals.push({
          symbol: `FX:${t}`,
          name: m.name,
          type: "commodity",
          exchange: "FX",
        });

  if (wantCrypto) {
    const bin = await binanceSymbolMap();
    const cryptoHits = [...bin.entries()]
      .filter(([t, s]) => t.startsWith(query) || s.base === query)
      .sort(
        (a, b) =>
          (a[1].quote === "USDT" ? -1 : 0) - (b[1].quote === "USDT" ? -1 : 0) ||
          a[0].length - b[0].length,
      )
      .slice(0, 8)
      .map(([t, s]) => ({
        symbol: `BINANCE:${t}`,
        name: `${s.base} / ${s.quote}`,
        type: "crypto",
        exchange: "Binance",
      }));
    // The same coin on Coinbase's and Kraken's own feeds, the way TradingView lists one row per
    // exchange, straight after the main Binance pair.
    const feeds = [];
    const bases = [
      ...new Set(cryptoHits.map((h) => h.name.split(" / ")[0])),
    ].slice(0, 3);
    if (bases.length && !OFFLINE) {
      const [cb, kr] = await Promise.all([coinbaseProducts(), krakenPairs()]);
      for (const b of bases) {
        if (cb.has(`${b}-USD`))
          feeds.push({
            symbol: `COINBASE:${b}-USD`,
            name: `${b} / USD`,
            type: "crypto",
            exchange: "Coinbase",
          });
        if (kr.has(`${b}USD`))
          feeds.push({
            symbol: `KRAKEN:${kr.get(`${b}USD`)}`,
            name: `${b} / USD`,
            type: "crypto",
            exchange: "Kraken",
          });
      }
    }
    crypto.push(...cryptoHits.slice(0, 1), ...feeds, ...cryptoHits.slice(1));
  }

  if (wantFx)
    for (const a of FIAT)
      for (const b of FIAT) {
        if (a !== b && `${a}${b}`.startsWith(query.replace("/", "")))
          fx.push({
            symbol: `FX:${a}${b}`,
            name: `${a} / ${b}`,
            type: "forex",
            exchange: "FX",
          });
      }

  if (!OFFLINE && (wantStocks || wantGlobal)) {
    const tasks = [];
    if (wantStocks)
      tasks.push(
        getJson(
          `https://api.nasdaq.com/api/autocomplete/slookup/10?search=${encodeURIComponent(q)}`,
          NQ,
        )
          .then((j) =>
            (j?.data || []).map((r) => ({
              symbol: `US:${r.symbol}`,
              name: r.name,
              type: (r.asset || r.subCategory || "stock").toLowerCase(),
              exchange: r.exchange || "US",
            })),
          )
          .catch(() => []),
      );
    if (wantGlobal)
      tasks.push(
        yahooAvailable()
          ? getJson(
              `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=8&newsCount=0`,
            )
              .then((j) =>
                (j?.quotes || [])
                  .filter(
                    (r) =>
                      r.symbol &&
                      !/^[A-Z]+$/.test(r.symbol) &&
                      r.quoteType !== "CRYPTOCURRENCY",
                  )
                  .map((r) => ({
                    symbol: `YAHOO:${r.symbol}`,
                    name: r.shortname || r.longname || r.symbol,
                    type: (r.quoteType || "").toLowerCase(),
                    exchange: r.exchDisp || "Yahoo",
                  })),
              )
              .catch((e) => {
                if (e.status === 429) yahooDownUntil = Date.now() + 10 * 60e3;
                return [];
              })
          : Promise.resolve([]),
      );
    for (const list of await Promise.all(tasks))
      for (const r of list)
        (r.symbol.startsWith("US:") ? stocks : global).push(r);
  }

  const seen = new Set();
  return [...stocks, ...global, ...fx, ...metals, ...crypto]
    .filter((r) => !seen.has(r.symbol) && seen.add(r.symbol))
    .slice(0, 30);
}

export async function cryptoScreener() {
  if (OFFLINE) return fixture("screener-crypto.json");
  return cached("screener:crypto", 20e3, async () => {
    try {
      const bin = await binanceSymbolMap();
      const rows = await binanceGet("/api/v3/ticker/24hr");
      return rows
        .filter(
          (r) =>
            bin.get(r.symbol)?.quote === "USDT" &&
            !/(UP|DOWN|BULL|BEAR)USDT$/.test(r.symbol) &&
            +r.quoteVolume > 0,
        )
        .map((r) => ({
          ticker: r.symbol,
          symbol: `BINANCE:${r.symbol}`,
          name: bin.get(r.symbol).base,
          price: +r.lastPrice,
          changePct: +r.priceChangePercent,
          volume: +r.quoteVolume,
          high: +r.highPrice,
          low: +r.lowPrice,
          sector: "Crypto",
        }));
    } catch {
      // Binance blocked: Kraken's ticker (change measured from today's UTC open)
      const j = await getJson("https://api.kraken.com/0/public/Ticker");
      return Object.entries(j.result || {})
        .filter(
          ([k]) => /USD$/.test(k) && !/USDT?USD$|^Z|EURUSD|GBPUSD/.test(k),
        )
        .map(([k, v]) => ({
          ticker: k,
          symbol: `KRAKEN:${k}`,
          name: k.replace(/USD$/, "").replace(/^X(?=[A-Z]{3}$)/, ""),
          price: +v.c[0],
          changePct: ((+v.c[0] - +v.o) / +v.o) * 100,
          volume: +v.v[1] * +v.p[1],
          sector: "Crypto",
        }));
    }
  });
}

export async function economicCalendar() {
  if (OFFLINE) return [];
  return cached("calendar", 30 * 60e3, async () => {
    const rows = await getJson(
      "https://nfs.faireconomy.media/ff_calendar_thisweek.json",
    );
    mark("calendar", true);
    return rows.map((r) => ({
      title: r.title,
      country: r.country,
      date: r.date,
      impact: r.impact,
      forecast: r.forecast,
      previous: r.previous,
    }));
  });
}

export async function probeAll() {
  const checks = {
    "Binance (crypto)": () => binanceGet("/api/v3/ping"),
    "Coinbase (crypto fallback)": () =>
      getJson("https://api.exchange.coinbase.com/products/BTC-USD/ticker"),
    "Kraken (crypto + forex)": () =>
      getJson("https://api.kraken.com/0/public/Time"),
    "Nasdaq (US stocks)": () =>
      getJson(
        "https://api.nasdaq.com/api/quote/AAPL/info?assetclass=stocks",
        NQ,
      ),
    "Yahoo (global, intraday stocks)": () =>
      getJson(
        "https://query1.finance.yahoo.com/v8/finance/chart/SPY?interval=1d&range=5d",
      ),
    "TWS API (local, optional)": async () => {
      const r = await probeTws();
      if (!r.ok) {
        const e = new Error(r.error);
        e.optional = true;
        throw e;
      }
    },
    "Economic calendar": () =>
      getJson("https://nfs.faireconomy.media/ff_calendar_thisweek.json"),
  };
  const out = {};
  await Promise.all(
    Object.entries(checks).map(async ([name, fn]) => {
      const t = Date.now();
      try {
        await fn();
        out[name] = { ok: true, ms: Date.now() - t };
      } catch (e) {
        out[name] = {
          ok: false,
          error: e.message,
          ...(e.optional ? { optional: true } : {}),
        };
      }
    }),
  );
  return out;
}

export { getJson, cached, NQ };
