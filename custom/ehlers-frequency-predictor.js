export default {
  name: 'Ehlers Frequency Predictor',
  overlay: false, // oscillator: filtered cycle and its phase-advanced twin, not on price
  inputs: [
    { key: 'source', label: 'Source', type: 'source', default: 'close' },
    { key: 'trend_period', label: 'Long highpass (trend removal)', type: 'int', default: 72, min: 2 },
    { key: 'lp_period', label: 'Bandpass cycle length', type: 'int', default: 14, min: 2 },
    { key: 'phase_shift', label: 'Phase advance (degrees)', type: 'float', default: 45, min: -180, step: 1 },
    { key: 'rms_period', label: 'RMS normalisation length', type: 'int', default: 135, min: 2 },
  ],
  outputs: [
    {
      key: 'diff',
      label: 'Predictor − InPhase',
      kind: 'histogram',
      color: '#26a69a',
      // A separate overlay price scale in the same pane: the histogram keeps its own
      // auto-scaled range and is confined to the lower part of the pane, so tall
      // predictor swings cannot squash it (and it cannot squash the two curves).
      priceScaleId: 'ehlers-diff',
      scaleMargins: { top: 0.65, bottom: 0 },
    },
    { key: 'predictor', label: 'Predictor', kind: 'line', color: '#2962ff' },
    { key: 'inPhase', label: 'InPhase', kind: 'line', color: '#ff1100' },
    { key: 'zero', label: 'Zero', kind: 'line', color: '#808080' },
  ],
  // Port of John Ehlers' frequency predictor from "A New Look At Prediction"
  // (TASC January 2027), as published with lite-C code on financial-hacker.com.
  //
  // Close -> HighPass3(72) -> HighPass3(2*LPPeriod) -> SuperSmoother(LPPeriod)
  // forms a bandpass around LPPeriod. The in-phase component is RMS-normalised
  // and a two-bar difference supplies (an approximation of) the quadrature
  // component. Mixing them with cos/sin of the requested phase advances the
  // filtered cycle, so the predictor turns ahead of the in-phase curve.
  //
  // HighPass3 and Smooth are the exact recursions from Zorro's indicators.c.
  // The article's fixed parameters are the defaults; all are exposed here.
  calc(bars, p, ta) {
    const n = bars.length;
    const num = (v) => (Number.isFinite(v) ? v : 0);
    const src = ta.source(bars, p.source || 'close');

    // Improved 2-pole highpass by John Ehlers (Zorro HighPass3).
    const highPass3 = (input, period) => {
      const per = Math.max(1, period);
      const a = (1.414 * Math.PI) / per;
      const a1 = Math.exp(-a);
      const c2 = 2 * a1 * Math.cos(a);
      const c3 = -a1 * a1;
      const c1 = (1 + c2 - c3) / 4;
      const hp = new Array(n).fill(0);
      for (let i = 0; i < n; i++) {
        const x0 = num(input[i]);
        const x1 = i >= 1 ? num(input[i - 1]) : 0;
        const x2 = i >= 2 ? num(input[i - 2]) : 0;
        const y1 = i >= 1 ? hp[i - 1] : 0;
        const y2 = i >= 2 ? hp[i - 2] : 0;
        hp[i] = c1 * (x0 - 2 * x1 + x2) + c2 * y1 + c3 * y2;
      }
      return hp;
    };

    // Ehlers' "SuperSmoother", 2-pole Butterworth * SMA (Zorro Smooth).
    const smooth = (input, period) => {
      const per = Math.max(1, period);
      const a = (1.414 * Math.PI) / per;
      const a1 = Math.exp(-a);
      const c2 = 2 * a1 * Math.cos(a);
      const c3 = -a1 * a1;
      const c1 = 1 - c2 - c3;
      const filt = new Array(n).fill(0);
      for (let i = 0; i < n; i++) {
        const x0 = num(input[i]);
        const x1 = i >= 1 ? num(input[i - 1]) : 0;
        const y1 = i >= 1 ? filt[i - 1] : 0;
        const y2 = i >= 2 ? filt[i - 2] : 0;
        filt[i] = (c1 * (x0 + x1)) / 2 + c2 * y1 + c3 * y2;
      }
      return filt;
    };

    // Zorro's RMSNormalize: divide the current value by the RMS of the last
    // `length` samples (current one included); a zero RMS falls back to 1.
    const rmsNormalize = (input, at, length) => {
      const len = Math.max(1, length);
      let sum = 0;
      for (let k = 0; k < len; k++) {
        const idx = at - k;
        if (idx >= 0) {
          const v = num(input[idx]);
          sum += v * v;
        }
      }
      const rms = Math.sqrt(sum / len);
      const current = num(input[at]);
      return rms !== 0 ? current / rms : current;
    };

    const lpPeriod = Math.max(1, p.lp_period);
    const rmsPeriod = Math.max(1, p.rms_period);
    const blue = highPass3(src, p.trend_period);
    const hp = highPass3(blue, 2 * lpPeriod);
    const lp = smooth(hp, lpPeriod);
    const ip = lp.map((_, i) => rmsNormalize(lp, i, rmsPeriod));
    // Quadrature approximation: IP[0] - IP[2] (a two-bar difference).
    const quad = ip.map((v, i) => v - (i >= 2 ? ip[i - 2] : 0));
    const hilbert = quad.map((_, i) => rmsNormalize(quad, i, rmsPeriod));
    const angle = (p.phase_shift * Math.PI) / 180;
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);
    const predictor = ip.map((v, i) => cosA * v + sinA * hilbert[i]);
    // Difference between the two plotted curves, above zero green / below zero red.
    const diff = predictor.map((v, i) =>
      Number.isFinite(v) && Number.isFinite(ip[i]) ? v - ip[i] : NaN,
    );

    // The recursive filters settle slowly. Hide their startup transient, but only when there is
    // enough history left to plot a useful curve; short series keep their (still bounded) values.
    const settle = Math.max(rmsPeriod, 2 * Math.max(1, p.trend_period));
    const warmup = n > settle * 2 ? settle : 0;
    const show = (arr) => (warmup ? arr.map((v, i) => (i < warmup ? NaN : v)) : arr);
    const shownDiff = show(diff);
    const colors = shownDiff.map((v) =>
      Number.isFinite(v) ? (v >= 0 ? '#26a69a' : '#ef5350') : undefined,
    );

    return {
      diff: shownDiff,
      colors,
      predictor: show(predictor),
      inPhase: show(ip),
      zero: new Array(n).fill(0),
    };
  },
};
