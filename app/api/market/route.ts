import { NextResponse } from "next/server";
import { generateAiReport } from "@/lib/ai-report";
import { getCached, setCached } from "@/lib/cache";
import { collectMarketData } from "@/lib/data-sources";
import { buildFactorScores, getMarketRegime, getRiskLevel } from "@/lib/factors";
import { macd, maxDrawdownFromHigh, rollingHistoryScore, rsi, sma } from "@/lib/indicators";
import { DashboardData } from "@/types/market";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const revalidate = 0;

const CACHE_KEY = "market-dashboard-v1";
const CACHE_TTL = 30 * 60 * 1000;

export async function GET() {
  const cached = getCached<DashboardData>(CACHE_KEY);
  if (cached) {
    return NextResponse.json(cached, {
      headers: {
        "Cache-Control": "public, s-maxage=1800, stale-while-revalidate=300"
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
    dataQuality: market.warnings.length === 0 ? ("live" as const) : market.warnings.length < 3 ? ("partial" as const) : ("fallback" as const),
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
      "Cache-Control": "public, s-maxage=1800, stale-while-revalidate=300"
    }
  });
}
