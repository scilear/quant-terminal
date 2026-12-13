// One chart: candles + volume + any number of indicators, drawings, compare symbols, replay and live data.
import { api, fmtPrice, fmtPct, fmtNum, esc, ticker, exchange } from "./api.js";
import { BY_ID, compute, periodKey } from "../lib/indicators.js";
import {
  parseTf,
  isIntraday,
  heikinAshi,
  renko,
  lineBreak,
  rangeBars,
  kagi,
  pointFigure,
  mergeBars,
} from "../lib/series.js";
import {
  edgeRange,
  edgeRangeLike,
  followRange,
  isAtEdge,
  rangesClose,
  freshRange,
} from "../lib/viewport.js";
import { DrawingLayer, TOOL_BY_ID } from "./drawings.js";
import { SessionShade } from "./session-shade.js";
import { VolumeProfile, SessionVolumeProfile } from "./volume-profile.js";
import { ZoneFill } from "./zones.js";

const LW = window.LightweightCharts;

export const CHART_TYPES = [
  ["candles", "Candles"],
  ["hollow", "Hollow candles"],
  ["bars", "Bars"],
  ["heikin", "Heikin Ashi"],
  ["line", "Line"],
  ["linemarkers", "Line with markers"],
  ["step", "Step line"],
  ["area", "Area"],
  ["baseline", "Baseline"],
  ["columns", "Columns"],
  ["renko", "Renko"],
  ["linebreak", "Line break"],
  ["range", "Range bars"],
  ["kagi", "Kagi"],
  ["pnf", "Point & figure"],
];
// Chart types built from price alone, with no meaningful volume per bar.
const PRICE_ONLY = ["renko", "linebreak", "kagi", "pnf"];
const BINANCE_WS_TF = {
  "1s": "1s",
  "1m": "1m",
  "3m": "3m",
  "5m": "5m",
  "15m": "15m",
  "30m": "30m",
  "1h": "1h",
  "2h": "2h",
  "4h": "4h",
  "6h": "6h",
  "8h": "8h",
  "12h": "12h",
  "1D": "1d",
  "3D": "3d",
  "1W": "1w",
  "1M": "1M",
};
const ICON = {
  gear: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1"/></svg>',
  eye: '<svg viewBox="0 0 24 24"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
  x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
};
const css = (name) =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();
let uidSeq = 0;
export const newUid = () =>
  `i${Date.now().toString(36)}${(uidSeq++).toString(36)}`;

// A chart line can't skip a blank point: it joins the neighbours. A segment takes the colour of
// the point it starts from, so hiding a gap means making the point before it transparent and
// parking the gap's points (invisibly) at the next real value.
const CLEAR = "rgba(0,0,0,0)";
function lineData(vals, breaks, timeAt, n) {
  const out = [];
  const next = new Array(vals.length);
  let nv = NaN;
  for (let i = vals.length - 1; i >= 0; i--) { if (Number.isFinite(vals[i])) nv = vals[i]; next[i] = nv; }
  let started = false;
  for (let i = 0; i < vals.length; i++) {
    const v = vals[i], time = timeAt(i);
    if (!Number.isFinite(v)) {
      if (i >= n) continue;
      out.push(started && Number.isFinite(next[i]) ? { time, value: next[i], color: CLEAR } : { time });
      continue;
    }
    started = true;
    const gapAhead = i + 1 < vals.length && (!Number.isFinite(vals[i + 1]) || breaks?.[i + 1]);
    out.push(gapAhead ? { time, value: v, color: CLEAR } : { time, value: v });
  }
  return out;
}
function histData(vals, colors, timeAt, n) {
  const out = [];
  for (let i = 0; i < vals.length; i++) {
    const v = vals[i];
    if (i >= n && !Number.isFinite(v)) continue;
    if (!Number.isFinite(v)) out.push({ time: timeAt(i) });
    else out.push(colors ? { time: timeAt(i), value: v, color: colors[i] } : { time: timeAt(i), value: v });
  }
  return out;
}

// Higher-timeframe values onto chart bars. A chart bar sees a higher-timeframe bar only once that
// bar has finished, except inside the newest one, where it shows the still-forming value (as
// TradingView does in real time).
function mapToChart(res, hb, htf, cb, ctf) {
  const hSec = parseTf(htf).seconds, cSec = parseTf(ctf).seconds;
  const end = (j) => (j + 1 < hb.length ? hb[j + 1].time : hb[j].time + hSec);
  const idx = new Array(cb.length).fill(-1);
  let j = -1;
  for (let i = 0; i < cb.length; i++) {
    const cEnd = cb[i].time + cSec;
    while (j + 1 < hb.length && end(j + 1) <= cEnd) j++;
    idx[i] = j + 1 === hb.length - 1 && cb[i].time >= hb[hb.length - 1].time ? hb.length - 1 : j;
  }
  const out = {};
  for (const [k, v] of Object.entries(res)) {
    if (k === "markers") continue;
    out[k] = Array.isArray(v) && v.length >= hb.length ? idx.map((x) => (x >= 0 ? v[x] : NaN)) : v;
  }
  return out;
}

export class ChartPane {
  constructor(app, el, cfg) {
    this.app = app;
    this.el = el;
    this.cfg = {
      symbol: "BINANCE:BTCUSDT",
      tf: "1D",
      type: "candles",
      indicators: [],
      compare: [],
      log: false,
      adjust: true,
      chartTypeCfg: {},
      ...cfg,
    };
    this.bars = [];
    this.shown = [];
    this.times = [];
    this.indSeries = new Map();
    this._overlayScaleIds = new Set();
    this.indResults = {};
    this.compareSeries = new Map();
    this.extraMarkers = [];
    this.replay = null;
    this.quote = null;
    this.quoteLine = null;
    this.quoteTimer = null;
    this._legendIndex = null;
    this._viewReset = null;
    // The window this chart last asked the engine to show, and a request to snap to the live edge
    // once new data is in. The engine applies range writes asynchronously, so these are the only
    // safe inputs for a follow-up render.
    this._viewTarget = null;
    this._viewTargetAt = 0;
    this._pendingEdge = false;
    // Set when the symbol or timeframe changes; forces the next render to the live edge and
    // clears any viewport intent from the previous symbol. This guarantees that clicking a new
    // symbol in the watchlist always shows the latest data, not a stale range from the old symbol.
    this._symbolChanged = false;
    this.indPane = {};
    this.subLegends = new Map();
    this.zonePrims = [];
    this._indSignature = null;
    el.innerHTML =
      '<div class="chart"></div><div class="legend"></div><div class="pane-msg hidden"></div>';
    this.chartEl = el.querySelector(".chart");
    this.legendEl = el.querySelector(".legend");
    this.msgEl = el.querySelector(".pane-msg");
    this.createChart();
    // Sub-pane labels have to follow the pane separator when it is dragged.
    this.chart.timeScale().subscribeSizeChange?.(() => this.scheduleLegendLayout());
    for (const ev of ["pointerdown", "pointermove", "pointerup"])
      this.chartEl.addEventListener(ev, () => this.scheduleLegendLayout(), { passive: true });
    // Separator drags end with a pointerup on the chart container. Remember the resulting split
    // on the pane config so it survives a symbol switch, a saved-layout reload and a page reload.
    this.chartEl.addEventListener(
      "pointermove",
      () => this.capturePaneFactors(false),
      { passive: true },
    );
    this.chartEl.addEventListener(
      "pointerup",
      () => this.capturePaneFactors(true),
      { passive: true },
    );
    el.addEventListener("mousedown", () => app.setActive(this), true);
    // Linked charts. A range change is only worth propagating when the user just panned or zoomed
    // this chart: re-renders, live ticks and our own writes also move the time scale, and echoing
    // those between charts used to bounce the two views back and forth.
    this._lastInputAt = 0;
    // While the user is panning or zooming, the engine's range is the truth and is adopted on
    // every change; between gestures the window the app asked for is the truth. This is what
    // keeps a tick from moving a chart the user deliberately scrolled away from the edge, while
    // still letting a fresh symbol open at the end.
    this._viewDragging = false;
    this._viewReleaseTimer = null;
    const touched = () => {
      this._lastInputAt = Date.now();
      // A real pan or zoom wins over a pending post-switch reset.
      this._viewReset = null;
      this._viewDragging = true;
      this._viewTarget = null;
      clearTimeout(this._viewReleaseTimer);
      this._viewReleaseTimer = setTimeout(() => {
        this._viewDragging = false;
      }, 400);
    };
    for (const ev of ["pointerdown", "wheel", "touchstart"])
      this.chartEl.addEventListener(ev, touched, { passive: true });
    this._lastRange = null;
    this._syncingRange = false;
    this.chart.timeScale().subscribeVisibleLogicalRangeChange?.(() => {
      const range = this.chart.timeScale().getVisibleLogicalRange();
      if (!range) return;
      const prev = this._lastRange;
      this._lastRange = range;
      // A drag (including a drag on the time axis) is the user's window: adopt every report and
      // mark it fresh so the next render or tick keeps it instead of falling back to a remembered
      // window from before the drag.
      if (this._viewDragging) this.rememberRange(range);
      if (this._syncingRange) return; // our own write: the other chart already has it
      if (Date.now() - this._lastInputAt > 500) return; // a layout pass or a tick, not the user
      if (!prev || (prev.from === range.from && prev.to === range.to)) return;
      this.app?.syncTimeRange?.(this, range);
    });
  }

  // Ask the engine for a window and remember it as the truth until the engine reports the same
  // view. Reading getVisibleLogicalRange() right after a write is unreliable (the write lands on
  // the next frame), and that stale read is what used to move a chart back after a symbol switch.
  setViewRange(range) {
    if (!range) return;
    this.rememberRange(range);
    try {
      this.chart.timeScale().setVisibleLogicalRange(range);
    } catch {
      /* chart engine not ready yet */
    }
  }

  // The window the app last asked the engine to show, stamped so it can be trusted for the short
  // time before the engine applies it. After that the engine's own range is the truth: it is what
  // the user sees, and it is what a pan or zoom on the time axis has just changed.
  rememberRange(range) {
    this._viewTarget = { from: range.from, to: range.to };
    this._viewTargetAt = Date.now();
  }

  viewRange() {
    return freshRange(
      this._viewTarget,
      this._viewTargetAt,
      this.chart.timeScale().getVisibleLogicalRange(),
      Date.now(),
    );
  }

  // Replace this chart's whole configuration (used when a saved layout is loaded) and reload it.
  applyConfig(cfg) {
    this.cfg = {
      symbol: "BINANCE:BTCUSDT",
      tf: "1D",
      type: "candles",
      indicators: [],
      compare: [],
      log: false,
      adjust: true,
      ...structuredClone(cfg || {}),
    };
    this.stopLive();
    this.replay = null;
    this.el.querySelector(".replay-bar")?.remove();
    this.events = [];
    this.notes = [];
    this.drawings.selected = null;
    // The pane split came from the layout being applied; a restore queued for the previous
    // configuration must not overwrite it.
    if (this._paneRestoreRaf) cancelAnimationFrame(this._paneRestoreRaf);
    this._paneRestoreRaf = null;
    this.pendingPaneFactors = null;
    this.load();
  }

  // ---------- setup ----------
  themeOptions() {
    return {
      layout: {
        background: { type: "solid", color: css("--bg") },
        textColor: css("--text"),
        fontSize: 11,
        panes: {
          separatorColor: css("--border"),
          separatorHoverColor: css("--accent-soft"),
          enableResize: true,
        },
      },
      grid: {
        vertLines: { color: css("--grid") },
        horzLines: { color: css("--grid") },
      },
      rightPriceScale: { borderColor: css("--border") },
      timeScale: { borderColor: css("--border") },
    };
  }

  createChart() {
    this.chart = LW.createChart(this.chartEl, {
      autoSize: true,
      ...this.themeOptions(),
      crosshair: { mode: LW.CrosshairMode.Normal },
      timeScale: {
        borderColor: css("--border"),
        rightOffset: 8,
        timeVisible: true,
        secondsVisible: false,
      },
      localization: { priceFormatter: (p) => fmtPrice(p) },
    });
    this.chart.subscribeCrosshairMove((p) => this.onCrosshair(p));
    this.chart.subscribeClick((p) => {
      if (this.app.tool === "cursor") this.onClick(p);
    });
    // Lightweight Charts drops a second click that lands within 500ms of the first (it waits for a
    // double-click), so drawing tools read native clicks instead.
    this.chartEl.addEventListener("click", (e) => {
      if (this.app.tool === "cursor") return;
      const r = this.chartEl.getBoundingClientRect();
      const x = e.clientX - r.left,
        y = e.clientY - r.top;
      const inPlot =
        x >= 0 &&
        x <= this.chart.timeScale().width() &&
        y >= 0 &&
        y <= this.chart.panes()[0].getHeight();
      this.onClick({
        point: inPlot ? { x, y } : undefined,
        logical: inPlot ? this.chart.timeScale().coordinateToLogical(x) : null,
        paneIndex: 0,
      });
    });
    this.drawings = new DrawingLayer(this);
    this.shade = new SessionShade(this);
    // TradingView-style scale menu: right-click the price axis (either side) for autoscale, invert,
    // scale type and moving the axis.
    this.chartEl.addEventListener("contextmenu", (e) => {
      const r = this.chartEl.getBoundingClientRect();
      const x = e.clientX - r.left;
      const side = this.scaleSide();
      let scaleWidth = 60;
      try {
        scaleWidth = this.chart.priceScale(side).width();
      } catch {
        /* older chart engine */
      }
      const onScale =
        side === "left" ? x <= scaleWidth : x >= r.width - scaleWidth;
      e.preventDefault();
      if (onScale) this.openScaleMenu(e.clientX, e.clientY);
      // Somewhere on the plot: the chart menu, with a manual data refresh.
      else this.openChartMenu(e.clientX, e.clientY);
    });
    this.makeMainSeries();
  }

  applyTheme() {
    this.chart.applyOptions(this.themeOptions());
    this.render(false);
  }

  makeMainSeries() {
    for (const vp of this.vpPrims || []) { try { this.main?.detachPrimitive(vp); } catch { /* gone */ } }
    this.vpPrims = [];
    if (this.main) {
      this.main.detachPrimitive(this.drawings);
      this.main.detachPrimitive(this.shade);
      this.chart.removeSeries(this.main);
      // The price line belonged to the series that just went away; createPriceLine() cannot
      // remove it from the new one.
      this.quoteLine = null;
    }
    if (this.volume) {
      this.chart.removeSeries(this.volume);
      this.volume = null;
    }
    const up = css("--up"),
      down = css("--down"),
      accent = css("--accent");
    const t = this.cfg.type;
    const common = { priceLineVisible: true, lastValueVisible: true };
    if (t === "bars")
      this.main = this.chart.addSeries(LW.BarSeries, {
        ...common,
        upColor: up,
        downColor: down,
      });
    else if (["line", "linemarkers", "step", "kagi"].includes(t))
      this.main = this.chart.addSeries(LW.LineSeries, {
        ...common,
        color: accent,
        lineWidth: 2,
        lineType: t === "step" || t === "kagi" ? 1 : 0,
        pointMarkersVisible: t === "linemarkers",
      });
    else if (t === "area")
      this.main = this.chart.addSeries(LW.AreaSeries, {
        ...common,
        lineColor: accent,
        topColor: "rgba(41,98,255,0.35)",
        bottomColor: "rgba(41,98,255,0.02)",
        lineWidth: 2,
      });
    else if (t === "baseline")
      this.main = this.chart.addSeries(LW.BaselineSeries, {
        ...common,
        topLineColor: up,
        bottomLineColor: down,
        topFillColor1: "rgba(8,153,129,0.25)",
        topFillColor2: "rgba(8,153,129,0.02)",
        bottomFillColor1: "rgba(242,54,69,0.02)",
        bottomFillColor2: "rgba(242,54,69,0.25)",
      });
    else if (t === "columns")
      this.main = this.chart.addSeries(LW.HistogramSeries, { ...common });
    else if (t === "hollow")
      this.main = this.chart.addSeries(LW.CandlestickSeries, {
        ...common,
        upColor: "rgba(0,0,0,0)",
        downColor: down,
        borderUpColor: up,
        borderDownColor: down,
        wickUpColor: up,
        wickDownColor: down,
        borderVisible: true,
      });
    else
      this.main = this.chart.addSeries(LW.CandlestickSeries, {
        ...common,
        upColor: up,
        downColor: down,
        borderVisible: false,
        wickUpColor: up,
        wickDownColor: down,
      });
    this.main.attachPrimitive(this.drawings);
    this.main.attachPrimitive(this.shade);
    this.markers = LW.createSeriesMarkers(this.main, []);
    this.mainType = t;
    if (
      !PRICE_ONLY.includes(t) &&
      this.app.settings.volume !== false
    ) {
      this.volume = this.chart.addSeries(LW.HistogramSeries, {
        priceScaleId: "vol",
        priceFormat: { type: "volume" },
        lastValueVisible: false,
        priceLineVisible: false,
      });
      this.chart
        .priceScale("vol")
        .applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    }
  }

  // ---------- time helpers (drawings, legend, markers all go through these) ----------
  get shift() {
    return isIntraday(this.cfg.tf) && !this.app.settings.utc
      ? -new Date().getTimezoneOffset() * 60
      : 0;
  }
  get step() {
    return this.times.length > 1
      ? this.times.at(-1) - this.times.at(-2)
      : parseTf(this.cfg.tf).seconds;
  }
  toChart(t) {
    return t + this.shift;
  }

  logicalOf(utc) {
    const T = this.times,
      t = utc + this.shift,
      n = T.length;
    if (!n) return null;
    if (t <= T[0]) return (t - T[0]) / this.step;
    if (t >= T[n - 1]) return n - 1 + (t - T[n - 1]) / this.step;
    let lo = 0,
      hi = n - 1;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (T[m] <= t) lo = m;
      else hi = m;
    }
    return lo + (t - T[lo]) / (T[hi] - T[lo]);
  }

  timeOfLogical(l) {
    const T = this.times,
      n = T.length;
    if (!n) return null;
    let t;
    if (l <= 0) t = T[0] + l * this.step;
    else if (l >= n - 1) t = T[n - 1] + (l - (n - 1)) * this.step;
    else {
      const i = Math.floor(l);
      t = T[i] + (l - i) * (T[i + 1] - T[i]);
    }
    return t - this.shift;
  }

  timeToX(utc) {
    const l = this.logicalOf(utc);
    return l == null ? null : this.chart.timeScale().logicalToCoordinate(l);
  }

  formatPrice(v) {
    return fmtPrice(v);
  }

  // ---------- data ----------
  async load({ keepView = false } = {}) {
    const token = (this.loadToken = {});
    this.stopLive();
    this.quote = null;
    this.applyQuoteLine();
    this.showMsg(`Loading ${ticker(this.cfg.symbol)}…`);
    try {
      const limit = this.app.settings.bars || 3000;
      const r = await api.candles(
        this.cfg.symbol,
        this.cfg.tf,
        limit,
        null,
        this.cfg.adjust !== false,
        !!this.app.settings.extendedHours,
      );
      if (token !== this.loadToken) return;
      this.cfg.symbol = r.symbol;
      this.provider = r.provider;
      this.notes = r.notes || [];
      this.events = r.events || [];
      this.bars = r.candles;
      this.mtf = {};
      // An MTF fetch for the previous symbol may still be in flight; it must not block the new
      // symbol's fetch for the same timeframe (and its result is discarded by the token check).
      this.mtfLoading = {};
      this.replay = null;
      this.el.querySelector(".replay-bar")?.remove();
      this.drawings.setItems(this.app.getDrawings(r.symbol));
      // A symbol/timeframe change must always land on the latest bar. Clear any viewport intent
      // from the previous symbol (edge resets, remembered ranges, pending MTF renders) so they
      // cannot drag the new symbol's view back to an old date.
      this._viewReset = null;
      this._viewTarget = null;
      this._viewTargetAt = 0;
      this._pendingEdge = false;
      this._symbolChanged = true;
      this.showMsg(
        this.bars.length ? "" : "No data for this symbol and timeframe.",
      );
      await this.loadCompare();
      this.render(!keepView);
      this.startLive();
      this.app.onPaneLoaded(this);
    } catch (e) {
      if (token !== this.loadToken) return;
      this.bars = [];
      this.render(true);
      this.showMsg(
        `Couldn't load ${esc(this.cfg.symbol)} on ${esc(this.cfg.tf)}.\n${esc(e.message)}`,
      );
    }
  }

  async loadCompare() {
    const token = this.loadToken;
    const data = {};
    await Promise.all(
      this.cfg.compare.map(async (sym) => {
        try {
          data[sym] = (
            await api.candles(
              sym,
              this.cfg.tf,
              this.app.settings.bars || 3000,
              null,
              this.cfg.adjust !== false,
              !!this.app.settings.extendedHours,
            )
          ).candles;
        } catch {
          data[sym] = [];
        }
      }),
    );
    // A newer load (another symbol or timeframe) owns the chart now; don't clobber its compares.
    if (token === this.loadToken) this.compareData = data;
  }

  showMsg(text) {
    this.msgEl.classList.toggle("hidden", !text);
    this.msgEl.innerHTML = esc(text).replace(/\n/g, "<br>");
  }

  visibleBars() {
    const raw = this.replay
      ? this.bars.slice(0, this.replay.index + 1)
      : this.bars;
    const c = this.cfg.chartTypeCfg || {};
    switch (this.cfg.type) {
      case "heikin":
        return heikinAshi(raw);
      case "renko":
        return renko(raw, c.boxSize || 0);
      case "linebreak":
        return lineBreak(raw, c.lines || 3);
      case "range":
        return rangeBars(raw, c.range || 0);
      case "kagi":
        return kagi(raw, c.reversal || 0);
      case "pnf":
        return pointFigure(raw, c.boxSize || 0, c.reversal || 3);
      default:
        return raw;
    }
  }

  pointFor(b) {
    const time = this.toChart(b.time);
    switch (this.mainType) {
      case "line":
      case "linemarkers":
      case "step":
      case "area":
      case "baseline":
        return { time, value: b.close };
      case "kagi":
        return { time, value: b.close, color: b.color };
      case "columns":
        return {
          time,
          value: b.close,
          color: b.close >= b.open ? css("--up") : css("--down"),
        };
      default:
        return { time, open: b.open, high: b.high, low: b.low, close: b.close };
    }
  }

  volPoint(b) {
    return {
      time: this.toChart(b.time),
      value: b.volume || 0,
      color:
        b.close >= b.open ? "rgba(8,153,129,0.45)" : "rgba(242,54,69,0.45)",
    };
  }

  render(resetView) {
    // A render can be requested from inside another one: loadMtf() finishes synchronously when the
    // requested timeframe is below the chart's own (it throws before its first await), and its
    // render lands in the middle of renderIndicators(). Rebuilding the series there clears
    // indSeries while the outer loop keeps adding new ones, so those series are orphaned on the
    // chart and a later removeIndicator() can never take them down. Finish the render in flight
    // first, then run the deferred one so the rebuild sees a complete, tracked set.
    if (this._rendering) {
      this._renderAgain = { resetView: !!resetView || !!this._renderAgain?.resetView };
      return;
    }
    this._rendering = true;
    try {
      this.renderNow(resetView);
    } finally {
      this._rendering = false;
    }
    const again = this._renderAgain;
    this._renderAgain = null;
    if (again) this.render(again.resetView);
  }

  renderNow(resetView) {
    // Use the window we last asked for while the engine is still applying it: a range write lands
    // on the next frame, so a render that follows a symbol switch would otherwise read the
    // *previous* symbol's window and move the view back in time. After that short grace period the
    // engine's range is the truth, so a pan or zoom on the time axis is never overridden.
    const prevRange = this.viewRange();
    const prevN = this.shown.length;
    const atEnd = isAtEdge(prevRange, prevN);
    if (
      this.mainType !== this.cfg.type ||
      !!this.volume !==
        (!PRICE_ONLY.includes(this.cfg.type) &&
          this.app.settings.volume !== false)
    )
      this.makeMainSeries();
    this.shown = this.visibleBars();
    this.times = this.shown.map((b) => this.toChart(b.time));
    this.shade.refresh();
    const last = this.shown.at(-1)?.close || 1;
    const precision = last >= 100 ? 2 : last >= 1 ? 4 : last >= 0.01 ? 6 : 8;
    this.main.applyOptions({
      priceFormat: { type: "price", precision, minMove: 1 / 10 ** precision },
    });
    if (this.cfg.type === "baseline" && this.shown.length)
      this.main.applyOptions({
        baseValue: {
          type: "price",
          price: this.shown[Math.max(0, this.shown.length - 150)].close,
        },
      });
    this.main.setData(this.shown.map((b) => this.pointFor(b)));
    this.volume?.setData(this.shown.map((b) => this.volPoint(b)));
    this.chart.applyOptions({
      timeScale: {
        timeVisible: isIntraday(this.cfg.tf),
        secondsVisible: parseTf(this.cfg.tf).seconds < 60,
      },
    });
    // Anchor the viewport before drawing anything that can fail. setData may park the chart at
    // the far left, and a throwing indicator or compare series used to leave it there — which
    // read as the chart "going back in time" after a timeframe switch.
    //
    // A reset requested while the data was still empty stays pending, so it is honoured when the
    // first bars finally arrive instead of being swallowed.
    // A symbol/timeframe change (_symbolChanged) always forces the edge, ignoring any stale
    // viewport intent from the previous symbol (e.g. a panned range or a pending MTF render).
    const forceEdge = this._symbolChanged || resetView;
    if (forceEdge) this._pendingEdge = true;
    const toEdge = this._pendingEdge;
    if (toEdge && this.shown.length) {
      this._pendingEdge = false;
      this._symbolChanged = false;
      const r = edgeRange(this.shown.length);
      // Remember the width: an MTF indicator finishing its fetch calls render(false) moments
      // later, and that must keep this window rather than reuse a previous timeframe's width.
      this._viewReset = r;
      this.setViewRange(r);
    } else if (this._viewReset && this.shown.length) {
      // The pending reset is only still wanted if the chart is showing the window we asked for.
      // A drag on the time axis can move the engine without a render seeing it; replaying the
      // remembered window then would throw the user's range away and snap back to the last ~160
      // bars when an indicator or a tick lands a few seconds later.
      const live = this.chart.timeScale().getVisibleLogicalRange();
      if (live && !rangesClose(live, this._viewReset)) {
        const next = followRange(prevRange, prevN, this.shown.length);
        if (next) this.setViewRange(next);
      } else {
        this.setViewRange(edgeRangeLike(this._viewReset, this.shown.length));
      }
      this._viewReset = null;
    } else if (this.shown.length && !this._pendingEdge && (this.replay || atEnd)) {
      // Follow the bars that arrived, but keep the user's own right-hand offset: forcing the
      // edge back to n + 8 moved the view by a few bars whenever the right edge sat slightly
      // past (or short of) the last bar.
      const next =
        followRange(prevRange, prevN, this.shown.length) ||
        edgeRange(this.shown.length);
      if (next) this.setViewRange(next);
    }
    this.renderCompare();
    this.renderIndicators();
    this.applyBarColors();
    this.drawings.update();
    this.applyPriceScale();
    this.updateLegend();
    this.applyQuoteLine();
  }

  renderCompare() {
    for (const s of this.compareSeries.values()) this.chart.removeSeries(s);
    this.compareSeries.clear();
    const palette = ["#ff9800", "#e91e63", "#00bcd4", "#8bc34a", "#9c27b0"];
    this.cfg.compare.forEach((sym, k) => {
      const data = (this.compareData?.[sym] || []).filter(
        (b) => !this.replay || b.time <= this.shown.at(-1)?.time,
      );
      const s = this.chart.addSeries(LW.LineSeries, {
        color: palette[k % palette.length],
        lineWidth: 2,
        priceLineVisible: false,
        title: ticker(sym),
      });
      s.setData(
        data.map((b) => ({ time: this.toChart(b.time), value: b.close })),
      );
      this.compareSeries.set(sym, s);
    });
  }

  // Indicator values for one instance: on the chart's bars, on another indicator's output
  // (source "ind:<uid>:<output>"), or on a higher timeframe mapped back without look-ahead.
  computeIndicator(ind, bars) {
    const src = String(ind.params?.source || "");
    if (ind.tf && ind.tf !== this.cfg.tf) {
      const h = this.mtf[ind.tf];
      if (!h) { this.loadMtf(ind.tf); return { pending: true }; }
      if (h.error) return { error: h.error };
      let hb = h.bars;
      if (this.replay && bars.length) {
        // replay: only higher-timeframe bars that had finished by the replayed bar
        const cEnd = bars.at(-1).time + parseTf(this.cfg.tf).seconds, hs = parseTf(ind.tf).seconds;
        hb = hb.filter((x, j) => (j + 1 < hb.length ? hb[j + 1].time : x.time + hs) <= cEnd);
      }
      if (!hb.length) return {};
      const res = compute(ind.id, hb, src.startsWith("ind:") ? { ...ind.params, source: "close" } : ind.params);
      return mapToChart(res, hb, ind.tf, bars, this.cfg.tf);
    }
    if (src.startsWith("ind:")) {
      const [, uid, key] = src.split(":");
      const vals = this.indResults[uid]?.[key];
      if (!Array.isArray(vals)) return { error: "Its source indicator is missing" };
      const synth = bars.map((x, i) => { const v = vals[i]; return { ...x, open: v, high: v, low: v, close: v }; });
      return compute(ind.id, synth, { ...ind.params, source: "close" });
    }
    return compute(ind.id, bars, ind.params);
  }

  async loadMtf(tf) {
    this.mtfLoading ||= {};
    if (this.mtfLoading[tf]) return;
    // The chart can switch symbol or timeframe while this fetch is in flight. The result then
    // belongs to a chart that no longer exists: applying it would show the old symbol's higher
    // timeframe bars, and its render would fight the new symbol's viewport.
    const token = this.loadToken;
    this.mtfLoading[tf] = true;
    try {
      if (parseTf(tf).seconds < parseTf(this.cfg.tf).seconds) throw new Error(`Pick a timeframe at or above the chart's (${this.cfg.tf})`);
      const r = await api.candles(
        this.cfg.symbol,
        tf,
        2000,
        null,
        this.cfg.adjust !== false,
        !!this.app.settings.extendedHours,
      );
      if (token !== this.loadToken) return;
      this.mtf[tf] = { bars: r.candles, at: Date.now() };
    } catch (e) {
      if (token !== this.loadToken) return;
      this.mtf[tf] = { error: e.message, at: Date.now() };
    } finally {
      if (token === this.loadToken) delete this.mtfLoading[tf];
    }
    this.render(false);
  }

  renderIndicators() {
    const signature = JSON.stringify(this.cfg.indicators);
    // A live tick does not change any indicator's configuration, so update the existing series in
    // place. Removing series would delete their panes and abort a separator drag in progress.
    if (signature === this._indSignature && this.shown.length && this.updateIndicators()) return;
    this._indSignature = signature;
    // Pane sizes belong to the user: dragging a separator resizes an oscillator pane, so keep the
    // split across the rebuild that every tick triggers. Stretch factors are the layout's own
    // units (heights are derived from them), so restoring factors reproduces the exact split;
    // setting pixel heights one pane at a time does not, because each call redistributes the
    // difference across all the other panes.
    const oldPanes = this.chart.panes();
    // The pane split the rebuild should reproduce. A saved layout stores it in cfg.paneFactors
    // (written when the user drags a separator); a rebuild triggered before the previous restore
    // ran keeps the factors it was already asked to restore instead of reading the transient
    // default that the freshly-created panes report.
    const target =
      this.pendingPaneFactors ||
      (Array.isArray(this.cfg.paneFactors) && this.cfg.paneFactors);
    const oldFactors =
      Array.isArray(target) && target.every((f) => Number.isFinite(f))
        ? [...target]
        : oldPanes.map((p) => {
            try {
              return p.getStretchFactor();
            } catch {
              return null;
            }
          });
    for (const list of this.indSeries.values())
      for (const s of list) {
        try { this.chart.removeSeries(s); } catch { /* already gone */ }
      }
    this.indSeries.clear();
    this._overlayScaleIds.clear();
    for (const vp of this.vpPrims || []) { try { this.main.detachPrimitive(vp); } catch { /* gone with the series */ } }
    this.vpPrims = [];
    this.zonePrims = [];
    while (this.chart.panes().length > 1) this.chart.removePane(this.chart.panes().length - 1);
    this.indResults = {};
    this.mtf ||= {};
    const bars = this.shown, n = bars.length;
    const timeAt = (i) => (i < n ? this.times[i] : this.times[n - 1] + (i - n + 1) * this.step);
    // indicators built on another indicator's output go after their source
    const byUid = new Map(this.cfg.indicators.map((x) => [x.uid, x]));
    const depth = (x, seen = new Set()) => {
      const src = String(x.params?.source || "");
      if (!src.startsWith("ind:") || seen.has(x.uid)) return 0;
      seen.add(x.uid);
      const parent = byUid.get(src.split(":")[1]);
      return parent ? 1 + depth(parent, seen) : 0;
    };
    const ordered = [...this.cfg.indicators].sort((x, y) => depth(x) - depth(y));
    let paneIdx = 0;
    const paneOf = {};
    const markers = [];
    for (const ind of ordered) {
      const def = BY_ID[ind.id];
      if (!def) continue;
      let res;
      try { res = n ? this.computeIndicator(ind, bars) : {}; } catch (e) { res = { error: e.message }; }
      this.indResults[ind.uid] = res;
      if (ind.hidden || !n) continue;
      if (res.markers && !ind.tf) markers.push(...res.markers);
      if (res.volumeProfile) {
        const vp = new VolumeProfile(this, res.volumeProfile);
        this.main.attachPrimitive(vp);
        this.vpPrims.push(vp);
      }
      if (res.sessionProfile) {
        const sp = new SessionVolumeProfile(this, res.sessionProfile);
        sp.keyOf = periodKey;
        sp.tfSeconds = parseTf(this.cfg.tf).seconds;
        this.main.attachPrimitive(sp);
        this.vpPrims.push(sp);
      }
      const outs = def.outputs.filter((o) => Array.isArray(res[o.key]));
      if (!outs.length) continue;
      const src = String(ind.params?.source || "");
      const parentPane = src.startsWith("ind:") ? paneOf[src.split(":")[1]] : undefined;
      const pane = parentPane !== undefined ? parentPane : def.overlay ? 0 : ++paneIdx;
      paneOf[ind.uid] = pane;
      const list = [];
      const seriesByKey = {};
      for (const out of outs) {
        const st = ind.styles?.[out.key] || {};
        const color = ind.colors?.[out.key] || out.color;
        const shown = st.visible !== false;
        const lineWidth = st.lineWidth ?? out.lineWidth ?? 1;
        const lineStyle = st.lineStyle ?? 0;
        // An output can ask for its own overlay price scale inside this pane. The id includes the
        // indicator instance so two copies never share (and therefore never rescale) each other.
        const overlayScale = out.priceScaleId
          ? `${out.priceScaleId}:${ind.uid}`
          : null;
        const opts = {
          ...(def.noAutoscale ? { autoscaleInfoProvider: () => null } : {}),
          ...(def.volumeFormat ? { priceFormat: { type: "volume" } } : {}),
          ...(overlayScale ? { priceScaleId: overlayScale } : {}),
          color,
          priceLineVisible: false,
          lastValueVisible: (st.axisLabel ?? pane > 0) && shown,
          crosshairMarkerVisible: false,
          title: "",
        };
        const s = out.kind === "histogram"
          ? this.chart.addSeries(LW.HistogramSeries, { ...opts, visible: shown }, pane)
          : this.chart.addSeries(LW.LineSeries, {
              ...opts,
              lineWidth,
              lineStyle,
              lineVisible: shown && !out.dots,
              pointMarkersVisible: shown && !!out.dots,
              pointMarkersRadius: out.dots ? 1.5 : undefined,
            }, pane);
        if (overlayScale) {
          this._overlayScaleIds.add(overlayScale);
          try {
            this.chart
              .priceScale(overlayScale, pane)
              .applyOptions({
                autoScale: true,
                visible: false,
                borderVisible: false,
                scaleMargins: out.scaleMargins || { top: 0.7, bottom: 0 },
              });
          } catch {
            /* overlay scale unavailable */
          }
        }
        const vals = res[out.key];
        s.setData(out.kind === "histogram" ? histData(vals, res.colors, timeAt, n) : lineData(vals, res.breaks, timeAt, n));
        list.push(s);
        seriesByKey[out.key] = s;
      }
      // Optional fills between two output lines (TradingView-style zones), with their own opacity.
      for (const z of ind.zones || []) {
        const a = seriesByKey[z.from], b = seriesByKey[z.to];
        const da = res[z.from], db = res[z.to];
        if (!a || !b || !Array.isArray(da) || !Array.isArray(db)) continue;
        const prim = new ZoneFill(this, {
          seriesA: a,
          seriesB: b,
          dataA: da,
          dataB: db,
          color: z.color || "#2962ff",
          // `split === false` means one colour only; ZoneFill ignores the second colour then.
          color2: z.color2 || null,
          split: z.split,
          opacity: Number.isFinite(z.opacity) ? z.opacity : 0.18,
        });
        a.attachPrimitive(prim);
        this.zonePrims.push({
          uid: ind.uid,
          from: z.from,
          to: z.to,
          prim,
        });
      }
      if (parentPane === undefined)
        for (const lv of def.levels || [])
          list[0].createPriceLine({ price: lv, color: css("--muted"), lineWidth: 1, lineStyle: LW.LineStyle.Dashed, axisLabelVisible: false });
      this.indSeries.set(ind.uid, list);
    }
    this.indPane = paneOf;
    // Restore the user's pane split whenever the pane count is unchanged. Only a new or removed
    // oscillator gets the default 1 : 0.28 ratio.
    const panes = this.chart.panes();
    const sameCount = oldFactors.length === panes.length;
    if (sameCount) this.queuePaneFactors(oldFactors);
    else {
      this.pendingPaneFactors = null;
      panes.forEach((p, i) => {
        try {
          p.setStretchFactor(i === 0 ? 1 : 0.28);
        } catch {
          /* pane went away */
        }
      });
    }
    this.setMarkers(markers);
  }

  // Refresh values on the series that are already on screen. Returns false when the indicator
  // layout changed in a way that needs a rebuild (added, removed, hidden, recoloured...).
  updateIndicators() {
    const bars = this.shown,
      n = bars.length;
    const timeAt = (i) =>
      i < n ? this.times[i] : this.times[n - 1] + (i - n + 1) * this.step;
    this.mtf ||= {};
    const byUid = new Map(this.cfg.indicators.map((x) => [x.uid, x]));
    const depth = (x, seen = new Set()) => {
      const src = String(x.params?.source || "");
      if (!src.startsWith("ind:") || seen.has(x.uid)) return 0;
      seen.add(x.uid);
      const parent = byUid.get(src.split(":")[1]);
      return parent ? 1 + depth(parent, seen) : 0;
    };
    const ordered = [...this.cfg.indicators].sort((x, y) => depth(x) - depth(y));
    const results = {};
    for (const ind of ordered) {
      const def = BY_ID[ind.id];
      if (!def) continue;
      try {
        results[ind.uid] = n ? this.computeIndicator(ind, bars) : {};
      } catch (e) {
        results[ind.uid] = { error: e.message };
      }
    }
    for (const ind of ordered) {
      if (ind.hidden || !n) continue;
      const def = BY_ID[ind.id];
      if (!def) continue;
      const res = results[ind.uid] || {};
      const outs = def.outputs.filter((o) => Array.isArray(res[o.key]));
      const list = this.indSeries.get(ind.uid);
      // A higher-timeframe indicator whose fetch is still in flight has no output arrays yet.
      // Leave the series already on the chart alone and do not treat that as a layout change:
      // rebuilding every render would recreate its pane with the default split, wiping the
      // user's pane sizes on every tick and symbol switch.
      if (!outs.length) continue;
      if (!list || list.length !== outs.length) return false;
    }
    this.indResults = results;
    const markers = [];
    for (const ind of ordered) {
      const def = BY_ID[ind.id];
      if (!def || ind.hidden || !n) continue;
      const res = results[ind.uid] || {};
      if (res.markers && !ind.tf) markers.push(...res.markers);
      const list = this.indSeries.get(ind.uid);
      const outs = def.outputs.filter((o) => Array.isArray(res[o.key]));
      outs.forEach((out, k) => {
        const s = list[k];
        const vals = res[out.key];
        s.setData(
          out.kind === "histogram"
            ? histData(vals, res.colors, timeAt, n)
            : lineData(vals, res.breaks, timeAt, n),
        );
      });
    }
    for (const z of this.zonePrims) {
      const res = results[z.uid];
      if (!res) continue;
      if (!Array.isArray(res[z.from]) || !Array.isArray(res[z.to])) continue;
      z.prim.dataA = res[z.from];
      z.prim.dataB = res[z.to];
    }
    this.setMarkers(markers);
    return true;
  }

  setMarkers(markers) {
    const all = [...markers, ...this.extraMarkers, ...this.corporateMarkers()]
      .map((m) => ({ ...m, time: this.toChart(m.time) }))
      .filter((m) => !this.replay || m.time <= this.times.at(-1));
    all.sort((x, y) => x.time - y.time);
    this.markers.setMarkers(all);
  }

  // A strategy can ask for individual candles to be tinted (e.g. the ChartArt RSI+Bollinger bars).
  // Only the first visible indicator that supplies barColors wins, so two strategies don't fight.
  applyBarColors() {
    if (!["candles", "hollow", "bars"].includes(this.mainType)) return;
    let colors = null;
    for (const ind of this.cfg.indicators) {
      if (ind.hidden) continue;
      const res = this.indResults?.[ind.uid];
      if (Array.isArray(res?.barColors)) {
        colors = res.barColors;
        break;
      }
    }
    if (!colors) return;
    let any = false;
    const data = this.shown.map((b, i) => {
      const p = this.pointFor(b);
      if (colors[i]) {
        any = true;
        return { ...p, color: colors[i] };
      }
      return p;
    });
    if (any) this.main.setData(data);
  }

  // Dividends and splits on an unadjusted chart. Each one lands on the last bar at or before its
  // timestamp, which is the bar people saw it on (Yahoo stamps events mid-session).
  corporateMarkers() {
    if (this.cfg.adjust !== false || !this.events?.length || !this.shown.length)
      return [];
    const raw = this.shown.map((b) => b.time);
    const lastTime = raw[raw.length - 1];
    const span = parseTf(this.cfg.tf).seconds;
    const out = [];
    const seen = new Set();
    for (const e of this.events) {
      // During replay, don't reveal a dividend or split that hasn't happened yet.
      if (this.replay && e.time > lastTime + span) continue;
      let found = -1;
      let lo = 0,
        hi = raw.length - 1;
      while (lo <= hi) {
        const m = (lo + hi) >> 1;
        if (raw[m] <= e.time) {
          found = m;
          lo = m + 1;
        } else hi = m - 1;
      }
      if (found < 0) continue;
      const time = raw[found];
      const key = `${e.kind}:${time}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (e.kind === "split")
        out.push({
          time,
          position: "aboveBar",
          color: css("--gold"),
          shape: "square",
          text: `S ${e.label || ""}`.trim(),
          size: 1,
        });
      else
        out.push({
          time,
          position: "belowBar",
          color: css("--muted"),
          shape: "circle",
          text: "D",
          size: 1,
        });
    }
    return out;
  }

  // "14 on RSI 14 (1D)": the numeric inputs, what it's built on, and its timeframe.
  indicatorParamsLabel(ind) {
    const def = BY_ID[ind.id];
    if (!def) return "";
    const all = (def.inputs || [])
      .filter((x) => x.type !== "source")
      .map((x) => {
        const v = ind.params?.[x.key] ?? x.default;
        if (x.type !== "time") return v;
        return v ? new Date(v * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "pick a bar";
      });
    // A big multi-input indicator (the DIY builder has over a hundred) would otherwise put its
    // entire settings list in the legend and push the row's buttons off-screen.
    const nums =
      all.slice(0, 8).join(" ") + (all.length > 8 ? " …" : "");
    const src = String(ind.params?.source || "");
    let on = "";
    if (src.startsWith("ind:")) {
      const parent = this.cfg.indicators.find((x) => x.uid === src.split(":")[1]);
      const pd = parent && BY_ID[parent.id];
      on = pd ? ` on ${(/\(([^)]+)\)$/.exec(pd.name)?.[1].split(" / ")[0] || pd.name)} ${this.indicatorParamsLabel(parent)}` : " on (missing)";
    }
    return `${nums}${on}${ind.tf && ind.tf !== this.cfg.tf ? ` (${ind.tf})` : ""}`;
  }

  // ---------- legend ----------
  onCrosshair(p) {
    if (this.app.tool !== "cursor" && this.drawings.temp && p.point) {
      const pt = this.pointAt(p);
      if (pt) {
        this.drawings.temp.points[this.drawings.temp.points.length - 1] = pt;
        this.drawings.update();
      }
    }
    const i =
      p.logical != null && p.point
        ? Math.max(0, Math.min(this.shown.length - 1, Math.round(p.logical)))
        : null;
    this.updateLegend(i);
    if (this.app.settings.syncCrosshair && p.time && p.point)
      this.app.syncCrosshair(this, p);
  }

  indicatorRow(ind, i) {
    const def = BY_ID[ind.id];
    const res = this.indResults[ind.uid] || {};
    const params = this.indicatorParamsLabel(ind);
    const vals = res.error
      ? `<span class="down">${esc(res.error)}</span>`
      : res.pending
        ? '<span class="muted">loading…</span>'
        : (() => {
            const parts = def.outputs
              .filter((o) => ind.styles?.[o.key]?.statusLine !== false)
              .map((o) => {
                const v = res[o.key]?.[i];
                return Number.isFinite(v)
                  ? `<span style="color:${ind.colors?.[o.key] || o.color}">${fmtPrice(v)}</span>`
                  : "";
              })
              .filter(Boolean);
            // Show the first few values, not all of them: the DIY builder alone has 28 plots.
            return (
              parts.slice(0, 8).join(" ") +
              (parts.length > 8 ? ' <span class="muted">…</span>' : "")
            );
          })();
    const short =
      /\(([^)]+)\)$/.exec(def.name)?.[1].split(" / ")[0] || def.name;
    return `<div class="row ind" data-uid="${ind.uid}" style="${ind.hidden ? "opacity:.45" : ""}"><span class="name">${esc(short)} ${esc(params)}</span><span class="vals">${vals}</span><span class="acts"><button data-act="settings" title="Settings">${ICON.gear}</button><button data-act="hide" title="Show/hide">${ICON.eye}</button><button data-act="remove" title="Remove">${ICON.x}</button></span></div>`;
  }

  // Pre-market / after-hours last sale, change and volume, like the badge on a TradingView
  // daily chart. Hidden during the regular session, where the OHLC row already tells the story.
  quoteBadge() {
    const q = this.quote;
    if (!q || !Number.isFinite(q.price)) return "";
    const status = String(q.status || "");
    const pre = /pre/i.test(status);
    const post = /after|post/i.test(status);
    if (!pre && !post) return "";
    const label = pre ? "Pre-market" : "After-hours";
    const cls = (q.changePct ?? 0) >= 0 ? "up" : "down";
    const move = Number.isFinite(q.change)
      ? `${q.change >= 0 ? "+" : ""}${fmtPrice(q.change)} `
      : "";
    const vol =
      Number.isFinite(q.volume) && q.volume > 0
        ? `<span>Vol ${fmtNum(q.volume)}</span>`
        : "";
    return `<span class="quote-badge ${cls}"><span class="status">${label}</span><span>${fmtPrice(q.price)}</span><span>${move}(${fmtPct(q.changePct)})</span>${vol}</span>`;
  }

  // The legend badge carries the pre/post price, but when extended-hours bars are off the chart
  // itself still ends at the last regular-session bar. Draw the live sale as a dashed price line
  // so the current after-hours price is on the chart too, and keep it moving with the quote poll.
  applyQuoteLine() {
    if (this.quoteLine) {
      try {
        this.main?.removePriceLine(this.quoteLine);
      } catch {
        /* the series was rebuilt underneath us */
      }
      this.quoteLine = null;
    }
    const q = this.quote;
    if (!this.main || !q || !Number.isFinite(q.price)) return;
    const status = String(q.status || "");
    const pre = /pre/i.test(status);
    const post = /after|post/i.test(status);
    if (!pre && !post) return;
    // On an intraday chart with extended hours on, the newest bar already is that pre/post sale.
    if (this.app.settings.extendedHours && isIntraday(this.cfg.tf)) return;
    this.quoteLine = this.main.createPriceLine({
      price: q.price,
      color: pre ? "#f7a600" : "#7e57c2",
      lineWidth: 1,
      lineStyle: LW.LineStyle.Dashed,
      axisLabelVisible: true,
      title: pre ? "PRE" : "AH",
    });
  }

  updateLegend(index = null) {
    this._legendIndex = index;
    const n = this.shown.length;
    const i = index ?? n - 1;
    const b = this.shown[i],
      prev = this.shown[i - 1];
    const chg = b && prev ? ((b.close - prev.close) / prev.close) * 100 : null;
    const cls = chg == null ? "" : chg >= 0 ? "up" : "down";
    const name = `${ticker(this.cfg.symbol)} · ${this.cfg.tf} · ${this.provider || exchange(this.cfg.symbol)}${this.cfg.adjust === false ? " · unadjusted" : ""}`;
    let html = `<div class="row"><span class="title" data-act="symbol">${esc(name)}</span>`;
    html += this.quoteBadge();
    if (b)
      html += `<span class="ohlc ${cls}"><span><b>O</b>${fmtPrice(b.open)}</span><span><b>H</b>${fmtPrice(b.high)}</span><span><b>L</b>${fmtPrice(b.low)}</span><span><b>C</b>${fmtPrice(b.close)}</span><span>${fmtPct(chg)}</span></span>`;
    html += "</div>";
    for (const sym of this.cfg.compare) {
      html += `<div class="row ind" data-compare="${esc(sym)}"><span class="name">${esc(ticker(sym))} (compare)</span><span class="acts"><button data-act="rmcompare" title="Remove">${ICON.x}</button></span></div>`;
    }
    // One block of rows per chart pane: oscillator labels belong to their own sub-chart.
    const groups = new Map();
    for (const ind of this.cfg.indicators) {
      if (!BY_ID[ind.id]) continue;
      const pane = this.indPane[ind.uid] ?? 0;
      if (!groups.has(pane)) groups.set(pane, []);
      groups.get(pane).push(this.indicatorRow(ind, i));
    }
    html += (groups.get(0) || []).join("");
    for (const note of this.notes || []) {
      // The "hidden pre/post session" note doubles as the switch: click it to chart that session.
      const ext = /turn on extended hours/i.test(note);
      html += `<div class="row note${ext ? " act" : ""}"${ext ? ' data-act="ext"' : ""}>${esc(note)}</div>`;
    }
    this.legendEl.innerHTML = html;
    this.legendEl.onclick = (e) => this.legendAction(e);
    const wanted = new Set([...groups.keys()].filter((k) => k > 0));
    for (const [pane, el] of this.subLegends) {
      if (wanted.has(pane)) continue;
      el.remove();
      this.subLegends.delete(pane);
    }
    for (const pane of wanted) {
      let el = this.subLegends.get(pane);
      if (!el) {
        el = document.createElement("div");
        el.className = "legend sub";
        el.dataset.pane = pane;
        el.onclick = (e) => this.legendAction(e);
        this.el.appendChild(el);
        this.subLegends.set(pane, el);
      }
      el.innerHTML = groups.get(pane).join("");
    }
    this.layoutLegends();
  }

  // Keep each sub-pane label at the top of its own pane, even while the separator is being dragged.
  layoutLegends() {
    if (!this.subLegends?.size) return;
    const panes = this.chart.panes();
    let top = 0;
    for (let i = 0; i < panes.length; i++) {
      if (i > 0) {
        const el = this.subLegends.get(i);
        if (el) el.style.top = `${top + 4}px`;
      }
      try {
        top += panes[i].getHeight();
      } catch {
        break;
      }
    }
  }

  scheduleLegendLayout() {
    if (this._legendRaf) return;
    this._legendRaf = requestAnimationFrame(() => {
      this._legendRaf = null;
      this.layoutLegends();
      this.refreshLegendPad();
    });
  }

  // Read the user's pane split from the engine and remember it on the pane config. Stretch
  // factors are the layout's own units, so they survive rebuilds and are saved with layouts.
  capturePaneFactors(persist = false) {
    // Before the first render the oscillator panes do not exist yet, so the engine reports a
    // single default pane. Never let that transient state replace a split stored in the layout.
    if (this._indSignature === null) return this.cfg.paneFactors || null;
    // A rebuild has just recreated the panes with the default split and its restore is still
    // queued; the engine's current factors are transient and must not replace the remembered one.
    if (this._paneRestoreRaf && this.pendingPaneFactors)
      return this.cfg.paneFactors || null;
    const factors = this.chart.panes().map((p) => {
      try {
        return p.getStretchFactor();
      } catch {
        return null;
      }
    });
    if (!factors.length || !factors.every((f) => Number.isFinite(f)))
      return null;
    const prev = this.cfg.paneFactors;
    this.cfg.paneFactors = factors;
    if (persist && JSON.stringify(prev) !== JSON.stringify(factors))
      this.app?.persist?.();
    return factors;
  }

  // A pane that is re-created during a re-render only gets its final layout on the next frame;
  // touching it now would be overwritten. Wait two frames, then restore the user's split by
  // putting back the stretch factors the layout had before the rebuild.
  queuePaneFactors(factors) {
    this.pendingPaneFactors = factors;
    if (this._paneRestoreRaf) cancelAnimationFrame(this._paneRestoreRaf);
    let passes = 0;
    const step = () => {
      if (++passes < 2) {
        this._paneRestoreRaf = requestAnimationFrame(step);
        return;
      }
      this._paneRestoreRaf = null;
      const target = this.pendingPaneFactors;
      if (!target) return;
      const panes = this.chart.panes();
      const usable = panes.length === target.length;
      panes.forEach((pane, i) => {
        try {
          // A pane count change has no matching split to restore; fall back to the default ratio.
          pane.setStretchFactor(usable && Number.isFinite(target[i]) ? target[i] : i === 0 ? 1 : 0.28);
        } catch {
          /* pane went away */
        }
      });
      this.layoutLegends();
    };
    this._paneRestoreRaf = requestAnimationFrame(step);
  }

  legendAction(e) {
    const btn = e.target.closest("[data-act]");
    if (!btn) return;
    const act = btn.dataset.act;
    if (act === "symbol") return this.app.openSymbolSearch();
    if (act === "ext") return this.app.toggleExtendedHours();
    if (act === "rmcompare") {
      this.cfg.compare = this.cfg.compare.filter(
        (s) => s !== btn.closest("[data-compare]").dataset.compare,
      );
      this.app.persist();
      return this.load({ keepView: true });
    }
    const uid = btn.closest("[data-uid]")?.dataset.uid;
    const ind = this.cfg.indicators.find((x) => x.uid === uid);
    if (!ind) return;
    if (act === "remove") this.removeIndicator(uid);
    if (act === "hide") {
      ind.hidden = !ind.hidden;
      this.render(false);
      this.app.persist();
    }
    if (act === "settings") this.app.openIndicatorSettings(this, ind);
  }

  // ---------- indicators ----------
  addIndicator(id, params = {}) {
    const uid = newUid();
    // A saved default from the settings dialog supplies inputs and style for every new instance.
    const base = structuredClone(this.app.state.indicatorDefaults?.[id] || {});
    // An indicator definition can ship its own default fills (e.g. a cloud or band envelope).
    if (!base.zones?.length && BY_ID[id]?.zones?.length)
      base.zones = structuredClone(BY_ID[id].zones);
    // A source like "ind:<uid>:value" points at one specific indicator, so it cannot be reused
    // on a different chart; fall back to the close price.
    if (String(base.params?.source || "").startsWith("ind:")) base.params.source = "close";
    this.cfg.indicators.push({ uid, id, ...base, params: { ...(base.params || {}), ...params } });
    this.render(false);
    this.app.persist();
    return uid;
  }
  removeIndicator(uid) {
    this.cfg.indicators = this.cfg.indicators.filter((x) => x.uid !== uid);
    this.render(false);
    this.app.persist();
  }

  // ---------- drawing tools ----------
  pointAt(p) {
    if (p.paneIndex) return null; // drawings live on the price pane only
    if (!p.point || p.logical == null) return null;
    const logical =
      this.chart.timeScale().coordinateToLogical(p.point.x) ?? p.logical;
    const price = this.main.coordinateToPrice(p.point.y);
    const time = this.timeOfLogical(logical);
    return price == null || time == null ? null : { time, price };
  }

  onClick(p) {
    const tool = this.app.tool;
    if (tool === "anchor-pick") {
      const pick = this.app.pendingAnchor;
      const ind = pick?.pane === this && this.cfg.indicators.find((x) => x.uid === pick.uid);
      const pt = this.pointAt(p);
      if (!ind || !pt) return;
      // Snap to the raw bar under the click (works on Renko/Heikin Ashi too).
      let i = this.bars.findIndex((b) => b.time > pt.time) - 1;
      if (i < 0) i = this.bars.length - 1;
      ind.params = { ...ind.params, [pick.key]: this.bars[i].time };
      this.app.pendingAnchor = null;
      this.app.setTool("cursor");
      this.render(false);
      this.app.persist();
      this.app.toast("Anchored.");
      return;
    }
    if (tool === "replay-pick") {
      const pt = this.pointAt(p);
      if (!pt) return;
      // map the clicked time back to the raw bars (works for Renko/Heikin Ashi too)
      let i = this.bars.findIndex((b) => b.time > pt.time) - 1;
      if (i < 0) i = this.bars.length - 1;
      this.app.setTool("cursor");
      this.startReplay(Math.max(1, i));
      return;
    }
    if (tool === "cursor") {
      if (!p.point) return;
      this.drawings.selected = this.drawings.hitTest(p.point.x, p.point.y);
      this.drawings.update();
      return;
    }
    const def = TOOL_BY_ID[tool];
    const pt = this.pointAt(p);
    if (!def || !pt) return;
    const d = this.drawings;
    if (!d.temp) {
      d.temp = { id: newUid(), type: tool, points: [pt] };
      if (def.points > 1) d.temp.points.push({ ...pt });
    } else {
      d.temp.points[d.temp.points.length - 1] = pt;
      if (d.temp.points.length < def.points) d.temp.points.push({ ...pt });
      else d.temp.done = true;
    }
    if (def.points === 1) d.temp.done = true;
    if (d.temp.done) {
      const item = d.temp;
      delete item.done;
      d.temp = null;
      if (item.type === "text") {
        const text = prompt("Note text:", "");
        if (!text) {
          d.update();
          this.app.setTool("cursor");
          return;
        }
        item.text = text;
      }
      d.items.push(item);
      d.selected = item;
      this.app.saveDrawings(this.cfg.symbol, d.items);
      if (!this.app.settings.stayInDrawMode) this.app.setTool("cursor");
    }
    d.update();
  }

  deleteSelectedDrawing() {
    const d = this.drawings;
    if (!d.selected) return false;
    d.items = d.items.filter((x) => x !== d.selected);
    d.selected = null;
    d.update();
    this.app.saveDrawings(this.cfg.symbol, d.items);
    return true;
  }

  clearDrawings() {
    this.drawings.items = [];
    this.drawings.selected = null;
    this.drawings.temp = null;
    this.drawings.update();
    this.app.saveDrawings(this.cfg.symbol, []);
  }

  setInteractive(on) {
    this.chart.applyOptions({ handleScroll: on, handleScale: on });
    if (on && this.drawings.temp) {
      this.drawings.temp = null;
      this.drawings.update();
    }
  }

  // Put every price axis back on autoscale after it was dragged. Each pane keeps its own right
  // scale (and the volume histogram its own), so they all need the same nudge.
  resetScale() {
    const apply = (s) => {
      try {
        s?.applyOptions({ autoScale: true });
      } catch {
        /* no such scale on this pane */
      }
    };
    for (const pane of this.chart.panes()) {
      for (const id of [
        this.scaleSide(),
        ...(this.volume ? ["vol"] : []),
        ...this._overlayScaleIds,
      ]) {
        try {
          apply(pane.priceScale(id));
        } catch {
          /* that scale does not live on this pane */
        }
      }
    }
    apply(this.chart.priceScale(this.scaleSide()));
    if (this.volume) apply(this.chart.priceScale("vol"));
    this.cfg.scaleAuto = true;
    this.persistScale();
  }

  // ---------- price scale menu ----------
  // Which side the price axis sits on. Series are moved too, so the axis that is hidden has no
  // stray labels left behind.
  scaleSide() {
    return this.cfg.scaleSide === "left" ? "left" : "right";
  }

  // Regular / Percent / Indexed to 100 / Logarithmic. The toolbar's Log button still wins so the
  // two stay in step, and a comparison chart defaults to percent as before.
  scaleModeValue() {
    if (this.cfg.log) return LW.PriceScaleMode.Logarithmic;
    if (this.cfg.scaleMode === "indexed") return LW.PriceScaleMode.IndexedTo100;
    if (this.cfg.scaleMode === "percent") return LW.PriceScaleMode.Percentage;
    if (this.cfg.scaleMode === "regular") return LW.PriceScaleMode.Normal;
    return this.cfg.compare.length ? LW.PriceScaleMode.Percentage : LW.PriceScaleMode.Normal;
  }

  allSeries() {
    return [
      this.main,
      ...this.compareSeries.values(),
      ...[...this.indSeries.values()].flat(),
    ].filter(Boolean);
  }

  applyPriceScale() {
    const side = this.scaleSide();
    const mode = this.scaleModeValue();
    const invertScale = !!this.cfg.invertScale;
    try {
      this.chart.applyOptions({
        leftPriceScale: { visible: side === "left" },
        rightPriceScale: { visible: side === "right" },
      });
      // Every pane has its own pair of scales (price + oscillator), so set them all.
      for (const pane of this.chart.panes()) {
        try {
          pane.priceScale(side).applyOptions({ mode, invertScale });
        } catch {
          /* no such scale on this pane */
        }
      }
      this.chart.priceScale(side).applyOptions({ mode, invertScale });
      // New series default to the right axis, so move any that are on the wrong side. Checking
      // first keeps a normal render from touching every series on every tick. Indicator outputs
      // with their own overlay scale must keep that scale instead of being dragged to the axis.
      for (const s of this.allSeries()) {
        try {
          const id = s.options().priceScaleId;
          if (this._overlayScaleIds.has(id)) continue;
          if (id !== side) s.applyOptions({ priceScaleId: side });
        } catch {
          /* series went away mid-render */
        }
      }
    } catch {
      /* older chart engine */
    }
    this.refreshLegendPad();
  }

  // Keep the pane labels clear of the price axis. An axis that has only just been made visible has
  // no width until the engine lays it out, so fall back to a typical width and measure again on the
  // next frames. Also called when the chart is resized, where the axis width can change.
  refreshLegendPad(retries = 3) {
    let pad = 8;
    let measured = true;
    if (this.scaleSide() === "left") {
      try {
        pad = Math.round(this.chart.priceScale("left").width()) + 10;
      } catch {
        pad = 64;
        measured = false;
      }
    }
    if (pad !== this._legendPad) {
      this.el.style.setProperty("--legend-left", `${pad}px`);
      this._legendPad = pad;
    }
    if (!measured && retries > 0)
      requestAnimationFrame(() => this.refreshLegendPad(retries - 1));
  }

  persistScale() {
    this.app.persist();
    this.app.syncToolbar?.();
  }

  openScaleMenu(clientX, clientY) {
    this.closeScaleMenu();
    this.closeChartMenu();
    const side = this.scaleSide();
    let live = {};
    try {
      live = this.chart.priceScale(side).options();
    } catch {
      /* older chart engine */
    }
    const P = LW.PriceScaleMode;
    const auto = live.autoScale !== false;
    const invert = !!live.invertScale;
    const mode = live.mode ?? P.Normal;
    const tick = (on) => `<span class="tick">${on ? "✓" : ""}</span>`;
    const radio = (on) => `<span class="tick">${on ? "●" : ""}</span>`;
    // Percent is what a comparison chart uses by default, so show that as the active mode then.
    const regular = mode === P.Normal && (!this.cfg.compare.length || !!this.cfg.scaleMode);
    const percent = mode === P.Percentage;
    const indexed = mode === P.IndexedTo100;
    const log = mode === P.Logarithmic;
    const menu = document.createElement("div");
    menu.className = "scale-menu";
    menu.setAttribute("role", "menu");
    menu.innerHTML = `
      <button type="button" role="menuitem" data-sm="auto">${tick(auto)}Auto (fits data to screen)</button>
      <button type="button" role="menuitem" data-sm="invert">${tick(invert)}Invert scale</button>
      <div class="scale-sep"></div>
      <button type="button" role="menuitem" data-sm="regular">${radio(regular)}Regular</button>
      <button type="button" role="menuitem" data-sm="percent">${radio(percent)}Percent</button>
      <button type="button" role="menuitem" data-sm="indexed">${radio(indexed)}Indexed to 100</button>
      <button type="button" role="menuitem" data-sm="log">${radio(log)}Logarithmic</button>
      <div class="scale-sep"></div>
      <button type="button" role="menuitem" data-sm="side">${tick(false)}${side === "left" ? "Move scale to right" : "Move scale to left"}</button>
      <div class="scale-sep"></div>
      <button type="button" role="menuitem" data-sm="settings">${tick(false)}More settings…</button>`;
    menu.addEventListener("click", (e) => {
      const item = e.target.closest("[data-sm]");
      if (!item) return;
      this.onScaleMenuItem(item.dataset.sm, { auto, invert });
    });
    document.body.appendChild(menu);
    // Keep it on screen: the pointer is usually a few pixels from the right edge.
    const rect = menu.getBoundingClientRect();
    const x = Math.max(4, Math.min(clientX, window.innerWidth - rect.width - 4));
    const y = Math.max(4, Math.min(clientY, window.innerHeight - rect.height - 4));
    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;
    this._scaleMenu = menu;
    const away = (ev) => {
      if (!menu.contains(ev.target)) this.closeScaleMenu();
    };
    const key = (ev) => {
      if (ev.key === "Escape") this.closeScaleMenu();
    };
    // Deferred so the very click that opened the menu does not close it again.
    setTimeout(() => {
      document.addEventListener("pointerdown", away);
      document.addEventListener("keydown", key);
    }, 0);
    this._scaleMenuAway = away;
    this._scaleMenuKey = key;
  }

  closeScaleMenu() {
    if (this._scaleMenuAway) document.removeEventListener("pointerdown", this._scaleMenuAway);
    if (this._scaleMenuKey) document.removeEventListener("keydown", this._scaleMenuKey);
    this._scaleMenuAway = this._scaleMenuKey = null;
    this._scaleMenu?.remove();
    this._scaleMenu = null;
  }

  // ---------- chart menu ----------
  // Right-clicking the plot offers a manual data refresh. It is deliberately separate from the
  // price-axis menu: that one only changes how the scale is drawn, this one goes back to the data.
  openChartMenu(clientX, clientY) {
    this.closeScaleMenu();
    this.closeChartMenu();
    const menu = document.createElement("div");
    menu.className = "scale-menu";
    menu.setAttribute("role", "menu");
    menu.innerHTML = `<button type="button" role="menuitem" data-cm="refresh" title="Ask the provider for this symbol's bars again"><span class="tick">↻</span>Refresh data</button>`;
    menu.addEventListener("click", (e) => {
      if (!e.target.closest("[data-cm]")) return;
      this.closeChartMenu();
      this.refreshData();
    });
    document.body.appendChild(menu);
    const rect = menu.getBoundingClientRect();
    const x = Math.max(4, Math.min(clientX, window.innerWidth - rect.width - 4));
    const y = Math.max(4, Math.min(clientY, window.innerHeight - rect.height - 4));
    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;
    this._chartMenu = menu;
    const away = (ev) => {
      if (!menu.contains(ev.target)) this.closeChartMenu();
    };
    const key = (ev) => {
      if (ev.key === "Escape") this.closeChartMenu();
    };
    setTimeout(() => {
      document.addEventListener("pointerdown", away);
      document.addEventListener("keydown", key);
    }, 0);
    this._chartMenuAway = away;
    this._chartMenuKey = key;
  }

  closeChartMenu() {
    if (this._chartMenuAway)
      document.removeEventListener("pointerdown", this._chartMenuAway);
    if (this._chartMenuKey)
      document.removeEventListener("keydown", this._chartMenuKey);
    this._chartMenuAway = this._chartMenuKey = null;
    this._chartMenu?.remove();
    this._chartMenu = null;
  }

  // Re-fetch the current symbol/timeframe from the provider, skipping the server's short cache.
  // The bars are replaced wholesale (so a bad print goes away instead of living on as a merge
  // victim), and the viewport stays where the user was looking.
  async refreshData() {
    if (this._refreshing) return;
    this._refreshing = true;
    const token = this.loadToken;
    const symbol = this.cfg.symbol;
    try {
      const r = await api.candles(
        symbol,
        this.cfg.tf,
        this.app.settings.bars || 3000,
        null,
        this.cfg.adjust !== false,
        !!this.app.settings.extendedHours,
        true,
      );
      // A symbol or timeframe switch owns the chart now; this answer is for the old one.
      if (token !== this.loadToken || symbol !== this.cfg.symbol) return;
      this.cfg.symbol = r.symbol;
      this.provider = r.provider;
      this.notes = r.notes || [];
      this.events = r.events || [];
      this.bars = r.candles;
      // Higher-timeframe copies came from the same feed; let them be fetched again too.
      this.mtf = {};
      this.mtfLoading = {};
      await this.loadCompare();
      if (token !== this.loadToken) return;
      this.render(false);
      this.app.toast(
        `Refreshed ${ticker(r.symbol)} · ${this.cfg.tf} · ${r.candles.length} bars`,
      );
    } catch (e) {
      this.app.toast(`Couldn't refresh: ${esc(e.message)}`, "err");
    } finally {
      this._refreshing = false;
    }
  }

  onScaleMenuItem(item, live) {
    const side = this.scaleSide();
    this.closeScaleMenu();
    if (item === "auto") {
      const on = !live.auto;
      this.cfg.scaleAuto = on;
      for (const pane of this.chart.panes()) {
        try {
          pane.priceScale(side).applyOptions({ autoScale: on });
        } catch {
          /* no such scale */
        }
      }
      try {
        this.chart.priceScale(side).applyOptions({ autoScale: on });
      } catch {
        /* no such scale */
      }
      this.persistScale();
      this.app.toast(on ? "Price scale fits the data again" : "Price scale unlocked");
      return;
    }
    if (item === "invert") {
      this.cfg.invertScale = !live.invert;
    } else if (item === "side") {
      this.cfg.scaleSide = side === "left" ? "right" : "left";
    } else if (item === "settings") {
      this.app.openSettings();
      return;
    } else if (["regular", "percent", "indexed", "log"].includes(item)) {
      this.cfg.log = item === "log";
      this.cfg.scaleMode = item === "log" ? undefined : item;
    } else return;
    this.persistScale();
    this.render(false);
  }

  // ---------- live updates ----------
  startLive() {
    this.stopLive();
    if (this.replay || !this.bars.length) return;
    this.pollQuote();
    const ex = exchange(this.cfg.symbol);
    const wsTf = BINANCE_WS_TF[this.cfg.tf];
    if (ex === "BINANCE" && this.provider === "Binance" && wsTf)
      this.openSocket(ticker(this.cfg.symbol).toLowerCase(), wsTf, 0);
    else this.poll();
  }

  openSocket(sym, interval, hostIdx) {
    const hosts = [
      "wss://stream.binance.com:9443/ws/",
      "wss://data-stream.binance.vision/ws/",
    ];
    if (hostIdx >= hosts.length) return this.poll();
    let opened = false;
    const ws = new WebSocket(`${hosts[hostIdx]}${sym}@kline_${interval}`);
    this.ws = ws;
    ws.onopen = () => {
      opened = true;
      this.app.setStatus("ok");
    };
    ws.onmessage = (m) => {
      const k = JSON.parse(m.data).k;
      if (k)
        this.merge([
          {
            time: k.t / 1000,
            open: +k.o,
            high: +k.h,
            low: +k.l,
            close: +k.c,
            volume: +k.v,
          },
        ]);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (!opened) this.openSocket(sym, interval, hostIdx + 1);
      else this.liveTimer = setTimeout(() => this.startLive(), 3000);
    };
  }

  poll() {
    const kind = ["BINANCE", "COINBASE", "KRAKEN"].includes(
      exchange(this.cfg.symbol),
    )
      ? 3000
      : 10000;
    const tick = async () => {
      // stopLive() clears the timer but cannot cancel a request already in flight. Without this
      // check the old symbol's candles would be merged into the new symbol's series and the tick
      // would keep polling the symbol the chart no longer shows.
      const token = this.loadToken;
      try {
        const r = await api.candles(
          this.cfg.symbol,
          this.cfg.tf,
          5,
          null,
          this.cfg.adjust !== false,
          !!this.app.settings.extendedHours,
        );
        if (token !== this.loadToken) return;
        this.merge(r.candles);
      } catch {
        /* keep trying */
      }
      if (token !== this.loadToken) return;
      this.liveTimer = setTimeout(tick, kind);
    };
    this.liveTimer = setTimeout(tick, kind);
  }

  // Poll the latest quote so the legend can show a pre-market / after-hours price even when the
  // chart itself is a daily bar. US equities only; crypto trades around the clock.
  async pollQuote() {
    clearTimeout(this.quoteTimer);
    this.quoteTimer = null;
    if (this.replay || exchange(this.cfg.symbol) !== "US") {
      this.quote = null;
      this.applyQuoteLine();
      return;
    }
    const token = this.loadToken;
    const symbol = this.cfg.symbol;
    try {
      const q = (await api.quotes([symbol]))[symbol];
      // The chart may have moved to another symbol while the quote was in flight.
      if (token !== this.loadToken || symbol !== this.cfg.symbol) return;
      this.quote = q && !q.error ? q : null;
      this.updateLegend(this._legendIndex);
      this.applyQuoteLine();
    } catch {
      /* keep the last quote on screen and try again */
    }
    if (token !== this.loadToken) return;
    this.quoteTimer = setTimeout(() => this.pollQuote(), 10000);
  }

  stopLive() {
    clearTimeout(this.liveTimer);
    this.liveTimer = null;
    clearTimeout(this.quoteTimer);
    this.quoteTimer = null;
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      ws.close();
    }
  }

  merge(newBars) {
    if (!this.bars.length || this.replay) return;
    // Capture the viewport before touching the series: a tick may reveal the new bar but must
    // never shift what the user is looking at. Prefer the window we last asked for while the
    // engine is still applying it; after that, the engine's own range wins.
    const prevRange = this.viewRange();
    const prevN = this.shown.length;
    // Only intraday bars sit on a fixed clock grid. Weekly and monthly bars start on a weekday
    // and a month boundary, which are not multiples of their nominal length, so snapping those
    // would drag a new bar onto the previous one.
    const step = isIntraday(this.cfg.tf) ? parseTf(this.cfg.tf).seconds : 0;
    const { changed } = mergeBars(this.bars, newBars, step);
    if (!changed) return;
    const last = this.bars.at(-1);
    this.app.onPrice(this.cfg.symbol, last.close);
    const simple = [
      "candles",
      "hollow",
      "bars",
      "line",
      "linemarkers",
      "step",
      "area",
      "baseline",
      "columns",
    ].includes(this.cfg.type);
    if (!simple) {
      const now = Date.now();
      if (now - (this.mtfCheckedAt || 0) > 60000) {
        this.mtfCheckedAt = now;
        for (const [tf, h] of Object.entries(this.mtf || {})) if (now - h.at > 60000) this.loadMtf(tf);
      }
      if (now - (this.lastFull || 0) > 1500) {
        this.lastFull = now;
        this.render(false);
      }
      return;
    }
    this.shown = this.bars;
    // `times` must stay index-aligned with `shown`: indicators use times[i] as the x-coordinate
    // of bar i. A poll that appends several bars at once used to push only the last time, which
    // left holes and fed `undefined` to lightweight-charts (a thrown "time must be of type
    // isUTCTimestamp" that aborted the render and stranded the viewport).
    this.times = this.shown.map((b) => this.toChart(b.time));
    try {
      this.main.update(this.pointFor(last));
      this.volume?.update(this.volPoint(last));
    } catch {
      // An inconsistent series (usually an out-of-order time) cannot be patched incrementally:
      // rebuild it instead of leaving the chart stranded.
      this.render(false);
      return;
    }
    try {
      const now = Date.now();
      if (now - (this.mtfCheckedAt || 0) > 60000) {
        this.mtfCheckedAt = now;
        for (const [tf, h] of Object.entries(this.mtf || {})) if (now - h.at > 60000) this.loadMtf(tf);
      }
      if (now - (this.lastFull || 0) > 1500) {
        this.lastFull = now;
        this.renderIndicators();
        this.updateLegend();
      }
    } finally {
      this.restoreViewport(prevRange, prevN);
    }
  }

  // Keep a tick from moving the display: at the right edge follow the new bars by their own
  // width, otherwise put the viewport back exactly where the user left it.
  restoreViewport(prevRange, prevN) {
    const n = this.shown.length;
    if (!prevRange || !n) return;
    // A symbol switch that landed while this tick was in flight must not restore the old symbol's
    // window: if an edge reset is pending, the reset owns the viewport.
    if (this._pendingEdge) return;
    // At the live edge follow the new bars by their own width while keeping the user's own
    // right-hand offset; further back hold the window exactly. See followRange for the why.
    const next = followRange(prevRange, prevN, n);
    if (next) this.setViewRange(next);
  }

  // ---------- bar replay ----------
  startReplay(index) {
    this.stopLive();
    this.replay = {
      index: Math.max(1, Math.min(index, this.bars.length - 1)),
      playing: false,
      speed: 2,
    };
    let bar = this.el.querySelector(".replay-bar");
    if (!bar) {
      bar = document.createElement("div");
      bar.className = "replay-bar";
      bar.innerHTML = `<span class="hint">Replay</span>
        <button data-r="back" title="Step back">&#9664;&#9664;</button>
        <button data-r="play" title="Play / pause">&#9654;</button>
        <button data-r="fwd" title="Step forward">&#9654;&#9654;</button>
        <select data-r="speed" title="Speed"><option value="0.5">0.5x</option><option value="1">1x</option><option value="2" selected>2x</option><option value="5">5x</option><option value="10">10x</option></select>
        <button data-r="pick" title="Pick a new start bar">Jump to…</button>
        ${this.app.panes.length > 1 ? `<label class="hint" title="Replay every chart in the layout to the same moment"><input type="checkbox" data-r="sync" ${this.app.settings.syncReplay ? "checked" : ""}> All charts</label>` : ""}
        <button data-r="exit" title="Back to live">Exit</button>`;
      this.el.appendChild(bar);
      bar.addEventListener("click", (e) => {
        const r = e.target.closest("[data-r]")?.dataset.r;
        if (r === "back") this.replayStep(-1);
        if (r === "fwd") this.replayStep(1);
        if (r === "play") this.toggleReplay();
        if (r === "pick") this.app.setTool("replay-pick");
        if (r === "exit") this.stopReplay();
      });
      const sync = bar.querySelector('[data-r="sync"]');
      if (sync)
        sync.onchange = (e) => {
          this.app.settings.syncReplay = e.target.checked;
          this.app.persist();
          if (e.target.checked) this.app.onReplayStart?.(this);
          else this.app.onReplayStop?.(this, { keepSelf: true });
        };
      bar.querySelector('[data-r="speed"]').onchange = (e) => {
        this.replay.speed = Number(e.target.value);
        if (this.replay.playing) {
          this.toggleReplay();
          this.toggleReplay();
        }
      };
    }
    this.render(false);
    this.app.onReplayStart?.(this);
  }

  // Follow another chart's replay: show only the bars that had finished by `endTime`.
  replayTo(endTime) {
    const sec = parseTf(this.cfg.tf).seconds;
    let i = this.bars.length - 1;
    while (i > 0 && this.bars[i].time + sec > endTime) i--;
    if (!this.replay) {
      this.stopLive();
      this.replay = { index: i, playing: false, speed: 2, follower: true };
      this.el.querySelector(".replay-bar")?.remove();
      const tag = document.createElement("div");
      tag.className = "replay-bar follower";
      tag.innerHTML = '<span class="hint">Synced replay</span>';
      this.el.appendChild(tag);
    } else this.replay.index = i;
    this.render(false);
  }

  replayStep(dir) {
    if (!this.replay) return;
    const next = this.replay.index + dir;
    if (next < 1 || next >= this.bars.length) {
      if (this.replay.playing) this.toggleReplay();
      return;
    }
    this.replay.index = next;
    this.render(false);
    this.app.onReplayBar?.(this, this.bars[next]);
  }

  toggleReplay() {
    if (!this.replay) return;
    this.replay.playing = !this.replay.playing;
    clearInterval(this.replayTimer);
    if (this.replay.playing)
      this.replayTimer = setInterval(
        () => this.replayStep(1),
        1000 / this.replay.speed,
      );
    const btn = this.el.querySelector('[data-r="play"]');
    if (btn)
      btn.innerHTML = this.replay.playing ? "&#10074;&#10074;" : "&#9654;";
  }

  stopReplay() {
    clearInterval(this.replayTimer);
    const wasFollower = this.replay?.follower;
    this.replay = null;
    this.el.querySelector(".replay-bar")?.remove();
    this.render(true);
    this.startLive();
    if (!wasFollower) this.app.onReplayStop?.(this);
  }

  // ---------- export ----------
  screenshot() {
    const canvas = this.chart.takeScreenshot(true);
    const ctx = canvas.getContext("2d");
    ctx.font = "600 14px -apple-system, Segoe UI, Roboto, sans-serif";
    ctx.fillStyle = css("--text");
    ctx.fillText(`${ticker(this.cfg.symbol)} · ${this.cfg.tf}`, 12, 22);
    return canvas;
  }

  destroy() {
    this.stopLive();
    this.closeScaleMenu();
    this.closeChartMenu();
    clearInterval(this.replayTimer);
    if (this._legendRaf) cancelAnimationFrame(this._legendRaf);
    if (this._paneRestoreRaf) cancelAnimationFrame(this._paneRestoreRaf);
    this.chart.remove();
  }
}
