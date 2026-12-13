// Viewport maths for a chart, kept pure so the "where should the view go?" decisions can be
// tested without a canvas.
//
// The chart engine applies setVisibleLogicalRange() asynchronously: right after new data is set,
// getVisibleLogicalRange() still reports the *previous* series' window. Every decision below is
// therefore made from ranges the app itself chose, never from a read taken in that window.

export const EDGE_BARS = 160;
export const EDGE_PAD = 8;
const MIN_WIDTH = 20;

// The default window after loading data: the last EDGE_BARS bars and a little empty room.
export function edgeRange(n, bars = EDGE_BARS, pad = EDGE_PAD) {
  if (!n || n < 1) return null;
  return { from: Math.max(0, n - bars), to: n + pad };
}

// A window as wide as `range`, pinned to the live edge. Used when a second render (an indicator
// finishing its fetch) lands after a switch: it keeps the width the user just got, at the end.
export function edgeRangeLike(range, n, pad = EDGE_PAD) {
  if (!n || n < 1) return null;
  if (!range) return edgeRange(n, EDGE_BARS, pad);
  const width = Math.max(MIN_WIDTH, range.to - range.from);
  return { from: Math.max(0, n - width + pad), to: n + pad };
}

// Follow new bars: at the live edge move by exactly the number that arrived (keeping the user's
// own right-hand offset); anywhere else hold the logical window the user chose. `prevN` is the
// number of bars the range belonged to, so a switch between symbols with different history still
// lands on the new symbol's edge.
export function followRange(prevRange, prevN, n) {
  if (!prevRange || !n) return null;
  if (prevN && prevRange.to >= prevN - 1) {
    const d = n - prevN;
    return { from: prevRange.from + d, to: prevRange.to + d };
  }
  return { from: prevRange.from, to: prevRange.to };
}

// True when the window sits at the last bar (small tolerance for the engine's rounding).
export function isAtEdge(range, n, slack = 3) {
  return !!(range && n) && range.to >= n - slack;
}

// True when two windows describe the same view. The engine snaps logical ranges to whole bars,
// so an exact comparison would reject a range we just wrote.
export function rangesClose(a, b, tol = 1.5) {
  return (
    !!a &&
    !!b &&
    Math.abs(a.from - b.from) <= tol &&
    Math.abs(a.to - b.to) <= tol
  );
}

// Pick the window to trust. A window the app just wrote is the truth until the engine applies it
// (range writes land on the next frame, so reading the engine right away can describe the old
// view). After that short grace period the engine's live window wins: it is what the user sees,
// and a drag on the time axis may have moved it without updating the remembered one.
export function freshRange(remembered, rememberedAt, live, now, ttl = 500) {
  if (remembered && now - (rememberedAt || 0) < ttl) return remembered;
  return live || remembered;
}
