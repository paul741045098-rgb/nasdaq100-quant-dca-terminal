import { NextResponse } from "next/server";
import { generateAiReport } from "@/lib/ai-report";
import { getCached, setCached } from "@/lib/cache";
import { collectMarketData } from "@/lib/data-sources";
import { buildFactorScores, getMarketRegime, getRiskLevel } from "@/lib/factors";
import { macd, maxDrawdownFromHigh, marketPriceHistory, rsi, sma } from "@/lib/indicators";
import { recentDate } from "@/lib/source-quality";
import { DashboardData, DataQuality, MarketDataSource } from "@/types/market";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const revalidate = 0;

const CACHE_KEY = "market-dashboard-v6";
const CACHE_TTL = 5 * 60 * 1000;
const CORE_MARKET_KEYS = new Set(["ndxClose", "nq", "vix", "tenYearYield", "dxy", "gold", "copper"]);

function getDataQuality(sources: MarketDataSource[], warnings: string[]): DataQuality {
  const hasCoreFallback = sources.some((source) => CORE_MARKET_KEYS.has(source.key) && (source.status === "fallback" || source.status === "missing"));
  if (hasCoreFallback) return "fallback";

  const degraded = sources.filter((source) => source.status === "fallback" || source.status === "derived" || source.status === "missing").length;
  if (degraded === 0 && warnings.length === 0) return "live";

  return "partial";
}

export async function GET() {
  try {
    const cached = getCached<DashboardData>(CACHE_KEY);
    if (cached) {
      return NextResponse.json(cached, {
        headers: {
          "Cache-Control": "public, s-maxage=300, stale-while-revalidate=60"
        }
      });
    }

    const market = await collectMarketData();
    const closes = market.ndxHistory.map((point) => point.close);
    const macdState = macd(closes);
    const drawdownState = maxDrawdownFromHigh(market.ndxHistory);
    const now = new Date();
    const isUsable = (key: "vix" | "tenYearYield" | "fedRate" | "dxy") => {
      const source = market.dataSources[key];
      return source.status !== "fallback" && source.status !== "missing" && source.status !== "derived" &&
        recentDate(source.asOf, now, 7) ? source.value : null;
    };
    const validCopperGold = recentDate(market.copperGoldAsOf, now, 7);
    const previousCopperGoldRatio = validCopperGold ? market.previousCopperGoldRatio : null;
    const copperGoldRatio = validCopperGold ? market.snapshot.copperGoldRatio : null;
    const vix = isUsable("vix");
    const pmi = market.pmiCurrent ? market.snapshot.pmi : null;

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
      vix,
      tenYearYield: isUsable("tenYearYield"),
      fedRate: isUsable("fedRate"),
      dxy: isUsable("dxy"),
      pmi,
      copperGoldRatio,
      previousCopperGoldRatio,
      technicals,
      technicalsValid: closes.length >= 60 && recentDate(market.dataSources.ndxClose.asOf, now, 7)
    });

    const macroScore = factorResult.factors.find((factor) => factor.key === "macro")?.score ?? null;
    const trendScore = factorResult.factors.find((factor) => factor.key === "trend")?.score ?? null;
    const marketRegime = getMarketRegime({
      macroScore,
      trendScore,
      vix,
      pmi,
      copperGoldRatio,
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
      history: marketPriceHistory(market.ndxHistory),
      heatmap: factorResult.factors.map((factor) => ({
        label: factor.label.replace("因子", ""),
        score: factor.score,
        zone: factor.score == null ? null : getRiskLevel(factor.score)
      })),
      dataQuality: getDataQuality(Object.values(market.dataSources), factorResult.totalScore == null ? ["评分输入缺失"] : market.warnings),
      dataSources: market.dataSources,
      sources: market.sources,
      warnings: factorResult.totalScore == null
        ? [`未生成五因子倍率：${factorResult.factors.filter((factor) => factor.score == null).map((factor) => factor.label).join("、")}缺少可靠输入。`, ...market.warnings]
        : market.warnings
    };

    const data: DashboardData = {
      ...dataWithoutReport,
      aiReport: generateAiReport(dataWithoutReport)
    };

    setCached(CACHE_KEY, data, CACHE_TTL);

    return NextResponse.json(data, {
      headers: {
        "Cache-Control": "public, s-maxage=300, stale-while-revalidate=60"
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
