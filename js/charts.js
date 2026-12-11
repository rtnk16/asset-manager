// 横棒と折れ線のSVG描画。外部ライブラリは使わず、DOM で組み立てる。
// 文字（項目名など）は必ず textContent で入れ、SVG の文字列として埋め込まない。

import { formatMonthShort, formatPercent, formatYen } from "./logic.js";

const NS = "http://www.w3.org/2000/svg";

function svgEl(tag, attrs = {}, text) {
  const node = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== null && v !== undefined) node.setAttribute(k, String(v));
  }
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * 支出の内訳の横棒。rows: [{name, amount, ratio, fixed, deleted}]
 * 1行ごとに「名前 … 金額（割合）」と棒を描く。
 */
export function barChart(rows, { width = 340 } = {}) {
  const rowH = 46;
  const height = rows.length * rowH;
  const svg = svgEl("svg", {
    viewBox: `0 0 ${width} ${height}`,
    width: "100%",
    role: "img",
    class: "chart chart-bar",
    "aria-label": "支出の内訳",
  });
  const max = Math.max(1, ...rows.map((r) => r.amount));
  rows.forEach((r, i) => {
    const y = i * rowH;
    const g = svgEl("g", { class: r.fixed ? "bar-row is-fixed" : r.deleted ? "bar-row is-deleted" : "bar-row" });
    const title = svgEl("title", {}, `${r.name} ${formatYen(r.amount)}（${formatPercent(r.ratio)}）`);
    g.append(title);
    g.append(svgEl("text", { x: 0, y: y + 16, class: "bar-label" }, r.deleted ? `${r.name}（削除済み）` : r.name));
    g.append(
      svgEl("text", { x: width, y: y + 16, "text-anchor": "end", class: "bar-value" }, `${formatYen(r.amount)}（${formatPercent(r.ratio)}）`),
    );
    g.append(svgEl("rect", { x: 0, y: y + 24, width, height: 10, rx: 5, class: "bar-track" }));
    const w = Math.max(r.amount > 0 ? 4 : 0, (Math.max(0, r.amount) / max) * width);
    g.append(svgEl("rect", { x: 0, y: y + 24, width: w, height: 10, rx: 5, class: "bar-fill" }));
    svg.append(g);
  });
  return svg;
}

function niceStep(range) {
  const raw = range / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const n = raw / mag;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * mag;
}

/** 目盛り用に金額を短く表す（例：1,200万、35万）。 */
export function shortYen(n) {
  const abs = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (abs >= 100000000) return `${sign}${(abs / 100000000).toFixed(abs % 100000000 === 0 ? 0 : 1)}億`;
  if (abs >= 10000) return `${sign}${Math.round(abs / 10000).toLocaleString("en-US")}万`;
  return `${sign}${abs.toLocaleString("en-US")}`;
}

/**
 * 純資産の折れ線。points: [{month, net}]（古い順）。
 * highlight の月は点を強調する。
 */
export function lineChart(points, { width = 340, height = 190, highlight = null } = {}) {
  const pad = { top: 14, right: 12, bottom: 26, left: 48 };
  const svg = svgEl("svg", {
    viewBox: `0 0 ${width} ${height}`,
    width: "100%",
    role: "img",
    class: "chart chart-line",
    "aria-label": "直近12か月の純資産の推移",
  });
  if (!points.length) return svg;
  const values = points.map((p) => p.net);
  let lo = Math.min(0, ...values);
  let hi = Math.max(0, ...values);
  if (hi === lo) hi = lo + 10000;
  const step = niceStep(hi - lo);
  lo = Math.floor(lo / step) * step;
  hi = Math.ceil(hi / step) * step;
  const iw = width - pad.left - pad.right;
  const ih = height - pad.top - pad.bottom;
  const x = (i) => pad.left + (points.length === 1 ? iw / 2 : (i * iw) / (points.length - 1));
  const y = (v) => pad.top + ih - ((v - lo) / (hi - lo)) * ih;

  // 目盛り
  for (let v = lo; v <= hi + step / 2; v += step) {
    svg.append(svgEl("line", { x1: pad.left, x2: width - pad.right, y1: y(v), y2: y(v), class: v === 0 ? "grid grid-zero" : "grid" }));
    svg.append(svgEl("text", { x: pad.left - 6, y: y(v) + 4, "text-anchor": "end", class: "axis" }, shortYen(v)));
  }
  points.forEach((p, i) => {
    // 月の目盛りは1つおき（最後の月は必ず出す）
    if ((points.length - 1 - i) % 2 === 0) {
      svg.append(svgEl("text", { x: x(i), y: height - 6, "text-anchor": "middle", class: "axis" }, formatMonthShort(p.month)));
    }
  });

  const d = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.net).toFixed(1)}`).join(" ");
  svg.append(svgEl("path", { d, class: "line" }));
  points.forEach((p, i) => {
    const dot = svgEl("circle", { cx: x(i), cy: y(p.net), r: p.month === highlight ? 5 : 3, class: p.month === highlight ? "dot is-current" : "dot" });
    dot.append(svgEl("title", {}, `${formatMonthShort(p.month)} ${formatYen(p.net)}`));
    svg.append(dot);
  });
  return svg;
}
