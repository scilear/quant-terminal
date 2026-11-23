import test from "node:test";
import assert from "node:assert/strict";

import {
  edgeRange,
  edgeRangeLike,
  followRange,
  isAtEdge,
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
