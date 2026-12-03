// A soft background band behind bars that traded outside the US regular session. It is a chart
// primitive attached to the price series, so it pans and zooms with the bars and sits under the
// drawings. Only US equity intraday charts with extended hours switched on have such bars: crypto
// and FX trade around the clock, and a daily bar has no session to show.
import { isExtendedSession, isIntraday } from "../lib/series.js";

// Consecutive extended-hours bars, broken where the data jumps (the overnight gap between the
// post-market close and the next pre-market open). Pure index ranges, so a redraw only has to
// translate the visible ones to pixels.
export function extendedRuns(bars, step) {
  const runs = [];
  let start = -1;
  let prev = 0;
  for (let i = 0; i < bars.length; i++) {
    const t = bars[i].time;
    const ext = isExtendedSession(t);
    if (start >= 0 && (!ext || t - prev > step * 1.5)) {
      runs.push([start, i - 1]);
      start = -1;
    }
    if (ext && start < 0) start = i;
    prev = t;
  }
  if (start >= 0) runs.push([start, bars.length - 1]);
  return runs;
}

export class SessionShade {
  constructor(pane) {
    this.pane = pane;
    this.series = null;
    this.requestUpdate = null;
    this._runs = [];
    this._view = {
      zOrder: () => "bottom",
      renderer: () => ({
        draw: (target) =>
          target.useMediaCoordinateSpace(({ context, mediaSize }) =>
            this.draw(context, mediaSize),
          ),
      }),
    };
  }

  // --- ISeriesPrimitive ---
  attached({ series, requestUpdate }) {
    this.series = series;
    this.requestUpdate = requestUpdate;
  }
  detached() {
    this.series = null;
  }
  updateAllViews() {}
  paneViews() {
    return [this._view];
  }
  update() {
    this.requestUpdate?.();
  }

  // Called from ChartPane.render after a new set of bars is in place.
  refresh() {
    const pane = this.pane;
    const off =
      !pane ||
      !pane.app?.settings.extendedHours ||
      !isIntraday(pane.cfg.tf) ||
      !String(pane.cfg.symbol || "").startsWith("US:") ||
      pane.cfg.type === "renko" ||
      pane.cfg.type === "linebreak" ||
      pane.cfg.type === "kagi" ||
      pane.cfg.type === "pnf";
    this._runs = off || !pane.shown?.length
      ? []
      : extendedRuns(pane.shown, pane.step);
    this.update();
  }

  draw(ctx, size) {
    const pane = this.pane;
    if (!this._runs.length || !pane?.shown?.length || !this.series) return;
    const bars = pane.shown;
    const n = bars.length;
    const x = (i) => pane.timeToX(bars[i].time);
    const edgeLeft = (i) =>
      i > 0 ? (x(i - 1) + x(i)) / 2 : x(i) - (x(1) - x(0)) / 2;
    const edgeRight = (i) =>
      i < n - 1 ? (x(i) + x(i + 1)) / 2 : x(i) + (x(n - 1) - x(n - 2)) / 2;
    const color =
      document.documentElement.dataset.theme === "light"
        ? "rgba(0,0,0,0.055)"
        : "rgba(255,255,255,0.2)";
    ctx.save();
    ctx.fillStyle = color;
    for (const [a, b] of this._runs) {
      const l = edgeLeft(a);
      const r = edgeRight(b);
      if (l == null || r == null || r <= 0 || l >= size.width) continue;
      ctx.fillRect(l, 0, Math.max(0, r - l), size.height);
    }
    ctx.restore();
  }
}
