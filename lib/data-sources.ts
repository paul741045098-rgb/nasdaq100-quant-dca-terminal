import { findIsmPressRelease, ismPressRoom, ismReportingMonths, latestVerifiedForwardPe, parseIsmManufacturingPmi, parseIsmPressRelease, verifiedIsmManufacturingPmi } from "./source-quality";
import { MarketDataSource, MarketFieldKey, MarketSnapshot, PricePoint } from "@/types/market";

const YAHOO_CHART = "https://query1.finance.yahoo.com/v8/finance/chart";
const NASDAQ_HISTORICAL = "https://api.nasdaq.com/api/quote/NDX/historical";
const CNBC_QUOTE = "https://quote.cnbc.com/quote-html-webservice/quote.htm";
const STOOQ_QUOTE = "https://stooq.com/q/l/";
const FRED_SERIES = "https://api.stlouisfed.org/fred/series/observations";
const FMP_BASE = "https://financialmodelingprep.com/stable";
const POLYGON_BASE = "https://api.polygon.io";

type YahooChartResult = {
  timestamp?: number[];
  indicators?: {
    quote?: Array<{ close?: Array<number | null> }>;
  };
  meta?: {
    regularMarketPrice?: number;
    regularMarketTime?: number;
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
      status: "delayed",
      asOf: result.meta?.regularMarketPrice != null
        ? parseMarketTimestamp(result.meta.regularMarketTime == null ? undefined : String(result.meta.regularMarketTime * 1000))
        : latest?.asOf,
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
      status: "delayed",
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
  const asOf = columns[1] && columns[2] && columns[1] !== "N/D" ? parseMarketTimestamp(undefined, `${columns[1]}T${columns[2]}`) : undefined;

  return {
    data: value,
    source: {
      key: input.key,
      label: input.label,
      value,
      source: `Stooq:${input.stooqSymbol}`,
      status: "delayed",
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
      asOf: quote?.timestamp ? parseMarketTimestamp(String(quote.timestamp * 1000)) : undefined,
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
  const result = payload.results?.find((item) => item.ticker === input.polygonTicker);
  const rawValue = Number(result?.value ?? result?.session?.close ?? result?.session?.previous_close);
  assertPositive(rawValue, `No valid Polygon index quote for ${input.polygonTicker}`);

  const value = input.transform ? input.transform(rawValue) : rawValue;
  const lastUpdatedMs = result?.last_updated ? Math.floor(result.last_updated / 1_000_000) : undefined;

  return {
    data: value,
    source: {
      key: input.key,
      label: input.label,
      value,
      source: `Polygon:${input.polygonTicker}`,
      status: result?.timeframe === "REAL-TIME" ? "live" : "delayed",
      asOf: lastUpdatedMs == null ? undefined : parseMarketTimestamp(String(lastUpdatedMs)),
      note: result?.timeframe === "REAL-TIME" ? "Polygon 授权实时指数行情" : "Polygon 授权延迟指数行情"
    }
  };
}

function parseMarketTimestamp(ms?: string, fallback?: string) {
  const numericMs = Number(ms);
  const timestamp = Number.isFinite(numericMs) && numericMs > 0
    ? numericMs
    : fallback && /(?:Z|[+-]\d{2}:?\d{2}|\b(?:GMT|UTC|EST|EDT))$/i.test(fallback.trim()) ? Date.parse(fallback) : NaN;
  return Number.isFinite(timestamp) && timestamp <= Date.now() ? new Date(timestamp).toISOString() : undefined;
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
  const observation = payload.observations?.find((item) => item.value.trim() !== "" && Number.isFinite(Number(item.value)) && Date.parse(item.date) <= Date.now());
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

function missingOutcome(key: "pe" | "pmi", label: string, note: string): FetchOutcome<null> {
  return { data: null, source: { key, label, value: null, source: "未获得可靠数据", status: "missing", note }, warning: note };
}

function getNasdaqPe(): FetchOutcome<number | null> {
  const observed = latestVerifiedForwardPe(process.env, new Date());
  if (!observed) return missingOutcome("pe", "纳指100预期PE", "缺少有来源和日期的纳指100 Forward PE，不以点位或其他 PE 代填。");
  return {
    data: observed.value,
    source: {
      key: "pe", label: "纳指100预期PE", value: observed.value, source: observed.source,
      status: "latest-valid", asOf: observed.asOf, note: "人工核验的纳指100预期市盈率，超过14天失效。"
    }
  };
}

async function getIsmPmi(): Promise<FetchOutcome<number | null>> {
  const months = ismReportingMonths(new Date());
  const publicReleases = fetchText(ismPressRoom, 3600, 5500).catch(() => "");
  const replies = await Promise.allSettled(months.map(async (month) => {
    const url = `https://www.ismworld.org/supply-management-news-and-reports/reports/ism-pmi-reports/pmi/${month.name}/`;
    const direct = parseIsmManufacturingPmi(await fetchText(url, 3600, 4000).catch(() => ""), month);
    if (direct != null) return { value: direct, url, month, syndicated: false };
    const pressUrl = findIsmPressRelease(await publicReleases, month);
    if (pressUrl) {
      const value = parseIsmPressRelease(await fetchText(pressUrl, 3600, 5500).catch(() => ""), month);
      if (value != null) return { value, url: pressUrl, month, syndicated: true };
    }
    const verified = verifiedIsmManufacturingPmi(month.period);
    return verified ? { ...verified, month, syndicated: true } : null;
  }));
  for (const reply of replies) {
    if (reply.status !== "fulfilled" || !reply.value) continue;
    const { value, url, month, syndicated } = reply.value;
    return { data: value, source: { key: "pmi", label: "ISM制造业PMI", value, source: url,
      status: "latest-valid", asOf: month.period,
      note: syndicated ? "ISM 发布的月报（PR Newswire 分发，显示所属月份）" : "ISM 官方月报（显示所属月份）" },
      ...(month === months[1] ? { warning: "本期ISM制造业PMI尚未核验，页面保留上期读数，不用于倍率。"} : {}) };
  }
  return missingOutcome("pmi", "ISM制造业PMI", "无法核验 ISM 制造业 PMI，不使用固定 50。");
}

type QuoteKey = Exclude<NumericMarketFieldKey, "pe" | "pmi">;

function unavailableQuote(key: QuoteKey, label: string): FetchOutcome<null> {
  return {
    data: null, source: { key, label, value: null, source: "未获得可靠数据", status: "missing" },
    warning: `${label}未获取到具有可核验时间的报价，未代填数字。`
  };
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
    .filter((candidate) => sourceTime(candidate.source) > 0)
    .sort((left, right) => sourceTime(right.source) - sourceTime(left.source));

  if (candidates.length > 0) {
    return candidates[0];
  }

  const reason = results.find((result): result is PromiseRejectedResult => result.status === "rejected")?.reason;
  throw reason instanceof Error ? reason : new Error("All data providers failed");
}

async function safeQuote(input: QuoteInput & { key: QuoteKey }) {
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
    return unavailableQuote(input.key, input.label);
  }
}

async function safeNasdaqFuture() {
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
    return unavailableQuote("nq", "纳指期货");
  }
}

async function safeFred(input: { key: QuoteKey; label: string; seriesId: string; limit?: number }) {
  try {
    return await getFredLatest(input);
  } catch (error) {
    return unavailableQuote(input.key, input.label);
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
    return unavailableQuote("tenYearYield", "10年期美债收益率");
  }
}

async function getYahooRecentCloses(symbol: string, transform?: (value: number) => number) {
  const result = await getYahooHistory(symbol, "10d", "1d");
  return result.data.map((point) => ({
    ...point,
    close: transform ? transform(point.close) : point.close
  }));
}

async function getCopperGoldRatios() {
  try {
    const [copperHistory, goldHistory] = await Promise.all([
      getYahooRecentCloses("HG=F", (value) => (value > 20 ? value / 100 : value)),
      getYahooRecentCloses("GC=F")
    ]);
    const goldByDate = new Map(goldHistory.map((point) => [point.date, point.close]));
    const matched = copperHistory.map((point) => {
      const goldClose = goldByDate.get(point.date);
      return goldClose ? { date: point.date, ratio: point.close / goldClose } : null;
    }).filter(isRatioPoint).sort((a, b) => a.date.localeCompare(b.date));
    const previous = matched.at(-2);
    const current = matched.at(-1);
    if (current && previous && current.date !== previous.date) {
      return { current: current.ratio, previous: previous.ratio, asOf: current.date };
    }
  } catch { /* No imputation when a matched pair is unavailable. */ }
  return { current: null, previous: null, asOf: undefined, warning: "铜金比缺少同日的两组有效日线；不以中性值代填。" };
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
    safeNasdaqFuture(),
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
    getIsmPmi(),
    Promise.resolve(getNasdaqPe())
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

  const copperGoldRatios = await getCopperGoldRatios();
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
    previousCopperGoldRatio: copperGoldRatios.previous,
    copperGoldAsOf: copperGoldRatios.asOf,
    pmiCurrent: pmi.source.asOf === ismReportingMonths(new Date())[0].period
  };
}
