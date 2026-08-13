import { MarketDataSource, MarketFieldKey, MarketSnapshot, PricePoint } from "@/types/market";

const YAHOO_CHART = "https://query1.finance.yahoo.com/v8/finance/chart";
const NASDAQ_HISTORICAL = "https://api.nasdaq.com/api/quote/NDX/historical";
const CNBC_QUOTE = "https://quote.cnbc.com/quote-html-webservice/quote.htm";
const STOOQ_QUOTE = "https://stooq.com/q/l/";
const FRED_SERIES = "https://api.stlouisfed.org/fred/series/observations";
const ALPHA_BASE = "https://www.alphavantage.co/query";
const FMP_BASE = "https://financialmodelingprep.com/stable";
const POLYGON_BASE = "https://api.polygon.io";

type YahooChartResult = {
  timestamp?: number[];
  indicators?: {
    quote?: Array<{ close?: Array<number | null> }>;
  };
  meta?: {
    regularMarketPrice?: number;
    previousClose?: number;
  };
};

type YahooChartResponse = {
  chart?: {
    result?: YahooChartResult[];
    error?: { description?: string };
  };
};

type NasdaqHistoricalResponse = {
  data?: {
    tradesTable?: {
      rows?: Array<{
        date?: string;
        close?: string;
      }>;
    };
  };
};

type CnbcQuoteResponse = {
  QuickQuoteResult?: {
    QuickQuote?: Array<{
      code?: string;
      last?: string;
      last_time?: string;
      reg_last_time?: string;
      last_time_msec?: string;
    }>;
  };
};

type FmpQuote = {
  symbol?: string;
  price?: number;
  pe?: number;
  timestamp?: number;
};

type FmpAnalystEstimate = {
  date?: string;
  period?: string;
  estimatedEpsAvg?: number;
  epsAvg?: number;
  epsavg?: number;
  epsEstimatedAverage?: number;
};

type PolygonIndexSnapshotResponse = {
  results?: Array<{
    ticker?: string;
    value?: number;
    last_updated?: number;
    timeframe?: "DELAYED" | "REAL-TIME";
    session?: {
      close?: number;
      previous_close?: number;
    };
  }>;
};

type FredObservation = {
  date: string;
  value: string;
};

type FetchOutcome<T> = {
  data: T;
  source: MarketDataSource;
  warning?: string;
};

type NumericMarketFieldKey = Exclude<MarketFieldKey, "ndxClose" | "ndxLive">;

type QuoteInput = {
  key: Exclude<MarketFieldKey, "ndxClose">;
  label: string;
  yahooSymbol?: string;
  cnbcSymbol?: string;
  stooqSymbol?: string;
  fmpSymbol?: string;
  polygonTicker?: string;
  transform?: (value: number) => number;
};

const fallbackNumbers: Record<NumericMarketFieldKey, number> = {
  nq: 0,
  vix: 20,
  tenYearYield: 4.5,
  dxy: 103,
  gold: 2300,
  copper: 4.2,
  fedRate: 5.33,
  pmi: 50,
  pe: 26
};

async function fetchText(url: string, revalidate = 300, timeoutMs = 12000, headers?: HeadersInit) {
  const response = await fetch(url, {
    next: { revalidate },
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      "User-Agent": "Mozilla/5.0 QuantDashboard/1.0",
      ...headers
    }
  });

  if (!response.ok) {
    throw new Error(`Request failed: ${response.status}`);
  }

  return response.text();
}

async function fetchJson<T>(url: string, revalidate = 300, timeoutMs = 12000, headers?: HeadersInit): Promise<T> {
  const text = await fetchText(url, revalidate, timeoutMs, headers);
  return JSON.parse(text) as T;
}

function parseMarketNumber(value: string | number | null | undefined) {
  if (typeof value === "number") return value;
  return Number(String(value ?? "").replace(/[$,%\s,]/g, ""));
}

function assertPositive(value: number, message: string) {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(message);
  }
}

function parseNasdaqDate(value: string) {
  const [month, day, year] = value.split("/").map(Number);
  if (!month || !day || !year) return null;
  return new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);
}

function formatQueryDate(date: Date) {
  return date.toISOString().slice(0, 10);
}

function latestFiniteClose(result: YahooChartResult) {
  const timestamps = result.timestamp ?? [];
  const closes = result.indicators?.quote?.[0]?.close ?? [];

  for (let index = closes.length - 1; index >= 0; index -= 1) {
    const close = Number(closes[index]);
    if (Number.isFinite(close) && close > 0) {
      return {
        value: close,
        asOf: timestamps[index] ? new Date(timestamps[index] * 1000).toISOString() : undefined
      };
    }
  }

  return null;
}

export async function getYahooHistory(symbol: string, range = "1y", interval = "1d"): Promise<FetchOutcome<PricePoint[]>> {
  const url = `${YAHOO_CHART}/${encodeURIComponent(symbol)}?range=${range}&interval=${interval}`;
  const payload = await fetchJson<YahooChartResponse>(url, 1800);
  const result = payload.chart?.result?.[0];
  const timestamps = result?.timestamp ?? [];
  const closes = result?.indicators?.quote?.[0]?.close ?? [];
  const data = timestamps
    .map((timestamp, index) => ({
      date: new Date(timestamp * 1000).toISOString().slice(0, 10),
      close: Number(closes[index])
    }))
    .filter((point) => Number.isFinite(point.close) && point.close > 0);

  if (!data.length) {
    throw new Error(payload.chart?.error?.description || `No Yahoo daily close data for ${symbol}`);
  }

  return {
    data,
    source: {
      key: "ndxClose",
      label: "NDX收盘",
      value: data[data.length - 1].close,
      source: `Yahoo Finance:${symbol}`,
      status: "close",
      asOf: data[data.length - 1].date,
      note: "日线收盘数据"
    }
  };
}

async function getNasdaqHistory(): Promise<FetchOutcome<PricePoint[]>> {
  const to = new Date();
  const from = new Date(to);
  from.setDate(from.getDate() - 390);

  const query = new URLSearchParams({
    assetclass: "index",
    fromdate: formatQueryDate(from),
    todate: formatQueryDate(to),
    limit: "9999"
  });
  const payload = await fetchJson<NasdaqHistoricalResponse>(
    `${NASDAQ_HISTORICAL}?${query.toString()}`,
    1800,
    12000,
    {
      Accept: "application/json, text/plain, */*",
      Origin: "https://www.nasdaq.com",
      Referer: "https://www.nasdaq.com/"
    }
  );

  const data = (payload.data?.tradesTable?.rows ?? [])
    .map((row) => {
      const date = row.date ? parseNasdaqDate(row.date) : null;
      const close = parseMarketNumber(row.close);
      return date && Number.isFinite(close) && close > 0 ? { date, close } : null;
    })
    .filter((point): point is PricePoint => Boolean(point))
    .reverse();

  if (!data.length) {
    throw new Error("No Nasdaq official daily close data for NDX");
  }

  return {
    data,
    source: {
      key: "ndxClose",
      label: "NDX收盘",
      value: data[data.length - 1].close,
      source: "Nasdaq Official:NDX",
      status: "close",
      asOf: data[data.length - 1].date,
      note: "Nasdaq 官方日线收盘数据"
    }
  };
}

async function getNdxHistory(): Promise<FetchOutcome<PricePoint[]>> {
  const results = await Promise.allSettled([getNasdaqHistory(), getYahooHistory("^NDX", "1y", "1d")]);
  const candidates = results
    .filter((result): result is PromiseFulfilledResult<FetchOutcome<PricePoint[]>> => result.status === "fulfilled")
    .map((result) => result.value)
    .sort((left, right) => Date.parse(right.source.asOf ?? "") - Date.parse(left.source.asOf ?? ""));

  if (candidates.length > 0) {
    return candidates[0];
  }

  const reason = results.find((result): result is PromiseRejectedResult => result.status === "rejected")?.reason;
  throw reason instanceof Error ? reason : new Error("No valid NDX daily close data");
}

async function safeNdxLive(ndxClose: number): Promise<FetchOutcome<number>> {
  try {
    return await newestAvailable<number>([
      () =>
        getPolygonIndexQuote({
          key: "ndxLive",
          label: "NDX实时",
          polygonTicker: process.env.POLYGON_NDX_TICKER || "I:NDX"
        }),
      () => getYahooQuote({ key: "ndxLive", label: "NDX实时", yahooSymbol: "^NDX" }),
      () => getCnbcQuote({ key: "ndxLive", label: "NDX实时", cnbcSymbol: ".NDX" })
    ]);
  } catch {
    return {
      data: ndxClose,
      source: {
        key: "ndxLive",
        label: "NDX实时",
        value: ndxClose,
        source: "Fallback:NDX收盘",
        status: "fallback",
        asOf: new Date().toISOString(),
        note: "NDX实时行情不可用，页面主值回退到最近收盘"
      },
      warning: "NDX实时行情当前无法获取，页面主值已回退到最近收盘。"
    };
  }
}

async function getYahooQuote(input: QuoteInput & { yahooSymbol: string }): Promise<FetchOutcome<number>> {
  const url = `${YAHOO_CHART}/${encodeURIComponent(input.yahooSymbol)}?range=1d&interval=1m`;
  const payload = await fetchJson<YahooChartResponse>(url, 300);
  const result = payload.chart?.result?.[0];

  if (!result) {
    throw new Error(payload.chart?.error?.description || `No Yahoo quote data for ${input.yahooSymbol}`);
  }

  const latest = latestFiniteClose(result);
  const rawValue = Number(result.meta?.regularMarketPrice ?? latest?.value ?? result.meta?.previousClose);
  assertPositive(rawValue, `No valid Yahoo quote for ${input.yahooSymbol}`);
  const value = input.transform ? input.transform(rawValue) : rawValue;

  return {
    data: value,
    source: {
      key: input.key,
      label: input.label,
      value,
      source: `Yahoo Finance:${input.yahooSymbol}`,
      status: "live",
      asOf: latest?.asOf ?? new Date().toISOString(),
      note: "Yahoo 最新报价或 1 分钟数据"
    }
  };
}

async function getCnbcQuote(input: QuoteInput & { cnbcSymbol: string }): Promise<FetchOutcome<number>> {
  const query = new URLSearchParams({
    symbols: input.cnbcSymbol,
    output: "json"
  });
  const payload = await fetchJson<CnbcQuoteResponse>(`${CNBC_QUOTE}?${query.toString()}`, 300, 12000, {
    Accept: "application/json, text/plain, */*"
  });
  const quote = payload.QuickQuoteResult?.QuickQuote?.find((item) => item.code !== "1");
  const rawValue = parseMarketNumber(quote?.last);
  assertPositive(rawValue, `No valid CNBC quote for ${input.cnbcSymbol}`);

  const value = input.transform ? input.transform(rawValue) : rawValue;
  const timestamp = parseMarketTimestamp(quote?.last_time_msec, quote?.reg_last_time ?? quote?.last_time);

  return {
    data: value,
    source: {
      key: input.key,
      label: input.label,
      value,
      source: `CNBC:${input.cnbcSymbol}`,
      status: timestamp.includes("T") ? "live" : "close",
      asOf: timestamp,
      note: "CNBC 免费延迟/准实时行情"
    }
  };
}

async function getStooqQuote(input: QuoteInput & { stooqSymbol: string }): Promise<FetchOutcome<number>> {
  const query = new URLSearchParams({
    s: input.stooqSymbol,
    f: "sd2t2ohlcv",
    h: "",
    e: "csv"
  });
  const csv = await fetchText(`${STOOQ_QUOTE}?${query.toString()}`, 300, 12000);
  const [, row] = csv.trim().split(/\r?\n/);
  const columns = row?.split(",") ?? [];
  const rawValue = parseMarketNumber(columns[6]);
  assertPositive(rawValue, `No valid Stooq quote for ${input.stooqSymbol}`);

  const value = input.transform ? input.transform(rawValue) : rawValue;
  const asOf = columns[1] && columns[2] && columns[1] !== "N/D" ? `${columns[1]}T${columns[2]}` : new Date().toISOString();

  return {
    data: value,
    source: {
      key: input.key,
      label: input.label,
      value,
      source: `Stooq:${input.stooqSymbol}`,
      status: "live",
      asOf,
      note: "Stooq 免费延迟行情"
    }
  };
}

async function getFmpQuote(input: QuoteInput & { fmpSymbol: string }): Promise<FetchOutcome<number>> {
  const apiKey = process.env.FMP_API_KEY;
  if (!apiKey) throw new Error("Missing FMP_API_KEY");

  const query = new URLSearchParams({
    symbol: input.fmpSymbol,
    apikey: apiKey
  });
  const payload = await fetchJson<FmpQuote[] | FmpQuote>(`${FMP_BASE}/quote?${query.toString()}`, 300);
  const quote = Array.isArray(payload) ? payload[0] : payload;
  const rawValue = Number(quote?.price);
  assertPositive(rawValue, `No valid FMP quote for ${input.fmpSymbol}`);

  const value = input.transform ? input.transform(rawValue) : rawValue;

  return {
    data: value,
    source: {
      key: input.key,
      label: input.label,
      value,
      source: `FMP:${input.fmpSymbol}`,
      status: "live",
      asOf: quote?.timestamp ? new Date(quote.timestamp * 1000).toISOString() : new Date().toISOString(),
      note: "FMP 实时报价"
    }
  };
}

async function getPolygonIndexQuote(input: QuoteInput & { polygonTicker: string }): Promise<FetchOutcome<number>> {
  const apiKey = process.env.POLYGON_API_KEY;
  if (!apiKey) throw new Error("Missing POLYGON_API_KEY");

  const query = new URLSearchParams({
    ticker: input.polygonTicker,
    apiKey
  });
  const payload = await fetchJson<PolygonIndexSnapshotResponse>(`${POLYGON_BASE}/v3/snapshot/indices?${query.toString()}`, 300);
  const result = payload.results?.find((item) => item.ticker === input.polygonTicker) ?? payload.results?.[0];
  const rawValue = Number(result?.value ?? result?.session?.close ?? result?.session?.previous_close);
  assertPositive(rawValue, `No valid Polygon index quote for ${input.polygonTicker}`);

  const value = input.transform ? input.transform(rawValue) : rawValue;
  const lastUpdatedMs = result?.last_updated ? Math.floor(result.last_updated / 1_000_000) : Date.now();

  return {
    data: value,
    source: {
      key: input.key,
      label: input.label,
      value,
      source: `Polygon:${input.polygonTicker}`,
      status: "live",
      asOf: new Date(lastUpdatedMs).toISOString(),
      note: result?.timeframe === "REAL-TIME" ? "Polygon 授权实时指数行情" : "Polygon 授权延迟指数行情"
    }
  };
}

function parseMarketTimestamp(ms?: string, fallback?: string) {
  const numericMs = Number(ms);
  if (Number.isFinite(numericMs) && numericMs > 0) {
    return new Date(numericMs).toISOString();
  }

  const parsed = fallback ? new Date(fallback) : null;
  if (parsed && Number.isFinite(parsed.getTime())) {
    return parsed.toISOString();
  }

  return fallback ?? new Date().toISOString();
}

async function getFredLatest(input: { key: MarketFieldKey; label: string; seriesId: string; limit?: number }): Promise<FetchOutcome<number>> {
  const key = process.env.FRED_API_KEY;
  if (!key) {
    throw new Error("Missing FRED_API_KEY");
  }

  const query = new URLSearchParams({
    series_id: input.seriesId,
    api_key: key,
    file_type: "json",
    sort_order: "desc",
    limit: String(input.limit ?? 18)
  });
  const payload = await fetchJson<{ observations?: FredObservation[] }>(`${FRED_SERIES}?${query.toString()}`, 1800);
  const observation = payload.observations?.find((item) => Number.isFinite(Number(item.value)));
  const value = Number(observation?.value);
  assertPositive(value, `No valid FRED data for ${input.seriesId}`);

  return {
    data: value,
    source: {
      key: input.key,
      label: input.label,
      value,
      source: `FRED:${input.seriesId}`,
      status: "latest-valid",
      asOf: observation?.date,
      note: "FRED 最近有效值"
    }
  };
}

async function getAlphaOverviewPe(): Promise<FetchOutcome<number>> {
  const key = process.env.ALPHAVANTAGE_API_KEY;
  if (!key) {
    throw new Error("Missing ALPHAVANTAGE_API_KEY");
  }

  const query = new URLSearchParams({
    function: "OVERVIEW",
    symbol: "QQQ",
    apikey: key
  });
  const payload = await fetchJson<Record<string, string>>(`${ALPHA_BASE}?${query.toString()}`, 86400);
  const pe = Number(payload.ForwardPE || payload.PERatio);
  assertPositive(pe, "No AlphaVantage forward PE for QQQ");

  return {
    data: pe,
    source: {
      key: "pe",
      label: "纳指100预期PE",
      value: pe,
      source: "AlphaVantage:QQQ",
      status: "live",
      asOf: new Date().toISOString(),
      note: payload.ForwardPE ? "使用 QQQ Forward PE 作为纳指100估值代理" : "AlphaVantage 未返回 ForwardPE，使用 QQQ PE 备用"
    }
  };
}

async function getFmpPe(): Promise<FetchOutcome<number>> {
  const apiKey = process.env.FMP_API_KEY;
  if (!apiKey) throw new Error("Missing FMP_API_KEY");

  const symbol = process.env.FMP_FORWARD_PE_SYMBOL || process.env.FMP_PE_SYMBOL || "QQQ";
  const quoteQuery = new URLSearchParams({ symbol, apikey: apiKey });
  const quotePayload = await fetchJson<FmpQuote[] | FmpQuote>(`${FMP_BASE}/quote?${quoteQuery.toString()}`, 1800);
  const quote = Array.isArray(quotePayload) ? quotePayload[0] : quotePayload;
  const price = Number(quote?.price);
  assertPositive(price, `No FMP price for ${symbol}`);

  const estimateQuery = new URLSearchParams({
    symbol,
    period: "annual",
    limit: "8",
    apikey: apiKey
  });
  const estimates = await fetchJson<FmpAnalystEstimate[]>(`${FMP_BASE}/analyst-estimates?${estimateQuery.toString()}`, 86400);
  const estimate = estimates.find((item) => {
    const eps = Number(item.estimatedEpsAvg ?? item.epsAvg ?? item.epsavg ?? item.epsEstimatedAverage);
    return Number.isFinite(eps) && eps > 0;
  });
  const forwardEps = Number(estimate?.estimatedEpsAvg ?? estimate?.epsAvg ?? estimate?.epsavg ?? estimate?.epsEstimatedAverage);
  assertPositive(forwardEps, `No FMP forward EPS estimate for ${symbol}`);

  const pe = price / forwardEps;
  assertPositive(pe, `No FMP forward PE for ${symbol}`);

  return {
    data: pe,
    source: {
      key: "pe",
      label: "纳指100预期PE",
      value: pe,
      source: `FMP Forward:${symbol}`,
      status: "live",
      asOf: estimate?.date ?? (quote?.timestamp ? new Date(quote.timestamp * 1000).toISOString() : new Date().toISOString()),
      note: "用 FMP 价格 / 下一财年 EPS 预期计算 Forward PE"
    }
  };
}

function getManualForwardPe(): FetchOutcome<number> {
  const value = Number(process.env.NASDAQ100_FORWARD_PE);
  assertPositive(value, "Missing NASDAQ100_FORWARD_PE");

  return {
    data: value,
    source: {
      key: "pe",
      label: "纳指100预期PE",
      value,
      source: "Manual:NASDAQ100_FORWARD_PE",
      status: "latest-valid",
      asOf: new Date().toISOString(),
      note: "手动录入的 Nasdaq100 Forward PE"
    }
  };
}

function estimateNasdaqForwardPe(ndx: number) {
  const normalized = ndx / 1000;
  return Math.max(20, Math.min(30, normalized * 0.9));
}

function fallbackOutcome(key: NumericMarketFieldKey, label: string, error: unknown): FetchOutcome<number> {
  const value = fallbackNumbers[key];
  const reason = error instanceof Error ? error.message : "数据源不可用";

  return {
    data: value,
    source: {
      key,
      label,
      value,
      source: "Fallback",
      status: "fallback",
      asOf: new Date().toISOString(),
      note: reason
    },
    warning: `${label} 当前无法获取真实数据，已标记为降级值；原因：${reason}`
  };
}

function derivedOutcome(key: MarketFieldKey, label: string, value: number, basis: string): FetchOutcome<number> {
  return {
    data: value,
    source: {
      key,
      label,
      value,
      source: `Derived:${basis}`,
      status: "derived",
      asOf: new Date().toISOString(),
      note: `由${basis}估算，不计为真实行情`
    },
    warning: `${label} 使用${basis}估算，不计为真实行情。`
  };
}

async function firstAvailable<T>(tasks: Array<() => Promise<FetchOutcome<T>>>) {
  let lastError: unknown;

  for (const task of tasks) {
    try {
      return await task();
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError instanceof Error ? lastError : new Error("All data providers failed");
}

function sourceTime(source: MarketDataSource) {
  const timestamp = Date.parse(source.asOf ?? "");
  return Number.isFinite(timestamp) ? timestamp : 0;
}

function isRatioPoint(point: { date: string; ratio: number } | null): point is { date: string; ratio: number } {
  return Boolean(point) && Number.isFinite(point?.ratio) && Number(point?.ratio) > 0;
}

async function newestAvailable<T>(tasks: Array<() => Promise<FetchOutcome<T>>>) {
  const results = await Promise.allSettled(tasks.map((task) => task()));
  const candidates = results
    .filter((result): result is PromiseFulfilledResult<FetchOutcome<T>> => result.status === "fulfilled")
    .map((result) => result.value)
    .sort((left, right) => sourceTime(right.source) - sourceTime(left.source));

  if (candidates.length > 0) {
    return candidates[0];
  }

  const reason = results.find((result): result is PromiseRejectedResult => result.status === "rejected")?.reason;
  throw reason instanceof Error ? reason : new Error("All data providers failed");
}

async function safeQuote(input: QuoteInput & { key: NumericMarketFieldKey }) {
  const tasks: Array<() => Promise<FetchOutcome<number>>> = [];

  if (input.polygonTicker) {
    const polygonTicker = input.polygonTicker;
    tasks.push(() => getPolygonIndexQuote({ ...input, polygonTicker }));
  }

  if (input.fmpSymbol) {
    const fmpSymbol = input.fmpSymbol;
    tasks.push(() => getFmpQuote({ ...input, fmpSymbol }));
  }

  if (input.yahooSymbol) {
    const yahooSymbol = input.yahooSymbol;
    tasks.push(() => getYahooQuote({ ...input, yahooSymbol }));
  }

  if (input.cnbcSymbol) {
    const cnbcSymbol = input.cnbcSymbol;
    tasks.push(() => getCnbcQuote({ ...input, cnbcSymbol }));
  }

  if (input.stooqSymbol) {
    const stooqSymbol = input.stooqSymbol;
    tasks.push(() => getStooqQuote({ ...input, stooqSymbol }));
  }

  try {
    return await newestAvailable<number>(tasks);
  } catch (error) {
    return fallbackOutcome(input.key, input.label, error);
  }
}

async function safeNasdaqFuture(ndx: number) {
  try {
    return await newestAvailable<number>([
      () =>
        getFmpQuote({
          key: "nq",
          label: "纳指期货",
          fmpSymbol: process.env.FMP_NQ_SYMBOL || "NQUSD"
        }),
      () => getYahooQuote({ key: "nq", label: "纳指期货", yahooSymbol: "NQ=F" }),
      () => getCnbcQuote({ key: "nq", label: "纳指期货", cnbcSymbol: "@ND.1" }),
      () => getStooqQuote({ key: "nq", label: "纳指期货", stooqSymbol: "nq.f" })
    ]);
  } catch {
    return derivedOutcome("nq", "纳指期货", ndx * 1.002, "NDX现货");
  }
}

async function safeFred(input: { key: NumericMarketFieldKey; label: string; seriesId: string; limit?: number }) {
  try {
    return await getFredLatest(input);
  } catch (error) {
    return fallbackOutcome(input.key, input.label, error);
  }
}

async function safeTreasuryYield() {
  try {
    return await newestAvailable<number>([
      () => getYahooQuote({ key: "tenYearYield", label: "10年期美债收益率", yahooSymbol: "^TNX", transform: (value) => (value > 20 ? value / 10 : value) }),
      () => getCnbcQuote({ key: "tenYearYield", label: "10年期美债收益率", cnbcSymbol: "US10Y", transform: (value) => (value > 20 ? value / 10 : value) }),
      () =>
        getFmpQuote({
          key: "tenYearYield",
          label: "10年期美债收益率",
          fmpSymbol: process.env.FMP_TEN_YEAR_SYMBOL || "US10Y",
          transform: (value) => (value > 20 ? value / 10 : value)
        }),
      () => getFredLatest({ key: "tenYearYield", label: "10年期美债收益率", seriesId: "DGS10", limit: 14 })
    ]);
  } catch (error) {
    return fallbackOutcome("tenYearYield", "10年期美债收益率", error);
  }
}

async function safeNasdaqPe(ndx: number) {
  try {
    return await firstAvailable<number>([() => getFmpPe(), () => getAlphaOverviewPe(), () => Promise.resolve(getManualForwardPe())]);
  } catch {
    return derivedOutcome("pe", "纳指100预期PE", estimateNasdaqForwardPe(ndx), "NDX点位粗估Forward PE");
  }
}

async function getYahooRecentCloses(symbol: string, transform?: (value: number) => number) {
  const result = await getYahooHistory(symbol, "10d", "1d");
  return result.data.map((point) => ({
    ...point,
    close: transform ? transform(point.close) : point.close
  }));
}

async function getCopperGoldRatios(currentCopper: number, currentGold: number): Promise<{
  current: number;
  previous: number;
  warning?: string;
}> {
  const current = currentCopper / currentGold;

  try {
    const [copperHistory, goldHistory] = await Promise.all([
      getYahooRecentCloses("HG=F", (value) => (value > 20 ? value / 100 : value)),
      getYahooRecentCloses("GC=F")
    ]);
    const goldByDate = new Map(goldHistory.map((point) => [point.date, point.close]));
    const matched = copperHistory
      .map((copperPoint) => {
        const goldClose = goldByDate.get(copperPoint.date);
        return goldClose ? { date: copperPoint.date, ratio: copperPoint.close / goldClose } : null;
      })
      .filter(isRatioPoint);
    const previous = matched.length >= 2 ? matched[matched.length - 2].ratio : matched.at(-1)?.ratio;

    if (previous && Number.isFinite(previous) && previous > 0) {
      return { current, previous };
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : "铜金历史数据源不可用";
    return {
      current,
      previous: current,
      warning: `铜金比历史动量当前无法获取，宏观铜金动量按中性处理；原因：${reason}`
    };
  }

  return {
    current,
    previous: current,
    warning: "铜金比历史动量当前有效样本不足，宏观铜金动量按中性处理。"
  };
}

function sourceList(dataSources: Record<MarketFieldKey, MarketDataSource>) {
  return Object.values(dataSources).map((source) => `${source.label}: ${source.source} (${source.status})`);
}

export async function collectMarketData() {
  const warnings: string[] = [];

  const history = await getNdxHistory();
  const ndxHistory = history.data;
  const ndxClose = ndxHistory[ndxHistory.length - 1].close;

  const [ndxLive, nq, vix, tnx, dxy, gold, copper, fedRate, pmi, pe] = await Promise.all([
    safeNdxLive(ndxClose),
    safeNasdaqFuture(ndxClose),
    safeQuote({
      key: "vix",
      label: "VIX恐慌指数",
      polygonTicker: process.env.POLYGON_VIX_TICKER || "I:VIX",
      fmpSymbol: process.env.FMP_VIX_SYMBOL || "^VIX",
      yahooSymbol: "^VIX",
      cnbcSymbol: ".VIX"
    }),
    safeTreasuryYield(),
    safeQuote({
      key: "dxy",
      label: "美元指数DXY",
      fmpSymbol: process.env.FMP_DXY_SYMBOL || "DXY",
      yahooSymbol: "DX-Y.NYB",
      cnbcSymbol: ".DXY",
      stooqSymbol: "dx.f"
    }),
    safeQuote({
      key: "gold",
      label: "黄金价格",
      fmpSymbol: process.env.FMP_GOLD_SYMBOL || "GCUSD",
      yahooSymbol: "GC=F",
      cnbcSymbol: "@GC.1",
      stooqSymbol: "gc.f"
    }),
    safeQuote({
      key: "copper",
      label: "铜价",
      fmpSymbol: process.env.FMP_COPPER_SYMBOL || "HGUSD",
      yahooSymbol: "HG=F",
      cnbcSymbol: "@HG.1",
      stooqSymbol: "hg.f",
      transform: (value) => (value > 20 ? value / 100 : value)
    }),
    safeFred({ key: "fedRate", label: "美联储利率", seriesId: "DFF", limit: 30 }),
    safeFred({ key: "pmi", label: "PMI", seriesId: "NAPM", limit: 18 }),
    safeNasdaqPe(ndxClose)
  ]);

  const dataSources: Record<MarketFieldKey, MarketDataSource> = {
    ndxClose: history.source,
    ndxLive: ndxLive.source,
    nq: nq.source,
    vix: vix.source,
    tenYearYield: tnx.source,
    dxy: dxy.source,
    gold: gold.source,
    copper: copper.source,
    fedRate: fedRate.source,
    pmi: pmi.source,
    pe: pe.source
  };

  [ndxLive, nq, vix, tnx, dxy, gold, copper, fedRate, pmi, pe].forEach((item) => {
    if (item.warning) warnings.push(item.warning);
  });

  const copperGoldRatios = await getCopperGoldRatios(copper.data, gold.data);
  if (copperGoldRatios.warning) warnings.push(copperGoldRatios.warning);

  const snapshot: MarketSnapshot = {
    ndx: ndxLive.source.status === "fallback" ? ndxClose : ndxLive.data,
    ndxClose,
    ndxLive: ndxLive.source.status === "fallback" ? undefined : ndxLive.data,
    ndxCloseAsOf: history.source.asOf,
    ndxLiveAsOf: ndxLive.source.status === "fallback" ? undefined : ndxLive.source.asOf,
    nq: nq.data,
    vix: vix.data,
    tenYearYield: tnx.data,
    dxy: dxy.data,
    gold: gold.data,
    copper: copper.data,
    fedRate: fedRate.data,
    pmi: pmi.data,
    pe: pe.data,
    copperGoldRatio: copperGoldRatios.current,
    updatedAt: new Date().toISOString()
  };

  return {
    snapshot,
    ndxHistory,
    dataSources,
    sources: sourceList(dataSources),
    warnings,
    previousCopperGoldRatio: copperGoldRatios.previous
  };
}
