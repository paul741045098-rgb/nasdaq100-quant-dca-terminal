import { DcaAction, FactorScore, MarketRegime, RiskLevel, TechnicalState } from "@/types/market";
import { average, clamp, normalizeDirect, normalizeInverse } from "./indicators";

export function calculateCompositeScore(factors: FactorScore[]) {
  const scoreByKey = new Map(factors.map((factor) => [factor.key, factor.score]));

  return Math.round(
    (scoreByKey.get("valuation") ?? 50) * 0.18 +
      (scoreByKey.get("vix") ?? 50) * 0.14 +
      (scoreByKey.get("trend") ?? 50) * 0.28 +
      (scoreByKey.get("macro") ?? 50) * 0.22 +
      (scoreByKey.get("drawdown") ?? 50) * 0.18
  );
}

export function getRiskLevel(score: number): RiskLevel {
  if (score <= 20) return "极危险";
  if (score <= 35) return "偏危险";
  if (score <= 60) return "中性";
  if (score <= 80) return "偏安全";
  return "安全";
}

export function getDcaMultiplier(score: number): DcaAction {
  if (score <= 20) return "暂停定投";
  if (score <= 35) return "0.5倍";
  if (score <= 60) return "1倍";
  if (score <= 80) return "1.5倍";
  return "2倍";
}

export const getDcaAction = getDcaMultiplier;

function scoreVixForDca(vix: number) {
  if (vix < 12) return 25;
  if (vix < 16) return 30 + normalizeDirect(vix, 12, 16) * 0.2;
  if (vix < 24) return 50 + normalizeDirect(vix, 16, 24) * 0.25;
  if (vix < 35) return 75 + normalizeDirect(vix, 24, 35) * 0.2;
  return 90;
}

function scoreDrawdownForDca(drawdown: number) {
  const depth = Math.abs(drawdown);
  if (depth < 2) return 20;
  return clamp(20 + normalizeDirect(depth, 2, 25) * 0.75);
}

export function buildFactorScores(input: {
  pe: number;
  vix: number;
  tenYearYield: number;
  fedRate: number;
  dxy: number;
  pmi: number;
  copperGoldRatio: number;
  previousCopperGoldRatio: number;
  technicals: TechnicalState;
}) {
  const valuationScore = normalizeInverse(input.pe, 18, 32);
  const vixScore = scoreVixForDca(input.vix);
  const trendDistance20 = normalizeDirect(input.technicals.sma20 ? input.technicals.sma20 / input.technicals.sma60 : 1, 0.96, 1.08);
  const rsiScore = input.technicals.rsi > 78 ? 25 : input.technicals.rsi < 35 ? 72 : normalizeDirect(input.technicals.rsi, 35, 68);
  const macdScore = input.technicals.macd >= input.technicals.macdSignal ? 68 : 38;
  const trendScore = average([trendDistance20, rsiScore, macdScore]);
  const yieldScore = normalizeInverse(input.tenYearYield, 3.1, 5.2);
  const fedScore = normalizeInverse(input.fedRate, 2.5, 5.75);
  const dxyScore = normalizeInverse(input.dxy, 96, 110);
  const pmiScore = normalizeDirect(input.pmi, 45, 55);
  const copperGoldMomentum = normalizeDirect(input.copperGoldRatio / input.previousCopperGoldRatio, 0.94, 1.05);
  const macroScore = average([yieldScore, fedScore, dxyScore, pmiScore, copperGoldMomentum]);
  const drawdownScore = scoreDrawdownForDca(input.technicals.drawdown);

  const factors: FactorScore[] = [
    {
      key: "valuation",
      label: "Forward PE估值因子",
      score: Math.round(valuationScore),
      value: `${input.pe.toFixed(1)}x`,
      interpretation: input.pe > 28 ? "预期估值压力较高，安全边际偏薄" : input.pe < 22 ? "预期估值进入长期配置友好区间" : "预期估值处于中性区间"
    },
    {
      key: "vix",
      label: "VIX情绪因子",
      score: Math.round(vixScore),
      value: input.vix.toFixed(2),
      interpretation: input.vix < 13 ? "情绪偏满，暂时不适合加速" : input.vix > 28 ? "恐慌抬升，长期定投补偿改善" : "情绪处于可交易区间"
    },
    {
      key: "trend",
      label: "趋势因子",
      score: Math.round(trendScore),
      value: `RSI ${input.technicals.rsi.toFixed(1)}`,
      interpretation: input.technicals.macd >= input.technicals.macdSignal ? "趋势结构尚未破坏" : "趋势动能降温，等待确认"
    },
    {
      key: "macro",
      label: "宏观因子",
      score: Math.round(macroScore),
      value: `10Y ${input.tenYearYield.toFixed(2)}%`,
      interpretation: input.tenYearYield > 4.7 || input.dxy > 106 ? "利率或美元环境形成压力" : "宏观流动性压力可控"
    },
    {
      key: "drawdown",
      label: "回撤因子",
      score: Math.round(drawdownScore),
      value: `${input.technicals.drawdown.toFixed(2)}%`,
      interpretation: Math.abs(input.technicals.drawdown) > 15 ? "回撤释放风险，长期定投赔率提升" : "回撤不深，适合控制节奏而不是加速"
    }
  ];

  const totalScore = calculateCompositeScore(factors);

  return {
    factors,
    totalScore,
    riskLevel: getRiskLevel(totalScore),
    dcaAction: getDcaMultiplier(totalScore)
  };
}

export function getMarketRegime(input: {
  macroScore: number;
  trendScore: number;
  vix: number;
  pmi: number;
  copperGoldRatio: number;
  previousCopperGoldRatio: number;
}): MarketRegime {
  const copperGoldUp = input.copperGoldRatio >= input.previousCopperGoldRatio;
  if (input.vix > 28 && input.pmi < 49) return "衰退交易";
  if (input.vix > 25 && !copperGoldUp) return "避险行情";
  if (input.macroScore > 62 && input.trendScore > 55) return "流动性行情";
  return "盈利驱动行情";
}
