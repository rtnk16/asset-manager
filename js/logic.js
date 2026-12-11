// ロジック層：日付、金額、月の集計、月末残高・純資産の計算。
// 保存先に依存しない純粋な関数だけを置く（DOM や storage には触れない）。
//
// 金額はすべて円の整数。日付は日本時間の YYYY-MM-DD、月は YYYY-MM の文字列。

export const TIME_ZONE = "Asia/Tokyo";
export const DEFAULT_SETTINGS = Object.freeze({ timeZone: TIME_ZONE, monthStartDay: 1 });

export const DEF_KINDS = ["categories", "monthlyItems", "accounts"];
export const GROUPS = ["income", "fixed", "investment"];
export const GROUP_LABELS = { income: "収入", fixed: "固定費", investment: "NISA積立" };
export const SIDES = ["asset", "liability"];
export const SIDE_LABELS = { asset: "資産", liability: "負債" };
export const FIXED_KEY = "__fixed__";

// ---- 日付 ----

const jstFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** 日本時間の今日（YYYY-MM-DD）。 */
export function todayJST(now = new Date()) {
  const parts = Object.fromEntries(jstFormatter.formatToParts(now).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

const pad = (n, w = 2) => String(n).padStart(w, "0");

function parseDate(date) {
  const [y, m, d] = date.split("-").map(Number);
  return { y, m, d };
}

export function isDate(s) {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const { y, m, d } = parseDate(s);
  return m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(`${y}-${pad(m)}`);
}

export function isMonth(s) {
  if (typeof s !== "string" || !/^\d{4}-\d{2}$/.test(s)) return false;
  const m = Number(s.slice(5));
  return m >= 1 && m <= 12;
}

/** 日付に n 日足す（UTC で計算するので時差の影響を受けない）。 */
export function addDays(date, n) {
  const { y, m, d } = parseDate(date);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/** 日付が属する月（YYYY-MM）。 */
export const monthOf = (date) => date.slice(0, 7);

/** 月に n か月足す。 */
export function addMonths(month, n) {
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  const idx = y * 12 + (m - 1) + n;
  return `${pad(Math.floor(idx / 12), 4)}-${pad((idx % 12) + 1)}`;
}

export function daysInMonth(month) {
  const y = Number(month.slice(0, 4));
  const m = Number(month.slice(5, 7));
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** 月の初日と末日。月の区切りは1日〜月末。 */
export function monthRange(month) {
  return { from: `${month}-01`, to: `${month}-${pad(daysInMonth(month))}` };
}

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

export function weekdayJa(date) {
  const { y, m, d } = parseDate(date);
  return WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

/** 2026-12-11 → 12月11日（金） */
export function formatDateJa(date) {
  const { m, d } = parseDate(date);
  return `${m}月${d}日（${weekdayJa(date)}）`;
}

/** 2026-12-11 → 2026/12/11 */
export function formatDateShort(date) {
  const { y, m, d } = parseDate(date);
  return `${y}/${m}/${d}`;
}

/** 2026-12 → 2026年12月 */
export function formatMonthJa(month) {
  return `${Number(month.slice(0, 4))}年${Number(month.slice(5, 7))}月`;
}

/** 2026-12 → 12月（グラフの目盛り用） */
export function formatMonthShort(month) {
  return `${Number(month.slice(5, 7))}月`;
}

// ---- 金額 ----

/** 12300 → ¥12,300、-5000 → -¥5,000 */
export function formatYen(amount) {
  const n = Math.round(Number(amount) || 0);
  const body = Math.abs(n).toLocaleString("en-US");
  return n < 0 ? `-¥${body}` : `¥${body}`;
}

/** 割合（0〜1）を整数の％で表す。 */
export function formatPercent(ratio) {
  return `${Math.round((Number(ratio) || 0) * 100)}%`;
}

/**
 * 入力された文字列を円の整数にする。空なら null。
 * 全角数字・カンマ・¥・円は取り除く。小数や不正な値は Error を投げる。
 */
export function parseAmount(input, { allowNegative = false } = {}) {
  if (input === null || input === undefined) return null;
  let s = String(input)
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[－ー−‐]/g, "-")
    .replace(/[,，\s¥￥円]/g, "");
  if (s === "") return null;
  if (!/^-?\d+$/.test(s)) throw new Error("金額は整数で入力してください。");
  const n = Number(s);
  if (!Number.isSafeInteger(n)) throw new Error("金額が大きすぎます。");
  if (n < 0 && !allowNegative) throw new Error("この項目にマイナスは入力できません。");
  return n === 0 ? 0 : n; // -0 を 0 にする
}

export const isAmount = (v) => Number.isSafeInteger(v);

// ---- ID ----

export function newId(prefix = "id") {
  const rand =
    globalThis.crypto && typeof globalThis.crypto.randomUUID === "function"
      ? globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 16)
      : Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
  return `${prefix}_${rand}`;
}

/** 月の入力のドキュメントID（月_項目ID）。 */
export const entryId = (month, itemId) => `${month}_${itemId}`;

// ---- 正規化（保存する完全な形にそろえる） ----

const str = (v) => (v === null || v === undefined ? "" : String(v));
const orNull = (v) => (v === null || v === undefined || v === "" ? null : String(v));
const num = (v, fallback = 0) => (Number.isFinite(Number(v)) ? Number(v) : fallback);

export function normalizeDef(kind, raw) {
  const base = {
    id: str(raw.id),
    name: str(raw.name).trim(),
    order: num(raw.order),
    createdAt: orNull(raw.createdAt),
    deletedAt: orNull(raw.deletedAt),
  };
  if (kind === "categories") return base;
  if (kind === "monthlyItems") {
    const group = GROUPS.includes(raw.group) ? raw.group : "fixed";
    return { ...base, group, allowNegative: group === "income" && Boolean(raw.allowNegative) };
  }
  if (kind === "accounts") {
    return { ...base, side: SIDES.includes(raw.side) ? raw.side : "asset" };
  }
  throw new Error(`不明な種類です: ${kind}`);
}

export function normalizeExpense(raw) {
  return {
    id: str(raw.id),
    date: str(raw.date),
    amount: Math.trunc(num(raw.amount)),
    categoryId: str(raw.categoryId),
    memo: str(raw.memo).trim(),
    createdAt: orNull(raw.createdAt),
    updatedAt: orNull(raw.updatedAt),
  };
}

export function normalizeEntry(raw) {
  const month = str(raw.month);
  const itemId = str(raw.itemId);
  return {
    id: entryId(month, itemId),
    month,
    itemId,
    amount: Math.trunc(num(raw.amount)),
    updatedAt: orNull(raw.updatedAt),
  };
}

export function normalizeBalance(raw) {
  return {
    id: str(raw.id),
    accountId: str(raw.accountId),
    date: str(raw.date),
    amount: Math.trunc(num(raw.amount)),
    createdAt: orNull(raw.createdAt),
  };
}

export function validateExpense(e) {
  if (!isDate(e.date)) throw new Error("日付が正しくありません。");
  if (!isAmount(e.amount) || e.amount <= 0) throw new Error("金額は1円以上の整数で入力してください。");
  if (!e.categoryId) throw new Error("カテゴリを選んでください。");
}

// ---- 並べ替え ----

export function sortDefs(defs) {
  return [...defs].sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.id).localeCompare(String(b.id)));
}

const byDateThenCreated = (a, b) =>
  a.date < b.date ? -1 : a.date > b.date ? 1 : String(a.createdAt || "").localeCompare(String(b.createdAt || "")) || String(a.id).localeCompare(String(b.id));

export function sortExpenses(list) {
  return [...list].sort(byDateThenCreated);
}

export function sortBalances(list) {
  return [...list].sort(byDateThenCreated);
}

// ---- 月の集計（基本設計書4章） ----

/**
 * 月の収支・NISA積立・支出の内訳を求める。
 * - 支出の合計 = 日々の支出の合計 + 固定費（group が fixed）の合計
 * - 収入の合計 = group が income の項目の合計（株のマイナスはそのまま差し引く）
 * - 貯金できた額 = 収入の合計 − 支出の合計（NISA積立は含めない）
 * - 内訳 = カテゴリごとの合計と支出の合計に対する割合。固定費は1本にまとめる
 * 未入力の項目は0円。削除済みの項目も、その月に記録があれば含める。
 *
 * @param month      YYYY-MM
 * @param expenses   支出（ほかの月が混ざっていてもよい）
 * @param entries    月の入力（ほかの月が混ざっていてもよい）
 * @param categories 支出カテゴリ（削除済みも含めて渡す）
 * @param monthlyItems 月の入力の項目（削除済みも含めて渡す）
 */
export function summarizeMonth({ month, expenses = [], entries = [], categories = [], monthlyItems = [] }) {
  const { from, to } = monthRange(month);
  const monthExpenses = expenses.filter((e) => e.date >= from && e.date <= to);
  const monthEntries = entries.filter((e) => e.month === month);
  const entryMap = new Map(monthEntries.map((e) => [e.itemId, e.amount]));

  // 項目ごとの金額（未入力は0円）。表示するのは、削除されていない項目と、記録のある削除済み項目
  const groups = { income: [], fixed: [], investment: [] };
  for (const item of sortDefs(monthlyItems)) {
    const has = entryMap.has(item.id);
    if (!isActiveInMonth(item, month) && !has) continue;
    groups[item.group].push({
      id: item.id,
      name: item.name,
      amount: has ? entryMap.get(item.id) : 0,
      entered: has,
      deleted: Boolean(item.deletedAt),
    });
  }
  const sum = (rows) => rows.reduce((s, r) => s + r.amount, 0);
  const incomeTotal = sum(groups.income);
  const fixedTotal = sum(groups.fixed);
  const investmentTotal = sum(groups.investment);
  const dailyTotal = monthExpenses.reduce((s, e) => s + e.amount, 0);
  const expenseTotal = dailyTotal + fixedTotal;

  // 内訳
  const catMap = new Map(categories.map((c) => [c.id, c]));
  const byCat = new Map();
  for (const e of monthExpenses) byCat.set(e.categoryId, (byCat.get(e.categoryId) || 0) + e.amount);
  const breakdown = [...byCat.entries()].map(([id, amount]) => {
    const c = catMap.get(id);
    return {
      key: id,
      name: c ? c.name : "（不明なカテゴリ）",
      amount,
      order: c ? c.order : Number.MAX_SAFE_INTEGER,
      deleted: c ? Boolean(c.deletedAt) : true,
      fixed: false,
    };
  });
  if (fixedTotal !== 0) {
    breakdown.push({ key: FIXED_KEY, name: "固定費", amount: fixedTotal, order: Number.MAX_SAFE_INTEGER, deleted: false, fixed: true });
  }
  breakdown.sort((a, b) => b.amount - a.amount || a.order - b.order);
  for (const row of breakdown) row.ratio = expenseTotal > 0 ? row.amount / expenseTotal : 0;

  return {
    month,
    incomeTotal,
    dailyTotal,
    fixedTotal,
    expenseTotal,
    savings: incomeTotal - expenseTotal,
    investmentTotal,
    groups,
    breakdown,
  };
}

/**
 * 項目がその月に有効だったか（削除がその月より後）。
 * 追加より前の月にさかのぼって入力できるよう、追加日では絞らない。
 */
export function isActiveInMonth(def, month) {
  if (def.deletedAt && monthOf(def.deletedAt) <= month) return false;
  return true;
}

/** その月の未入力の項目（削除されていない、その月に有効な項目のうち記録がないもの）。 */
export function missingItems(month, monthlyItems, entries) {
  const has = new Set(entries.filter((e) => e.month === month).map((e) => e.itemId));
  return sortDefs(monthlyItems).filter((it) => !it.deletedAt && isActiveInMonth(it, month) && !has.has(it.id));
}

/** 前月の金額（なければ null）。「前月と同じ」は値があるときだけ出す。 */
export function previousAmount(month, itemId, entries) {
  const prev = addMonths(month, -1);
  const e = entries.find((x) => x.month === prev && x.itemId === itemId);
  return e ? e.amount : null;
}

/** 日々の支出の合計（期間内）。 */
export function sumExpenses(expenses, from, to) {
  return expenses.filter((e) => e.date >= from && e.date <= to).reduce((s, e) => s + e.amount, 0);
}

// ---- 残高と純資産（基本設計書4章） ----

/**
 * date 時点の残高：date 以前で最も新しい履歴の金額。同じ日に複数あれば最後に追加したもの。
 * 履歴がなければ null。
 */
export function balanceAt(balances, accountId, date) {
  let best = null;
  for (const b of balances) {
    if (b.accountId !== accountId || b.date > date) continue;
    if (!best || byDateThenCreated(b, best) > 0) best = b;
  }
  return best;
}

/** 最新の履歴（日付が最も新しく、同じ日なら最後に追加したもの）。 */
export function latestBalance(balances, accountId) {
  return balanceAt(balances, accountId, "9999-12-31");
}

/**
 * 月末時点の資産・負債・純資産。
 * - 各項目の月末残高 = その月の末日以前で最も新しい履歴の金額（更新がない月は直前を引き継ぐ、履歴がなければ0）
 * - 削除済みの項目は、月末にまだ削除されていなかった月と、その月に履歴がある月だけ含める
 */
export function netWorthAt(month, accounts, balances) {
  const { from, to } = monthRange(month);
  let assets = 0;
  let liabilities = 0;
  const rows = [];
  for (const acc of sortDefs(accounts)) {
    if (acc.deletedAt && acc.deletedAt <= to) {
      const hasInMonth = balances.some((b) => b.accountId === acc.id && b.date >= from && b.date <= to);
      if (!hasInMonth) continue;
    }
    const b = balanceAt(balances, acc.id, to);
    const amount = b ? b.amount : 0;
    if (acc.side === "liability") liabilities += amount;
    else assets += amount;
    rows.push({ id: acc.id, name: acc.name, side: acc.side, amount, date: b ? b.date : null, deleted: Boolean(acc.deletedAt) });
  }
  return { month, assets, liabilities, net: assets - liabilities, rows };
}

/** endMonth までの count か月分の純資産の推移（古い順）。 */
export function netWorthSeries(endMonth, count, accounts, balances) {
  const out = [];
  for (let i = count - 1; i >= 0; i--) out.push(netWorthAt(addMonths(endMonth, -i), accounts, balances));
  return out;
}

/** 現在（今日時点）の資産・負債。削除されていない項目の最新の金額を合計する。 */
export function currentTotals(accounts, balances) {
  let assets = 0;
  let liabilities = 0;
  for (const acc of accounts) {
    if (acc.deletedAt) continue;
    const b = latestBalance(balances, acc.id);
    const amount = b ? b.amount : 0;
    if (acc.side === "liability") liabilities += amount;
    else assets += amount;
  }
  return { assets, liabilities, net: assets - liabilities };
}

// ---- 書き出しの形式 ----

export const EXPORT_VERSION = 1;
const EXPORT_LISTS = ["categories", "expenses", "monthlyItems", "monthlyEntries", "accounts", "balances"];

/** 取り込むデータの形式を確かめ、正規化して返す。 */
export function validateExport(data) {
  if (!data || typeof data !== "object") throw new Error("ファイルの形式が正しくありません。");
  if (data.version !== EXPORT_VERSION) throw new Error(`対応していない形式です（version: ${data.version}）。`);
  for (const key of EXPORT_LISTS) {
    if (!Array.isArray(data[key])) throw new Error(`ファイルに ${key} がありません。`);
  }
  const out = {
    version: EXPORT_VERSION,
    exportedAt: data.exportedAt || null,
    settings: data.settings && typeof data.settings === "object" ? { ...data.settings } : {},
    categories: data.categories.map((d) => normalizeDef("categories", d)),
    monthlyItems: data.monthlyItems.map((d) => normalizeDef("monthlyItems", d)),
    accounts: data.accounts.map((d) => normalizeDef("accounts", d)),
    expenses: data.expenses.map(normalizeExpense),
    monthlyEntries: data.monthlyEntries.map(normalizeEntry),
    balances: data.balances.map(normalizeBalance),
  };
  for (const kind of DEF_KINDS) {
    for (const d of out[kind]) if (!d.id || !d.name) throw new Error(`${kind} に IDか名前のない項目があります。`);
  }
  for (const e of out.expenses) {
    if (!e.id) throw new Error("IDのない支出があります。");
    validateExpense(e);
  }
  for (const e of out.monthlyEntries) {
    if (!isMonth(e.month) || !e.itemId) throw new Error("月の入力の形式が正しくありません。");
  }
  for (const b of out.balances) {
    if (!b.id || !b.accountId || !isDate(b.date)) throw new Error("残高の履歴の形式が正しくありません。");
  }
  return out;
}
