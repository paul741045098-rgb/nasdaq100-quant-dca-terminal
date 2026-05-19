import { MarketDataSource, MarketFieldKey, MarketSnapshot, PricePoint } from "@/types/market";

const YAHOO_CHART = "https://query1.finance.yahoo.com/v8/finance/chart";
const NASDAQ_HISTORICAL = "https://api.nasdaq.com/api/quote/NDX/historical";
const CNBC_QUOTE = "https://quote.cnbc.com/quote-html-webservice/quote.htm";
const FRED_SERIES = "https://api.stlouisfed.org/fred/series/observations";
const ALPHA_BASE = "https://www.alphavantage.co/query";

type YahooChartResult = {
  timestamp?: number[];
  indicators?: {
    quote?: Array<{ close?: Array<number | null> }>;
  };
  meta?: {
    regularMarketPrice?: number;
    previousClose?: number;
    exchangeTimezoneName?: string;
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
      symbol?: string;
      code?: string;
      last?: string;
      last_time?: string;
      reg_last_time?: string;
      last_time_msec?: string;
      name?: string;
    }>;
  };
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

const fallbackNumbers: Record<Exclude<MarketFieldKey, "ndx">, number> = {
  nq: 0,
  vix: 20,
  tenYearYield: 4.5,
  dxy: 103,
  gold: 2300,
  copper: 4.2,
  fedRate: 5.33,
  pmi: 50,
  pe: 30
};

async function fetchJson<T>(url: string, revalidate = 300, timeoutMs = 12000, headers?: HeadersInit): Promise<T> {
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

  return response.json() as Promise<T>;
}

function parseMarketNumber(value: string | number | null | undefined) {
  if (typeof value === "number") return value;
  return Number(String(value ?? "").replace(/[$,%\s,]/g, ""));
}

function parseNasdaqDate(value: string) {
  const [month, day, year] = value.split("/").map(Number);
  if (!month || !day || !year) return null;
  return new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);
}

function formatNasdaqQueryDate(date: Date) {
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
      key: "ndx",
      label: "NDX",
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
    fromdate: formatNasdaqQueryDate(from),
    todate: formatNasdaqQueryDate(to),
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
      key: "ndx",
      label: "NDX",
      value: data[data.length - 1].close,
      source: "Nasdaq Official:NDX",
      status: "close",
      asOf: data[data.length - 1].date,
      note: "Nasdaq 官方日线收盘数据"
    }
  };
}

async function getNdxHistory(): Promise<FetchOutcome<PricePoint[]>> {
  try {
    return await getYahooHistory("^NDX", "1y", "1d");
  } catch {
    return getNasdaqHistory();
  }
}

async function getYahooQuote(input: {
  key: MarketFieldKey;
  label: string;
  symbol: string;
  transform?: (value: number) => number;
}): Promise<FetchOutcome<number>> {
  const url = `${YAHOO_CHART}/${encodeURIComponent(input.symbol)}?range=1d&interval=1m`;
  const payload = await fetchJson<YahooChartResponse>(url, 300);
  const result = payload.chart?.result?.[0];

  if (!result) {
    throw new Error(payload.chart?.error?.description || `No Yahoo quote data for ${input.symbol}`);
  }

  const latest = latestFiniteClose(result);
  const rawValue = Number(result.meta?.regularMarketPrice ?? latest?.value ?? result.meta?.previousClose);

  if (!Number.isFinite(rawValue) || rawValue <= 0) {
    throw new Error(`No valid Yahoo quote for ${input.symbol}`);
  }

  const value = input.transform ? input.transform(rawValue) : rawValue;

  return {
    data: value,
    source: {
      key: input.key,
      label: input.label,
      value,
      source: `Yahoo Finance:${input.symbol}`,
      status: "live",
      asOf: latest?.asOf ?? new Date().toISOString(),
      note: "Yahoo 最新报价或 1 分钟数据"
    }
  };
}

async function getCnbcQuote(input: {
  key: MarketFieldKey;
  label: string;
  symbol: string;
  transform?: (value: number) => number;
}): Promise<FetchOutcome<number>> {
  const query = new URLSearchParams({
    symbols: input.symbol,
    output: "json"
  });
  const payload = await fetchJson<CnbcQuoteResponse>(
    `${CNBC_QUOTE}?${query.toString()}`,
    300,
    12000,
    { Accept: "application/json, text/plain, */*" }
  );
  const quote = payload.QuickQuoteResult?.QuickQuote?.find((item) => item.code !== "1");
  const rawValue = parseMarketNumber(quote?.last);

  if (!quote || !Number.isFinite(rawValue) || rawValue <= 0) {
    throw new Error(`No valid CNBC quote for ${input.symbol}`);
  }

  const value = input.transform ? input.transform(rawValue) : rawValue;
  const timestamp = parseMarketTimestamp(quote.last_time_msec, quote.reg_last_time ?? quote.last_time);

  return {
    data: value,
    source: {
      key: input.key,
      label: input.label,
      value,
      source: `CNBC:${input.symbol}`,
      status: timestamp.includes("T") ? "live" : "close",
      asOf: timestamp,
      note: "CNBC 免费延迟/准实时行情"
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

  const url = `${FRED_SERIES}?series_id=${input.seriesId}&api_key=${key}&file_type=json&sort_order=desc&limit=${input.limit ?? 18}`;
  const payload = await fetchJson<{ observations?: FredObservation[] }>(url, 1800);
  const observation = payload.observations?.find((item) => Number.isFinite(Number(item.value)));
  const value = Number(observation?.value);

  if (!Number.isFinite(value)) {
    throw new Error(`No valid FRED data for ${input.seriesId}`);
  }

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

  const url = `${ALPHA_BASE}?function=OVERVIEW&symbol=QQQ&apikey=${key}`;
  const payload = await fetchJson<Record<string, string>>(url, 86400);
  const pe = Number(payload.PERatio || payload.ForwardPE);
  if (!Number.isFinite(pe) || pe <= 0) {
    throw new Error("No AlphaVantage PE for QQQ");
  }

  return {
    data: pe,
    source: {
      key: "pe",
      label: "纳指100动态PE",
      value: pe,
      source: "AlphaVantage:QQQ",
      status: "live",
      asOf: new Date().toISOString(),
      note: "使用 QQQ PE 作为纳指100估值代理"
    }
  };
}

function estimateNasdaqPe(ndx: number) {
  const normalized = ndx / 1000;
  return Math.max(21, Math.min(38, normalized * 1.35));
}

function fallbackOutcome(key: Exclude<MarketFieldKey, "ndx">, label: string, error: unknown): FetchOutcome<number> {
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

async function safeYahooQuote(input: {
  key: Exclude<MarketFieldKey, "ndx">;
  label: string;
  symbol: string;
  cnbcSymbol?: string;
  transform?: (value: number) => number;
}) {
  try {
    return await getYahooQuote(input);
  } catch (error) {
    if (input.cnbcSymbol) {
      try {
        return await getCnbcQuote({ ...input, symbol: input.cnbcSymbol });
      } catch {
        return fallbackOutcome(input.key, input.label, error);
      }
    }

    return fallbackOutcome(input.key, input.label, error);
  }
}

async function safeNasdaqFuture(ndx: number) {
  try {
    return await getYahooQuote({ key: "nq", label: "纳指期货", symbol: "NQ=F" });
  } catch {
    try {
      return await getCnbcQuote({ key: "nq", label: "纳指期货", symbol: "@ND.1" });
    } catch {
      return derivedOutcome("nq", "纳指期货", ndx * 1.002, "NDX现货");
    }
  }
}

async function safeFred(input: { key: Exclude<MarketFieldKey, "ndx">; label: string; seriesId: string; limit?: number }) {
  try {
    return await getFredLatest(input);
  } catch (error) {
    return fallbackOutcome(input.key, input.label, error);
  }
}

async function safeNasdaqPe(ndx: number) {
  try {
    return await getAlphaOverviewPe();
  } catch {
    return derivedOutcome("pe", "纳指100动态PE", estimateNasdaqPe(ndx), "NDX点位");
  }
}

function sourceList(dataSources: Record<MarketFieldKey, MarketDataSource>) {
  return Object.values(dataSources).map((source) => `${source.label}: ${source.source} (${source.status})`);
}

export async function collectMarketData() {
  const warnings: string[] = [];

  const history = await getNdxHistory();
  const ndxHistory = history.data;
  const ndx = ndxHistory[ndxHistory.length - 1].close;

  const [nq, vix, tnx, dxy, gold, copper, fedRate, pmi, pe] = await Promise.all([
    safeNasdaqFuture(ndx),
    safeYahooQuote({ key: "vix", label: "VIX恐慌指数", symbol: "^VIX", cnbcSymbol: ".VIX" }),
    safeYahooQuote({ key: "tenYearYield", label: "10年期美债收益率", symbol: "^TNX", cnbcSymbol: "US10Y", transform: (value) => (value > 20 ? value / 10 : value) }),
    safeYahooQuote({ key: "dxy", label: "美元指数DXY", symbol: "DX-Y.NYB", cnbcSymbol: ".DXY" }),
    safeYahooQuote({ key: "gold", label: "黄金价格", symbol: "GC=F", cnbcSymbol: "@GC.1" }),
    safeYahooQuote({ key: "copper", label: "铜价", symbol: "HG=F", cnbcSymbol: "@HG.1" }),
    safeFred({ key: "fedRate", label: "美联储利率", seriesId: "DFF", limit: 30 }),
    safeFred({ key: "pmi", label: "PMI", seriesId: "NAPM", limit: 18 }),
    safeNasdaqPe(ndx)
  ]);

  const dataSources: Record<MarketFieldKey, MarketDataSource> = {
    ndx: history.source,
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

  [nq, vix, tnx, dxy, gold, copper, fedRate, pmi, pe].forEach((item) => {
    if (item.warning) warnings.push(item.warning);
  });

  const copperGoldRatio = copper.data / gold.data;

  const snapshot: MarketSnapshot = {
    ndx,
    nq: nq.data,
    vix: vix.data,
    tenYearYield: tnx.data,
    dxy: dxy.data,
    gold: gold.data,
    copper: copper.data,
    fedRate: fedRate.data,
    pmi: pmi.data,
    pe: pe.data,
    copperGoldRatio,
    updatedAt: new Date().toISOString()
  };

  return {
    snapshot,
    ndxHistory,
    dataSources,
    sources: sourceList(dataSources),
    warnings
  };
}
