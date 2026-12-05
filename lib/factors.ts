import { DcaAction, FactorScore, MarketRegime, RiskLevel, TechnicalState } from "@/types/market";
import { average, clamp, normalizeDirect, normalizeInverse } from "./indicators";

const factorWeights = { valuation: 0.18, vix: 0.14, trend: 0.28, macro: 0.22, drawdown: 0.18 } as const;

export function calculateCompositeScore(factors: FactorScore[]) {
  const scoreByKey = new Map(factors.map((factor) => [factor.key, factor.score]));
  let total = 0;
  for (const key of Object.keys(factorWeights) as Array<FactorScore["key"]>) {
    const score = scoreByKey.get(key);
    if (score == null || !Number.isFinite(score)) return null;
    total += score * factorWeights[key];
  }
  return Math.round(total);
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
  return 95;
}

function scoreDrawdownForDca(drawdown: number) {
  const depth = Math.abs(drawdown);
  if (depth < 2) return 20;
  return clamp(20 + normalizeDirect(depth, 2, 25) * 0.75);
}

// Continuous heuristic; thresholds are not statistically calibrated.
export function scoreRsi(value: number) {
  if (value <= 35) return 72;
  if (value <= 68) return 72 + normalizeDirect(value, 35, 68) * 0.08;
  return 80 - normalizeDirect(value, 68, 78) * 0.55;
}

export function buildFactorScores(input: {
  pe: number | null;
  vix: number | null;
  tenYearYield: number | null;
  fedRate: number | null;
  dxy: number | null;
  pmi: number | null;
  copperGoldRatio: number | null;
  previousCopperGoldRatio: number | null;
  technicals: TechnicalState;
  technicalsValid: boolean;
}) {
  const { pe, vix, tenYearYield, fedRate, dxy, pmi, copperGoldRatio, previousCopperGoldRatio } = input;
  const valuationScore = pe == null ? null : normalizeInverse(pe, 18, 32);
  const vixScore = vix == null ? null : scoreVixForDca(vix);
  const trendDistance = normalizeDirect(input.technicals.sma20 / input.technicals.sma60, 0.96, 1.08);
  const macdScore = input.technicals.macd >= input.technicals.macdSignal ? 68 : 38;
  const trendScore = input.technicalsValid ? average([trendDistance, scoreRsi(input.technicals.rsi), macdScore]) : null;
  const macroScore = tenYearYield == null || fedRate == null || dxy == null || pmi == null ||
    copperGoldRatio == null || previousCopperGoldRatio == null ? null : average([
      normalizeInverse(tenYearYield, 3.1, 5.2), normalizeInverse(fedRate, 2.5, 5.75),
      normalizeInverse(dxy, 96, 110), normalizeDirect(pmi, 45, 55),
      normalizeDirect(copperGoldRatio / previousCopperGoldRatio, 0.94, 1.05)
    ]);
  const drawdownScore = input.technicalsValid ? scoreDrawdownForDca(input.technicals.drawdown) : null;
  const rounded = (score: number | null) => score == null ? null : Math.round(score);

  const factors: FactorScore[] = [
    {
      key: "valuation",
      label: "Forward PE估值因子",
      score: rounded(valuationScore),
      value: pe == null ? "缺数据" : `${pe.toFixed(1)}x`,
      interpretation: pe == null ? "缺同口径、有日期的纳指100预期PE" : pe > 28 ? "预期估值压力较高，安全边际偏薄" : pe < 22 ? "预期估值进入长期配置友好区间" : "预期估值处于中性区间"
    },
    {
      key: "vix",
      label: "VIX情绪因子",
      score: rounded(vixScore),
      value: vix?.toFixed(2) ?? "缺数据",
      interpretation: vix == null ? "缺有效VIX" : vix < 13 ? "情绪偏满，暂时不适合加速" : vix > 28 ? "恐慌抬升，长期定投补偿改善" : "情绪处于可交易区间"
    },
    {
      key: "trend",
      label: "趋势因子",
      score: rounded(trendScore),
      value: `RSI ${input.technicals.rsi.toFixed(1)}`,
      interpretation: !input.technicalsValid ? "缺足够或及时的收盘数据" : input.technicals.macd >= input.technicals.macdSignal ? "MACD在信号线上方，不等同于趋势转强" : "MACD低于信号线"
    },
    {
      key: "macro",
      label: "宏观因子",
      score: rounded(macroScore),
      value: tenYearYield == null ? "10Y 缺数据" : `10Y ${tenYearYield.toFixed(2)}%`,
      interpretation: macroScore == null ? "宏观输入缺失或过期" : (tenYearYield ?? 0) > 4.7 || (dxy ?? 0) > 106 ? "利率或美元环境形成压力" : "宏观流动性压力可控"
    },
    {
      key: "drawdown",
      label: "回撤因子",
      score: rounded(drawdownScore),
      value: `${input.technicals.drawdown.toFixed(2)}%`,
      interpretation: Math.abs(input.technicals.drawdown) > 15 ? "回撤释放风险，长期定投赔率提升" : "回撤不深，适合控制节奏而不是加速"
    }
  ];

  const totalScore = calculateCompositeScore(factors);

  return {
    factors,
    totalScore,
    riskLevel: totalScore == null ? null : getRiskLevel(totalScore),
    dcaAction: totalScore == null ? null : getDcaMultiplier(totalScore)
  };
}

export function getMarketRegime(input: {
  macroScore: number | null;
  trendScore: number | null;
  vix: number | null;
  pmi: number | null;
  copperGoldRatio: number | null;
  previousCopperGoldRatio: number | null;
}): MarketRegime {
  if (input.vix == null || input.pmi == null || input.copperGoldRatio == null || input.previousCopperGoldRatio == null || input.macroScore == null || input.trendScore == null) return "数据不足";
  const copperGoldUp = input.copperGoldRatio >= input.previousCopperGoldRatio;
  if (input.vix > 28 && input.pmi < 49) return "衰退交易";
  if (input.vix > 25 && !copperGoldUp) return "避险行情";
  if (input.macroScore > 62 && input.trendScore > 55) return "流动性行情";
  return "盈利驱动行情";
}
