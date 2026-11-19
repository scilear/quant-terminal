// Deep intraday history, built up locally.
//
// Free feeds only hand out a shallow window of intraday bars (Yahoo caps 5m at 60 days,
// Nasdaq only serves today, Kraken 720 bars). They all hand out *overlapping* windows,
// though, so each download is merged into a file on disk and the union is what the chart
// gets. Run the terminal for a while and the intraday chart reaches back further than any
// single request can.
//
// Layout: data/intraday/<SYMBOL>_<tf>.json — plain JSON, ascending by time, same bar shape
// ({time, open, high, low, close, volume}) the providers already produce.

import fs from "node:fs";
import path from "node:path";
import { DATA_DIR, read, write } from "./store.js";

const INTRADAY_DIR = "intraday";
// How much to keep per symbol/timeframe. Depth is the point, but a runaway 1m file is
// ~1MB per month per symbol, so cap both: whichever limit bites first wins.
const KEEP_DAYS = Math.max(1, Number(process.env.QT_INTRADAY_KEEP_DAYS) || 90);
const MAX_BARS = Math.max(500, Number(process.env.QT_INTRADAY_MAX_BARS) || 20000);
// Bars already parsed live here so a merge + write never has to re-read the file, and so
// two charts asking for the same symbol in the same tick can't lose each other's bars.
const CACHE_MAX = 300;

fs.mkdirSync(path.join(DATA_DIR, INTRADAY_DIR), { recursive: true });

const mem = new Map();

function keyOf(symbol, tf) {
  // "US:AAPL" + "5m" -> "intraday/US_AAPL_5m"; store.read appends the .json
  return `${INTRADAY_DIR}/${String(symbol).replace(/[^a-zA-Z0-9]/g, "_")}_${tf}`;
}

function load(symbol, tf) {
  const key = keyOf(symbol, tf);
  let bars = mem.get(key);
  if (!bars) {
    bars = read(key, []);
    if (!Array.isArray(bars)) bars = [];
    if (mem.size >= CACHE_MAX) {
      const oldest = mem.keys().next().value;
      if (oldest !== undefined) mem.delete(oldest);
    }
    mem.set(key, bars);
  }
  return bars;
}

function prune(bars, now) {
  const cutoff = now / 1000 - KEEP_DAYS * 86400;
  let out = bars.filter((b) => b.time >= cutoff);
  if (out.length > MAX_BARS) out = out.slice(-MAX_BARS);
  return out;
}

// Sorted, one bar per timestamp. Newer bars win, so a re-download refreshes the last few
// bars of a session that has since closed out differently (a split or dividend re-basing,
// for instance, stays coherent at the overlap instead of doubling up).
export function mergeIntraday(existing, fresh) {
  const byTime = new Map();
  for (const b of existing || []) byTime.set(b.time, b);
  for (const b of fresh || []) byTime.set(b.time, b);
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

/**
 * Merge a fresh download into what's on disk and return the union.
 *
 * `fetchFresh` is the provider call for the *native* timeframe. When it fails but some
 * history was stored earlier, that history is returned instead of throwing — a chart keeps
 * its depth through an outage.
 */
export async function intradaySeries(symbol, tf, fetchFresh) {
  let fresh;
  try {
    fresh = await fetchFresh();
  } catch (e) {
    const stored = load(symbol, tf);
    if (stored.length) return stored.slice();
    throw e;
  }
  // Read after the await, not before: another chart may have merged bars for this symbol
  // while this download was in flight. From here to the write is synchronous, so no interleaving.
  const stored = load(symbol, tf);
  if (!fresh?.length) return stored.slice();
  const merged = prune(mergeIntraday(stored, fresh), Date.now());
  mem.set(keyOf(symbol, tf), merged);
  try {
    write(keyOf(symbol, tf), merged);
  } catch {
    // A read-only data dir shouldn't blank the chart; the in-memory copy still serves it.
  }
  return merged;
}

export function recallIntraday(symbol, tf) {
  return load(symbol, tf).slice();
}
