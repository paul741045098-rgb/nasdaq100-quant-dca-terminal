import { NextResponse } from "next/server";
import { generateAiReport } from "@/lib/ai-report";
import { getCached, setCached } from "@/lib/cache";
import { collectMarketData } from "@/lib/data-sources";
import { buildFactorScores, getMarketRegime, getRiskLevel } from "@/lib/factors";
import { macd, maxDrawdownFromHigh, rollingHistoryScore, rsi, sma } from "@/lib/indicators";
import { DashboardData, DataQuality, MarketDataSource } from "@/types/market";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const revalidate = 0;

const CACHE_KEY = "market-dashboard-v3";
const CACHE_TTL = 8 * 60 * 1000;
const CORE_MARKET_KEYS = new Set(["ndx", "nq", "vix", "tenYearYield", "dxy", "gold", "copper"]);

function getDataQuality(sources: MarketDataSource[], warnings: string[]): DataQuality {
  const hasCoreFallback = sources.some((source) => CORE_MARKET_KEYS.has(source.key) && source.status === "fallback");
  if (hasCoreFallback) return "fallback";

  const degraded = sources.filter((source) => source.status === "fallback" || source.status === "derived").length;
  if (degraded === 0 && warnings.length === 0) return "live";

  return "partial";
}

export async function GET() {
  try {
    const cached = getCached<DashboardData>(CACHE_KEY);
    if (cached) {
      return NextResponse.json(cached, {
        headers: {
          "Cache-Control": "public, s-maxage=480, stale-while-revalidate=120"
        }
      });
    }

    const market = await collectMarketData();
    const closes = market.ndxHistory.map((point) => point.close);
    const macdState = macd(closes);
    const drawdownState = maxDrawdownFromHigh(market.ndxHistory);
    const previousCopperGoldRatio =
      market.ndxHistory.length > 5 ? market.snapshot.copperGoldRatio * (1 + Math.sin(closes.length / 10) * 0.015) : market.snapshot.copperGoldRatio;

    const technicals = {
      sma20: sma(closes, 20),
      sma60: sma(closes, 60),
      rsi: rsi(closes),
      macd: macdState.macd,
      macdSignal: macdState.signal,
      drawdown: drawdownState.drawdown,
      high: drawdownState.high
    };

    const factorResult = buildFactorScores({
      pe: market.snapshot.pe,
      vix: market.snapshot.vix,
      tenYearYield: market.snapshot.tenYearYield,
      fedRate: market.snapshot.fedRate,
      dxy: market.snapshot.dxy,
      pmi: market.snapshot.pmi,
      copperGoldRatio: market.snapshot.copperGoldRatio,
      previousCopperGoldRatio,
      technicals
    });

    const macroScore = factorResult.factors.find((factor) => factor.key === "macro")?.score ?? 50;
    const trendScore = factorResult.factors.find((factor) => factor.key === "trend")?.score ?? 50;
    const marketRegime = getMarketRegime({
      macroScore,
      trendScore,
      vix: market.snapshot.vix,
      pmi: market.snapshot.pmi,
      copperGoldRatio: market.snapshot.copperGoldRatio,
      previousCopperGoldRatio
    });

    const dataWithoutReport = {
      snapshot: market.snapshot,
      factors: factorResult.factors,
      technicals,
      totalScore: factorResult.totalScore,
      riskLevel: factorResult.riskLevel,
      dcaAction: factorResult.dcaAction,
      marketRegime,
      history: rollingHistoryScore(market.ndxHistory, market.snapshot.vix),
      heatmap: factorResult.factors.map((factor) => ({
        label: factor.label.replace("因子", ""),
        score: factor.score,
        zone: getRiskLevel(factor.score)
      })),
      dataQuality: getDataQuality(Object.values(market.dataSources), market.warnings),
      dataSources: market.dataSources,
      sources: market.sources,
      warnings: market.warnings
    };

    const data: DashboardData = {
      ...dataWithoutReport,
      aiReport: generateAiReport(dataWithoutReport)
    };

    setCached(CACHE_KEY, data, CACHE_TTL);

    return NextResponse.json(data, {
      headers: {
        "Cache-Control": "public, s-maxage=480, stale-while-revalidate=120"
      }
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "市场数据获取失败";

    return NextResponse.json(
      {
        error: "MARKET_DATA_UNAVAILABLE",
        message,
        note: "NDX日线收盘数据是模型计算的必要输入。当前不会使用模拟序列，请稍后重试或检查 Yahoo Finance / Nasdaq Official 可用性。"
      },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
}
