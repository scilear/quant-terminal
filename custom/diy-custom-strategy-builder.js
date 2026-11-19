// DIY Custom Strategy Builder [ZP] — single-file port for Quant Terminal.
//
// One bundled indicator: one leading indicator sets the signal, any number of confirmation
// filters must agree, and the result is printed as long/short markers (plus 1/0 series that
// the Strategy Tester can consume). Overlays (5 MAs, range filter, supertrend, half trend,
// Ichimoku, Bollinger, VWAP, PSAR, fractals, pivots) are included.
//
// Not ported, because a custom indicator can only return chart series, not arbitrary
// boxes/labels: the supply/demand POI boxes, fair-value gaps, liquidity zones, market
// session shading and Fibonacci retracement drawings. Everything signal-related is here.

const N = NaN;
const BOOL = ["On", "Off"];
const MA_TYPES = ["EMA", "SMA", "RMA", "WMA", "HMA", "VWMA"];

const LEADING = [
  "Range Filter",
  "Rational Quadratic Kernel (RQK)",
  "Supertrend",
  "Half Trend",
  "Ichimoku Cloud",
  "SuperIchi",
  "True Strength Indicator (TSI)",
  "Trend Direction Force Index (TDFI)",
  "Trendline Breakout",
  "Range Detector",
  "Heiken-Ashi Candlestick Oscillator",
  "Donchian Trend Ribbon",
  "Stochastic",
  "RSI",
  "Rate of Change (ROC)",
  "VWAP",
  "CCI",
  "2 EMA Cross",
  "3 EMA Cross",
  "B-Xtrender",
  "Bull Bear Power Trend",
  "Detrended Price Oscillator (DPO)",
  "BB Oscillator",
  "Chandelier Exit",
  "DMI (Adx)",
  "Parabolic SAR (PSAR)",
  "MACD",
  "SSL Channel",
  "Waddah Attar Explosion",
  "Chaikin Money Flow",
  "Vortex Index",
  "Schaff Trend Cycle (STC)",
  "Awesome Oscillator",
  "Volatility Oscillator",
  "Wolfpack Id",
  "QQE Mod",
  "Hull Suite",
];

const sel = (key, label, options, dflt) => ({
  key,
  label,
  type: "select",
  options,
  default: dflt,
});
const on = (key, label, dflt = "Off") => sel(key, label, BOOL, dflt);
const int = (key, label, dflt, min = 1) => ({
  key,
  label,
  type: "int",
  default: dflt,
  min,
});
const flt = (key, label, dflt, min) => ({
  key,
  label,
  type: "float",
  default: dflt,
  ...(min === undefined ? {} : { min }),
});

const inputs = [
  sel("lead", "Signal · Leading indicator", LEADING, "Range Filter"),
  int("expiry", "Signal · Expiry candles", 3),
  on("alternate", "Signal · Alternate long/short", "On"),
  on("showSignals", "Signal · Show markers", "On"),

  // --- 5 moving averages (Pine defaults: 5, 13, 20 off, 50, 200) ---
  ...["1", "2", "3", "4", "5"].flatMap((k, idx) => [
    on(`ma${k}On`, `MA ${k} · Show`, idx === 2 ? "Off" : "On"),
    int(`ma${k}Len`, `MA ${k} · Length`, [5, 13, 20, 50, 200][idx]),
    sel(`ma${k}Type`, `MA ${k} · Type`, MA_TYPES, "EMA"),
  ]),

  // --- overlays ---
  on("showRF", "Overlay · Range filter line", "On"),
  sel("rfType", "Overlay · Range filter type", ["Default", "DW"], "Default"),
  int("rfPeriod", "Overlay · RF period", 100),
  flt("rfMult", "Overlay · RF multiplier", 3, 0.1),
  int("rfSmooth", "Overlay · RF smoothing", 27),

  on("showST", "Overlay · Supertrend", "Off"),
  int("stAtr", "Overlay · Supertrend ATR", 10),
  flt("stFactor", "Overlay · Supertrend factor", 3, 0.1),

  on("showHT", "Overlay · Half trend", "Off"),
  int("htAmp", "Overlay · Half trend amplitude", 2),
  int("htDev", "Overlay · Half trend deviation", 2),

  on("showIchi", "Overlay · Ichimoku", "Off"),
  int("ichiConv", "Overlay · Ichimoku conversion", 9),
  int("ichiBase", "Overlay · Ichimoku base", 26),
  int("ichiSpanB", "Overlay · Ichimoku span B", 52),
  int("ichiDisp", "Overlay · Ichimoku displacement", 26),

  on("showBB", "Overlay · Bollinger bands", "Off"),
  int("bbLen", "Overlay · BB length", 20),
  flt("bbMult", "Overlay · BB std dev", 2, 0.001),

  on("showVWAP", "Overlay · VWAP bands", "Off"),
  on("showPSAR", "Overlay · Parabolic SAR", "Off"),
  flt("psarStart", "Overlay · PSAR start", 0.02),
  flt("psarInc", "Overlay · PSAR increment", 0.02),
  flt("psarMax", "Overlay · PSAR max", 0.2),

  on("showFractals", "Overlay · Williams fractals", "Off"),
  int("fractalN", "Overlay · Fractal periods", 2, 2),
  on("showPivots", "Overlay · Daily pivot levels", "Off"),

  // --- confirmations ---
  on("cEma", "Filter · EMA"),
  int("cEmaLen", "Filter · EMA length", 200),
  on("c2ma", "Filter · 2 EMA cross"),
  int("c2fast", "Filter · 2 EMA fast", 50),
  int("c2slow", "Filter · 2 EMA slow", 200),
  on("c3ma", "Filter · 3 EMA cross"),
  int("c3a", "Filter · 3 EMA fast", 9),
  int("c3b", "Filter · 3 EMA mid", 21),
  int("c3c", "Filter · 3 EMA slow", 55),
  on("cRf", "Filter · Range filter"),
  on("cRqk", "Filter · RQK", "On"),
  on("cSt", "Filter · Supertrend"),
  on("cHt", "Filter · Half trend"),
  on("cDonchian", "Filter · Donchian ribbon"),
  on("cRoc", "Filter · Rate of change"),
  on("cTsi", "Filter · TSI"),
  sel("tsiType", "Filter · TSI mode", ["Signal Cross", "Zero line cross"], "Signal Cross"),
  on("cTdfi", "Filter · TDFI"),
  on("cMd", "Filter · McGinley dynamic"),
  on("cDpo", "Filter · Detrended price oscillator"),
  on("cIchi", "Filter · Ichimoku"),
  on("cSuperIchi", "Filter · SuperIchi"),
  on("cTb", "Filter · Trendline breakout"),
  on("cRd", "Filter · Range detector"),
  on("cHacolt", "Filter · Heiken-Ashi oscillator"),
  on("cDonch", "Filter · Donchian trend"),
  on("cBx", "Filter · B-Xtrender"),
  sel("bxType", "Filter · B-Xtrender mode", ["Short and Long term trend", "Short Term trend"], "Short and Long term trend"),
  on("cBbpt", "Filter · Bull bear power trend"),
  sel("bbptType", "Filter · BBPT mode", ["Follow Trend", "Without Trend"], "Follow Trend"),
  on("cVwap", "Filter · VWAP"),
  on("cBbosc", "Filter · BB oscillator"),
  sel("bbType", "Filter · BB oscillator mode", ["Entering Lower/Upper Band", "Exiting Lower/Upper Band"], "Entering Lower/Upper Band"),
  on("cCe", "Filter · Chandelier exit"),
  on("cCci", "Filter · CCI"),
  on("cAo", "Filter · Awesome oscillator"),
  sel("aoType", "Filter · AO mode", ["Zero Line Cross", "AC Zero Line Cross", "AC Momentum Bar"], "Zero Line Cross"),
  on("cAdx", "Filter · DMI / ADX"),
  sel("adxType", "Filter · ADX mode", ["Adx & +Di -Di", "Adx Only", "Advance"], "Adx & +Di -Di"),
  on("cSar", "Filter · Parabolic SAR"),
  on("cWae", "Filter · Waddah Attar explosion"),
  on("cVo", "Filter · Volatility oscillator"),
  on("cCi", "Filter · Choppiness index"),
  flt("ciLimit", "Filter · Choppiness limit", 61.8),
  on("cDv", "Filter · Damiani volatmeter"),
  sel("dvType", "Filter · Damiani mode", ["Simple", "Threshold", "10p Difference"], "Simple"),
  on("cStoch", "Filter · Stochastic"),
  sel("stochType", "Filter · Stochastic mode", ["CrossOver", "CrossOver in OB & OS levels", "%K above/below %D"], "CrossOver"),
  on("cRsi", "Filter · RSI"),
  sel("rsiType", "Filter · RSI mode", ["RSI MA Cross", "RSI Exits OB/OS zones", "RSI Level"], "RSI MA Cross"),
  int("rsiLevel", "Filter · RSI mid line", 50),
  on("cRsima", "Filter · RSI MA direction"),
  on("cMacd", "Filter · MACD"),
  sel("macdType", "Filter · MACD mode", ["MACD Crossover", "Zero line crossover"], "MACD Crossover"),
  on("cSsl", "Filter · SSL channel"),
  on("cStc", "Filter · Schaff trend cycle"),
  on("cChaikin", "Filter · Chaikin money flow"),
  on("cVol", "Filter · Volume"),
  sel("volType", "Filter · Volume mode", ["volume above MA", "Simple", "Delta"], "volume above MA"),
  on("cWolf", "Filter · Wolfpack ID"),
  on("cQqe", "Filter · QQE Mod"),
  sel("qqeType", "Filter · QQE mode", ["Line", "Bar", "Line & Bar"], "Line"),
  on("cHull", "Filter · Hull suite"),
  on("cVi", "Filter · Vortex index"),
  sel("viType", "Filter · Vortex mode", ["Simple", "Advance"], "Simple"),
];

const MA_COLORS = ["#fede4a", "#fd5457", "#00ffff", "#2962ff", "#ffffff"];
const outLine = (key, label, color, extra = {}) => ({
  key,
  label,
  kind: "line",
  color,
  ...extra,
});

export default {
  name: "DIY Custom Strategy Builder",
  shortname: "DIY Builder [ZP]",
  overlay: true,
  inputs,
  outputs: [
    outLine("ma1", "MA 1", MA_COLORS[0], { lineWidth: 2 }),
    outLine("ma2", "MA 2", MA_COLORS[1], { lineWidth: 2 }),
    outLine("ma3", "MA 3", MA_COLORS[2], { lineWidth: 2 }),
    outLine("ma4", "MA 4", MA_COLORS[3], { lineWidth: 2 }),
    outLine("ma5", "MA 5", MA_COLORS[4], { lineWidth: 2 }),
    outLine("rf", "Range Filter", "#00e676", { lineWidth: 2 }),
    outLine("stUp", "Supertrend up", "#26a69a", { lineWidth: 2 }),
    outLine("stDn", "Supertrend down", "#ef5350", { lineWidth: 2 }),
    outLine("ht", "Half trend", "#2962ff", { lineWidth: 2 }),
    outLine("tenkan", "Ichimoku conversion", "#2962ff"),
    outLine("kijun", "Ichimoku base", "#b71c1c"),
    outLine("spanA", "Ichimoku span A", "#a5d6a7"),
    outLine("spanB", "Ichimoku span B", "#ef9a9a"),
    outLine("bbBasis", "BB basis", "#ff6d00"),
    outLine("bbUpper", "BB upper", "#2962ff"),
    outLine("bbLower", "BB lower", "#2962ff"),
    outLine("vwap", "VWAP", "#2962ff", { lineWidth: 2 }),
    outLine("vwapUpper", "VWAP upper", "#90caf9"),
    outLine("vwapLower", "VWAP lower", "#90caf9"),
    outLine("psar", "Parabolic SAR", "#2962ff", { dots: true }),
    outLine("pivotP", "Pivot", "#fb8c00"),
    outLine("pivotR1", "Pivot R1", "#fb8c00"),
    outLine("pivotS1", "Pivot S1", "#fb8c00"),
  ],
  // Default fills: Ichimoku cloud (two-tone) and the band envelopes.
  zones: [
    { from: "spanA", to: "spanB", color: "#26a69a", color2: "#ef5350", split: true, opacity: 0.16 },
    { from: "bbUpper", to: "bbLower", color: "#2962ff", opacity: 0.07 },
    { from: "vwapUpper", to: "vwapLower", color: "#2962ff", opacity: 0.06 },
  ],
  calc,
};

function calc(bars, p, ta) {
  const n = bars.length;
  const num = (v) => typeof v === "number" && Number.isFinite(v);
  const onOff = (v) => v === true || v === "On" || v === 1 || v === "1";

  const close = ta.source(bars, "close");
  const open = ta.source(bars, "open");
  const high = ta.source(bars, "high");
  const low = ta.source(bars, "low");
  const vol = ta.source(bars, "volume");
  const hl2 = ta.source(bars, "hl2");
  const hlc3 = ta.source(bars, "hlc3");
  const trSrc = ta.tr(bars);
  const Z = () => new Array(n).fill(N);
  const shift = (a, k = 1) => a.map((_, i) => (i >= k ? a[i - k] : N));
  const absArr = (a) => a.map((v) => (num(v) ? Math.abs(v) : N));
  const max0 = (a) => a.map((v) => (num(v) ? Math.max(v, 0) : N));
  const min0 = (a) => a.map((v) => (num(v) ? Math.min(v, 0) : N));

  // Pine's ta.ema seeds with the SMA of the first n values; the builder's Cond_EMA starts at
  // the first sample instead. Both are used by the original script, so keep both.
  const ema1 = (x, len) => {
    const a = 2 / (len + 1);
    let prev = N;
    return x.map((v) => {
      if (!num(v)) return prev;
      prev = num(prev) ? prev + (v - prev) * a : v;
      return prev;
    });
  };
  const smaOf = (x, len) => ta.sma(x, len);
  const stdevP = (x, len) => {
    const m = smaOf(x, len);
    const m2 = smaOf(x.map((v) => (num(v) ? v * v : N)), len);
    return m.map((v, i) => (num(v) && num(m2[i]) ? Math.sqrt(Math.max(0, m2[i] - v * v)) : N));
  };
  const maOf = (x, len, type) => {
    switch (type) {
      case "SMA":
        return ta.sma(x, len);
      case "RMA":
        return ta.rma(x, len);
      case "WMA":
        return ta.wma(x, len);
      case "HMA":
        return ta.hma(x, Math.max(2, len));
      case "VWMA":
        return ta.vwma(x, vol, len);
      case "BB":
        return ta.sma(x, len);
      default:
        return ta.ema(x, len);
    }
  };
  const crossUp = ta.crossover;
  const crossDn = ta.crossunder;
  const chg = ta.change(close);

  const safe = (fn, fallback = {}) => {
    try {
      return fn();
    } catch {
      return fallback;
    }
  };

  // ------------------------------------------------------------------ primitives
  const stochOf = (src, len) => {
    const hh = ta.highest(src, len);
    const ll = ta.lowest(src, len);
    return src.map((v, i) =>
      num(hh[i]) && num(ll[i]) && hh[i] !== ll[i] ? ((v - ll[i]) / (hh[i] - ll[i])) * 100 : N,
    );
  };
  const rsiOf = (src, len) => {
    const ch = ta.change(src);
    const up = ta.rma(ch.map((v) => (num(v) ? Math.max(v, 0) : N)), len);
    const dn = ta.rma(ch.map((v) => (num(v) ? Math.max(-v, 0) : N)), len);
    return up.map((u, i) => (!num(u) || !num(dn[i]) ? N : dn[i] === 0 ? (u === 0 ? 50 : 100) : 100 - 100 / (1 + u / dn[i])));
  };
  const temaOf = (src, len) => {
    const e1 = ta.ema(src, len);
    const e2 = ta.ema(e1, len);
    const e3 = ta.ema(e2, len);
    return e1.map((v, i) => (num(v) && num(e2[i]) && num(e3[i]) ? 3 * v - 3 * e2[i] + e3[i] : N));
  };
  const hmaRaw = (src, len) => ta.hma(src, Math.max(1, len));
  const pivotHigh = (src, left, right) => {
    const out = Z();
    for (let i = left; i < n; i++) {
      const c = i - left;
      if (c - left < 0 || c + right >= n) continue;
      let ok = true;
      for (let j = c - left; j <= c + right; j++) if (src[j] > src[c]) ok = false;
      if (ok) out[i] = src[c];
    }
    return out;
  };
  const pivotLow = (src, left, right) => {
    const out = Z();
    for (let i = left; i < n; i++) {
      const c = i - left;
      if (c - left < 0 || c + right >= n) continue;
      let ok = true;
      for (let j = c - left; j <= c + right; j++) if (src[j] < src[c]) ok = false;
      if (ok) out[i] = src[c];
    }
    return out;
  };
  const dirOf = (a) => a.map((v, i) => (i ? (v > a[i - 1] ? 1 : v < a[i - 1] ? -1 : 0) : 0));
  const trueRange = trSrc;

  // ------------------------------------------------------------------ range filter (both types)
  function rangeFilterDefault() {
    const src = close;
    const per = Math.max(1, p.rfPeriod);
    const avrng = ta.ema(absArr(ta.change(src)), per);
    const smrng = ta.ema(avrng, per * 2 - 1).map((v) => (num(v) ? v * p.rfMult : N));
    const filt = Z();
    for (let i = 0; i < n; i++) {
      const prev = i ? filt[i - 1] : N;
      const r = smrng[i];
      const x = src[i];
      if (!num(x) || !num(r)) {
        filt[i] = num(prev) ? prev : x;
        continue;
      }
      filt[i] = num(prev) ? (x > prev ? (x - r < prev ? prev : x - r) : x + r > prev ? prev : x + r) : x;
    }
    const up = Z();
    const dn = Z();
    for (let i = 0; i < n; i++) {
      const prevU = i ? up[i - 1] : 0;
      const prevD = i ? dn[i - 1] : 0;
      up[i] = filt[i] > (i ? filt[i - 1] : N) ? prevU + 1 : filt[i] < (i ? filt[i - 1] : N) ? 0 : prevU;
      dn[i] = filt[i] < (i ? filt[i - 1] : N) ? prevD + 1 : filt[i] > (i ? filt[i - 1] : N) ? 0 : prevD;
    }
    const long = close.map((v, i) => v > filt[i] && up[i] > 0);
    const short = close.map((v, i) => v < filt[i] && dn[i] > 0);
    return { filt, long, short };
  }

  function rangeFilterDW() {
    const h = close;
    const l = close;
    const x = close;
    const qty = 2.618;
    const nAtr = 14;
    const atrE = ema1(trueRange, nAtr);
    const ac = ema1(absArr(ta.change(x)), nAtr);
    const sd = stdevP(x, nAtr);
    const rngq = ac.map((v) => (num(v) ? qty * v : N));
    const smooth = ema1(rngq, p.rfSmooth);
    const out = Z();
    let cur = N;
    for (let i = 0; i < n; i++) {
      const base = num(cur) ? cur : (h[i] + l[i]) / 2;
      let v = base;
      const r = smooth[i];
      if (num(r)) {
        if (h[i] - r > v) v = h[i] - r;
        if (l[i] + r < v) v = l[i] + r;
      }
      cur = v;
      out[i] = v;
    }
    const dir = dirOf(out);
    return {
      filt: out,
      long: dir.map((d) => d === 1),
      short: dir.map((d) => d === -1),
      atr: atrE,
      sd,
    };
  }

  // ------------------------------------------------------------------ supertrend / half trend
  function supertrend() {
    const a = ta.atr(bars, p.stAtr);
    const st = Z();
    const dir = Z();
    let prevUp = N;
    let prevLo = N;
    let prevSt = N;
    for (let i = 0; i < n; i++) {
      const mid = hl2[i];
      if (!num(a[i]) || !num(mid)) continue;
      let upper = mid + p.stFactor * a[i];
      let lower = mid - p.stFactor * a[i];
      const pc = i ? close[i - 1] : N;
      if (num(prevLo)) lower = lower > prevLo || pc < prevLo ? lower : prevLo;
      if (num(prevUp)) upper = upper < prevUp || pc > prevUp ? upper : prevUp;
      let d;
      if (!num(prevSt)) d = 1;
      else if (prevSt === prevUp) d = close[i] > upper ? -1 : 1;
      else d = close[i] < lower ? 1 : -1;
      st[i] = d === -1 ? lower : upper;
      dir[i] = d;
      prevUp = upper;
      prevLo = lower;
      prevSt = st[i];
    }
    return { st, dir, long: dir.map((d) => d === -1), short: dir.map((d) => d === 1) };
  }

  function halfTrend() {
    const amp = Math.max(1, p.htAmp);
    const atr2 = ta.atr(bars, 100).map((v) => v / 2);
    const dev = p.htDev;
    const out = Z();
    let trend = 0;
    let nextTrend = 0;
    let maxLow = N;
    let minHigh = N;
    let up = N;
    let down = N;
    const hiMa = ta.sma(high, amp);
    const loMa = ta.sma(low, amp);
    for (let i = 0; i < n; i++) {
      if (!num(hiMa[i]) || !num(loMa[i]) || !num(atr2[i])) continue;
      let ho = 0;
      for (let j = 1; j < amp; j++) if (i - j >= 0 && high[i - j] > high[i - ho]) ho = j;
      let lo = 0;
      for (let j = 1; j < amp; j++) if (i - j >= 0 && low[i - j] < low[i - lo]) lo = j;
      const highPrice = high[i - ho];
      const lowPrice = low[i - lo];
      if (!num(maxLow)) maxLow = low[i];
      if (!num(minHigh)) minHigh = high[i];
      if (nextTrend === 1) {
        maxLow = Math.max(lowPrice, maxLow);
        if (hiMa[i] < maxLow && close[i] < (i ? low[i - 1] : low[i])) {
          trend = 1;
          nextTrend = 0;
          minHigh = highPrice;
        }
      } else {
        minHigh = Math.min(highPrice, minHigh);
        if (loMa[i] > minHigh && close[i] > (i ? high[i - 1] : high[i])) {
          trend = 0;
          nextTrend = 1;
          maxLow = lowPrice;
        }
      }
      if (trend === 0) {
        const prevTrend = i ? dirMarker[i - 1] : N;
        if (num(prevTrend) && prevTrend !== 0) up = num(down) ? down : out[i - 1];
        else up = num(up) ? Math.max(maxLow, up) : maxLow;
        out[i] = up;
      } else {
        const prevTrend = i ? dirMarker[i - 1] : N;
        if (num(prevTrend) && prevTrend !== 1) down = num(up) ? up : out[i - 1];
        else down = num(down) ? Math.min(minHigh, down) : minHigh;
        out[i] = down;
      }
      dirMarker[i] = trend;
    }
    const d = new Array(n).fill(N);
    for (let i = 0; i < n; i++) d[i] = dirMarker[i];
    return { value: out, long: d.map((v) => v === 0), short: d.map((v) => v === 1) };
  }
  const dirMarker = Z();

  // ------------------------------------------------------------------ Ichimoku / SuperIchi
  function midLine(len) {
    const hh = ta.highest(high, len);
    const ll = ta.lowest(low, len);
    return hh.map((v, i) => (num(v) && num(ll[i]) ? (v + ll[i]) / 2 : N));
  }
  function ichimoku() {
    const conv = midLine(p.ichiConv);
    const base = midLine(p.ichiBase);
    const spanA0 = conv.map((v, i) => (num(v) && num(base[i]) ? (v + base[i]) / 2 : N));
    const spanB = midLine(p.ichiSpanB);
    const d = Math.max(0, p.ichiDisp - 1);
    const leadA = spanA0.map((_, i) => (i + d < n ? spanA0[i] : spanA0[i]));
    const leadB = spanB;
    const fwdA = Z();
    const fwdB = Z();
    for (let i = 0; i < n; i++) {
      if (i + d < n) {
        fwdA[i + d] = spanA0[i];
        fwdB[i + d] = spanB[i];
      }
    }
    const chikou = shift(close, 25);
    const long = close.map((v, i) => {
      const la = i >= d ? leadA[i - d] : N;
      const lb = i >= d ? leadB[i - d] : N;
      return conv[i] > base[i] && la > lb && v > la && v > lb;
    });
    const short = close.map((v, i) => {
      const la = i >= d ? leadA[i - d] : N;
      const lb = i >= d ? leadB[i - d] : N;
      return conv[i] < base[i] && la < lb && v < la && v < lb;
    });
    return { conv, base, spanA: fwdA, spanB: fwdB, long, short };
  }
  function superIchi() {
    const avgFn = (len, mult) => {
      const a = ta.atr(bars, len).map((v) => v * mult);
      const out = Z();
      let upper = N;
      let lower = N;
      let os = 0;
      let mx = N;
      let mn = N;
      for (let i = 0; i < n; i++) {
        const upv = hl2[i] + a[i];
        const dnv = hl2[i] - a[i];
        if (!num(upv) || !num(dnv)) continue;
        if (!num(upper)) {
          upper = upv;
          lower = dnv;
        } else {
          upper = close[i - 1] < upper ? Math.min(upv, upper) : upv;
          lower = close[i - 1] > lower ? Math.max(dnv, lower) : dnv;
        }
        os = close[i] > upper ? 1 : close[i] < lower ? 0 : os;
        const spt = os === 1 ? lower : upper;
        const sptPrev = i ? (osPrev[i - 1] === 1 ? lowerPrev[i - 1] : upperPrev[i - 1]) : N;
        const crossed =
          i > 0 && ((close[i] > spt && close[i - 1] <= sptPrev) || (close[i] < spt && close[i - 1] >= sptPrev));
        mx = crossed ? Math.max(close[i], num(mx) ? mx : close[i]) : os === 1 ? Math.max(close[i], num(mx) ? mx : close[i]) : spt;
        mn = crossed ? Math.min(close[i], num(mn) ? mn : close[i]) : os === 0 ? Math.min(close[i], num(mn) ? mn : close[i]) : spt;
        osPrev[i] = os;
        upperPrev[i] = upper;
        lowerPrev[i] = lower;
        out[i] = num(mx) && num(mn) ? (mx + mn) / 2 : N;
      }
      return out;
    };
    const osPrev = Z();
    const upperPrev = Z();
    const lowerPrev = Z();
    const tenkan = avgFn(9, 2);
    const kijun = avgFn(26, 4);
    const spanB = avgFn(52, 6);
    const d = Math.max(0, p.ichiDisp - 1);
    const senkouA = tenkan.map((v, i) => (num(v) && num(kijun[i]) ? (v + kijun[i]) / 2 : N));
    const long = close.map((v, i) => {
      const sa = i >= d ? senkouA[i - d] : N;
      const sb = i >= d ? spanB[i - d] : N;
      return tenkan[i] > kijun[i] && senkouA[i] > spanB[i] && v > sa && v > sb;
    });
    const short = close.map((v, i) => {
      const sa = i >= d ? senkouA[i - d] : N;
      const sb = i >= d ? spanB[i - d] : N;
      return tenkan[i] < kijun[i] && senkouA[i] < spanB[i] && v < sa && v < sb;
    });
    return { long, short };
  }

  // ------------------------------------------------------------------ RQK
  function rqk() {
    const src = close;
    const h2 = 8;
    const rw = 8;
    const x0 = 25;
    const lag = 2;
    const kern = (s, win) => {
      const out = Z();
      for (let i = 0; i < n; i++) {
        const size = Math.min(i + 1, Math.max(3, win * 3));
        let cw = 0;
        let cwt = 0;
        for (let j = 0; j < size; j++) {
          const y = s[i - j];
          if (!num(y)) continue;
          const w = Math.pow(1 + (j * j) / (win * win * 2 * rw), -rw);
          cw += y * w;
          cwt += w;
        }
        out[i] = cwt ? cw / cwt : N;
      }
      return out;
    };
    const y1 = kern(src, h2);
    const y2 = kern(src, h2 - lag);
    return {
      long: y1.map((v, i) => (i > 2 && num(v) && num(y1[i - 1]) ? v > y1[i - 1] : false)),
      short: y1.map((v, i) => (i > 2 && num(v) && num(y1[i - 1]) ? v < y1[i - 1] : false)),
      up: y1.map((v, i) => (i > 2 && num(v) && num(y1[i - 1]) ? v > y1[i - 1] : false)),
      down: y1.map((v, i) => (i > 2 && num(v) && num(y1[i - 1]) ? v < y1[i - 1] : false)),
      y1,
      y2,
      x0,
    };
  }

  // ------------------------------------------------------------------ oscillators
  function tsi() {
    const pc = ta.change(close);
    const ds = (src, a, b) => ta.ema(ta.ema(src, a), b);
    const numE = ds(pc, 25, 13);
    const denE = ds(absArr(pc), 25, 13);
    const value = numE.map((v, i) => (num(v) && num(denE[i]) && denE[i] !== 0 ? (100 * v) / denE[i] : N));
    const signal = ta.ema(value, 13);
    const long = value.map((v, i) =>
      p.tsiType === "Zero line cross" ? v > signal[i] && v > 0 : v > signal[i],
    );
    const short = value.map((v, i) =>
      p.tsiType === "Zero line cross" ? v < signal[i] && v < 0 : v < signal[i],
    );
    return { value, signal, long, short };
  }

  function tdfi() {
    const len = 13;
    const mode = (src, l, kind) => {
      switch (kind) {
        case "wma":
          return ta.wma(src, l);
        case "swma":
          return ta.wma(src, 4);
        case "vwma":
          return ta.vwma(src, vol, l);
        case "hull":
          return ta.wma(
            ta.wma(src, Math.max(1, Math.floor(l / 2))).map((v, i) => 2 * v - ta.wma(src, l)[i]),
            Math.max(1, Math.round(Math.sqrt(l))),
          );
        case "tema":
          return temaOf(src, l);
        default:
          return ta.ema(src, l);
      }
    };
    const price = close.map((v) => v * 1000);
    const mma = mode(price, 13, "ema");
    const smma = mode(mma, 13, "ema");
    const divma = absArr(mma.map((v, i) => (num(v) && num(smma[i]) ? v - smma[i] : N)));
    const aver = mma.map((v, i) => {
      if (i < 1 || !num(v) || !num(mma[i - 1]) || !num(smma[i]) || !num(smma[i - 1])) return N;
      return (v - mma[i - 1] + (smma[i] - smma[i - 1])) / 2;
    });
    const tdf = divma.map((v, i) => (num(v) && num(aver[i]) ? v * Math.pow(aver[i], 3) : N));
    const hi = ta.highest(absArr(tdf), Math.max(1, 13 * 3));
    const value = tdf.map((v, i) => (num(v) && num(hi[i]) && hi[i] !== 0 ? v / hi[i] : N));
    return {
      value,
      long: value.map((v) => v > 0.05),
      short: value.map((v) => v < -0.05),
    };
  }

  function trendlineBreakout() {
    const len = 14;
    const slopeBase = ta.atr(bars, len).map((v) => (num(v) ? (v / len) * 1 : N));
    const ph = pivotHigh(high, len, len);
    const pl = pivotLow(low, len, len);
    const upper = Z();
    const lower = Z();
    const upos = Z();
    const dnos = Z();
    let slopePh = 0;
    let slopePl = 0;
    let u = 0;
    let l = 0;
    let pu = 0;
    let pd = 0;
    for (let i = 0; i < n; i++) {
      const sl = slopeBase[i];
      if (!num(sl)) continue;
      slopePh = num(ph[i]) ? sl : slopePh;
      slopePl = num(pl[i]) ? sl : slopePl;
      u = num(ph[i]) ? ph[i] : u - slopePh;
      l = num(pl[i]) ? pl[i] : l + slopePl;
      const prevU = i ? upos[i - 1] : 0;
      const prevD = i ? dnos[i - 1] : 0;
      pu = num(ph[i]) ? 0 : close[i] > u - slopePh * len ? 1 : pu;
      pd = num(pl[i]) ? 0 : close[i] < l + slopePl * len ? 1 : pd;
      upper[i] = u;
      lower[i] = l;
      upos[i] = pu;
      dnos[i] = pd;
    }
    const buy = upos.map((v, i) => i > 0 && v > upos[i - 1]);
    const sell = dnos.map((v, i) => i > 0 && v > dnos[i - 1]);
    return { upper, lower, long: buy, short: sell };
  }

  function rangeDetector() {
    const len = 20;
    const mult = 1;
    const atrLen = 500;
    const a = ta.atr(bars, atrLen).map((v) => (num(v) ? v * mult : N));
    const ma = ta.sma(close, len);
    const maxOut = Z();
    const minOut = Z();
    let mx = N;
    let mn = N;
    let prevCount = N;
    for (let i = 0; i < n; i++) {
      if (!num(ma[i]) || !num(a[i])) continue;
      let count = 0;
      for (let j = 0; j < len && i - j >= 0; j++) {
        if (num(ma[i - j]) && num(a[i - j]) && Math.abs(close[i - j] - ma[i - j]) > a[i - j]) count++;
      }
      if (count === 0 && count !== prevCount) {
        mx = ma[i] + a[i];
        mn = ma[i] - a[i];
      }
      prevCount = count;
      maxOut[i] = mx;
      minOut[i] = mn;
    }
    return {
      upper: maxOut,
      lower: minOut,
      long: close.map((v, i) => num(maxOut[i]) && v > maxOut[i]),
      short: close.map((v, i) => num(minOut[i]) && v < minOut[i]),
    };
  }

  function hacolt() {
    const len = 55;
    const emaLen = 60;
    const haOpen = Z();
    const haClose = Z();
    for (let i = 0; i < n; i++) {
      haOpen[i] = i && num(haOpen[i - 1]) ? (haOpen[i - 1] + hl2[i]) / 2 : hl2[i] / 2;
      haClose[i] = (haOpen[i] + Math.max(high[i], haOpen[i]) + Math.min(low[i], haOpen[i]) + hl2[i]) / 4;
    }
    const tha = temaOf(haClose, len);
    const thl = temaOf(hl2, len);
    const tha2 = temaOf(tha, len);
    const thl2 = temaOf(thl, len);
    const haSmooth = tha.map((v, i) => (num(v) ? 2 * v - tha2[i] : N));
    const hl2Smooth = thl.map((v, i) => (num(v) ? 2 * v - thl2[i] : N));
    const ema60 = ta.ema(close, emaLen);
    const shortCandle = close.map((v, i) => Math.abs(v - open[i]) < (high[i] - low[i]) * 1.1);
    const keepn1 = close.map((v, i) => {
      const hc = haClose[i];
      const ho = haOpen[i];
      const phc = i ? haClose[i - 1] : N;
      const pho = i ? haOpen[i - 1] : N;
      return (hc >= ho && phc >= pho) || v >= hc || high[i] > (i ? high[i - 1] : -Infinity) || low[i] > (i ? low[i - 1] : -Infinity) || hl2Smooth[i] >= haSmooth[i];
    });
    const keepall1 = keepn1.map((v, i) => v || (keepn1[i - 1] && (close[i] >= open[i] || close[i] >= (i ? close[i - 1] : close[i]))));
    const keep13 = shortCandle.map((v, i) => v && high[i] >= (i ? low[i - 1] : low[i]));
    const utr = keepall1.map((v, i) => v || (keepall1[i - 1] && keep13[i]));
    const keepn2 = close.map((v, i) => {
      const hc = haClose[i];
      const ho = haOpen[i];
      const phc = i ? haClose[i - 1] : N;
      const pho = i ? haOpen[i - 1] : N;
      return (hc < ho && phc < pho) || hl2Smooth[i] < haSmooth[i];
    });
    const keep23 = shortCandle.map((v, i) => v && low[i] <= (i ? high[i - 1] : high[i]));
    const keepall2 = keepn2.map((v, i) => v || (keepn2[i - 1] && (close[i] < open[i] || close[i] < (i ? close[i - 1] : close[i]))));
    const dtr = keepall2.map((v, i) => v || (keepall2[i - 1] && keep23[i]));
    const upw = utr.map((v, i) => v && utr[i - 1] && dtr[i]);
    const dnw = dtr.map((v, i) => v && dtr[i - 1] && utr[i]);
    let withOffset = false;
    const value = Z();
    for (let i = 0; i < n; i++) {
      if (upw[i] !== dnw[i]) withOffset = upw[i];
      const buy = upw[i] || (!dnw[i] && withOffset);
      const ltSell = close[i] < ema60[i];
      const neutralPrev = i ? value[i - 1] >= 0 : false;
      value[i] = buy ? 1 : ltSell ? -1 : neutralPrev ? 0 : -1;
    }
    return { value, long: value.map((v) => v > 0), short: value.map((v) => v < 0) };
  }

  function donchian() {
    const len = 15;
    const hh = ta.highest(high, len);
    const ll = ta.lowest(low, len);
    const trend = Z();
    let t = 0;
    for (let i = 0; i < n; i++) {
      t = close[i] > (i ? hh[i - 1] : hh[i]) ? 1 : close[i] < (i ? ll[i - 1] : ll[i]) ? -1 : t;
      trend[i] = t;
    }
    return { value: trend, long: trend.map((v) => v === 1), short: trend.map((v) => v === -1) };
  }

  function stochastic() {
    const k0 = stochOf(close, 14);
    const k = ta.sma(k0, 3);
    const d = ta.sma(k, 3);
    const upL = 80;
    const loL = 20;
    const long = k.map((v, i) => {
      const pc = i ? k[i - 1] : N;
      const pd = i ? d[i - 1] : N;
      if (p.stochType === "CrossOver in OB & OS levels")
        return pc < pd && pc < loL && v > d[i] && v > loL;
      if (p.stochType === "%K above/below %D") return v > d[i];
      return pc < pd && v > d[i];
    });
    const short = k.map((v, i) => {
      const pc = i ? k[i - 1] : N;
      const pd = i ? d[i - 1] : N;
      if (p.stochType === "CrossOver in OB & OS levels")
        return pc > pd && pc > upL && v < d[i] && v < upL;
      if (p.stochType === "%K above/below %D") return v < d[i];
      return pc > pd && v < d[i];
    });
    return { k, d, long, short };
  }

  function roc() {
    const len = 9;
    const value = close.map((v, i) => (i >= len && close[i - len] ? (100 * (v - close[i - len])) / close[i - len] : N));
    return { value, long: value.map((v) => v > 0), short: value.map((v) => v < 0) };
  }

  function vwap() {
    const key = (b) => new Date(b.time * 1000).toISOString().slice(0, 10);
    const out = Z();
    const up = Z();
    const lo = Z();
    let day = null;
    let pv = 0;
    let vv = 0;
    let pv2 = 0;
    for (let i = 0; i < n; i++) {
      const k = key(bars[i]);
      if (k !== day) {
        day = k;
        pv = vv = pv2 = 0;
      }
      const v = vol[i] || 0;
      const tp = hlc3[i];
      pv += tp * v;
      vv += v;
      pv2 += tp * tp * v;
      const mean = vv ? pv / vv : tp;
      const sd = vv ? Math.sqrt(Math.max(0, pv2 / vv - mean * mean)) : 0;
      out[i] = mean;
      up[i] = mean + sd;
      lo[i] = mean - sd;
    }
    return { value: out, upper: up, lower: lo, long: close.map((v, i) => v > out[i]), short: close.map((v, i) => v < out[i]) };
  }

  function cci() {
    const len = 20;
    const m = ta.sma(hlc3, len);
    const dv = ta.dev(hlc3, len);
    const value = hlc3.map((v, i) => (num(m[i]) && num(dv[i]) && dv[i] !== 0 ? (v - m[i]) / (0.015 * dv[i]) : N));
    return { value, long: value.map((v) => v > 100), short: value.map((v) => v < -100) };
  }

  function emaCross(count) {
    const lens = count === 2 ? [p.c2fast, p.c2slow] : [p.c3a, p.c3b, p.c3c];
    const mas = lens.map((l) => ta.ema(close, l));
    const long = close.map((_, i) =>
      count === 2 ? mas[0][i] > mas[1][i] : mas[0][i] > mas[1][i] && mas[0][i] > mas[2][i] && mas[1][i] > mas[2][i],
    );
    const short = close.map((_, i) =>
      count === 2 ? mas[0][i] < mas[1][i] : mas[0][i] < mas[1][i] && mas[0][i] < mas[2][i] && mas[1][i] < mas[2][i],
    );
    return { long, short };
  }

  function bxtrender() {
    const t3 = (src, len) => {
      const e1 = ta.ema(src, len);
      const e2 = ta.ema(e1, len);
      const e3 = ta.ema(e2, len);
      const e4 = ta.ema(e3, len);
      const e5 = ta.ema(e4, len);
      const e6 = ta.ema(e5, len);
      const b = 0.7;
      const c1 = -b * b * b;
      const c2 = 3 * b * b + 3 * b * b * b;
      const c3 = -6 * b * b - 3 * b - 3 * b * b * b;
      const c4 = 1 + 3 * b + b * b * b + 3 * b * b;
      return e6.map((v, i) => c1 * v + c2 * e5[i] + c3 * e4[i] + c4 * e3[i]);
    };
    const e5 = ta.ema(close, 5);
    const e20 = ta.ema(close, 20);
    const shortTerm = rsiOf(
      close.map((v, i) => e5[i] - e20[i]),
      15,
    ).map((v) => v - 50);
    const maShort = t3(shortTerm, 5);
    const longTerm = rsiOf(e5, 10).map((v) => v - 50);
    const long = close.map((_, i) => {
      if (p.bxType === "Short Term trend") return maShort[i] > maShort[i - 1];
      return maShort[i] > maShort[i - 1] && longTerm[i] > 0 && longTerm[i] > longTerm[i - 1] && shortTerm[i] > shortTerm[i - 1] && shortTerm[i] > 0;
    });
    const short = close.map((_, i) => {
      if (p.bxType === "Short Term trend") return maShort[i] < maShort[i - 1];
      return maShort[i] < maShort[i - 1] && longTerm[i] < 0 && longTerm[i] < longTerm[i - 1] && shortTerm[i] < shortTerm[i - 1] && shortTerm[i] < 0;
    });
    return { long, short };
  }

  function bbpt() {
    const lo50 = ta.lowest(low, 50);
    const hi50 = ta.highest(high, 50);
    const atr5 = ta.atr(bars, 5);
    const bull = close.map((v, i) => (v - lo50[i]) / atr5[i]);
    const bear = close.map((v, i) => (hi50[i] - v) / atr5[i]);
    const trend = bull.map((v, i) => v - bear[i]);
    const bullHist = bull.map((v) => Math.min(0, v - 2));
    const bearHist = bear.map((v) => Math.max(0, 2 - v));
    return {
      long: bull.map((_, i) =>
        p.bbptType === "Follow Trend" ? bearHist[i] > 0 && trend[i] >= 2 : bearHist[i] > 0,
      ),
      short: bull.map((_, i) =>
        p.bbptType === "Follow Trend" ? bullHist[i] < 0 && trend[i] <= -2 : bullHist[i] < 0,
      ),
    };
  }

  function dpo() {
    const len = 10;
    const back = Math.floor(len / 2) + 1;
    const ma = ta.sma(close, len);
    const value = close.map((v, i) => (i >= back && num(ma[i - back]) ? v - ma[i - back] : N));
    return { value, long: value.map((v) => v > 0), short: value.map((v) => v < 0) };
  }

  function bbOsc() {
    const len = 20;
    const basis = ta.sma(close, len);
    const sd = ta.stdev(close, len);
    const up = basis.map((v, i) => v + p.bbMult * sd[i]);
    const lo = basis.map((v, i) => v - p.bbMult * sd[i]);
    const u = up.map((v, i) => (v - close[i]) / (v + close[i] / 2));
    const l = lo.map((v, i) => (v - close[i]) / (v + close[i] / 2));
    const b = basis.map((v, i) => (v - close[i]) / (v + close[i] / 2));
    const us = ta.wma(u, 6);
    const ls = ta.wma(l, 6);
    const bs = ta.wma(b, 6);
    const d1 = ta.sma(bs, 2);
    const j = bs.map((v, i) => (v + d1[i]) * -1);
    const d2 = ta.sma(j, 4);
    const cyc = Z();
    let c = 0;
    for (let i = 1; i < n; i++) {
      if (crossUp(j, us)[i]) c = 1;
      else if (crossDn(j, ls)[i]) c = -1;
      cyc[i] = c;
    }
    const entering = p.bbType !== "Exiting Lower/Upper Band";
    return {
      value: j,
      long: j.map((v, i) =>
        entering ? v > d2[i] && v >= ls[i] && cyc[i] === -1 : v > d2[i] && v > us[i],
      ),
      short: j.map((v, i) =>
        entering ? v < d2[i] && v <= us[i] && cyc[i] === 1 : v < d2[i] && v < ls[i],
      ),
    };
  }

  function chandelier() {
    const len = 22;
    const atr = ta.atr(bars, len).map((v) => v * 3);
    const hh = ta.highest(close, len);
    const ll = ta.lowest(close, len);
    const longStop = hh.map((v, i) => v - atr[i]);
    const shortStop = ll.map((v, i) => v + atr[i]);
    for (let i = 1; i < n; i++) {
      if (close[i - 1] > longStop[i - 1]) longStop[i] = Math.max(longStop[i], longStop[i - 1]);
      if (close[i - 1] < shortStop[i - 1]) shortStop[i] = Math.min(shortStop[i], shortStop[i - 1]);
    }
    const dir = Z();
    let d = 1;
    for (let i = 1; i < n; i++) d = close[i] > shortStop[i - 1] ? 1 : close[i] < longStop[i - 1] ? -1 : d;
    for (let i = 0; i < n; i++) dir[i] = d;
    // Recompute per-bar direction (the loop above only keeps the last value).
    let cur = 1;
    for (let i = 1; i < n; i++) {
      cur = close[i] > shortStop[i - 1] ? 1 : close[i] < longStop[i - 1] ? -1 : cur;
      dir[i] = cur;
    }
    return { long: dir.map((v) => v === 1), short: dir.map((v) => v === -1) };
  }

  function dmi() {
    return safe(() => {
      const r = ta.dmi(bars, 10, 5);
      const adx = r.adx;
      const plus = r.plus;
      const minus = r.minus;
      const long = adx.map((v, i) => {
        if (!num(v) || !num(plus[i]) || !num(minus[i])) return false;
        if (p.adxType === "Adx Only") return v > 20;
        if (p.adxType === "Advance") return v > 20 && plus[i] > minus[i] && plus[i] - minus[i] > 1 && v < 55 && v > adx[i - 1];
        return v >= 20 && plus[i] > minus[i];
      });
      const short = adx.map((v, i) => {
        if (!num(v) || !num(plus[i]) || !num(minus[i])) return false;
        if (p.adxType === "Adx Only") return v > 20;
        if (p.adxType === "Advance") return v > 20 && minus[i] > plus[i] && minus[i] - plus[i] > 1 && v < 55 && v > adx[i - 1];
        return v >= 20 && plus[i] < minus[i];
      });
      return { adx, plus, minus, long, short };
    }, { long: close.map(() => false), short: close.map(() => false) });
  }

  function psarS() {
    return safe(() => {
      const value = ta.psar(bars, p.psarStart, p.psarInc, p.psarMax);
      return { value, long: value.map((v, i) => v < close[i]), short: value.map((v, i) => v > close[i]) };
    }, { value: Z(), long: close.map(() => false), short: close.map(() => false) });
  }

  function macdS() {
    const r = ta.macd(close, 12, 26, 9);
    const long = r.macd.map((v, i) =>
      p.macdType === "Zero line crossover" ? v > r.signal[i] && v > 0 : v > r.signal[i],
    );
    const short = r.macd.map((v, i) =>
      p.macdType === "Zero line crossover" ? v < r.signal[i] && v < 0 : v < r.signal[i],
    );
    return { ...r, long, short };
  }

  function ssl() {
    const up = ta.sma(high, 10);
    const dn = ta.sma(low, 10);
    const hl = Z();
    let h = 0;
    for (let i = 0; i < n; i++) {
      h = close[i] > up[i] ? 1 : close[i] < dn[i] ? -1 : h;
      hl[i] = h;
    }
    return { long: hl.map((v) => v > 0), short: hl.map((v) => v < 0) };
  }

  function wae() {
    const dead = ta.rma(trueRange, 100).map((v) => v * 3.7);
    const ema20 = ta.ema(close, 20);
    const ema40 = ta.ema(close, 40);
    const t1 = close.map((v, i) => {
      if (i < 1) return N;
      return ((ema20[i] - ema40[i]) - (ema20[i - 1] - ema40[i - 1])) * 150;
    });
    const basis20 = ta.sma(close, 20);
    const sd20 = ta.stdev(close, 20);
    const bbu = basis20.map((v, i) => v + 2 * sd20[i]);
    const bbl = basis20.map((v, i) => v - 2 * sd20[i]);
    const e1 = bbu.map((v, i) => v - bbl[i]);
    const long = t1.map((v, i) => v >= 0 && v > e1[i] && e1[i] > dead[i] && v > dead[i]);
    const short = t1.map((v, i) => v < 0 && -v > e1[i] && e1[i] > dead[i] && -v > dead[i]);
    return { long, short };
  }

  function cmf() {
    const ad = bars.map((b) => (b.high === b.low ? 0 : ((2 * b.close - b.low - b.high) / (b.high - b.low)) * (b.volume || 0)));
    const adSum = ta.sum(ad, 20);
    const volSum = ta.sum(vol, 20);
    const mf = adSum.map((v, i) => (volSum[i] ? v / volSum[i] : N));
    return { value: mf, long: mf.map((v) => v > 0), short: mf.map((v) => v < 0) };
  }

  function vortex() {
    const len = 14;
    const vmp = ta.sum(bars.map((b, i) => (i ? Math.abs(b.high - bars[i - 1].low) : N)), len);
    const vmm = ta.sum(bars.map((b, i) => (i ? Math.abs(b.low - bars[i - 1].high) : N)), len);
    const str = ta.sum(trSrc.map((v, i) => (i ? v : N)), len);
    const vip = vmp.map((v, i) => (num(v) && num(str[i]) && str[i] !== 0 ? v / str[i] : N));
    const vim = vmm.map((v, i) => (num(v) && num(str[i]) && str[i] !== 0 ? v / str[i] : N));
    const long = vip.map((v, i) =>
      p.viType === "Advance"
        ? v > vim[i] && v > 1.1 && v > vip[i - 1] && vim[i] < vim[i - 1] && vim[i - 1] <= 0.9 && vip[i - 1] >= 1.1
        : v > vim[i],
    );
    const short = vip.map((v, i) =>
      p.viType === "Advance"
        ? v < vim[i] && vim[i] > 1.1 && vim[i] > vim[i - 1] && v < vip[i - 1] && vip[i - 1] <= 0.9 && vim[i - 1] >= 1.1
        : v < vim[i],
    );
    return { vip, vim, long, short };
  }

  function stcS() {
    const fast = 23;
    const slow = 50;
    const cyc = 10;
    const macd = ta.ema(close, fast).map((v, i) => v - ta.ema(close, slow)[i]);
    const k = stochOf(macd, cyc);
    const d = ta.ema(k, 3);
    const kd = stochOf(d, cyc);
    const stc = ta.ema(kd, 3).map((v) => (num(v) ? Math.max(0, Math.min(100, v)) : N));
    return { value: stc, long: stc.map((v) => v >= 75), short: stc.map((v) => v <= 25) };
  }

  function ao() {
    const slow = ta.sma(hl2, 34);
    const fast = ta.sma(hl2, 5);
    const value = fast.map((v, i) => v - slow[i]);
    const smaVal = ta.sma(value, 5);
    const acBase = value.map((v, i) => v - smaVal[i]);
    const long = value.map((v, i) => {
      if (p.aoType === "AC Zero Line Cross") return acBase[i] > acBase[i - 1] && acBase[i] > 0;
      if (p.aoType === "AC Momentum Bar") return acBase[i] > acBase[i - 1];
      return v > 0;
    });
    const short = value.map((v, i) => {
      if (p.aoType === "AC Zero Line Cross") return acBase[i] < acBase[i - 1] && acBase[i] < 0;
      if (p.aoType === "AC Momentum Bar") return acBase[i] < acBase[i - 1];
      return v < 0;
    });
    return { value, long, short };
  }

  function volOsc() {
    const len = 100;
    const spike = close.map((v, i) => v - open[i]);
    const sd = ta.stdev(spike, len);
    return { long: spike.map((v, i) => v > sd[i]), short: spike.map((v, i) => v < -sd[i]) };
  }

  function wolf() {
    const fast = ta.ema(close, 3);
    const slow = ta.ema(close, 8);
    const bspread = fast.map((v, i) => (v - slow[i]) * 1.001);
    return { value: bspread, long: bspread.map((v) => v > 0), short: bspread.map((v) => v < 0) };
  }

  function qqe() {
    const rsiLen = 6;
    const sf = 5;
    const qqeFactor = 3;
    const wilders = rsiLen * 2 - 1;
    const rsi = rsiOf(close, rsiLen);
    const rsiMa = ta.ema(rsi, sf);
    const atrRsi = absArr(rsiMa.map((v, i) => (i ? v - rsiMa[i - 1] : N)));
    const maAtr = ta.ema(atrRsi, wilders);
    const dar = ta.ema(maAtr, wilders).map((v) => v * qqeFactor);
    const longBand = Z();
    const shortBand = Z();
    const trend = Z();
    for (let i = 0; i < n; i++) {
      const rs = rsiMa[i];
      const d = dar[i];
      if (!num(rs) || !num(d)) continue;
      const prevL = i ? longBand[i - 1] : N;
      const prevS = i ? shortBand[i - 1] : N;
      const newL = rs - d;
      const newS = rs + d;
      longBand[i] = num(prevL) && rsiMa[i - 1] > prevL && rs > prevL ? Math.max(prevL, newL) : newL;
      shortBand[i] = num(prevS) && rsiMa[i - 1] < prevS && rs < prevS ? Math.min(prevS, newS) : newS;
      const cross1 = i > 0 && longBand[i - 1] < rsiMa[i] && longBand[i - 1] >= rsiMa[i - 1];
      const cross2 = i > 0 && rsiMa[i] > shortBand[i - 1] && rsiMa[i - 1] <= shortBand[i - 1];
      trend[i] = cross2 ? 1 : cross1 ? -1 : i ? trend[i - 1] : 1;
    }
    const line = trend.map((t, i) => (t === 1 ? longBand[i] - 50 : shortBand[i] - 50));
    const thresh = 3;
    const long = line.map((v, i) => {
      if (p.qqeType === "Bar") return rsiMa[i] - 50 > thresh && rsiMa[i] - 50 > 0;
      if (p.qqeType === "Line & Bar") return rsiMa[i] - 50 > thresh && v > 0;
      return v > 0;
    });
    const short = line.map((v, i) => {
      if (p.qqeType === "Bar") return rsiMa[i] - 50 < -thresh && rsiMa[i] - 50 < 0;
      if (p.qqeType === "Line & Bar") return rsiMa[i] - 50 < -thresh && v < 0;
      return v < 0;
    });
    return { line, long, short };
  }

  function hull() {
    const len = 55;
    const half = ta.ema(close, Math.floor(len / 2));
    const full = ta.ema(close, len);
    const eh = ta.ema(
      close.map((v, i) => 2 * half[i] - full[i]),
      Math.round(Math.sqrt(len)),
    );
    const value = eh;
    return { value, long: value.map((v, i) => v > value[i - 2]), short: value.map((v, i) => v < value[i - 2]) };
  }

  function mcginley() {
    const len = 14;
    const e = ta.ema(close, len);
    const out = Z();
    let prev = N;
    for (let i = 0; i < n; i++) {
      prev = num(prev) ? prev + (close[i] - prev) / (len * Math.pow(close[i] / prev, 4)) : e[i];
      out[i] = prev;
    }
    return { value: out, long: close.map((v, i) => v > out[i]), short: close.map((v, i) => v < out[i]) };
  }

  function damiani() {
    const visAtr = 13;
    const visStd = 20;
    const sedAtr = 40;
    const sedStd = 100;
    const thr = 1.4;
    const vol = ta.atr(bars, visAtr).map((v, i) => (num(v) && num(ta.atr(bars, sedAtr)[i]) ? v / ta.atr(bars, sedAtr)[i] : N));
    const anti = ta.stdev(close, visStd).map((v, i) => (num(v) && num(ta.stdev(close, sedStd)[i]) ? v / ta.stdev(close, sedStd)[i] : N));
    const t = anti.map((v) => thr - v);
    const long = vol.map((v, i) => {
      if (!num(v) || !num(t[i])) return false;
      if (p.dvType === "Threshold") return v > t[i] && v >= 1.1;
      if (p.dvType === "10p Difference") return v > t[i] && v - t[i] >= 0.1;
      return v > t[i];
    });
    return { long, short: long.slice() };
  }

  function chop() {
    const len = 14;
    const s = ta.sum(trSrc, len);
    const hh = ta.highest(high, len);
    const ll = ta.lowest(low, len);
    const value = s.map((v, i) =>
      num(v) && num(hh[i]) && num(ll[i]) && hh[i] !== ll[i]
        ? (100 * Math.log10(v / (hh[i] - ll[i]))) / Math.log10(len)
        : N,
    );
    const ok = value.map((v) => v < p.ciLimit);
    return { value, long: ok, short: ok, filter: ok };
  }

  function volumeSignal() {
    const ma = ta.sma(vol, 20);
    const above = vol.map((v, i) => v > ma[i]);
    const pos = bars.map((b) => (b.close > b.open ? b.volume || 0 : 0));
    const neg = bars.map((b) => (b.close < b.open ? -(b.volume || 0) : 0));
    const delta = pos.map((v, i) => v + neg[i]);
    const long = vol.map((v, i) => {
      if (p.volType === "Delta") return delta[i] > 0 && delta[i] > delta[i - 1];
      if (p.volType === "Simple") return pos[i] > pos[i - 1];
      return above[i];
    });
    const short = vol.map((v, i) => {
      if (p.volType === "Delta") return delta[i] < 0 && delta[i] < delta[i - 1];
      if (p.volType === "Simple") return neg[i] < neg[i - 1];
      return above[i];
    });
    return { long, short };
  }

  function rsiModule() {
    const len = 14;
    const rsi = rsiOf(close, len);
    const rsiMa = ta.sma(rsi, 14);
    const long = rsi.map((v, i) => {
      const pv = i ? rsi[i - 1] : N;
      if (p.rsiType === "RSI Exits OB/OS zones") return v > 20 && pv < 20;
      if (p.rsiType === "RSI Level") return v > p.rsiLevel;
      return v > rsiMa[i];
    });
    const short = rsi.map((v, i) => {
      const pv = i ? rsi[i - 1] : N;
      if (p.rsiType === "RSI Exits OB/OS zones") return v < 80 && pv > 80;
      if (p.rsiType === "RSI Level") return v < p.rsiLevel;
      return v < rsiMa[i];
    });
    const maUp = rsiMa.map((v, i) => i > 0 && v >= rsiMa[i - 1]);
    const maDn = rsiMa.map((v, i) => i > 0 && v <= rsiMa[i - 1]);
    return { value: rsi, ma: rsiMa, maUp, maDn, long, short };
  }

  // ------------------------------------------------------------------ module cache
  const mods = {};
  const get = (key, fn) => {
    if (!(key in mods)) mods[key] = safe(fn, {});
    return mods[key];
  };

  const empty = { long: close.map(() => false), short: close.map(() => false) };
  const pick = (m) => ({ long: m.long || empty.long, short: m.short || empty.short });

  const leadName = p.lead;
  const leading =
    leadName === "Range Filter"
      ? pick(p.rfType === "DW" ? get("rfDW", rangeFilterDW) : get("rfDef", rangeFilterDefault))
      : leadName === "Rational Quadratic Kernel (RQK)"
        ? pick(get("rqk", rqk))
        : leadName === "Supertrend"
          ? pick(get("st", supertrend))
          : leadName === "Half Trend"
            ? pick(get("ht", halfTrend))
            : leadName === "Ichimoku Cloud"
              ? pick(get("ichi", ichimoku))
              : leadName === "SuperIchi"
                ? pick(get("superichi", superIchi))
                : leadName === "True Strength Indicator (TSI)"
                  ? pick(get("tsi", tsi))
                  : leadName === "Trend Direction Force Index (TDFI)"
                    ? pick(get("tdfi", tdfi))
                    : leadName === "Trendline Breakout"
                      ? pick(get("tb", trendlineBreakout))
                      : leadName === "Range Detector"
                        ? pick(get("rd", rangeDetector))
                        : leadName === "Heiken-Ashi Candlestick Oscillator"
                          ? pick(get("hacolt", hacolt))
                          : leadName === "Donchian Trend Ribbon"
                            ? pick(get("donchian", donchian))
                            : leadName === "Stochastic"
                              ? pick(get("stoch", stochastic))
                              : leadName === "RSI"
                                ? pick(get("rsi", rsiModule))
                                : leadName === "Rate of Change (ROC)"
                                  ? pick(get("roc", roc))
                                  : leadName === "VWAP"
                                    ? pick(get("vwap", vwap))
                                    : leadName === "CCI"
                                      ? pick(get("cci", cci))
                                      : leadName === "2 EMA Cross"
                                        ? pick(get("ema2", () => emaCross(2)))
                                        : leadName === "3 EMA Cross"
                                          ? pick(get("ema3", () => emaCross(3)))
                                          : leadName === "B-Xtrender"
                                            ? pick(get("bx", bxtrender))
                                            : leadName === "Bull Bear Power Trend"
                                              ? pick(get("bbpt", bbpt))
                                              : leadName === "Detrended Price Oscillator (DPO)"
                                                ? pick(get("dpo", dpo))
                                                : leadName === "BB Oscillator"
                                                  ? pick(get("bbosc", bbOsc))
                                                  : leadName === "Chandelier Exit"
                                                    ? pick(get("ce", chandelier))
                                                    : leadName === "DMI (Adx)"
                                                      ? pick(get("dmi", dmi))
                                                      : leadName === "Parabolic SAR (PSAR)"
                                                        ? pick(get("psar", psarS))
                                                        : leadName === "MACD"
                                                          ? pick(get("macd", macdS))
                                                          : leadName === "SSL Channel"
                                                            ? pick(get("ssl", ssl))
                                                            : leadName === "Waddah Attar Explosion"
                                                              ? pick(get("wae", wae))
                                                              : leadName === "Chaikin Money Flow"
                                                                ? pick(get("cmf", cmf))
                                                                : leadName === "Vortex Index"
                                                                  ? pick(get("vortex", vortex))
                                                                  : leadName === "Schaff Trend Cycle (STC)"
                                                                    ? pick(get("stc", stcS))
                                                                    : leadName === "Awesome Oscillator"
                                                                      ? pick(get("ao", ao))
                                                                      : leadName === "Volatility Oscillator"
                                                                        ? pick(get("vo", volOsc))
                                                                        : leadName === "Wolfpack Id"
                                                                          ? pick(get("wolf", wolf))
                                                                          : leadName === "QQE Mod"
                                                                            ? pick(get("qqe", qqe))
                                                                            : leadName === "Hull Suite"
                                                                              ? pick(get("hull", hull))
                                                                              : pick(get("rfDef", rangeFilterDefault));

  // ------------------------------------------------------------------ confirmation filters
  const conf = [];
  const addConf = (enabled, key, fn, side) => {
    if (!onOff(enabled)) return;
    const m = get(key, fn);
    const l = side === "short" ? null : m.long;
    const s = side === "long" ? null : m.short;
    conf.push({
      long: l || empty.long,
      short: s || empty.short,
    });
  };

  addConf(p.cEma, "cEma", () => {
    const e = ta.ema(close, p.cEmaLen);
    return { long: close.map((v, i) => v > e[i]), short: close.map((v, i) => v < e[i]) };
  });
  addConf(p.c2ma, "ema2", () => emaCross(2));
  addConf(p.c3ma, "ema3", () => emaCross(3));
  addConf(p.cRf, "cRf", () => (p.rfType === "DW" ? rangeFilterDW() : rangeFilterDefault()));
  addConf(p.cRqk, "rqk", rqk);
  addConf(p.cSt, "st", supertrend);
  addConf(p.cHt, "ht", halfTrend);
  addConf(p.cDonchian, "donchian", donchian);
  addConf(p.cRoc, "roc", roc);
  addConf(p.cTsi, "tsi", tsi);
  addConf(p.cTdfi, "tdfi", tdfi);
  addConf(p.cMd, "md", mcginley);
  addConf(p.cDpo, "dpo", dpo);
  addConf(p.cIchi, "ichi", ichimoku);
  addConf(p.cSuperIchi, "superichi", superIchi);
  addConf(p.cTb, "tb", trendlineBreakout);
  addConf(p.cRd, "rd", rangeDetector);
  addConf(p.cHacolt, "hacolt", hacolt);
  addConf(p.cDonch, "donchian", donchian);
  addConf(p.cBx, "bx", bxtrender);
  addConf(p.cBbpt, "bbpt", bbpt);
  addConf(p.cVwap, "vwap", vwap);
  addConf(p.cBbosc, "bbosc", bbOsc);
  addConf(p.cCe, "ce", chandelier);
  addConf(p.cCci, "cci", cci);
  addConf(p.cAo, "ao", ao);
  addConf(p.cAdx, "dmi", dmi);
  addConf(p.cSar, "psar", psarS);
  addConf(p.cWae, "wae", wae);
  addConf(p.cVo, "vo", volOsc);
  addConf(p.cDv, "dv", damiani);
  addConf(p.cStoch, "stoch", stochastic);
  addConf(p.cRsi, "rsi", rsiModule);
  addConf(p.cRsima, "rsi", rsiModule);
  addConf(p.cMacd, "macd", macdS);
  addConf(p.cSsl, "ssl", ssl);
  addConf(p.cStc, "stc", stcS);
  addConf(p.cChaikin, "cmf", cmf);
  addConf(p.cVol, "volumeSignal", volumeSignal);
  addConf(p.cWolf, "wolf", wolf);
  addConf(p.cQqe, "qqe", qqe);
  addConf(p.cHull, "hull", hull);
  addConf(p.cVi, "vortex", vortex);

  // Choppiness is a filter: it must be true, not direction-specific.
  const chopOk = onOff(p.cCi) ? get("chop", chop).filter || empty.long : null;
  // RSI MA direction is an extra condition on top of the RSI filter.
  const rsiM = onOff(p.cRsima) ? get("rsi", rsiModule) : null;
  // Damiani in the original gates only longs, so the short side is left alone.

  const expiry = Math.max(1, p.expiry);
  let lastLongLead = -1;
  let lastShortLead = -1;
  const longEntry = new Array(n).fill(0);
  const shortEntry = new Array(n).fill(0);
  let ini = -1;

  for (let i = 0; i < n; i++) {
    if (leading.long[i]) lastLongLead = i;
    if (leading.short[i]) lastShortLead = i;
    // A signal stays valid for `expiry` bars, but when the leading indicator has printed both
    // sides inside that window only the most recent one counts — otherwise both stay fresh and
    // the alternate rule would fire the same side on several bars in a row.
    const longFresh =
      lastLongLead >= 0 && i - lastLongLead < expiry && lastLongLead >= lastShortLead;
    const shortFresh =
      lastShortLead >= 0 && i - lastShortLead < expiry && lastShortLead > lastLongLead;
    let okL = longFresh;
    let okS = shortFresh;
    for (const c of conf) {
      if (okL && !c.long[i]) okL = false;
      if (okS && !c.short[i]) okS = false;
    }
    if (chopOk && !chopOk[i]) {
      okL = false;
      okS = false;
    }
    if (rsiM) {
      if (!rsiM.maUp[i]) okL = false;
      if (!rsiM.maDn[i]) okS = false;
    }
    if (onOff(p.alternate)) {
      longEntry[i] = okL && ini === -1 ? 1 : 0;
      shortEntry[i] = okS && ini === 1 ? 1 : 0;
    } else {
      longEntry[i] = okL ? 1 : 0;
      shortEntry[i] = okS ? 1 : 0;
    }
    ini = okL ? 1 : okS ? -1 : ini;
  }

  // ------------------------------------------------------------------ overlays
  const maOut = [1, 2, 3, 4, 5].map((k) => {
    if (!onOff(p[`ma${k}On`])) return Z();
    const len = Math.max(1, p[`ma${k}Len`]);
    return maOf(close, len, p[`ma${k}Type`]);
  });

  const rfM = p.rfType === "DW" ? get("rfDW", rangeFilterDW) : get("rfDef", rangeFilterDefault);
  const rfOut = onOff(p.showRF) ? rfM.filt || Z() : Z();

  const stM = get("st", supertrend);
  const stUp = onOff(p.showST) ? stM.st.map((v, i) => (stM.dir[i] === -1 ? v : N)) : Z();
  const stDn = onOff(p.showST) ? stM.st.map((v, i) => (stM.dir[i] === 1 ? v : N)) : Z();

  const htM = get("ht", halfTrend);
  const htOut = onOff(p.showHT) ? htM.value || Z() : Z();

  const ichiM = get("ichi", ichimoku);
  const ichiOn = onOff(p.showIchi);
  const showIchiArr = (a) => (ichiOn && Array.isArray(a) ? a : Z());

  const bbOn = onOff(p.showBB);
  const bbBasis = bbOn ? ta.sma(close, Math.max(1, p.bbLen)) : Z();
  const bbSd = bbOn ? ta.stdev(close, Math.max(1, p.bbLen)) : Z();
  const bbUpper = bbOn ? bbBasis.map((v, i) => v + p.bbMult * bbSd[i]) : Z();
  const bbLower = bbOn ? bbBasis.map((v, i) => v - p.bbMult * bbSd[i]) : Z();

  const vwapM = get("vwap", vwap);
  const vwapOn = onOff(p.showVWAP);

  const psarM = get("psar", psarS);
  const psarOut = onOff(p.showPSAR) ? psarM.value || Z() : Z();

  // Daily pivot levels: use the previous session's H / L / C, drawn on every bar of the session.
  const pivotP = Z();
  const pivotR1 = Z();
  const pivotS1 = Z();
  if (onOff(p.showPivots)) {
    const dayOf = (b) => new Date(b.time * 1000).toISOString().slice(0, 10);
    let day = null;
    let ph = N;
    let pl = N;
    let pc = N;
    let ch = -Infinity;
    let cl = Infinity;
    let cc = N;
    for (let i = 0; i < n; i++) {
      const k = dayOf(bars[i]);
      if (k !== day) {
        if (day !== null) {
          ph = ch;
          pl = cl;
          pc = cc;
        }
        day = k;
        ch = -Infinity;
        cl = Infinity;
        cc = N;
      }
      ch = Math.max(ch, high[i]);
      cl = Math.min(cl, low[i]);
      cc = close[i];
      if (num(ph) && num(pl) && num(pc)) {
        const P = (ph + pl + pc) / 3;
        pivotP[i] = P;
        pivotR1[i] = 2 * P - pl;
        pivotS1[i] = 2 * P - ph;
      }
    }
  }

  // ------------------------------------------------------------------ markers
  const markers = [];
  if (onOff(p.showSignals)) {
    for (let i = 0; i < n; i++) {
      if (longEntry[i]) {
        markers.push({
          time: bars[i].time,
          position: "belowBar",
          shape: "arrowUp",
          color: "#26a69a",
          text: "long",
        });
      }
      if (shortEntry[i]) {
        markers.push({
          time: bars[i].time,
          position: "aboveBar",
          shape: "arrowDown",
          color: "#ef5350",
          text: "short",
        });
      }
    }
  }
  if (onOff(p.showFractals)) {
    const nf = Math.max(2, p.fractalN);
    const up = pivotHigh(high, nf, nf);
    const dn = pivotLow(low, nf, nf);
    for (let i = 0; i < n; i++) {
      if (num(up[i])) markers.push({ time: bars[i].time, position: "aboveBar", shape: "circle", color: "#009688", text: "" });
      if (num(dn[i])) markers.push({ time: bars[i].time, position: "belowBar", shape: "circle", color: "#f44336", text: "" });
    }
  }

  // ------------------------------------------------------------------ result
  return {
    ma1: maOut[0],
    ma2: maOut[1],
    ma3: maOut[2],
    ma4: maOut[3],
    ma5: maOut[4],
    rf: rfOut,
    stUp,
    stDn,
    ht: htOut,
    tenkan: showIchiArr(ichiM.conv),
    kijun: showIchiArr(ichiM.base),
    spanA: showIchiArr(ichiM.spanA),
    spanB: showIchiArr(ichiM.spanB),
    bbBasis,
    bbUpper,
    bbLower,
    vwap: vwapOn ? vwapM.value || Z() : Z(),
    vwapUpper: vwapOn ? vwapM.upper || Z() : Z(),
    vwapLower: vwapOn ? vwapM.lower || Z() : Z(),
    psar: psarOut,
    pivotP,
    pivotR1,
    pivotS1,
    markers,
    // 1/0 series for the Strategy Tester (not plotted).
    longEntry,
    shortEntry,
    // Extra diagnostic series the tester can combine.
    leadLong: leading.long.map((v) => (v ? 1 : 0)),
    leadShort: leading.short.map((v) => (v ? 1 : 0)),
  };
}
