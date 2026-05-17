# 部署说明

## 部署状态

项目使用标准 Next.js App Router 架构，已通过：

```bash
npm run build
```

适合部署到 Vercel。

## Vercel 部署

1. 推送项目到 GitHub。
2. 进入 Vercel，点击 `Add New Project`。
3. 选择该仓库并导入。
4. Framework Preset 选择 `Next.js`。
5. Build Command 使用：

```bash
npm run build
```

6. Output Directory 保持默认。
7. 按需添加环境变量：

```text
FRED_API_KEY
ALPHAVANTAGE_API_KEY
```

8. 点击 `Deploy`。

## 环境变量

这些变量都是可选项。未配置时，应用仍会运行，并使用降级数据。

| 变量 | 用途 | 是否必需 |
| --- | --- | --- |
| `FRED_API_KEY` | 获取 Fed Funds Rate、PMI 等宏观数据 | 否 |
| `ALPHAVANTAGE_API_KEY` | 获取估值类数据 | 否 |

## API Route 兼容性

接口文件：

```text
app/api/market/route.ts
```

部署适配：

- 使用 Node.js runtime
- 使用 `force-dynamic`，避免行情接口被静态化
- 使用 `revalidate = 0`，由接口内部缓存和响应头控制刷新
- 响应头设置 `s-maxage=1800`，适合 30 分钟刷新频率

## 自有服务器部署

```bash
npm install
npm run build
npm run start
```

默认端口为 `3000`。如需指定端口：

```bash
npm run start -- -p 8080
```

## 注意事项

- Yahoo Finance 不需要 API Key，但线上环境需要能访问 Yahoo Finance。
- Vercel Serverless 的内存缓存不保证跨实例共享，这是正常行为。
- 如果希望更稳定的生产级行情数据，建议后续接入 Polygon、Twelve Data、Finnhub 或自有行情服务。
