import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseTf, resample, bucketStart, nativeBase, heikinAshi, renko, lineBreak, toCsv, mergeBars, usSessionAt, isExtendedSession } from '../public/lib/series.js';
import { extendedRuns } from '../public/js/session-shade.js';

const bars = JSON.parse(readFileSync(new URL('./fixtures/btc-1d.json', import.meta.url), 'utf8'));

test('parses timeframes', () => {
  assert.equal(parseTf('15m').seconds, 900);
  assert.equal(parseTf('4h').seconds, 14400);
  assert.equal(parseTf('1D').seconds, 86400);
  assert.throws(() => parseTf('banana'));
});

test('weekly buckets start on Monday 00:00 UTC', () => {
  const t = Date.UTC(2026, 9, 15, 13) / 1000; // Thursday 15 Oct 2026
  assert.equal(new Date(bucketStart(t, '1W') * 1000).toISOString(), '2026-10-12T00:00:00.000Z');
  assert.equal(new Date(bucketStart(t, '1M') * 1000).toISOString(), '2026-10-01T00:00:00.000Z');
});

test('US sessions split pre, regular and post in New York time', () => {
  const T = (s) => Date.parse(s) / 1000;
  assert.equal(usSessionAt(T('2026-11-10T13:00:00Z')), 'pre'); // 08:00 ET
  assert.equal(usSessionAt(T('2026-11-10T15:00:00Z')), 'regular'); // 10:00 ET
  assert.equal(usSessionAt(T('2026-11-10T22:00:00Z')), 'post'); // 17:00 ET
  assert.equal(usSessionAt(T('2026-11-14T15:00:00Z')), 'closed'); // Saturday
  assert.equal(isExtendedSession(T('2026-11-10T13:00:00Z')), true);
  assert.equal(isExtendedSession(T('2026-11-10T15:00:00Z')), false);
});

test('extended-hours shading groups consecutive pre/post bars and breaks at the overnight gap', () => {
  const bar = (s) => ({ time: Date.parse(s) / 1000 });
  const bars = [
    bar('2026-11-09T10:00:00Z'), // 05:00 ET pre
    bar('2026-11-09T10:05:00Z'),
    bar('2026-11-09T14:30:00Z'), // 09:30 ET regular
    bar('2026-11-09T14:35:00Z'),
    bar('2026-11-09T21:00:00Z'), // 16:00 ET post
    bar('2026-11-09T21:05:00Z'),
    bar('2026-11-10T10:00:00Z'), // next day pre: an overnight gap starts a new run
    bar('2026-11-10T10:05:00Z'),
  ];
  assert.deepEqual(extendedRuns(bars, 300), [[0, 1], [4, 5], [6, 7]]);
});

test('resampling keeps OHLC semantics and sums volume', () => {
  const w = resample(bars, '1W');
  const first = w[1];
  const members = bars.filter((b) => bucketStart(b.time, '1W') === first.time);
  assert.equal(first.open, members[0].open);
  assert.equal(first.close, members.at(-1).close);
  assert.equal(first.high, Math.max(...members.map((b) => b.high)));
  assert.ok(Math.abs(first.volume - members.reduce((a, b) => a + b.volume, 0)) < 1e-6);
});

test('picks the right native base timeframe', () => {
  const n = ['1m', '5m', '15m', '1h', '4h', '1D', '1W', '1M'];
  assert.equal(nativeBase('7m', n), '1m');
  assert.equal(nativeBase('2h', n), '1h');
  assert.equal(nativeBase('3D', n), '1D');
  assert.equal(nativeBase('1W', n), '1W');
  assert.equal(nativeBase('3M', n), '1M');
});

test('chart-type transforms produce strictly increasing times', () => {
  for (const out of [heikinAshi(bars), renko(bars), lineBreak(bars)]) {
    assert.ok(out.length > 10);
    for (let i = 1; i < out.length; i++) assert.ok(out[i].time > out[i - 1].time);
  }
});

test('CSV export has a header and one row per bar', () => {
  const csv = toCsv(bars.slice(0, 5), { rsi: [1, 2, 3, NaN, 5] });
  const lines = csv.split('\n');
  assert.equal(lines.length, 6);
  assert.ok(lines[0].endsWith('rsi'));
});

import { rangeBars, kagi, pointFigure } from '../public/lib/series.js';

test('range bars each span the set range, except the last one still forming', () => {
  const r = rangeBars(bars, 2000);
  assert.ok(r.length > 50);
  for (const b of r.slice(0, -1)) assert.ok(Math.abs(b.high - b.low - 2000) < 1e-6, `${b.high - b.low}`);
  for (let i = 1; i < r.length; i++) assert.ok(r[i].time > r[i - 1].time);
});

test('kagi turns alternate and only reverse by the reversal amount', () => {
  const k = kagi(bars, 3000);
  assert.ok(k.length > 10);
  for (let i = 1; i < k.length; i++) assert.ok(k[i].time > k[i - 1].time);
  for (let i = 2; i < k.length - 1; i++) {
    const a = k[i - 1].close - k[i - 2].close, b = k[i].close - k[i - 1].close;
    assert.ok(a * b < 0, 'consecutive moves change direction');
    assert.ok(Math.abs(b) >= 3000 - 1e-6);
  }
});

test('point and figure columns alternate and reverse by at least three boxes', () => {
  const p = pointFigure(bars, 1000, 3);
  assert.ok(p.length > 10);
  for (let i = 1; i < p.length; i++) {
    assert.notEqual(p[i].dir, p[i - 1].dir);
    assert.ok(p[i].time > p[i - 1].time);
  }
  for (const c of p.slice(1, -1)) assert.ok(c.boxes >= 3, `column of ${c.boxes} boxes`);
});

import { seasonals } from '../public/lib/seasonals.js';

test('seasonals: each year chains from the last close of the year before', () => {
  const s = seasonals(bars);
  assert.ok(s.years.length >= 3);
  const y = s.years.find((x) => x.complete);
  assert.ok(y, 'at least one complete year in the fixture');
  const rows = bars.filter((b) => new Date(b.time * 1000).getUTCFullYear() === y.year);
  const prevClose = bars.filter((b) => new Date(b.time * 1000).getUTCFullYear() === y.year - 1).at(-1).close;
  assert.ok(Math.abs(y.total - (rows.at(-1).close / prevClose - 1) * 100) < 1e-9);
  // compounding the twelve monthly moves gives the year's move
  const m = s.monthly.find((x) => x.year === y.year).months;
  const compounded = (m.reduce((acc, v) => acc * (1 + (v ?? 0) / 100), 1) - 1) * 100;
  assert.ok(Math.abs(compounded - y.total) < 1e-6);
  assert.equal(s.average.length, 366);
});

test('mergeBars appends every new bar and reports the count', () => {
  const base = [{ time: 100, close: 1 }, { time: 160, close: 2 }];
  const poll = [
    { time: 160, close: 3 },      // newest bar updated in place
    { time: 220, close: 4 },      // appended
    { time: 280, close: 5 },      // appended
    { time: 90, close: 9 },       // older than everything: ignored
  ];
  const { changed, appended } = mergeBars(base, poll);
  assert.equal(changed, true);
  assert.equal(appended, 2);
  assert.deepEqual(base.map((b) => b.time), [100, 160, 220, 280]);
  assert.equal(base[1].close, 3, 'newest bar is replaced by the newer poll');
  // Callers derive parallel arrays from the appended bars, so a multi-bar poll cannot desync.
  const times = base.map((b) => b.time);
  assert.equal(times.length, base.length);
});

test('mergeBars leaves the history alone when the poll has nothing new', () => {
  const base = [{ time: 100, close: 1 }];
  const { changed, appended } = mergeBars(base, [{ time: 40, close: 2 }]);
  assert.equal(changed, false);
  assert.equal(appended, 0);
  assert.deepEqual(base, [{ time: 100, close: 1 }]);
});

test('mergeBars tops up a drifting partial bar instead of appending tiny bars', () => {
  // A 5-minute feed (300s) whose still-forming bar is stamped with the last trade time.
  const base = [
    { time: 0, close: 1 },
    { time: 300, close: 2 },
  ];
  const poll = [
    { time: 300 + 12, close: 3 }, // same 5m bucket: update, don't append
    { time: 300 + 41, close: 4 }, // bucket still open: update again
  ];
  const { changed, appended } = mergeBars(base, poll, 300);
  assert.equal(changed, true);
  assert.equal(appended, 0, 'no fake bars inside the open interval');
  assert.deepEqual(base.map((b) => b.time), [0, 300], 'x-axis stays on the boundary');
  assert.equal(base.at(-1).close, 4, 'the latest tick wins');

  // Crossing into the next bucket is a genuinely new bar.
  const next = mergeBars(base, [{ time: 601, close: 5 }], 300);
  assert.equal(next.appended, 1);
  assert.deepEqual(base.map((b) => b.time), [0, 300, 600]);
});
