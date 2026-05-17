import { MarketSnapshot, PricePoint } from "@/types/market";

const YAHOO_CHART = "https://query1.finance.yahoo.com/v8/finance/chart";
const FRED_SERIES = "https://api.stlouisfed.org/fred/series/observations";
const ALPHA_BASE = "https://www.alphavantage.co/query";

type YahooChartResponse = {
  chart?: {
    result?: Array<{
      timestamp?: number[];
      indicators?: {
        quote?: Array<{ close?: Array<number | null> }>;
      };
      meta?: {
        regularMarketPrice?: number;
        previousClose?: number;
      };
    }>;
  };
};

type FredObservation = {
  date: string;
  value: string;
};

type FetchOutcome<T> = {
  data: T;
  source: string;
  warning?: string;
};

async function fetchJson<T>(url: string, revalidate = 1800): Promise<T> {
  const response = await fetch(url, {
    next: { revalidate },
    headers: {
      "User-Agent": "Mozilla/5.0 QuantDashboard/1.0"
    }
  });

  if (!response.ok) {
    throw new Error(`Request failed: ${response.status}`);
  }

  return response.json() as Promise<T>;
}

export async function getYahooHistory(symbol: string, range = "1y", interval = "1d"): Promise<FetchOutcome<PricePoint[]>> {
  const url = `${YAHOO_CHART}/${encodeURIComponent(symbol)}?range=${range}&interval=${interval}`;
  const payload = await fetchJson<YahooChartResponse>(url);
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
    throw new Error(`No Yahoo data for ${symbol}`);
  }

  return { data, source: `Yahoo Finance:${symbol}` };
}

export async function getYahooLatest(symbol: string): Promise<FetchOutcome<number>> {
  const history = await getYahooHistory(symbol, "5d", "1d");
  return {
    data: history.data[history.data.length - 1].close,
    source: history.source
  };
}

async function getFredLatest(seriesId: string, limit = 12): Promise<FetchOutcome<number>> {
  const key = process.env.FRED_API_KEY;
  if (!key) {
    throw new Error("Missing FRED_API_KEY");
  }

  const url = `${FRED_SERIES}?series_id=${seriesId}&api_key=${key}&file_type=json&sort_order=desc&limit=${limit}`;
  const payload = await fetchJson<{ observations?: FredObservation[] }>(url, 3600);
  const observation = payload.observations?.find((item) => {
    const value = Number(item.value);
    return Number.isFinite(value);
  });
  const value = Number(observation?.value);

  if (!Number.isFinite(value)) {
    throw new Error(`No valid FRED data for ${seriesId}`);
  }

  return { data: value, source: `FRED:${seriesId}` };
}

async function getAlphaOverviewPe(symbol: string): Promise<FetchOutcome<number>> {
  const key = process.env.ALPHAVANTAGE_API_KEY;
  if (!key) {
    throw new Error("Missing ALPHAVANTAGE_API_KEY");
  }

  const url = `${ALPHA_BASE}?function=OVERVIEW&symbol=${symbol}&apikey=${key}`;
  const payload = await fetchJson<Record<string, string>>(url, 86400);
  const pe = Number(payload.PERatio || payload.ForwardPE);
  if (!Number.isFinite(pe) || pe <= 0) {
    throw new Error(`No AlphaVantage PE for ${symbol}`);
  }

  return { data: pe, source: `AlphaVantage:${symbol}` };
}

function estimateNasdaqPe(ndx: number) {
  const normalized = ndx / 1000;
  return Math.max(21, Math.min(38, normalized * 1.35));
}

function fallbackValue(label: string, value: number): FetchOutcome<number> {
  return {
    data: value,
    source: `Fallback:${label}`,
    warning: `${label} 使用内置降级值；配置 API key 后可提升实时性。`
  };
}

function derivedValue(label: string, value: number, basis: string): FetchOutcome<number> {
  return {
    data: value,
    source: `Derived:${label}`,
    warning: `${label} 使用${basis}估算；建议后续接入专业行情源。`
  };
}

async function safeLatest(symbol: string, fallback: number, label: string) {
  try {
    return await getYahooLatest(symbol);
  } catch {
    return fallbackValue(label, fallback);
  }
}

async function safeNasdaqFuture(ndx: number) {
  try {
    return await getYahooLatest("NQ=F");
  } catch {
    return derivedValue("纳指期货", ndx * 1.002, "NDX现货");
  }
}

async function safeFred(seriesId: string, fallback: number, label: string, limit = 12) {
  try {
    return await getFredLatest(seriesId, limit);
  } catch {
    return fallbackValue(label, fallback);
  }
}

async function safePmi() {
  try {
    return await getFredLatest("NAPM", 18);
  } catch {
    return fallbackValue("PMI", 50.3);
  }
}

async function safeNasdaqPe(ndx: number) {
  try {
    return await getAlphaOverviewPe("QQQ");
  } catch {
    return derivedValue("纳指100动态PE", estimateNasdaqPe(ndx), "NDX点位");
  }
}

export async function collectMarketData() {
  const warnings: string[] = [];
  const sources = new Set<string>();

  let ndxHistory: PricePoint[];
  try {
    const history = await getYahooHistory("^NDX", "1y", "1d");
    ndxHistory = history.data;
    sources.add(history.source);
  } catch {
    const today = Date.now();
    ndxHistory = Array.from({ length: 260 }, (_, index) => {
      const drift = 16600 + index * 18;
      const cycle = Math.sin(index / 13) * 520 + Math.cos(index / 31) * 340;
      return {
        date: new Date(today - (259 - index) * 86400000).toISOString().slice(0, 10),
        close: Math.round(drift + cycle)
      };
    });
    warnings.push("NDX 使用模拟历史序列；请检查网络或 Yahoo Finance 可用性。");
    sources.add("Fallback:NDX synthetic");
  }

  const ndx = ndxHistory[ndxHistory.length - 1].close;
  const [nq, vix, tnx, dxy, gold, copper, fedRate, pmi, pe] = await Promise.all([
    safeNasdaqFuture(ndx),
    safeLatest("^VIX", 19.5, "VIX"),
    safeLatest("^TNX", 43.5, "10年期美债收益率"),
    safeLatest("DX-Y.NYB", 104.2, "美元指数"),
    safeLatest("GC=F", 2350, "黄金"),
    safeLatest("HG=F", 4.55, "铜"),
    safeFred("DFF", 5.33, "美联储利率", 30),
    safePmi(),
    safeNasdaqPe(ndx)
  ]);

  [nq, vix, tnx, dxy, gold, copper, fedRate, pmi, pe].forEach((item) => {
    sources.add(item.source);
    if (item.warning) warnings.push(item.warning);
  });

  const tenYearYield = tnx.data > 20 ? tnx.data / 10 : tnx.data;
  const copperGoldRatio = copper.data / gold.data;

  const snapshot: MarketSnapshot = {
    ndx,
    nq: nq.data,
    vix: vix.data,
    tenYearYield,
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
    sources: Array.from(sources),
    warnings
  };
}
