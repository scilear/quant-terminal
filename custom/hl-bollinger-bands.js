export default {
  name: 'HL Bollinger Bands',
  overlay: true,
  inputs: [
    { key: 'length', label: 'Length', type: 'int', default: 20, min: 2 },
    { key: 'mult', label: 'StdDev Multiplier', type: 'float', default: 1.5, min: 0.1, step: 0.1 },
    { key: 'source', label: 'Basis Source', type: 'select', default: 'hl2', options: ['hl2', 'close', 'hlc3', 'ohlc4'] },
  ],
  outputs: [
    { key: 'basis', label: 'Basis', kind: 'line', color: '#2962ff' },
    { key: 'upper', label: 'Upper Band (Highs)', kind: 'line', color: '#ff1100' },
    { key: 'lower', label: 'Lower Band (Lows)', kind: 'line', color: '#00ffbb' },
  ],
  // Bollinger Bands variant:
  // - Basis = SMA of selected source (default hl2 = (high+low)/2)
  // - Upper band = SMA(high) + mult * stddev(high)
  // - Lower band = SMA(low) - mult * stddev(low)
  // This makes bands asymmetric and adaptive to actual price extremes
  calc(bars, p, ta) {
    const n = bars.length;
    const high = bars.map(b => b.high);
    const low = bars.map(b => b.low);
    const close = bars.map(b => b.close);
    
    // Basis source
    let basisSource;
    switch (p.source) {
      case 'close': basisSource = close; break;
      case 'hlc3': basisSource = high.map((h, i) => (h + low[i] + close[i]) / 3); break;
      case 'ohlc4': basisSource = high.map((h, i) => (h + low[i] + close[i] + bars[i].open) / 4); break;
      case 'hl2':
      default: basisSource = high.map((h, i) => (h + low[i]) / 2);
    }
    
    const basis = ta.sma(basisSource, p.length);
    
    // Upper band: average of highs + n * std(highs)
    const smaHigh = ta.sma(high, p.length);
    const stdHigh = ta.stdev(high, p.length);
    const upper = smaHigh.map((v, i) => 
      Number.isFinite(v) && Number.isFinite(stdHigh[i]) ? v + p.mult * stdHigh[i] : NaN
    );
    
    // Lower band: average of lows - n * std(lows)
    const smaLow = ta.sma(low, p.length);
    const stdLow = ta.stdev(low, p.length);
    const lower = smaLow.map((v, i) => 
      Number.isFinite(v) && Number.isFinite(stdLow[i]) ? v - p.mult * stdLow[i] : NaN
    );
    
    return { basis, upper, lower };
  },
};