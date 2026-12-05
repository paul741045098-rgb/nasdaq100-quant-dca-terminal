import { DashboardData, DcaAction, FactorScore, RiskLevel } from "@/types/market";

const dcaPhrase: Record<DcaAction, string> = {
  暂停定投: "暂停定投",
  "0.5倍": "0.5倍防守定投",
  "1倍": "1.0倍标准定投",
  "1.5倍": "1.5倍积极定投",
  "2倍": "2.0倍加倍投入"
};

function factor(factors: FactorScore[], key: FactorScore["key"]) {
  return factors.find((item) => item.key === key)?.score ?? 50;
}

function riskLabel(level: RiskLevel) {
  return `${({极危险:"吸引力很低",偏危险:"吸引力较低",中性:"吸引力中性",偏安全:"吸引力较高",安全:"吸引力很高"})[level]}`;
}

function degradedMacroNote(data: Omit<DashboardData, "aiReport">) {
  const hasMacroFallback = data.dataSources.fedRate?.status === "fallback" || data.dataSources.pmi?.status === "fallback";
  return hasMacroFallback ? "Fed或PMI存在降级值，宏观分数先按部分可信处理。" : "";
}

export function generateDailyAssessment(data: Omit<DashboardData, "aiReport">) {
  if (data.totalScore == null || data.riskLevel == null || data.dcaAction == null) {
    return "五因子输入未通过数据核验，本期不发布综合分或定投倍率。可查看其余已核验因子和来源。";
  }
  const valuation = factor(data.factors, "valuation");
  const vix = factor(data.factors, "vix");
  const trend = factor(data.factors, "trend");
  const macro = factor(data.factors, "macro");
  const drawdown = factor(data.factors, "drawdown");

  const drags = [
    valuation < 45 ? "Forward PE估值压力较高" : "",
    vix < 35 ? "市场情绪偏满，暂时不适合加速" : "",
    macro < 45 ? "利率或美元环境形成压力" : "",
    drawdown < 35 ? "指数回撤不深，买入节奏需要控制" : ""
  ].filter(Boolean);

  const supports = [
    trend >= 60 ? "趋势结构尚未破坏" : "",
    vix >= 55 ? "波动补偿有所回升" : "",
    drawdown >= 65 ? "回撤已提升长期投入赔率" : "",
    macro >= 60 ? "宏观流动性压力相对可控" : ""
  ].filter(Boolean);

  const mainRisk = drags.length ? drags.slice(0, 2).join("，") : "五因子未出现单一极端拖累";
  const supportText = supports.length ? supports.slice(0, 2).join("，") : "趋势与宏观信号仍需继续确认";
  const nextSignal =
    data.totalScore <= 35
      ? "VIX能否回升、估值能否回落，或者指数是否出现有效回撤"
      : data.totalScore <= 60
        ? "趋势能否维持，以及美元和美债收益率是否继续缓和"
        : "VIX和RSI是否继续过热，避免在快速上涨后追得太急";
  const dataNote = degradedMacroNote(data);

  return `今日NDX综合评分为${data.totalScore}分，处于${riskLabel(data.riskLevel)}。主要压力来自${mainRisk}；同时${supportText}。当前更适合${dcaPhrase[data.dcaAction]}，保持基础节奏，不追着一次性加仓。${dataNote ? `${dataNote}` : ""}下一步重点观察${nextSignal}。`;
}

export const generateAiReport = generateDailyAssessment;
