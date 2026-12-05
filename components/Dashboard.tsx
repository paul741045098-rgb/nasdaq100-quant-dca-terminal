"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  PolarAngleAxis,
  RadialBar,
  RadialBarChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from "recharts";
import { DashboardData, DcaAction, FactorScore, MarketDataSource, RiskLevel } from "@/types/market";

const LOCAL_CACHE_KEY = "nasdaq-five-factor-cache-v6";
const REFRESH_MS = 5 * 60 * 1000;

const riskColor: Record<RiskLevel, string> = {
  极危险: "#e26464",
  偏危险: "#e99458",
  中性: "#d9c46b",
  偏安全: "#5fc7b2",
  安全: "#66c7e6"
};

const riskEnglish: Record<RiskLevel, string> = {
  极危险: "Very Low",
  偏危险: "Low",
  中性: "Neutral",
  偏安全: "High",
  安全: "Very High"
};

const signalLabel: Record<RiskLevel, string> = { 极危险: "吸引力很低", 偏危险: "吸引力较低", 中性: "吸引力中性", 偏安全: "吸引力较高", 安全: "吸引力很高" };

const dcaEnglish: Record<DcaAction, string> = {
  暂停定投: "Pause",
  "0.5倍": "Defensive DCA",
  "1倍": "Standard DCA",
  "1.5倍": "Aggressive DCA",
  "2倍": "Strong Accumulation"
};

const factorColor: Record<FactorScore["key"], string> = {
  valuation: "#6bb8ff",
  vix: "#e99458",
  trend: "#5fc7b2",
  macro: "#96a8ff",
  drawdown: "#d9c46b"
};

const sourceStatusLabel: Record<MarketDataSource["status"], string> = {
  live: "实时",
  close: "收盘",
  "latest-valid": "最新有效",
  derived: "估算",
  fallback: "降级",
  missing: "缺数据",
  delayed: "延迟或收盘"
};

const dataQualityLabel: Record<DashboardData["dataQuality"], string> = {
  live: "数据正常",
  partial: "部分降级",
  fallback: "数据降级"
};

type FactorDetail = {
  zh: string;
  en: string;
  rows: Array<{ label: string; value: string }>;
  note: string;
  zone: string;
};

function formatNumber(value: number, digits = 2) {
  return new Intl.NumberFormat("zh-CN", {
    maximumFractionDigits: digits,
    minimumFractionDigits: digits
  }).format(value);
}

function marketValue(source: MarketDataSource, digits = 2, unit = "") {
  if (source.value == null || source.status === "fallback" || source.status === "missing") return "缺数据";
  const figure = `${formatNumber(source.value, digits)}${unit}`;
  return source.status === "derived" ? `${figure}（估算）` : figure;
}

function formatTime(value?: string) {
  if (!value) return "N/A";
  if (/^\d{4}-\d{2}(?:-\d{2})?$/.test(value)) return value;
  if (!Number.isFinite(Date.parse(value))) return "时间未知";
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).format(new Date(value));
}

function getCachedDashboard() {
  if (typeof window === "undefined") return null;
  const raw = window.localStorage.getItem(LOCAL_CACHE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { savedAt: number; data: DashboardData };
    if (Date.now() - parsed.savedAt < REFRESH_MS) {
      return parsed.data;
    }
  } catch {
    return null;
  }
  return null;
}

function saveCachedDashboard(data: DashboardData) {
  window.localStorage.setItem(
    LOCAL_CACHE_KEY,
    JSON.stringify({
      savedAt: Date.now(),
      data
    })
  );
}

function getScoreConclusion(score: number | null) {
  if (score == null) return "缺少可靠输入，不生成综合分或倍率。";
  if (score <= 20) return "风险收益比显著偏低，建议暂停定投并等待更高安全边际。";
  if (score <= 35) return "当前赔率偏弱，适合降低节奏，等待更好的买点。";
  if (score <= 60) return "趋势和风险补偿都不极端，适合保持基础节奏。";
  if (score <= 80) return "安全边际有所改善，可适度提高定投强度。";
  return "风险补偿较充分，适合执行更积极的长期累积。";
}

function getTriggerReason(data: DashboardData) {
  if (data.dcaAction == null) return "这是数据不足，不是暂停定投信号。";
  const factor = (key: FactorScore["key"]) => data.factors.find((item) => item.key === key)?.score ?? 50;
  const reasons = [
    factor("valuation") < 45 ? "估值偏高" : "",
    factor("vix") < 35 ? "情绪偏满" : factor("vix") >= 65 ? "恐慌补偿抬升" : "",
    factor("trend") >= 60 ? "趋势未破" : factor("trend") < 40 ? "趋势转弱" : "",
    factor("macro") < 45 ? "宏观承压" : "",
    factor("drawdown") < 35 ? "回撤不深" : factor("drawdown") >= 65 ? "回撤释放" : ""
  ].filter(Boolean);

  if (reasons.length === 0) return "五因子信号处于均衡状态，适合按纪律执行。";
  return `${reasons.slice(0, 3).join(" + ")}，对应当前${data.dcaAction}指令。`;
}

function getFactorTone(score: number | null) {
  if (score == null) return "neutral";
  if (score >= 60) return "support";
  if (score < 40) return "pressure";
  return "neutral";
}

function getNdxDisplayMode(data: DashboardData) {
  return data.snapshot.ndxLive ? "实时/延迟" : "最近收盘";
}

function getValuationZone(pe: number | null) {
  if (pe == null) return "缺数据";
  if (pe >= 28) return "偏贵 Expensive";
  if (pe <= 22) return "偏低 Attractive";
  return "中性 Neutral";
}

function getSentimentZone(vix: number | null) {
  if (vix == null) return "缺数据";
  if (vix < 13) return "过度乐观 Complacent";
  if (vix > 28) return "恐慌 Fearful";
  return "中性 Balanced";
}

function getFactorDetail(factor: FactorScore, data: DashboardData): FactorDetail {
  const { snapshot, technicals } = data;

  const details: Record<FactorScore["key"], FactorDetail> = {
    valuation: {
      zh: "Forward PE估值因子",
      en: "Valuation Factor",
      zone: getValuationZone(snapshot.pe),
      rows: [
        { label: "预期PE Forward PE", value: snapshot.pe == null ? "缺数据" : `${snapshot.pe.toFixed(1)}x` },
        { label: "估值区间 Valuation Zone", value: getValuationZone(snapshot.pe) },
        { label: "分数 Score", value: factor.score == null ? "未评分" : String(factor.score) }
      ],
      note: snapshot.pe == null
        ? "当前缺少有来源及日期的纳指100预期PE，不估算。"
        : "Forward PE越高，未来盈利预期下的估值压力越大，模型评分越低。"
    },
    vix: {
      zh: "VIX情绪因子",
      en: "Sentiment Factor",
      zone: factor.score == null ? "数据不足" : getSentimentZone(snapshot.vix),
      rows: [
        { label: "当前VIX Current VIX", value: marketValue(data.dataSources.vix) },
        { label: "情绪状态 Market Sentiment", value: factor.score == null ? "数据不足" : getSentimentZone(snapshot.vix) },
        { label: "分数 Score", value: factor.score == null ? "未评分" : String(factor.score) }
      ],
      note: "VIX偏低时不再直接判定为高风险，只提示不适合加速；恐慌抬升时，长期买入补偿会改善。"
    },
    trend: {
      zh: "趋势因子",
      en: "Trend Factor",
      zone: technicals.sma20 >= technicals.sma60 ? "多头结构 Bullish" : "震荡/转弱 Mixed",
      rows: [
        { label: "RSI Relative Strength Index", value: technicals.rsi.toFixed(1) },
        { label: "MA20 20-Day Moving Average", value: formatNumber(technicals.sma20, 0) },
        { label: "MA60 60-Day Moving Average", value: formatNumber(technicals.sma60, 0) },
        { label: "分数 Score", value: factor.score == null ? "未评分" : String(factor.score) }
      ],
      note: `趋势因子基于最近收盘价计算，收盘日为 ${snapshot.ndxCloseAsOf ?? "N/A"}。`
    },
    macro: {
      zh: "宏观因子",
      en: "Macro Factor",
      zone: factor.score == null ? "缺数据" : factor.score >= 60 ? "流动性友好 Supportive" : factor.score < 45 ? "压力区 Tight" : "中性 Neutral",
      rows: [
        { label: "10Y美债收益率 US 10Y Treasury Yield", value: marketValue(data.dataSources.tenYearYield, 2, "%") },
        { label: "DXY美元指数 US Dollar Index", value: marketValue(data.dataSources.dxy, 2, "") },
        { label: "实际联邦基金利率 Fed Funds", value: marketValue(data.dataSources.fedRate, 2, "%") },
        { label: "ISM 制造业 PMI", value: snapshot.pmi?.toFixed(1) ?? "缺数据" },
        { label: "分数 Score", value: factor.score == null ? "未评分" : String(factor.score) }
      ],
      note: "宏观因子用于评估流动性环境和利率压力。"
    },
    drawdown: {
      zh: "回撤因子",
      en: "Drawdown Factor",
      zone: Math.abs(technicals.drawdown) >= 15 ? "深度回撤 Deep Pullback" : "接近高位 Near High",
      rows: [
        { label: "当前回撤 Current Drawdown", value: `${technicals.drawdown.toFixed(2)}%` },
        { label: "距离高点 Distance from High", value: `${Math.abs(technicals.drawdown).toFixed(2)}%` },
        { label: "分数 Score", value: factor.score == null ? "未评分" : String(factor.score) }
      ],
      note: "回撤越深，长期定投性价比越高；回撤不深时，更适合维持基础节奏，不急着加速。"
    }
  };

  return details[factor.key];
}

function TitlePair({ zh, en }: { zh: string; en: string }) {
  return (
    <span className="title-pair">
      <span>{zh}</span>
      <small>{en}</small>
    </span>
  );
}

function SectionHeader({ title, note }: { title: string; note: string }) {
  return (
    <div className="section-header">
      <h2>{title}</h2>
      <span>{note}</span>
    </div>
  );
}

function ScorePanel({ data }: { data: DashboardData }) {
  const grade = data.riskLevel;
  const color = grade ? riskColor[grade] : "#7f91ad";
  const english = grade ? riskEnglish[grade] : "Insufficient data";
  const chartData = data.totalScore == null ? [] : [{ name: grade, value: data.totalScore, fill: color }];

  return (
    <section className="panel decision-panel score-panel">
      <div className="panel-header">
        <TitlePair zh="定投吸引力" en="Accumulation Signal" />
        <strong style={{ color: color }}>{english}</strong>
      </div>
      <div className="score-body">
        <div className="gauge-wrap">
          <ResponsiveContainer width="100%" height={206}>
            <RadialBarChart innerRadius="69%" outerRadius="96%" data={chartData} startAngle={210} endAngle={-30}>
              <PolarAngleAxis type="number" domain={[0, 100]} angleAxisId={0} tick={false} />
              <RadialBar dataKey="value" cornerRadius={6} background={{ fill: "rgba(84, 112, 155, 0.18)" }} />
            </RadialBarChart>
          </ResponsiveContainer>
          <div className="gauge-score">
            <b>{data.totalScore ?? "—"}</b>
            <span>/ 100</span>
          </div>
        </div>
        <div className="rating-line" style={{ color: color }}>
          <b>{grade ? signalLabel[grade] : "数据不足"}</b>
          <span>{english}</span>
        </div>
        <p className="decision-copy">{getScoreConclusion(data.totalScore)}</p>
      </div>
    </section>
  );
}

function DcaPanel({ data }: { data: DashboardData }) {
  return (
    <section className="panel decision-panel action-panel">
      <div className="panel-header">
        <TitlePair zh="模型参考倍率" en="DCA Reference" />
        <strong>{data.marketRegime}</strong>
      </div>
      <div className="action-body">
        <b className="action-text">{data.dcaAction ?? "未生成"}</b>
        <span className="action-mode">{data.dcaAction ? dcaEnglish[data.dcaAction] : "Insufficient data"}</span>
        <p className="decision-copy">{getTriggerReason(data)}</p>
        <div className="action-meta">
          <span>Fwd PE {data.snapshot.pe == null ? "缺数据" : `${data.snapshot.pe.toFixed(1)}x`}</span>
          <span>VIX {marketValue(data.dataSources.vix)}</span>
          <span>RSI {data.technicals.rsi.toFixed(1)}</span>
          <span>DD {data.technicals.drawdown.toFixed(2)}%</span>
        </div>
      </div>
    </section>
  );
}

function AssessmentPanel({ data }: { data: DashboardData }) {
  return (
    <section className="panel decision-panel assessment-panel">
      <div className="panel-header">
        <TitlePair zh="今日模型评估" en="Daily Model Assessment" />
        <strong>{data.dataQuality.toUpperCase()}</strong>
      </div>
      <p>{data.aiReport}</p>
      {data.warnings.length > 0 && (
        <div className="warnings compact">
          {data.warnings.slice(0, 3).map((warning) => (
            <span key={warning}>{warning}</span>
          ))}
        </div>
      )}
    </section>
  );
}

function StrategyStrip({ data }: { data: DashboardData }) {
  return (
    <section className="strategy-strip">
      <div>
        <span>执行口径</span>
        <b>{data.dcaAction ?? "未生成"}</b>
        <small>{getScoreConclusion(data.totalScore)}</small>
      </div>
      <div>
        <span>加速条件</span>
        <b>等回撤 / 等波动</b>
        <small>仅完整数据可生成倍率；高吸引力不表示低风险。</small>
      </div>
      <div>
        <span>数据质量</span>
        <b>{dataQualityLabel[data.dataQuality]}</b>
        <small>{data.warnings.length ? `有 ${data.warnings.length} 条数据提示，已在下方列出。` : "主要数据源正常。"}</small>
      </div>
    </section>
  );
}

function MetricTile({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="metric">
      <span>{label}</span>
      <b>{value}</b>
      <small>{sub}</small>
    </div>
  );
}

function DataSourcePanel({ data }: { data: DashboardData }) {
  const rows = Object.values(data.dataSources);

  return (
    <section className="panel source-panel">
      <div className="panel-header">
        <TitlePair zh="数据来源" en="Data Lineage" />
        <strong>{data.dataQuality.toUpperCase()}</strong>
      </div>
      <div className="source-grid">
        {rows.map((row) => (
          <div className={`source-chip ${row.status}`} key={row.key}>
            <span>{row.label}</span>
            <b>{sourceStatusLabel[row.status]}</b>
            <small>{row.source.startsWith("https://") ? <a href={row.source} target="_blank" rel="noreferrer">{row.key === "pmi" ? "ISM 官方月报" : "估值参考来源"}</a> : row.source}</small>
            <em>{row.asOf ? formatTime(row.asOf) : "N/A"}</em>
          </div>
        ))}
      </div>
    </section>
  );
}

function FactorCard({ factor, data }: { factor: FactorScore; data: DashboardData }) {
  const detail = getFactorDetail(factor, data);

  return (
    <article className={`factor-card ${getFactorTone(factor.score)}`}>
      <div className="factor-top">
        <TitlePair zh={detail.zh} en={detail.en} />
        <b style={{ color: factorColor[factor.key] }}>{factor.score ?? "—"}</b>
      </div>
      <div className="factor-bar" aria-hidden="true">
        <i style={{ width: `${factor.score ?? 0}%`, background: factorColor[factor.key] }} />
      </div>
      <div className="factor-rows">
        {detail.rows.map((row) => (
          <div key={row.label}>
            <span>{row.label}</span>
            <strong>{row.value}</strong>
          </div>
        ))}
      </div>
      <p>{detail.note}</p>
    </article>
  );
}

function FactorGrid({ data }: { data: DashboardData }) {
  return (
    <section className="section-block">
      <SectionHeader title="五因子拆解" note="先看压力项，再看支撑项。" />
      <div className="factor-grid">
        {data.factors.map((factor) => (
          <FactorCard data={data} factor={factor} key={factor.key} />
        ))}
      </div>
    </section>
  );
}

function TrendCharts({ data }: { data: DashboardData }) {
  const factorChartData = data.factors.map((factor) => ({
    name: getFactorDetail(factor, data).zh.replace("因子", ""),
    score: factor.score,
    fill: factorColor[factor.key]
  }));

  return (
    <section className="chart-grid">
      <div className="panel chart-panel wide">
        <div className="panel-header">
          <TitlePair zh="纳指100收盘走势" en="NDX Close History" />
          <strong>90D</strong>
        </div>
        <ResponsiveContainer width="100%" height={300}>
          <AreaChart data={data.history}>
            <defs>
              <linearGradient id="closeFill" x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" stopColor="#66c7e6" stopOpacity={0.34} />
                <stop offset="100%" stopColor="#66c7e6" stopOpacity={0.03} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="rgba(93, 122, 170, 0.18)" vertical={false} />
            <XAxis dataKey="date" tick={{ fill: "#7f91ad", fontSize: 11 }} minTickGap={34} />
            <YAxis yAxisId="left" tick={{ fill: "#7f91ad", fontSize: 11 }} domain={["dataMin", "dataMax"]} />
            <Tooltip contentStyle={{ background: "#ffffff", border: "1px solid rgba(47, 64, 86, 0.14)", color: "#172033" }} />
            <Area yAxisId="left" type="monotone" dataKey="close" stroke="#66c7e6" fill="url(#closeFill)" name="NDX收盘" />
          </AreaChart>
        </ResponsiveContainer>
      </div>

      <div className="panel chart-panel">
        <div className="panel-header">
          <TitlePair zh="五因子矩阵" en="Five-Factor Matrix" />
          <strong>0-100</strong>
        </div>
        <ResponsiveContainer width="100%" height={300}>
          <BarChart data={factorChartData} layout="vertical" margin={{ left: 12, right: 18 }}>
            <CartesianGrid stroke="rgba(93, 122, 170, 0.18)" horizontal={false} />
            <XAxis type="number" domain={[0, 100]} tick={{ fill: "#7f91ad", fontSize: 11 }} />
            <YAxis type="category" dataKey="name" tick={{ fill: "#b9c7dc", fontSize: 12 }} width={58} />
            <Tooltip contentStyle={{ background: "#ffffff", border: "1px solid rgba(47, 64, 86, 0.14)", color: "#172033" }} />
            <Bar dataKey="score" radius={[0, 5, 5, 0]}>
              {factorChartData.map((entry) => (
                <Cell key={entry.name} fill={entry.fill} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </section>
  );
}

function Heatmap({ data }: { data: DashboardData }) {
  return (
    <section className="panel heatmap-panel">
      <div className="panel-header">
        <TitlePair zh="因子评分热力图" en="Factor Scores" />
        <strong>{data.marketRegime}</strong>
      </div>
      <div className="heatmap">
        {data.heatmap.map((item) => (
          <div className="heat-cell" key={item.label} style={{ borderColor: item.zone ? riskColor[item.zone] : "#7f91ad" }}>
            <span>{item.label}</span>
            <b style={{ color: item.zone ? riskColor[item.zone] : "#7f91ad" }}>{item.score ?? "—"}</b>
            <small>
              {item.zone ? signalLabel[item.zone] : "未评分"}
            </small>
          </div>
        ))}
      </div>
    </section>
  );
}

function DrawdownPanel({ data }: { data: DashboardData }) {
  return (
    <section className="panel chart-panel">
      <div className="panel-header">
        <TitlePair zh="距历史样本高点回撤" en="Drawdown from Observed High" />
        <strong>{data.technicals.drawdown.toFixed(2)}%</strong>
      </div>
      <ResponsiveContainer width="100%" height={240}>
        <LineChart data={data.history}>
          <CartesianGrid stroke="rgba(93, 122, 170, 0.18)" vertical={false} />
          <XAxis dataKey="date" tick={{ fill: "#7f91ad", fontSize: 11 }} minTickGap={30} />
          <YAxis tick={{ fill: "#7f91ad", fontSize: 11 }} />
          <Tooltip contentStyle={{ background: "#ffffff", border: "1px solid rgba(47, 64, 86, 0.14)", color: "#172033" }} />
          <Line type="monotone" dataKey="drawdown" stroke="#e99458" strokeWidth={2} dot={false} name="Drawdown %" />
        </LineChart>
      </ResponsiveContainer>
    </section>
  );
}

function Header({ data, loading, onRefresh }: { data: DashboardData | null; loading: boolean; onRefresh: () => void }) {
  return (
    <header className="terminal-header">
      <div className="header-copy">
        <span className="eyebrow">NASDAQ100 DCA MODEL</span>
        <h1>纳指100定投温度计</h1>
        <p>用估值、波动、趋势、宏观和回撤，把今天该不该加速说清楚。</p>
      </div>
      <div className="header-actions">
        <span>{data ? `更新 ${formatTime(data.snapshot.updatedAt)}` : "等待数据"}</span>
        <button onClick={onRefresh} disabled={loading}>
          {loading ? "刷新中" : "刷新"}
        </button>
      </div>
    </header>
  );
}

export function Dashboard() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadData = useCallback(async (force = false) => {
    setLoading(true);
    setError(null);

    if (!force) {
      const cached = getCachedDashboard();
      if (cached) {
        setData(cached);
        setLoading(false);
      }
    }

    try {
      const response = await fetch("/api/market", { cache: "no-store" });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { message?: string; note?: string } | null;
        throw new Error(payload?.message || payload?.note || "行情接口暂时不可用");
      }
      const nextData = (await response.json()) as DashboardData;
      setData(nextData);
      saveCachedDashboard(nextData);
    } catch (requestError) {
      setData((previous) => previous && ({ ...previous, totalScore: null, riskLevel: null, dcaAction: null, marketRegime: "数据不足", dataQuality: "fallback", aiReport: "刷新失败；暂不发布倍率，以下行情为上次读取。", warnings: ["刷新失败，页面仅显示上次读取的数据。", ...previous.warnings] }));
      setError(requestError instanceof Error ? requestError.message : "数据获取失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
    const timer = window.setInterval(() => loadData(true), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [loadData]);

  const metrics = useMemo(() => {
    if (!data) return [];
    return [
      { label: "NDX", value: formatNumber(data.snapshot.ndx, 2), sub: getNdxDisplayMode(data) },
      { label: "NDX CLOSE", value: formatNumber(data.snapshot.ndxClose, 2), sub: data.snapshot.ndxCloseAsOf ?? "Close basis" },
      { label: "NQ FUT", value: marketValue(data.dataSources.nq, 2, ""), sub: "Nasdaq Futures" },
      { label: "VIX", value: marketValue(data.dataSources.vix, 2, ""), sub: "Volatility Index" },
      { label: "US10Y", value: marketValue(data.dataSources.tenYearYield, 2, "%"), sub: "Treasury Yield" },
      { label: "DXY", value: marketValue(data.dataSources.dxy, 2, ""), sub: "US Dollar Index" },
      { label: "GOLD", value: marketValue(data.dataSources.gold, 1, ""), sub: "Gold Futures" },
      { label: "COPPER", value: marketValue(data.dataSources.copper, 3, ""), sub: "Copper Futures" },
      { label: "FED", value: marketValue(data.dataSources.fedRate, 2, "%"), sub: "Fed Funds Rate" }
    ];
  }, [data]);

  return (
    <main className="dashboard-shell">
      <Header data={data} loading={loading} onRefresh={() => loadData(true)} />

      {error && <div className="error-banner">{error}</div>}

      {!data ? (
        <section className="loading-panel">
          <span>Loading Market Data</span>
          <b>初始化行情、宏观与因子模型</b>
        </section>
      ) : (
        <>
          <section className="decision-grid">
            <ScorePanel data={data} />
            <DcaPanel data={data} />
            <AssessmentPanel data={data} />
          </section>

          <StrategyStrip data={data} />

          <section className="metrics-grid">
            {metrics.map((metric) => (
              <MetricTile key={metric.label} {...metric} />
            ))}
          </section>

          <DataSourcePanel data={data} />
          <FactorGrid data={data} />
          <TrendCharts data={data} />

          <section className="bottom-grid">
            <Heatmap data={data} />
            <DrawdownPanel data={data} />
          </section>

          <footer className="terminal-footer">
            <span>5分钟自动刷新 · 最新可用行情优先 · 专业源 / 免费源交叉校验</span>
            <span>{data.sources.slice(0, 5).join(" / ")}</span>
          </footer>
        </>
      )}
    </main>
  );
}
