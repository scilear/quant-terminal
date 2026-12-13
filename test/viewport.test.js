import test from "node:test";
import assert from "node:assert/strict";

import {
  edgeRange,
  edgeRangeLike,
  followRange,
  isAtEdge,
  rangesClose,
  freshRange,
  EDGE_BARS,
  EDGE_PAD,
} from "../public/lib/viewport.js";

test("edgeRange shows the tail of a long series", () => {
  assert.deepEqual(edgeRange(3000), {
    from: 3000 - EDGE_BARS,
    to: 3000 + EDGE_PAD,
  });
});

test("edgeRange keeps a short series on screen", () => {
  assert.deepEqual(edgeRange(100), { from: 0, to: 100 + EDGE_PAD });
  assert.deepEqual(edgeRange(20), { from: 0, to: 20 + EDGE_PAD });
});

test("edgeRange has nothing to show for empty data", () => {
  assert.equal(edgeRange(0), null);
  assert.equal(edgeRange(undefined), null);
});

test("edgeRangeLike pins the same width to the live edge", () => {
  // A window 168 logical bars wide, reopened on a longer series.
  assert.deepEqual(edgeRangeLike({ from: 2353, to: 2521 }, 3000), {
    from: 3000 - 168 + EDGE_PAD,
    to: 3000 + EDGE_PAD,
  });
  // A very narrow window still gets a usable minimum.
  assert.deepEqual(edgeRangeLike({ from: 10, to: 12 }, 100), {
    from: 100 - 20 + EDGE_PAD,
    to: 100 + EDGE_PAD,
  });
  // No previous window: behave like a plain reset.
  assert.deepEqual(edgeRangeLike(null, 500), edgeRange(500));
});

test("followRange moves with bars that arrived while at the live edge", () => {
  // Two new daily bars arrived, and the user sat 8 bars past the old last bar.
  assert.deepEqual(followRange({ from: 2340, to: 2519 }, 2511, 2513), {
    from: 2342,
    to: 2521,
  });
});

test("followRange lands on the new symbol's edge after a switch", () => {
  // QQQ (2513 bars) to EURUSD (3000 bars): the same edge offset, shifted by the difference.
  assert.deepEqual(followRange({ from: 2353, to: 2521 }, 2513, 3000), {
    from: 2840,
    to: 3008,
  });
  // And back again.
  assert.deepEqual(followRange({ from: 2840, to: 3008 }, 3000, 2513), {
    from: 2353,
    to: 2521,
  });
});

test("followRange holds a window the user panned away from the edge", () => {
  const panned = { from: 2375, to: 2475 };
  assert.deepEqual(followRange(panned, 2513, 3000), panned);
});

test("followRange tolerates a missing previous length", () => {
  assert.deepEqual(followRange({ from: 10, to: 20 }, 0, 100), { from: 10, to: 20 });
  assert.equal(followRange(null, 100, 200), null);
  assert.equal(followRange({ from: 0, to: 10 }, 100, 0), null);
});

test("isAtEdge tolerates the engine's rounding", () => {
  assert.equal(isAtEdge({ from: 2340, to: 2519 }, 2513), true);
  assert.equal(isAtEdge({ from: 2340, to: 2500 }, 2513), false);
  assert.equal(isAtEdge(null, 2513), false);
  assert.equal(isAtEdge({ from: 0, to: 100 }, 0), false);
});

test("rangesClose accepts the engine's whole-bar rounding", () => {
  assert.equal(rangesClose({ from: 2354, to: 2522 }, { from: 2354.4, to: 2521.6 }), true);
  assert.equal(rangesClose({ from: 2354, to: 2522 }, { from: 2354, to: 2500 }), false);
  assert.equal(rangesClose(null, { from: 0, to: 10 }), false);
});

// The bug this guards against: a remembered window from the load (the last ~160 bars) outlived a
// drag on the time axis and was re-applied by the next tick, throwing the user's range away.
test("freshRange keeps a window the app just wrote, then trusts the engine", () => {
  const edge = edgeRange(2514);
  const dragged = { from: 1800, to: 2100 };
  // Within the grace period the write is still landing, so the remembered window wins.
  assert.deepEqual(freshRange(edge, 1000, dragged, 1200), edge);
  // A few seconds later the engine has applied it and the user has dragged: the live window wins.
  assert.deepEqual(freshRange(edge, 1000, dragged, 6000), dragged);
  // No remembered window: use the live one.
  assert.deepEqual(freshRange(null, 0, dragged, 6000), dragged);
  // No live window (engine between data sets): fall back to the remembered one.
  assert.deepEqual(freshRange(edge, 1000, null, 6000), edge);
});
