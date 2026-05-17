# NASDAQ100 五因子量化定投模型

基于 Next.js + TypeScript + Recharts 的 NASDAQ100 Quant DCA Terminal，用于每日投资复盘、五因子评分、定投倍率建议和宏观模型解读。

## 核心能力

- 自动获取 NDX、NQ、VIX、10年期美债收益率、DXY、黄金、铜、美联储利率、PMI 等数据
- 构建 PE估值、VIX情绪、趋势、宏观、回撤五因子评分
- 输出综合得分、风险等级、定投倍数建议
- 生成 120-180 字 Daily Model Assessment
- 30分钟 API 缓存 + 浏览器本地缓存，降低 API 频率压力
- 深蓝色金融终端 UI，支持移动端适配

## 数据源与环境变量

默认优先使用 Yahoo Finance 获取行情数据，不需要 API Key。

可选环境变量：

```bash
FRED_API_KEY=你的FRED密钥
ALPHAVANTAGE_API_KEY=你的AlphaVantage密钥
```

- `FRED_API_KEY`：改善 Fed Funds Rate、PMI 等宏观数据
- `ALPHAVANTAGE_API_KEY`：改善估值类数据
- 未配置时应用仍可运行，会使用降级数据并在界面中提示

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

当前项目已通过生产构建检查，可部署到 Vercel。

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

8. 点击 `Deploy`。

## API Route 部署说明

行情接口位于：

```text
app/api/market/route.ts
```

该接口使用 Next.js App Router Route Handler，已设置为 Node.js runtime，适合部署到 Vercel Serverless Functions。

注意：

- 服务端内存缓存可减少同一实例内的重复请求
- 在 Vercel Serverless 环境中，实例可能冷启动或被回收，内存缓存不保证永久存在
- 接口同时设置了 `Cache-Control: public, s-maxage=1800, stale-while-revalidate=300`
- 前端也有 30 分钟 localStorage 缓存

## 项目结构

```text
app/
  api/market/route.ts       # 数据聚合、因子计算、缓存 API
  globals.css               # 金融终端风格样式
  layout.tsx
  page.tsx
components/
  Dashboard.tsx             # 仪表盘客户端组件与图表
lib/
  ai-report.ts              # Daily Model Assessment 文案生成
  cache.ts                  # 服务端内存缓存
  data-sources.ts           # Yahoo/FRED/AlphaVantage 数据源
  factors.ts                # 五因子评分与定投规则
  indicators.ts             # SMA、MACD、RSI、回撤等指标
types/
  market.ts                 # 类型定义
```

## 定投规则

- `0-20`：极危险 Extreme Risk，暂停定投
- `21-40`：偏危险 High Risk，0.5倍防守定投
- `41-60`：中性 Neutral，1.0倍标准定投
- `61-80`：偏安全 Moderately Safe，1.5倍积极定投
- `81-100`：安全 Safe，2.0倍加倍投入

## 免责声明

本项目用于量化研究和投资流程演示，不构成任何投资建议。真实投资需结合个人风险承受能力、现金流、税务与交易成本。
