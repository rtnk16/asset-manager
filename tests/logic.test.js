// ロジック層のテスト。実行: node --test tests/
// 金額はすべて架空の値。
import { test } from "node:test";
import assert from "node:assert/strict";

import {
  FIXED_KEY,
  addDays,
  addMonths,
  balanceAt,
  currentTotals,
  daysInMonth,
  formatYen,
  isActiveInMonth,
  missingItems,
  monthRange,
  netWorthAt,
  netWorthSeries,
  normalizeDef,
  parseAmount,
  previousAmount,
  summarizeMonth,
  todayJST,
  validateExport,
} from "../js/logic.js";
import { buildSeedDefs } from "../js/seed.js";
import { buildCsv, exportFilename } from "../js/export.js";
import { createMemoryStorage } from "../js/storage/memory.js";

// ---- テスト用のデータ ----

const cat = (id, name, over = {}) => normalizeDef("categories", { id, name, order: 0, createdAt: "2026-01-01", ...over });
const mi = (id, name, group, over = {}) =>
  normalizeDef("monthlyItems", { id, name, group, order: 0, createdAt: "2026-01-01", ...over });
const acc = (id, name, side, over = {}) => normalizeDef("accounts", { id, name, side, order: 0, createdAt: "2026-01-01", ...over });
const exp = (date, amount, categoryId = "food", id = `${date}-${amount}`) => ({ id, date, amount, categoryId, memo: "" });
const ent = (month, itemId, amount) => ({ id: `${month}_${itemId}`, month, itemId, amount });
let seq = 0;
const bal = (accountId, date, amount) => ({
  id: `b${++seq}`,
  accountId,
  date,
  amount,
  createdAt: `2026-01-01T00:00:${String(seq).padStart(2, "0")}.000Z`,
});

const CATEGORIES = [cat("food", "食費", { order: 0 }), cat("daily", "日用品", { order: 1 })];
const ITEMS = [
  mi("salary", "給与", "income", { order: 0 }),
  mi("stock", "副業（株）", "income", { order: 1, allowNegative: true }),
  mi("loan", "ローンの支払い", "fixed", { order: 2 }),
  mi("other", "その他の固定費", "fixed", { order: 3 }),
  mi("nisa", "NISA積立", "investment", { order: 4 }),
];

// ---- 日付と金額 ----

test("今日の日付は日本時間で求める", () => {
  assert.equal(todayJST(new Date("2026-12-31T14:59:59Z")), "2026-12-31");
  assert.equal(todayJST(new Date("2026-12-31T15:00:00Z")), "2027-01-01");
});

test("月の範囲と月の計算（年またぎ・うるう年）", () => {
  assert.deepEqual(monthRange("2026-12"), { from: "2026-12-01", to: "2026-12-31" });
  assert.deepEqual(monthRange("2028-02"), { from: "2028-02-01", to: "2028-02-29" });
  assert.equal(daysInMonth("2026-02"), 28);
  assert.equal(addMonths("2026-12", 1), "2027-01");
  assert.equal(addMonths("2027-01", -1), "2026-12");
  assert.equal(addMonths("2026-03", -14), "2025-01");
  assert.equal(addDays("2026-12-31", 1), "2027-01-01");
});

test("金額の表示と入力", () => {
  assert.equal(formatYen(12300), "¥12,300");
  assert.equal(formatYen(0), "¥0");
  assert.equal(formatYen(-5000), "-¥5,000");
  assert.equal(parseAmount("1,234"), 1234);
  assert.equal(parseAmount("１２３円"), 123);
  assert.equal(parseAmount(""), null);
  assert.equal(parseAmount("-3000", { allowNegative: true }), -3000);
  assert.throws(() => parseAmount("-3000"));
  assert.throws(() => parseAmount("12.5"));
  assert.throws(() => parseAmount("abc"));
});

// ---- 月の集計 ----

test("月の境目：月末と翌月1日の支出は別の月に入る", () => {
  const expenses = [exp("2026-11-30", 1000), exp("2026-12-01", 2000), exp("2026-12-31", 300), exp("2027-01-01", 4000)];
  const dec = summarizeMonth({ month: "2026-12", expenses, categories: CATEGORIES, monthlyItems: ITEMS });
  assert.equal(dec.dailyTotal, 2300);
  const nov = summarizeMonth({ month: "2026-11", expenses, categories: CATEGORIES, monthlyItems: ITEMS });
  assert.equal(nov.dailyTotal, 1000);
  // 月の入力も月ごとに分かれる
  const entries = [ent("2026-11", "salary", 100000), ent("2026-12", "salary", 200000)];
  assert.equal(summarizeMonth({ month: "2026-12", entries, monthlyItems: ITEMS }).incomeTotal, 200000);
});

test("収支：支出の合計は日々の支出＋固定費、貯金できた額は収入−支出", () => {
  const s = summarizeMonth({
    month: "2026-12",
    expenses: [exp("2026-12-05", 30000), exp("2026-12-06", 5000, "daily")],
    entries: [ent("2026-12", "salary", 300000), ent("2026-12", "loan", 80000), ent("2026-12", "other", 20000), ent("2026-12", "nisa", 50000)],
    categories: CATEGORIES,
    monthlyItems: ITEMS,
  });
  assert.equal(s.incomeTotal, 300000);
  assert.equal(s.dailyTotal, 35000);
  assert.equal(s.fixedTotal, 100000);
  assert.equal(s.expenseTotal, 135000);
  assert.equal(s.savings, 165000);
});

test("株のマイナス収入はそのまま収入から差し引く", () => {
  const s = summarizeMonth({
    month: "2026-12",
    entries: [ent("2026-12", "salary", 300000), ent("2026-12", "stock", -40000)],
    monthlyItems: ITEMS,
  });
  assert.equal(s.incomeTotal, 260000);
  assert.equal(s.savings, 260000);
  assert.equal(s.groups.income.find((r) => r.id === "stock").amount, -40000);
});

test("NISA積立は支出にも貯金できた額の計算にも入らない", () => {
  const s = summarizeMonth({
    month: "2026-12",
    expenses: [exp("2026-12-05", 10000)],
    entries: [ent("2026-12", "salary", 200000), ent("2026-12", "nisa", 50000)],
    categories: CATEGORIES,
    monthlyItems: ITEMS,
  });
  assert.equal(s.investmentTotal, 50000);
  assert.equal(s.expenseTotal, 10000);
  assert.equal(s.savings, 190000);
  assert.ok(!s.breakdown.some((r) => r.name === "NISA積立"));
});

test("支出の内訳：固定費は「固定費」1本にまとまり、割合は支出の合計に対するもの", () => {
  const s = summarizeMonth({
    month: "2026-12",
    expenses: [exp("2026-12-01", 20000, "food"), exp("2026-12-02", 10000, "food"), exp("2026-12-03", 10000, "daily")],
    entries: [ent("2026-12", "loan", 40000), ent("2026-12", "other", 20000)],
    categories: CATEGORIES,
    monthlyItems: ITEMS,
  });
  assert.equal(s.expenseTotal, 100000);
  const fixed = s.breakdown.filter((r) => r.fixed);
  assert.equal(fixed.length, 1);
  assert.equal(fixed[0].key, FIXED_KEY);
  assert.equal(fixed[0].name, "固定費");
  assert.equal(fixed[0].amount, 60000);
  assert.equal(fixed[0].ratio, 0.6);
  assert.deepEqual(
    s.breakdown.map((r) => [r.name, r.amount, r.ratio]),
    [
      ["固定費", 60000, 0.6],
      ["食費", 30000, 0.3],
      ["日用品", 10000, 0.1],
    ],
  );
  // 固定費が0円なら内訳に出さない
  const none = summarizeMonth({ month: "2026-12", expenses: [exp("2026-12-01", 100)], categories: CATEGORIES, monthlyItems: ITEMS });
  assert.ok(!none.breakdown.some((r) => r.fixed));
});

test("未入力の月の入力は0円として集計し、未入力として数える", () => {
  const entries = [ent("2026-12", "salary", 250000)];
  const s = summarizeMonth({ month: "2026-12", entries, monthlyItems: ITEMS });
  assert.equal(s.incomeTotal, 250000);
  assert.equal(s.fixedTotal, 0);
  assert.equal(s.investmentTotal, 0);
  assert.equal(s.groups.fixed.find((r) => r.id === "loan").amount, 0);
  assert.equal(s.groups.fixed.find((r) => r.id === "loan").entered, false);
  assert.deepEqual(
    missingItems("2026-12", ITEMS, entries).map((i) => i.id),
    ["stock", "loan", "other", "nisa"],
  );
  // 何も入力していない月はすべて0円
  const empty = summarizeMonth({ month: "2027-01", entries, monthlyItems: ITEMS });
  assert.equal(empty.incomeTotal + empty.expenseTotal + empty.investmentTotal, 0);
});

test("前月の金額：「前月と同じ」は前月に値がある項目だけ", () => {
  const entries = [ent("2026-11", "salary", 250000), ent("2026-11", "stock", -1000), ent("2026-10", "loan", 80000)];
  assert.equal(previousAmount("2026-12", "salary", entries), 250000);
  assert.equal(previousAmount("2026-12", "stock", entries), -1000);
  assert.equal(previousAmount("2026-12", "loan", entries), null); // 2か月前は対象外
  assert.equal(previousAmount("2027-01", "salary", [ent("2026-12", "salary", 1)]), 1); // 年またぎ
});

test("削除済みの項目も、その月に記録があれば集計に含める", () => {
  const items = [...ITEMS, mi("old", "昔の固定費", "fixed", { order: 9, deletedAt: "2026-11-15" })];
  const cats = [...CATEGORIES, cat("gone", "旅行", { order: 9, deletedAt: "2026-12-10" })];
  const s = summarizeMonth({
    month: "2026-11",
    expenses: [exp("2026-11-03", 7000, "gone")],
    entries: [ent("2026-11", "old", 5000)],
    categories: cats,
    monthlyItems: items,
  });
  assert.equal(s.fixedTotal, 5000);
  assert.equal(s.groups.fixed.find((r) => r.id === "old").deleted, true);
  const trip = s.breakdown.find((r) => r.key === "gone");
  assert.equal(trip.name, "旅行");
  assert.equal(trip.deleted, true);
  // 記録のない月では表示しない・未入力にも数えない
  const dec = summarizeMonth({ month: "2026-12", monthlyItems: items });
  assert.ok(!dec.groups.fixed.some((r) => r.id === "old"));
  assert.ok(!missingItems("2026-12", items, []).some((i) => i.id === "old"));
  assert.equal(isActiveInMonth(items.at(-1), "2026-10"), true);
});

// ---- 残高と純資産 ----

test("月末残高：月末以前で最も新しい履歴。同じ日なら最後に追加したもの", () => {
  const balances = [bal("house", "2026-10-15", 30000000), bal("house", "2026-11-30", 29000000), bal("house", "2026-11-30", 29500000), bal("house", "2026-12-01", 28000000)];
  assert.equal(balanceAt(balances, "house", "2026-11-30").amount, 29500000);
  assert.equal(netWorthAt("2026-11", [acc("house", "家", "asset")], balances).assets, 29500000);
  assert.equal(netWorthAt("2026-12", [acc("house", "家", "asset")], balances).assets, 28000000);
  assert.equal(balanceAt(balances, "house", "2026-10-14"), null);
});

test("残高の引き継ぎ：更新しなかった月は直前の金額、履歴がない項目は0", () => {
  const accounts = [acc("house", "家", "asset"), acc("nisa", "NISA口座", "asset"), acc("loan", "ローン", "liability")];
  const balances = [bal("house", "2026-09-10", 30000000), bal("loan", "2026-09-10", 20000000), bal("loan", "2026-11-05", 19800000)];
  const series = netWorthSeries("2026-12", 4, accounts, balances);
  assert.deepEqual(
    series.map((p) => [p.month, p.assets, p.liabilities, p.net]),
    [
      ["2026-09", 30000000, 20000000, 10000000],
      ["2026-10", 30000000, 20000000, 10000000],
      ["2026-11", 30000000, 19800000, 10200000],
      ["2026-12", 30000000, 19800000, 10200000],
    ],
  );
  // 最初の履歴より前の月は0
  assert.equal(netWorthAt("2026-08", accounts, balances).net, 0);
  assert.equal(netWorthSeries("2026-12", 12, accounts, balances).length, 12);
});

test("削除済みの資産・負債：削除前の月と、その月に履歴がある月だけ含める", () => {
  const accounts = [acc("car", "車", "asset", { deletedAt: "2026-11-20" }), acc("house", "家", "asset")];
  const balances = [bal("car", "2026-09-01", 1000000), bal("car", "2026-11-10", 900000), bal("house", "2026-09-01", 100)];
  assert.equal(netWorthAt("2026-10", accounts, balances).assets, 1000100); // 削除前：引き継ぎ
  assert.equal(netWorthAt("2026-11", accounts, balances).assets, 900100); // 削除した月だが履歴がある
  assert.equal(netWorthAt("2026-12", accounts, balances).assets, 100); // 削除後・履歴なし
  assert.equal(currentTotals(accounts, balances).assets, 100);
});

// ---- 初期データ・書き出し ----

test("初期データは基本設計書5章のとおり", () => {
  const s = buildSeedDefs("2026-12-11");
  assert.deepEqual(s.categories.map((c) => c.name), ["食費", "日用品", "交通", "交際費", "趣味"]);
  assert.deepEqual(s.monthlyItems.map((c) => [c.name, c.group]), [
    ["給与", "income"],
    ["副業（株）", "income"],
    ["ローンの支払い", "fixed"],
    ["その他の固定費", "fixed"],
    ["NISA積立", "investment"],
  ]);
  assert.deepEqual(s.monthlyItems.filter((i) => i.allowNegative).map((i) => i.name), ["副業（株）"]);
  assert.deepEqual(s.accounts.map((c) => [c.name, c.side]), [
    ["家（見積もり額）", "asset"],
    ["車（見積もり額）", "asset"],
    ["NISA口座", "asset"],
    ["ローン", "liability"],
  ]);
});

test("書き出し：ファイル名とCSV（BOM付き、列の順番、カンマや引用符を含むメモ）", () => {
  assert.equal(exportFilename("json", "2026-12-11"), "asset-manager-20261211.json");
  const csv = buildCsv({
    categories: CATEGORIES,
    expenses: [
      { id: "b", date: "2026-12-02", amount: 500, categoryId: "daily", memo: '洗剤, "特売"' },
      { id: "a", date: "2026-12-01", amount: 1200, categoryId: "food", memo: "" },
    ],
  });
  assert.ok(csv.startsWith("﻿"));
  const lines = csv.slice(1).trim().split("\r\n");
  assert.equal(lines[0], "date,amount,categoryId,categoryName,memo");
  assert.equal(lines[1], "2026-12-01,1200,food,食費,");
  assert.equal(lines[2], '2026-12-02,500,daily,日用品,"洗剤, ""特売"""');
});

test("書き出したJSONを取り込める（メモリ上の保存先で往復）", async () => {
  const a = createMemoryStorage({ now: () => new Date("2026-12-11T03:00:00Z") });
  await a.init();
  // 初期データは1回だけ
  await a.init();
  assert.equal((await a.listDefs("categories")).length, 5);
  const cats = await a.listDefs("categories");
  await a.saveExpense({ date: "2026-12-10", amount: 1500, categoryId: cats[0].id, memo: "昼食" });
  await a.setMonthlyEntry("2026-12", "seed-mi-stock", -2000);
  await a.addBalance("seed-acc-house", "2026-12-11", 12345678);
  await a.deleteDef("categories", cats[4].id);
  const data = JSON.parse(JSON.stringify(await a.exportAll()));
  assert.equal(data.version, 1);
  assert.deepEqual(
    Object.keys(data),
    ["version", "exportedAt", "settings", "categories", "expenses", "monthlyItems", "monthlyEntries", "accounts", "balances"],
  );

  const b = createMemoryStorage({ seed: false });
  await b.init();
  await b.importAll(data);
  const back = await b.exportAll();
  for (const key of ["categories", "expenses", "monthlyItems", "monthlyEntries", "accounts", "balances"]) {
    assert.deepEqual(back[key], data[key], key);
  }
  assert.equal((await b.listDefs("categories")).length, 4);
  assert.equal((await b.listDefs("categories", { includeDeleted: true })).length, 5);
  assert.throws(() => validateExport({ ...data, version: 2 }));
  assert.throws(() => validateExport({ version: 1 }));
});

test("並べ替えと月の入力の消去（メモリ上の保存先）", async () => {
  const s = createMemoryStorage();
  await s.init();
  const ids = (await s.listDefs("accounts")).map((d) => d.id);
  await s.reorderDefs("accounts", [...ids].reverse());
  assert.deepEqual((await s.listDefs("accounts")).map((d) => d.id), [...ids].reverse());
  await s.setMonthlyEntry("2026-12", "seed-mi-salary", 100);
  assert.equal((await s.getMonthlyEntries("2026-12", "2026-12")).length, 1);
  await s.setMonthlyEntry("2026-12", "seed-mi-salary", null);
  assert.equal((await s.getMonthlyEntries("2026-12", "2026-12")).length, 0);
  await assert.rejects(() => s.saveExpense({ date: "2026-12-01", amount: 0, categoryId: "x" }));
});
