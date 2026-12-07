// Extended (pre/post market) hours: the option must reach Yahoo's includePrePost flag, and a
// stored file that already holds pre/post bars must be filtered back to the regular session when
// the option is off. Session maths runs on New York wall-clock time, not the server's timezone.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.QT_TIMEOUT_MS = "300";
process.env.QT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "qt-ext-"));

// 10 Nov 2026 is a Tuesday. 13:00Z = 08:00 New York (pre), 15:00Z = 10:00 (regular),
// 22:00Z = 17:00 (post). Saturday 14 Nov at 15:00Z is out of session all day.
const T = (iso) => Math.floor(Date.parse(iso) / 1000);
const b = (time) => ({ time, open: 100, high: 101, low: 99, close: 100, volume: 10 });
const bars = [
  b(T("2026-11-10T13:00:00Z")),
  b(T("2026-11-10T15:00:00Z")),
  b(T("2026-11-10T22:00:00Z")),
];
const yahooUrls = [];
globalThis.fetch = async (url) => {
  const u = new URL(url);
  if (u.host === "query1.finance.yahoo.com") {
    yahooUrls.push(u.href);
    return Response.json({
      chart: {
        result: [
          {
            meta: { gmtoffset: 0 },
            timestamp: bars.map((x) => x.time),
            indicators: {
              quote: [
                {
                  open: bars.map((x) => x.open),
                  high: bars.map((x) => x.high),
                  low: bars.map((x) => x.low),
                  close: bars.map((x) => x.close),
                  volume: bars.map((x) => x.volume),
                },
              ],
            },
          },
        ],
        error: null,
      },
    });
  }
  return new Response("not mocked", { status: 404 });
};

const P = await import("../lib/providers.js");

test("inRegularSession splits pre, regular, post and weekends in New York time", () => {
  assert.equal(P.inRegularSession(T("2026-11-10T13:00:00Z")), false, "08:00 ET pre-market");
  assert.equal(P.inRegularSession(T("2026-11-10T15:00:00Z")), true, "10:00 ET regular");
  assert.equal(P.inRegularSession(T("2026-11-10T22:00:00Z")), false, "17:00 ET post-market");
  assert.equal(P.inRegularSession(T("2026-11-14T15:00:00Z")), false, "Saturday");
});

test("usSessionNow names the running session", () => {
  assert.ok(["pre", "regular", "post", "closed"].includes(P.usSessionNow()));
});

test("extended hours asks Yahoo for pre/post bars and returns them", async () => {
  const r = await P.getCandles("AAPL", "5m", 100, null, true, true);
  assert.equal(r.provider, "Yahoo");
  assert.equal(r.candles.length, 3);
  assert.ok(
    yahooUrls.some((u) => u.includes("includePrePost=true")),
    "the chart request carries includePrePost=true",
  );
});

test("with the option off, pre/post bars already stored are filtered out", async () => {
  const r = await P.getCandles("AAPL", "5m", 100, null, true, false);
  assert.equal(r.candles.length, 1, "only the 10:00 New York bar survives");
  assert.equal(r.candles[0].time, T("2026-11-10T15:00:00Z"));
  assert.ok(
    yahooUrls.some((u) => u.includes("includePrePost=false")),
    "the chart request carries includePrePost=false",
  );
});

// The regular-session rule is for US equities only. NQ=F trades nearly around the clock, so a
// futures chart must keep the evening and overnight bars instead of ending at 16:00 New York.
test("futures and other global symbols keep their out-of-hours bars", async () => {
  const r = await P.getCandles("NQ=F", "5m", 100);
  assert.equal(r.provider, "Yahoo");
  assert.deepEqual(
    r.candles.map((x) => x.time),
    bars.map((x) => x.time),
  );
  assert.equal(r.candles.length, 3, "the pre-market and after-hours bars are not dropped");
});
