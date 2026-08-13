# NASDAQ100 五因子量化定投终端

基于 Next.js + TypeScript + Recharts 的 NASDAQ100 Quant DCA Terminal，用于每日投资复盘、五因子评分、定投倍率建议和宏观模型解读。

## 核心能力

- 自动获取 NDX、NQ、VIX、10年期美债收益率、DXY、黄金、铜、美联储利率、PMI 等数据
- 构建 PE估值、VIX情绪、趋势、宏观、回撤五因子评分
- 输出综合得分、风险等级、定投倍率建议
- 生成 120-180 字 Daily Model Assessment
- 服务端 8 分钟缓存 + 浏览器本地缓存，降低免费数据源频率压力
- 浅色数据仪表盘 UI，支持移动端适配和截图复盘

## 数据源策略

本项目不把模拟数据伪装成真实行情。每个关键字段都会返回来源、状态和更新时间。

- NDX 历史日线：优先 Nasdaq Official 历史收盘数据，失败时使用 Yahoo Finance `^NDX`
- NDX 主展示：优先使用 NDX 实时/延迟行情；不可用时回退到最近收盘，并显示口径
- VIX：优先 Polygon 授权指数行情，失败后使用 FMP / Yahoo / CNBC
- 10Y：优先 FRED `DGS10`，失败后使用 FMP / Yahoo / CNBC
- NQ、DXY、黄金、铜：优先 FMP 专业接口，失败后使用 Yahoo / CNBC / Stooq 免费延迟行情
- 美联储利率、PMI：优先 FRED API 最近有效值
- PE：统一使用 Forward PE 口径；优先用 FMP 价格 / 下一财年 EPS 预期计算，失败后使用 AlphaVantage `ForwardPE`；未配置时可用 `NASDAQ100_FORWARD_PE` 手动录入，最后才标记为 NDX 点位粗估
- 铜金比动量：优先用 Yahoo 铜、金最近有效日线计算；不可用时按中性处理并输出 warning

页面顶部状态含义：

- `LIVE`：关键数据均来自实时或最新有效外部源
- `PARTIAL`：核心行情可用，但 PE/FRED 等增强数据存在估算或降级
- `FALLBACK`：核心行情字段存在不可用项

## 环境变量

可选环境变量：

```bash
FRED_API_KEY=
POLYGON_API_KEY=
POLYGON_NDX_TICKER=I:NDX
FMP_API_KEY=
ALPHAVANTAGE_API_KEY=
NASDAQ100_FORWARD_PE=
MODEL_API_URL=
```

- `FRED_API_KEY`：改善 Fed Funds Rate、PMI 等宏观数据
- `POLYGON_API_KEY`：改善 VIX / NDX 实时指数类行情质量
- `POLYGON_NDX_TICKER`：覆盖 Polygon NDX 实时指数 ticker，默认 `I:NDX`
- `FMP_API_KEY`：改善 DXY、商品、估值类数据
- `ALPHAVANTAGE_API_KEY`：估值类备用数据源
- `NASDAQ100_FORWARD_PE`：当 API 不能返回 Forward PE 时，可手动填入可信来源的 Nasdaq100 Forward PE
- `MODEL_API_URL`：小红书日报和校验脚本使用的模型接口；未配置时默认先读本地 `http://localhost:3000/api/market`
- 未配置时应用仍可运行，但页面会明确显示降级或估算提示

可选符号覆盖：

```bash
FMP_PE_SYMBOL=QQQ
FMP_FORWARD_PE_SYMBOL=QQQ
FMP_NQ_SYMBOL=NQUSD
FMP_VIX_SYMBOL=^VIX
FMP_DXY_SYMBOL=DXY
FMP_GOLD_SYMBOL=GCUSD
FMP_COPPER_SYMBOL=HGUSD
FMP_TEN_YEAR_SYMBOL=US10Y
```

## 本地运行

```bash
npm install
npm run dev
```

打开：

```text
http://localhost:3000
```

## 生产构建检查

```bash
npm run build
```

## Vercel 部署步骤

1. 将项目提交并推送到 GitHub。
2. 登录 Vercel，选择 `Add New Project`。
3. 导入该 GitHub 仓库。
4. Framework Preset 选择 `Next.js`。
5. Build Command 使用默认值：

```bash
npm run build
```

6. Output Directory 保持默认，不需要填写。
7. 在 `Settings -> Environment Variables` 中按需添加：

```text
FRED_API_KEY
ALPHAVANTAGE_API_KEY
```

8. 点击 `Deploy`。部署完成后，在 Vercel 项目 Overview 页面点击 `Visit` 查看公网地址。

## API Route 说明

行情接口位于：

```text
app/api/market/route.ts
```

该接口使用 Next.js App Router Route Handler，并设置为 Node.js runtime，适合部署到 Vercel Serverless Functions。

注意：

- 服务端内存缓存可减少同一实例内的重复请求
- Vercel Serverless 实例可能冷启动或被回收，内存缓存不保证永久存在
- 接口设置了 `Cache-Control: public, s-maxage=480, stale-while-revalidate=120`
- 前端 localStorage 缓存版本为 `nasdaq-five-factor-cache-v3`

## 项目结构

```text
app/
  api/market/route.ts       # 数据聚合、因子计算、缓存 API
  globals.css               # 浅色仪表盘样式
  layout.tsx
  page.tsx
components/
  Dashboard.tsx             # 仪表盘客户端组件与图表
lib/
  ai-report.ts              # Daily Model Assessment 文案生成
  cache.ts                  # 服务端内存缓存
  data-sources.ts           # Nasdaq/Polygon/FMP/Yahoo/CNBC/Stooq/FRED/AlphaVantage 数据源
  factors.ts                # 五因子评分与定投规则
  indicators.ts             # SMA、MACD、RSI、回撤等指标
types/
  market.ts                 # 类型定义
```

## 定投规则

- `0-20`：极危险 Extreme Risk，暂停定投
- `21-35`：偏危险 High Risk，0.5倍防守定投
- `36-60`：中性 Neutral，1.0倍标准定投
- `61-80`：偏安全 Moderately Safe，1.5倍积极定投
- `81-100`：安全 Safe，2.0倍加倍投入

## 免责声明

本项目用于量化研究和投资流程演示，不构成任何投资建议。真实投资需结合个人风险承受能力、现金流、税务与交易成本。
