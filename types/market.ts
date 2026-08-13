export type RiskLevel = "极危险" | "偏危险" | "中性" | "偏安全" | "安全";

export type DcaAction = "暂停定投" | "0.5倍" | "1倍" | "1.5倍" | "2倍";

export type MarketRegime = "流动性行情" | "盈利驱动行情" | "避险行情" | "衰退交易";

export type DataQuality = "live" | "partial" | "fallback";

export type MarketFieldKey =
  | "ndxClose"
  | "ndxLive"
  | "nq"
  | "vix"
  | "tenYearYield"
  | "dxy"
  | "gold"
  | "copper"
  | "fedRate"
  | "pmi"
  | "pe";

export type MarketDataStatus = "live" | "close" | "latest-valid" | "derived" | "fallback";

export interface MarketDataSource {
  key: MarketFieldKey;
  label: string;
  value: number;
  source: string;
  status: MarketDataStatus;
  asOf?: string;
  note?: string;
}

export interface PricePoint {
  date: string;
  close: number;
}

export interface MarketSnapshot {
  ndx: number;
  ndxClose: number;
  ndxLive?: number;
  ndxCloseAsOf?: string;
  ndxLiveAsOf?: string;
  nq: number;
  vix: number;
  tenYearYield: number;
  dxy: number;
  gold: number;
  copper: number;
  fedRate: number;
  pmi: number;
  pe: number;
  copperGoldRatio: number;
  updatedAt: string;
}

export interface FactorScore {
  key: "valuation" | "vix" | "trend" | "macro" | "drawdown";
  label: string;
  score: number;
  value: string;
  interpretation: string;
}

export interface TechnicalState {
  sma20: number;
  sma60: number;
  rsi: number;
  macd: number;
  macdSignal: number;
  drawdown: number;
  high: number;
}

export interface DashboardData {
  snapshot: MarketSnapshot;
  factors: FactorScore[];
  technicals: TechnicalState;
  totalScore: number;
  riskLevel: RiskLevel;
  dcaAction: DcaAction;
  marketRegime: MarketRegime;
  aiReport: string;
  history: Array<PricePoint & { score: number; drawdown: number; vix: number }>;
  heatmap: Array<{ label: string; score: number; zone: RiskLevel }>;
  dataQuality: DataQuality;
  dataSources: Record<MarketFieldKey, MarketDataSource>;
  sources: string[];
  warnings: string[];
}
