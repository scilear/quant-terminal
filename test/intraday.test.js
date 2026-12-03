// Intraday history that deepens on disk: the second download of a symbol must come back
// with the first download's bars still attached, and an outage must fall back to what's
// already stored rather than blanking the chart.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Both knobs are read when the module loads, so they must be set before the import below.
process.env.QT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "qt-intraday-"));
process.env.QT_INTRADAY_KEEP_DAYS = "10";
process.env.QT_INTRADAY_MAX_BARS = "1000";

const S = await import("../lib/intraday-store.js");

const minute = (t, px = 100) => ({
  time: t,
  open: px,
  high: px,
  low: px,
  close: px,
  volume: 1,
});
const T0 = Math.floor(Date.now() / 1000 / 60) * 60;

test("merge keeps one bar per time, sorts, and lets the newer bar win", () => {
  const merged = S.mergeIntraday(
    [minute(T0, 100), minute(T0 + 60, 101)],
    // A re-download of the same minute after it closed out differently, plus a new minute.
    [minute(T0 + 60, 105), minute(T0 + 120, 106)],
  );
  assert.deepEqual(
    merged.map((b) => b.time),
    [T0, T0 + 60, T0 + 120],
  );
  assert.equal(merged[1].close, 105);
});

test("a later download returns the earlier one's bars (history deepens)", async () => {
  const first = await S.intradaySeries("US:AAPL", "1m", async () => [
    minute(T0 - 600),
    minute(T0 - 540),
  ]);
  assert.equal(first.length, 2);

  // Today's feed only hands out the newest two minutes; the older ones must survive.
  const second = await S.intradaySeries("US:AAPL", "1m", async () => [
    minute(T0 - 540, 99),
    minute(T0),
  ]);
  assert.deepEqual(
    second.map((b) => b.time),
    [T0 - 600, T0 - 540, T0],
  );
  assert.equal(second[1].close, 99);

  const onDisk = JSON.parse(
    fs.readFileSync(
      path.join(process.env.QT_DATA_DIR, "intraday", "US_AAPL_1m.json"),
      "utf8",
    ),
  );
  assert.deepEqual(
    onDisk.map((b) => b.time),
    second.map((b) => b.time),
  );
});

test("a drifting forming-bar timestamp does not pile up tiny bars", async () => {
  // Yahoo stamps the open bar with the last trade time, which moves forward each poll.
  const T5 = Math.floor(T0 / 300) * 300;
  const first = await S.intradaySeries("US:IBM", "5m", async () => [
    minute(T5 - 600),
    minute(T5 - 300),
    minute(T5 - 137),
  ]);
  assert.deepEqual(first.map((b) => b.time), [T5 - 600, T5 - 300]);
  const second = await S.intradaySeries("US:IBM", "5m", async () => [
    minute(T5 - 42),
  ]);
  assert.deepEqual(
    second.map((b) => b.time),
    [T5 - 600, T5 - 300],
    "the next poll tops up the open bar instead of appending",
  );
  const third = await S.intradaySeries("US:IBM", "5m", async () => [
    minute(T5 + 13),
  ]);
  assert.deepEqual(
    third.map((b) => b.time),
    [T5 - 600, T5 - 300, T5],
    "crossing the boundary starts exactly one new bar, on the grid",
  );
  const onDisk = JSON.parse(
    fs.readFileSync(
      path.join(process.env.QT_DATA_DIR, "intraday", "US_IBM_5m.json"),
      "utf8",
    ),
  );
  assert.deepEqual(onDisk.map((b) => b.time), third.map((b) => b.time));
});

test("Yahoo's phantom extended-hours wicks are trimmed from stored bars too", async () => {
  const T5 = Math.floor(T0 / 300) * 300;
  const bad = { time: T5 - 300, open: 100, high: 101, low: 70, close: 100, volume: 0 };
  const yahoo = await S.intradaySeries("YAHOO:SPY", "5m", async () => [
    { ...bad },
  ]);
  assert.equal(yahoo[0].low, 100, "the phantom low is pulled back to the body");
  assert.equal(yahoo[0].high, 101, "a real high one percent above is kept");

  // Other feeds keep their bars: Nasdaq minute bars are all volume 0 by construction.
  const nasdaq = await S.intradaySeries("US:AAPL", "5m", async () => [
    { ...bad },
  ]);
  assert.equal(nasdaq[0].low, 70, "non-Yahoo bars are left alone");
});

test("a failing feed falls back to stored history instead of throwing", async () => {
  const at = Math.floor(T0 / 300) * 300 - 300;
  await S.intradaySeries("US:MSFT", "5m", async () => [minute(at)]);
  const out = await S.intradaySeries("US:MSFT", "5m", async () => {
    throw new Error("Yahoo is rate limiting this connection");
  });
  assert.equal(out.length, 1);
  assert.equal(out[0].time, at, "the stored bar comes back on its 5m boundary");
});

test("a feed with no bars does not erase what is stored", async () => {
  await S.intradaySeries("BINANCE:BTCUSDT", "1m", async () => [minute(T0 - 120)]);
  const out = await S.intradaySeries("BINANCE:BTCUSDT", "1m", async () => []);
  assert.equal(out.length, 1);
});

test("bars older than the retention window are pruned, newest kept", async () => {
  const old = T0 - 11 * 86400; // eleven days back, window is ten
  const out = await S.intradaySeries("FX:EURUSD", "1m", async () => [
    minute(old),
    minute(T0 - 60),
    minute(T0),
  ]);
  assert.deepEqual(
    out.map((b) => b.time),
    [T0 - 60, T0],
  );
});

test("no stored history and a failing feed still throws", async () => {
  await assert.rejects(
    S.intradaySeries("US:NVDA", "1m", async () => {
      throw new Error("blocked");
    }),
    /blocked/,
  );
});
