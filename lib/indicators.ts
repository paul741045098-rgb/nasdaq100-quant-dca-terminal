import { PricePoint } from "@/types/market";

export function clamp(value: number, min = 0, max = 100) {
  return Math.min(max, Math.max(min, value));
}

export function normalizeInverse(value: number, low: number, high: number) {
  if (high === low) return 50;
  return clamp(((high - value) / (high - low)) * 100);
}

export function normalizeDirect(value: number, low: number, high: number) {
  if (high === low) return 50;
  return clamp(((value - low) / (high - low)) * 100);
}

export function average(values: number[]) {
  if (!values.length) return 0;
  return values.reduce((sum, item) => sum + item, 0) / values.length;
}

export function sma(values: number[], period: number) {
  if (values.length < period) return average(values);
  return average(values.slice(-period));
}

export function ema(values: number[], period: number) {
  if (!values.length) return 0;
  const multiplier = 2 / (period + 1);
  return values.reduce((prev, current, index) => {
    if (index === 0) return current;
    return current * multiplier + prev * (1 - multiplier);
  }, values[0]);
}

export function rsi(values: number[], period = 14) {
  if (values.length <= period) return 50;
  const slice = values.slice(-(period + 1));
  let gains = 0;
  let losses = 0;

  for (let index = 1; index < slice.length; index += 1) {
    const change = slice[index] - slice[index - 1];
    if (change >= 0) gains += change;
    else losses += Math.abs(change);
  }

  if (losses === 0) return 100;
  const relativeStrength = gains / losses;
  return clamp(100 - 100 / (1 + relativeStrength));
}

export function macd(values: number[]) {
  const fast = ema(values, 12);
  const slow = ema(values, 26);
  const macdLine = fast - slow;
  const macdSeries = values.map((_, index) => {
    const sub = values.slice(0, index + 1);
    return ema(sub, 12) - ema(sub, 26);
  });
  return {
    macd: macdLine,
    signal: ema(macdSeries, 9)
  };
}

export function maxDrawdownFromHigh(series: PricePoint[]) {
  if (!series.length) {
    return { high: 0, drawdown: 0 };
  }

  const high = Math.max(...series.map((point) => point.close));
  const latest = series[series.length - 1].close;
  return {
    high,
    drawdown: high > 0 ? ((latest - high) / high) * 100 : 0
  };
}

export function rollingHistoryScore(series: PricePoint[], vix = 20) {
  return series.slice(-90).map((point, index, points) => {
    const partial = points.slice(0, index + 1);
    const localHigh = Math.max(...partial.map((item) => item.close));
    const drawdown = localHigh > 0 ? ((point.close - localHigh) / localHigh) * 100 : 0;
    const trend = index > 20 ? normalizeDirect(point.close / sma(partial.map((item) => item.close), 20), 0.94, 1.06) : 50;
    const drawdownDepth = Math.abs(drawdown);
    const drawdownScore = drawdownDepth < 2 ? 20 : clamp(20 + normalizeDirect(drawdownDepth, 2, 25) * 0.75);
    const vixScore =
      vix < 12
        ? 25
        : vix < 16
          ? 30 + normalizeDirect(vix, 12, 16) * 0.2
          : vix < 24
            ? 50 + normalizeDirect(vix, 16, 24) * 0.25
            : vix < 35
              ? 75 + normalizeDirect(vix, 24, 35) * 0.2
              : 90;

    return {
      ...point,
      score: Math.round(clamp(trend * 0.45 + drawdownScore * 0.3 + vixScore * 0.25)),
      drawdown: Number(drawdown.toFixed(2)),
      vix
    };
  });
}
