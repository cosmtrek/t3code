import { BOT_MODEL_DIMENSIONS } from "./cases.ts";
import type { ModelSummary } from "./grade.ts";

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * Generates a self-contained 6-axis Hexagon Radar HTML report comparing the current run
 * against an optional baseline summary. Dynamic strings are rendered via DOM textContent
 * to prevent script injection from untrusted model names or baseline files.
 */
export function renderHexagonReport(current: ModelSummary, baseline?: ModelSummary | null): string {
  const axes = [
    ...BOT_MODEL_DIMENSIONS.map((d) => ({
      key: d.key,
      name: d.name,
      short: d.short,
      cur: current.dimensions[d.key].score,
      base: baseline ? baseline.dimensions[d.key].score : null,
      curFrac: `${current.dimensions[d.key].passed}/${current.dimensions[d.key].total} (${current.dimensions[d.key].casesPassed}/${current.dimensions[d.key].casesTotal} cases)`,
      baseFrac: baseline
        ? `${baseline.dimensions[d.key].passed}/${baseline.dimensions[d.key].total}`
        : null,
    })),
    {
      key: "speed_efficiency",
      name: "速度与精简度",
      short: "速度效率",
      cur: current.speedEfficiency.composite,
      base: baseline ? baseline.speedEfficiency.composite : null,
      curFrac: current.speedEfficiency.hasValidTiming
        ? `${current.durationMedian}s / ${Math.round(current.outputTokensMean)}t`
        : "N/A",
      baseFrac: baseline
        ? baseline.speedEfficiency.hasValidTiming
          ? `${baseline.durationMedian}s / ${Math.round(baseline.outputTokensMean)}t`
          : "N/A"
        : null,
    },
  ];

  const payload = JSON.stringify({
    currentModel: current.model,
    currentRate: `cases ${current.casesPassed}/${current.casesTotal} (${current.casePassRate}%) · samples ${current.overallPassed}/${current.overallTotal} (${current.overallRate}%)`,
    baselineModel: baseline?.model ?? null,
    baselineRate: baseline
      ? `cases ${baseline.casesPassed}/${baseline.casesTotal} (${baseline.casePassRate}%) · samples ${baseline.overallPassed}/${baseline.overallTotal} (${baseline.overallRate}%)`
      : null,
    axes,
  })
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e");

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Bot Model 6-Dimension Radar — ${escapeHtml(current.model)}</title>
<style>
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    font-family: var(--font-sans, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
    color: var(--foreground, #e5e7eb);
    background: var(--background, #0b0d12);
    font-variant-numeric: tabular-nums;
  }
  .wrap { max-width: 760px; margin: 16px auto; padding: 0 12px; display: flex; flex-direction: column; gap: 12px; }
  .legend { display: flex; flex-wrap: wrap; gap: 14px; font-size: 13px; font-weight: 500; }
  .leg { display: inline-flex; align-items: center; gap: 7px; }
  .dot { width: 12px; height: 12px; border-radius: 3px; display: inline-block; }
  .main { display: grid; grid-template-columns: 348px minmax(0, 1fr); gap: 12px; }
  .card { background: color-mix(in srgb, var(--foreground, #fff) 6%, transparent); border-radius: 10px; padding: 14px; display: flex; flex-direction: column; gap: 8px; }
  svg.radar { width: 320px; height: 300px; display: block; margin: 0 auto; overflow: visible; }
  .dim-row { display: flex; justify-content: space-between; align-items: center; padding: 7px 10px; border-radius: 6px; background: color-mix(in srgb, var(--foreground, #fff) 4%, transparent); font-size: 12.5px; }
  .dim-sub { font-size: 11px; opacity: 0.7; }
  .scores { font-family: var(--font-mono, monospace); font-weight: 600; white-space: nowrap; }
  .c-cur { color: var(--chart-2, #14b8a6); }
  .c-base { color: var(--chart-1, #3b82f6); }
  .meta { font-size: 11.5px; opacity: 0.75; }
  @media (max-width: 600px) { .main { grid-template-columns: 1fr; } }
</style>
</head>
<body>
<div class="wrap">
  <div class="legend" id="legend"></div>
  <div class="main">
    <div class="card"><svg class="radar" id="radar" viewBox="-168 -154 336 308"></svg></div>
    <div class="card" id="dims"></div>
  </div>
  <div class="meta">速度与精简度公式：50% × min(100, 300/中位秒数) + 50% × min(100, 80000/平均输出Token)</div>
</div>
<script>
const data = ${payload};
const SVG_NS = "http://www.w3.org/2000/svg";
const R = 100;
function polar(i, pct) {
  const safe = typeof pct === "number" && Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) : 0;
  const a = -Math.PI / 2 + i * (Math.PI * 2 / 6);
  const r = R * (safe / 100);
  return [+(Math.cos(a) * r).toFixed(2), +(Math.sin(a) * r).toFixed(2)];
}
function poly(field) {
  return data.axes.map((x, i) => polar(i, x[field]).join(",")).join(" ");
}
function svgEl(tag, attrs, text) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  if (text !== undefined) el.textContent = text;
  return el;
}

const legendEl = document.getElementById("legend");
function addLegend(color, label) {
  const span = document.createElement("span");
  span.className = "leg";
  const dot = document.createElement("span");
  dot.className = "dot";
  dot.style.background = color;
  span.appendChild(dot);
  span.appendChild(document.createTextNode(label));
  legendEl.appendChild(span);
}
addLegend("var(--chart-2,#14b8a6)", data.currentModel + "（" + data.currentRate + "）");
if (data.baselineModel) {
  addLegend("var(--chart-1,#3b82f6)", data.baselineModel + "（" + data.baselineRate + "）");
}

const radarEl = document.getElementById("radar");
[20, 40, 60, 80, 100].forEach(l => {
  radarEl.appendChild(svgEl("polygon", {
    points: data.axes.map((_, i) => polar(i, l).join(",")).join(" "),
    fill: "none",
    stroke: "rgba(148,163,184,0.22)",
    "stroke-width": "1",
  }));
});
data.axes.forEach((_, i) => {
  const [x, y] = polar(i, 100);
  radarEl.appendChild(svgEl("line", {
    x1: 0, y1: 0, x2: x, y2: y,
    stroke: "rgba(148,163,184,0.2)",
    "stroke-width": "1",
  }));
});
if (data.baselineModel) {
  radarEl.appendChild(svgEl("polygon", {
    points: poly("base"),
    fill: "rgba(59,130,246,0.18)",
    stroke: "var(--chart-1,#3b82f6)",
    "stroke-width": "2.2",
  }));
}
radarEl.appendChild(svgEl("polygon", {
  points: poly("cur"),
  fill: "rgba(20,184,166,0.22)",
  stroke: "var(--chart-2,#14b8a6)",
  "stroke-width": "2.4",
}));
data.axes.forEach((a, i) => {
  const [lx, ly] = polar(i, 122);
  const anchor = i === 0 || i === 3 ? "middle" : (i === 1 || i === 2 ? "start" : "end");
  const dy = i === 0 ? -4 : (i === 3 ? 12 : 4);
  radarEl.appendChild(svgEl("text", {
    x: lx, y: ly + dy,
    "text-anchor": anchor,
    fill: "currentColor",
    "font-size": "11.5",
    "font-weight": "600",
  }, a.short));
});

const dimsEl = document.getElementById("dims");
data.axes.forEach(a => {
  const row = document.createElement("div");
  row.className = "dim-row";
  const left = document.createElement("div");
  const title = document.createElement("div");
  const strong = document.createElement("strong");
  strong.textContent = a.name;
  title.appendChild(strong);
  const sub = document.createElement("div");
  sub.className = "dim-sub";
  sub.textContent = a.curFrac + (a.baseFrac ? " vs " + a.baseFrac : "");
  left.appendChild(title);
  left.appendChild(sub);

  const right = document.createElement("div");
  right.className = "scores";
  const curSpan = document.createElement("span");
  curSpan.className = "c-cur";
  curSpan.textContent = typeof a.cur === "number" ? a.cur.toFixed(1) : "N/A";
  right.appendChild(curSpan);
  if (data.baselineModel) {
    right.appendChild(document.createTextNode(" / "));
    const baseSpan = document.createElement("span");
    baseSpan.className = "c-base";
    baseSpan.textContent = typeof a.base === "number" ? a.base.toFixed(1) : "N/A";
    right.appendChild(baseSpan);
  }
  row.appendChild(left);
  row.appendChild(right);
  dimsEl.appendChild(row);
});
</script>
</body>
</html>
`;
}
