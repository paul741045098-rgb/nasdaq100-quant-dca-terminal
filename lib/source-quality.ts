const months = "january february march april may june july august september october november december".split(" ");
const day = 86_400_000;

export function recentDate(value: string | undefined, now: Date, maxDays: number) {
  if (!value) return false;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && timestamp <= now.getTime() && now.getTime() - timestamp <= maxDays * day;
}

export function configuredForwardPe(env: NodeJS.ProcessEnv, now: Date) {
  const value = Number(env.NASDAQ100_FORWARD_PE);
  const asOf = env.NASDAQ100_FORWARD_PE_AS_OF;
  const source = env.NASDAQ100_FORWARD_PE_SOURCE;
  if (!(value > 0 && value <= 200) || !asOf || !/^\d{4}-\d{2}-\d{2}$/.test(asOf) ||
      !recentDate(asOf, now, 14) || new Date(asOf).toISOString().slice(0, 10) !== asOf ||
      !source || !/^https:\/\/[^\s]+$/.test(source)) return null;
  return { value, asOf, source };
}

export function ismReportingMonths(now: Date) {
  return [1, 2].map((offset) => {
    const report = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - offset, 1));
    return { year: report.getUTCFullYear(), name: months[report.getUTCMonth()], period: report.toISOString().slice(0, 7) };
  });
}

export function parseIsmManufacturingPmi(html: string, expected: ReturnType<typeof ismReportingMonths>[number]) {
  const headings = [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)]
    .map((match) => match[1].replace(/<[^>]*>/g, " ").replace(/&(?:reg|nbsp);|®/gi, " ").replace(/\s+/g, " ").trim());
  const title = new RegExp(`^${expected.name} ${expected.year} ISM Manufacturing PMI Report$`, "i");
  if (!headings.some((heading) => title.test(heading))) return null;
  const value = Number(headings.map((h) => /^Manufacturing PMI at (\d{1,2}(?:\.\d+)?)\s*%$/i.exec(h)?.[1]).find(Boolean));
  return value > 0 && value < 100 ? value : null;
}

export const ismPressRoom = "https://www.prnewswire.com/news/institute-for-supply-management/";

export function findIsmPressRelease(html: string, expected: ReturnType<typeof ismReportingMonths>[number]) {
  const path = new RegExp(`^/news-releases/manufacturing-pmi-at-[0-9-]+-${expected.name}-${expected.year}-ism-manufacturing-pmi-report-\\d+\\.html$`, "i");
  for (const match of html.matchAll(/href=["']([^"']+)["']/gi)) {
    if (path.test(match[1])) return new URL(match[1], ismPressRoom).href;
  }
  return null;
}

export function parseIsmPressRelease(html: string, expected: ReturnType<typeof ismReportingMonths>[number]) {
  const pattern = new RegExp(`^Manufacturing PMI at (\\d{1,2}(?:\\.\\d+)?)\\s*%;\\s*${expected.name} ${expected.year} ISM Manufacturing PMI Report$`, "i");
  for (const match of html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)) {
    const heading = match[1].replace(/<[^>]*>/g, " ").replace(/&(?:reg|nbsp);|&#(?:174|160);|®/gi, " ").replace(/\s+/g, " ").trim();
    const value = Number(pattern.exec(heading)?.[1]);
    if (value > 0 && value < 100) return value;
  }
  return null;
}
