const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { test } = require("node:test");
const ts = require("typescript");
require.extensions[".ts"] = (module, filename) => {
  const { outputText } = ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  });
  module._compile(outputText, filename);
};
const { configuredForwardPe, findIsmPressRelease, ismReportingMonths, latestVerifiedForwardPe, parseIsmManufacturingPmi, parseIsmPressRelease, recentDate, verifiedIsmManufacturingPmi } = require("../lib/source-quality");
const { buildFactorScores, scoreRsi } = require("../lib/factors");
const { marketPriceHistory, maxDrawdownFromHigh, rsi } = require("../lib/indicators");

const now = new Date("2026-12-05T13:16:35Z");
const input = { pe: 24, vix: 21, tenYearYield: 4.5, fedRate: 3.89, dxy: 104, pmi: 55.4,
  copperGoldRatio: 0.0015, previousCopperGoldRatio: 0.0014,
  technicals: { sma20: 101, sma60: 102, rsi: 40, macd: -1, macdSignal: -2, drawdown: -12, high: 100 },
  technicalsValid: true };

test("PE does not use a value without valid provenance or an observation date", () => {
  const e = { NASDAQ100_FORWARD_PE: "24.2", NASDAQ100_FORWARD_PE_AS_OF: "2026-12-04",
    NASDAQ100_FORWARD_PE_SOURCE: "https://example.com/ndx-forward-pe" };
  assert.equal(configuredForwardPe({ NASDAQ100_FORWARD_PE: "24.2" }, now), null);
  for (const asOf of ["2026-11-01", "2026-11-31", "2026-12-06"]) {
    assert.equal(configuredForwardPe({ ...e, NASDAQ100_FORWARD_PE_AS_OF: asOf }, now), null);
  }
  assert.deepEqual(configuredForwardPe(e, now), { value: 24.2, asOf: "2026-12-04", source: e.NASDAQ100_FORWARD_PE_SOURCE });
});

test("ISM parser verifies the manufacturing headline and reference month/year", () => {
  const [month] = ismReportingMonths(now);
  const html = '<h1 class="text-center">Manufacturing PMI<sup>&reg;</sup> at 55.4%</h1><h1>November 2026 ISM<sup>&reg;</sup> <em>Manufacturing PMI<sup>&reg;</sup> Report</em></h1>';
  assert.equal(parseIsmManufacturingPmi(html, month), 55.4);
  assert.equal(parseIsmManufacturingPmi(html.replace("2026", "2025"), month), null);
  assert.equal(parseIsmManufacturingPmi(html.replaceAll("Manufacturing", "Services"), month), null);
  assert.equal(ismReportingMonths(new Date("2027-01-02Z"))[0].period, "2026-12");
});

test("published PE fills a missing reading and expires under the same rule", () => {
  assert.equal(latestVerifiedForwardPe({}, now).value, 18.12);
  assert.equal(latestVerifiedForwardPe({}, new Date("2026-12-17Z")), null);
  const configured = {
    NASDAQ100_FORWARD_PE: "18.5",
    NASDAQ100_FORWARD_PE_AS_OF: "2026-12-04",
    NASDAQ100_FORWARD_PE_SOURCE: "https://example.com/ndx"
  };
  assert.equal(latestVerifiedForwardPe(configured, now).value, 18.5);
});

test("verified ISM fallback is available only for the release month", () => {
  const [month] = ismReportingMonths(now);
  assert.equal(verifiedIsmManufacturingPmi(month.period).value, 55.4);
  assert.equal(verifiedIsmManufacturingPmi("2026-12"), null);
});

test("the public ISM press release is restricted to the expected month and manufacturing headline", () => {
  const [month] = ismReportingMonths(now);
  const path = "/news-releases/manufacturing-pmi-at-55-4-november-2026-ism-manufacturing-pmi-report-123456789.html";
  assert.equal(findIsmPressRelease(`<a href="${path}">Release</a>`, month), "https://www.prnewswire.com" + path);
  assert.equal(findIsmPressRelease(`<a href="https://other.example${path}">Release</a>`, month), null);
  const release = "<h1>Manufacturing PMI® at 55.4%; November 2026 ISM® Manufacturing PMI® Report</h1>";
  assert.equal(parseIsmPressRelease(release, month), 55.4);
  assert.equal(parseIsmPressRelease(release.replace("November", "October"), month), null);
});

test("provider timestamps must exist, be recent and not in the future", () => {
  assert.equal(recentDate("2026-12-04T22:05:00Z", now, 7), true);
  assert.equal(recentDate("2026-12-05T23:49:10Z", now, 7), false);
  assert.equal(recentDate(undefined, now, 7), false);
  assert.equal(recentDate("2026-11-27", now, 7), false);
});

test("any unverified scoring input withholds both total and DCA action", () => {
  for (const key of ["pe", "pmi", "vix", "tenYearYield", "fedRate", "dxy", "copperGoldRatio", "previousCopperGoldRatio"]) {
    const r = buildFactorScores({ ...input, [key]: null });
    assert.equal(r.totalScore, null, key);
    assert.equal(r.dcaAction, null, key);
  }
  assert.equal(buildFactorScores({ ...input, technicalsValid: false }).dcaAction, null);
  const valid = buildFactorScores(input);
  assert.deepEqual([valid.totalScore, valid.dcaAction], [59, "1倍"]);
});

test("RSI around threshold is continuous and flat price is neutral", () => {
  for (const x of [35, 68, 78]) assert.ok(Math.abs(scoreRsi(x - 0.001) - scoreRsi(x + 0.001)) < 0.01);
  assert.equal(rsi(Array(30).fill(100)), 50);
});

test("history reports price and real past peaks, not replicated VIX or a synthetic composite", () => {
  const h = Array.from({ length: 100 }, (_, n) => ({ date: String(n), close: n === 0 ? 200 : 100 }));
  const chart = marketPriceHistory(h);
  assert.equal(chart.length, 90);
  assert.equal(chart[0].drawdown, -50);
  assert.equal(chart.at(-1).drawdown, maxDrawdownFromHigh(h).drawdown);
  assert.equal("score" in chart[0] || "vix" in chart[0], false);
});
