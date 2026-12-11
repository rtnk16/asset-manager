// 画面層：描画と操作の受け付け。
// データの読み書きは storage/index.js の関数だけを使い、計算は logic.js に任せる。
// 保存した文字列（メモや項目名）は必ず textContent で画面に出す（HTML として埋め込まない）。

import * as storage from "./storage/index.js";
import {
  GROUPS,
  GROUP_LABELS,
  SIDES,
  SIDE_LABELS,
  addDays,
  addMonths,
  currentTotals,
  entryId,
  formatDateJa,
  formatDateShort,
  formatMonthJa,
  formatYen,
  latestBalance,
  missingItems,
  monthOf,
  monthRange,
  netWorthAt,
  netWorthSeries,
  newId,
  parseAmount,
  previousAmount,
  sortBalances,
  sortDefs,
  sortExpenses,
  sumExpenses,
  summarizeMonth,
  todayJST,
  validateExpense,
} from "./logic.js";
import { barChart, lineChart } from "./charts.js";
import { buildCsv, buildJson, exportFilename, getDownloads, readImportFile, saveFile } from "./export.js";

// ---- 状態 ----

const state = {
  tab: "expenses", // expenses | monthly | review | assets | settings
  date: todayJST(), // 支出画面の日付
  monthlyMonth: monthOf(todayJST()), // 月の入力の対象月
  reviewMonth: monthOf(todayJST()), // 振り返りの対象月
  categories: [], // 削除済みも含む
  monthlyItems: [],
  accounts: [],
  expenses: [], // 表示中の月の分
  entries: [],
  balances: [],
  settings: null,
  status: "loading", // loading | ready | blocked | timeout | error
  downloads: null,
  selectedCategoryId: null,
  // 保存中の表示（タップした瞬間に画面へ反映し、失敗したら戻す）
  pendingExpenses: new Map(), // id → 支出 | null（削除中）
  pendingEntries: new Map(), // 月_項目ID → 金額 | null（消去中）
  pendingBalances: [], // 追加中の履歴
  pendingBalanceDeletes: new Set(),
};

// ---- 小さな道具 ----

const $ = (sel) => document.querySelector(sel);

/** 要素を作る。文字列の子は textContent として入る。 */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "text") node.textContent = v;
    else if (k === "dataset") Object.assign(node.dataset, v);
    else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2), v);
    else if (v === true) node.setAttribute(k, "");
    else node.setAttribute(k, String(v));
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

/** 画面内の確認ダイアログ（このページでは confirm() が使えないため）。OK なら true。 */
function confirmDialog(message, okLabel = "OK", { danger = false } = {}) {
  const d = $("#confirm-dialog");
  const ok = $("#confirm-ok");
  $("#confirm-message").textContent = message;
  ok.textContent = okLabel;
  ok.className = danger ? "btn btn-danger" : "btn btn-primary";
  return new Promise((resolve) => {
    const finish = (result) => {
      ok.removeEventListener("click", onOk);
      $("#confirm-cancel").removeEventListener("click", onCancel);
      d.removeEventListener("cancel", onCancel);
      if (d.open) d.close();
      resolve(result);
    };
    const onOk = () => finish(true);
    const onCancel = (e) => {
      if (e) e.preventDefault();
      finish(false);
    };
    ok.addEventListener("click", onOk);
    $("#confirm-cancel").addEventListener("click", onCancel);
    d.addEventListener("cancel", onCancel);
    d.showModal();
  });
}

let toastTimer = null;
function toast(message) {
  const t = $("#toast");
  t.textContent = message;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 2600);
}

const canInput = () => state.status === "ready";
const activeDefs = (list) => sortDefs(list.filter((d) => !d.deletedAt));
const findDef = (list, id) => list.find((d) => d.id === id) || null;

function amountText(amount, cls = "") {
  return el("span", { class: `amount ${amount < 0 ? "is-negative" : ""} ${cls}`.trim() }, formatYen(amount));
}

function formError(id, msg) {
  const p = $(id);
  p.textContent = msg || "";
  p.hidden = !msg;
}

function monthNav(month, onMove, { maxMonth } = {}) {
  return el(
    "div",
    { class: "date-nav" },
    el("button", { type: "button", class: "nav-btn", "aria-label": "前の月", onclick: () => onMove(addMonths(month, -1)) }, "‹"),
    el("div", { class: "date-picker" }, el("span", { class: "date-picker-label" }, formatMonthJa(month))),
    el(
      "button",
      {
        type: "button",
        class: "nav-btn",
        "aria-label": "次の月",
        disabled: maxMonth && month >= maxMonth,
        onclick: () => onMove(addMonths(month, 1)),
      },
      "›",
    ),
  );
}

// ---- 保存中の表示を重ねた値 ----

function viewExpenses() {
  const map = new Map(state.expenses.map((e) => [e.id, e]));
  for (const [id, e] of state.pendingExpenses) {
    if (e === null) map.delete(id);
    else map.set(id, e);
  }
  return sortExpenses([...map.values()]);
}

function viewEntries() {
  const map = new Map(state.entries.map((e) => [e.id, e]));
  for (const [id, amount] of state.pendingEntries) {
    if (amount === null) map.delete(id);
    else {
      const [month, ...rest] = id.split("_");
      map.set(id, { id, month, itemId: rest.join("_"), amount });
    }
  }
  return [...map.values()];
}

function viewBalances() {
  return sortBalances([
    ...state.balances.filter((b) => !state.pendingBalanceDeletes.has(b.id)),
    ...state.pendingBalances,
  ]);
}

// ---- データの読み込み ----

function expenseMonth() {
  if (state.tab === "review") return state.reviewMonth;
  return monthOf(state.date);
}

async function refresh() {
  try {
    const { from, to } = monthRange(expenseMonth());
    const [categories, monthlyItems, accounts, expenses, entries, balances, settings] = await Promise.all([
      storage.listDefs("categories", { includeDeleted: true }),
      storage.listDefs("monthlyItems", { includeDeleted: true }),
      storage.listDefs("accounts", { includeDeleted: true }),
      canInput() || state.status === "timeout" ? storage.getExpenses(from, to) : Promise.resolve([]),
      storage.getMonthlyEntries("0000-01", "9999-12"),
      storage.getBalances(),
      storage.getSettings(),
    ]);
    Object.assign(state, { categories, monthlyItems, accounts, expenses, entries, balances, settings });
  } catch (e) {
    console.error(e);
  }
  render();
}

// 入力中の欄は描き直さない。入力欄から離れたら描き直す。
let refreshScheduled = false;
let refreshDeferred = false;
function isEditingInMain() {
  const a = document.activeElement;
  return Boolean(a && $("#main").contains(a) && (a.tagName === "INPUT" || a.tagName === "TEXTAREA" || a.tagName === "SELECT"));
}
function scheduleRefresh() {
  if (refreshScheduled) return;
  refreshScheduled = true;
  requestAnimationFrame(() => {
    refreshScheduled = false;
    if (isEditingInMain()) {
      refreshDeferred = true;
      return;
    }
    refresh();
  });
}

// ---- 描画 ----

const TITLES = { expenses: "支出", monthly: "月の入力", review: "振り返り", assets: "資産", settings: "設定" };
const VIEWS = ["expenses", "monthly", "review", "assets", "settings"];

function render() {
  // 日付が変わった後に開き直したとき、未来の日付のままにならないようにする
  const today = todayJST();
  if (state.date > today) state.date = today;

  $("#screen-title").textContent = TITLES[state.tab];
  $("#settings-btn").hidden = state.tab !== "assets";
  $("#back-btn").hidden = state.tab !== "settings";
  for (const btn of document.querySelectorAll(".tab")) {
    const active = btn.dataset.tab === state.tab || (state.tab === "settings" && btn.dataset.tab === "assets");
    if (active) btn.setAttribute("aria-current", "page");
    else btn.removeAttribute("aria-current");
  }
  for (const name of VIEWS) $(`#view-${name}`).hidden = state.tab !== name;

  // 今月の月の入力に未入力が残っていれば、タブに目印を付ける
  const missing = canInput() ? missingItems(monthOf(today), state.monthlyItems, viewEntries()) : [];
  $("#monthly-dot").hidden = missing.length === 0;
  $(".tab[data-tab='monthly']").setAttribute("aria-label", missing.length ? `月の入力（未入力 ${missing.length}件）` : "月の入力");

  renderBanner();
  if (state.tab === "expenses") renderExpenses(today);
  else if (state.tab === "monthly") renderMonthly(today);
  else if (state.tab === "review") renderReview(today);
  else if (state.tab === "assets") renderAssets(today);
  else if (state.tab === "settings") renderSettings();
}

function renderBanner() {
  const banner = $("#banner");
  const messages = {
    loading: null,
    ready: null,
    blocked: "データを保存できません。Claude にサインインした状態で、このページを開いてください。",
    timeout: "データを読み込めませんでした（時間切れ）。通信状況を確かめてください。届きしだい表示します。",
    error: "データを読み込めませんでした。しばらくしてからページを開き直してください。",
  };
  const msg = messages[state.status];
  banner.hidden = !msg;
  banner.textContent = msg || "";
}

// ---- 支出（ホーム） ----

function renderExpenses(today) {
  const view = $("#view-expenses");
  const disabled = !canInput();
  const all = viewExpenses();
  const dayList = all.filter((e) => e.date === state.date);
  const { from, to } = monthRange(monthOf(state.date));
  const dayTotal = dayList.reduce((s, e) => s + e.amount, 0);
  const monthTotal = sumExpenses(all, from, to);
  const cats = activeDefs(state.categories);
  if (state.selectedCategoryId && !cats.some((c) => c.id === state.selectedCategoryId)) state.selectedCategoryId = null;

  // 日付の切り替え
  const dateInput = el("input", {
    type: "date",
    value: state.date,
    max: today,
    "aria-label": "日付を選ぶ",
    onchange: (e) => {
      const v = e.target.value;
      if (v) setDate(v > today ? today : v);
    },
  });
  const nav = el(
    "div",
    { class: "date-nav" },
    el("button", { type: "button", class: "nav-btn", "aria-label": "前の日", onclick: () => setDate(addDays(state.date, -1)) }, "‹"),
    el(
      "label",
      { class: "date-picker" },
      el("span", { class: "date-picker-label" }, formatDateJa(state.date)),
      el("span", { class: "date-picker-sub" }, state.date === today ? "今日" : "タップして日付を選ぶ"),
      dateInput,
    ),
    el(
      "button",
      { type: "button", class: "nav-btn", "aria-label": "次の日", disabled: state.date >= today, onclick: () => setDate(addDays(state.date, 1)) },
      "›",
    ),
  );
  const todayLink =
    state.date !== today
      ? el("div", { class: "center" }, el("button", { type: "button", class: "today-link", onclick: () => setDate(today) }, "今日に戻る"))
      : null;

  // 入力欄
  const amountInput = el("input", {
    type: "text",
    inputmode: "numeric",
    pattern: "[0-9]*",
    autocomplete: "off",
    id: "add-amount",
    class: "amount-input amount-big",
    placeholder: "0",
    "aria-label": "金額（円）",
    disabled,
  });
  const memoInput = el("input", { type: "text", id: "add-memo", maxlength: "200", autocomplete: "off", placeholder: "メモ（任意）", "aria-label": "メモ", disabled });
  const catGrid = el(
    "div",
    { class: "cat-grid", role: "group", "aria-label": "カテゴリ" },
    cats.map((c) =>
      el(
        "button",
        {
          type: "button",
          class: "cat-btn",
          "aria-pressed": String(c.id === state.selectedCategoryId),
          disabled,
          onclick: (e) => {
            state.selectedCategoryId = c.id;
            for (const b of catGrid.querySelectorAll(".cat-btn")) b.setAttribute("aria-pressed", String(b === e.currentTarget));
          },
        },
        c.name,
      ),
    ),
  );
  const error = el("p", { class: "form-error", role: "alert", hidden: true });
  const form = el(
    "form",
    {
      class: "card add-form",
      novalidate: true,
      onsubmit: (e) => {
        e.preventDefault();
        onAddExpense(amountInput, memoInput, error);
      },
    },
    el("div", { class: "amount-row" }, el("span", { class: "yen" }, "¥"), amountInput),
    catGrid,
    cats.length === 0 ? el("p", { class: "small muted" }, "カテゴリがありません。資産画面の右上の設定から追加してください。") : null,
    memoInput,
    error,
    el("button", { type: "submit", class: "btn btn-primary btn-block", disabled }, "追加"),
  );

  // 合計と一覧
  const totals = el(
    "div",
    { class: "card totals" },
    el("div", { class: "kv" }, el("span", {}, "この日の合計"), amountText(dayTotal, "strong")),
    el("div", { class: "kv" }, el("span", {}, `${Number(state.date.slice(5, 7))}月の支出（固定費を除く）`), amountText(monthTotal)),
  );
  const list = el(
    "div",
    { class: "card" },
    dayList.length
      ? dayList.map((e) => expenseRow(e, disabled))
      : el("p", { class: "empty" }, state.status === "loading" ? "読み込み中…" : "この日の支出はまだありません。"),
  );

  view.replaceChildren(nav, todayLink || "", form, totals, el("section", { class: "group" }, el("h2", { class: "group-title" }, "この日の支出"), list));
}

function expenseRow(e, disabled) {
  const cat = findDef(state.categories, e.categoryId);
  const pending = state.pendingExpenses.has(e.id);
  return el(
    "button",
    {
      type: "button",
      class: `list-row ${pending ? "is-pending" : ""}`,
      disabled: disabled || pending,
      onclick: () => openExpenseDialog(e),
    },
    el(
      "span",
      { class: "row-body" },
      el("span", { class: "row-name" }, cat ? cat.name : "（不明なカテゴリ）", cat && cat.deletedAt ? el("span", { class: "badge" }, "削除済み") : null),
      e.memo ? el("span", { class: "row-meta" }, e.memo) : null,
    ),
    amountText(e.amount),
  );
}

function setDate(date) {
  state.date = date;
  refresh();
}

async function onAddExpense(amountInput, memoInput, errorEl) {
  const show = (msg) => {
    errorEl.textContent = msg || "";
    errorEl.hidden = !msg;
  };
  let amount;
  try {
    amount = parseAmount(amountInput.value);
  } catch (err) {
    show(err.message);
    return;
  }
  if (!amount || amount <= 0) {
    show("金額を入力してください。");
    amountInput.focus();
    return;
  }
  if (!state.selectedCategoryId) {
    show("カテゴリを選んでください。");
    return;
  }
  show("");
  const now = new Date().toISOString();
  const expense = {
    id: newId("exp"),
    date: state.date,
    amount,
    categoryId: state.selectedCategoryId,
    memo: memoInput.value.trim(),
    createdAt: now,
    updatedAt: now,
  };
  amountInput.value = "";
  memoInput.value = "";
  amountInput.blur();
  memoInput.blur();
  await saveExpenseOptimistic(expense, { previous: null });
}

/** 画面を先に更新してから保存し、失敗したら戻す。 */
async function saveExpenseOptimistic(expense, { previous }) {
  state.pendingExpenses.set(expense.id, expense);
  render();
  try {
    await storage.saveExpense(expense);
    state.pendingExpenses.delete(expense.id);
    await refresh();
  } catch (err) {
    console.error(err);
    state.pendingExpenses.delete(expense.id);
    if (previous) state.expenses = state.expenses.map((e) => (e.id === previous.id ? previous : e));
    render();
    toast(err && err.message && !err.code ? err.message : "保存できませんでした。もう一度お試しください。");
  }
}

// 支出の編集ダイアログ
let editingExpense = null;
let dialogCategoryId = null;

function openExpenseDialog(expense) {
  editingExpense = expense;
  dialogCategoryId = expense.categoryId;
  const f = $("#expense-form");
  f.elements.date.value = expense.date;
  f.elements.date.max = todayJST();
  f.elements.amount.value = String(expense.amount);
  f.elements.memo.value = expense.memo || "";
  const grid = $("#expense-dialog-cats");
  const cats = activeDefs(state.categories);
  // 削除済みのカテゴリの支出を編集するときは、そのカテゴリも選べるように残す
  const current = findDef(state.categories, expense.categoryId);
  if (current && current.deletedAt) cats.push(current);
  grid.replaceChildren(
    ...cats.map((c) =>
      el(
        "button",
        {
          type: "button",
          class: "cat-btn",
          "aria-pressed": String(c.id === dialogCategoryId),
          onclick: (e) => {
            dialogCategoryId = c.id;
            for (const b of grid.querySelectorAll(".cat-btn")) b.setAttribute("aria-pressed", String(b === e.currentTarget));
          },
        },
        c.deletedAt ? `${c.name}（削除済み）` : c.name,
      ),
    ),
  );
  formError("#expense-form-error", "");
  $("#expense-dialog").showModal();
}

async function onSubmitExpense(e) {
  e.preventDefault();
  if (!editingExpense) return;
  const f = $("#expense-form");
  let amount;
  try {
    amount = parseAmount(f.elements.amount.value);
  } catch (err) {
    formError("#expense-form-error", err.message);
    return;
  }
  const today = todayJST();
  const next = {
    ...editingExpense,
    date: f.elements.date.value,
    amount: amount ?? 0,
    categoryId: dialogCategoryId,
    memo: f.elements.memo.value.trim(),
    updatedAt: new Date().toISOString(),
  };
  try {
    validateExpense(next);
    if (next.date > today) throw new Error("未来の日付は選べません。");
  } catch (err) {
    formError("#expense-form-error", err.message);
    return;
  }
  const previous = editingExpense;
  editingExpense = null;
  $("#expense-dialog").close();
  await saveExpenseOptimistic(next, { previous });
}

async function onDeleteExpense() {
  const target = editingExpense;
  if (!target) return;
  const cat = findDef(state.categories, target.categoryId);
  const ok = await confirmDialog(
    `${formatDateJa(target.date)}の支出 ${formatYen(target.amount)}（${cat ? cat.name : "不明なカテゴリ"}）を削除します。よろしいですか？`,
    "削除する",
    { danger: true },
  );
  if (!ok) return;
  editingExpense = null;
  $("#expense-dialog").close();
  state.pendingExpenses.set(target.id, null);
  render();
  try {
    await storage.deleteExpense(target.id);
    state.pendingExpenses.delete(target.id);
    await refresh();
  } catch (err) {
    console.error(err);
    state.pendingExpenses.delete(target.id);
    render();
    toast("削除できませんでした。もう一度お試しください。");
  }
}

// ---- 月の入力 ----

function renderMonthly(today) {
  const view = $("#view-monthly");
  const disabled = !canInput();
  const month = state.monthlyMonth;
  const entries = viewEntries();
  const entryMap = new Map(entries.filter((e) => e.month === month).map((e) => [e.itemId, e.amount]));
  const items = sortDefs(state.monthlyItems).filter((it) => !it.deletedAt || entryMap.has(it.id));
  const missing = missingItems(month, state.monthlyItems, entries);
  const fillable = missing.filter((it) => previousAmount(month, it.id, entries) !== null);

  const nav = monthNav(month, (m) => {
    state.monthlyMonth = m;
    render();
  });

  const status = el(
    "p",
    { class: "small muted center" },
    missing.length ? `未入力 ${missing.length}件（未入力のまま月が終わると0円として計算します）` : "すべて入力済みです。",
  );
  const fillAll =
    fillable.length > 1
      ? el(
          "button",
          { type: "button", class: "btn btn-block", disabled, onclick: () => fillAllPrevious(month, fillable, entries) },
          `未入力の${fillable.length}件を前月と同じにする`,
        )
      : null;

  const sections = GROUPS.map((g) => {
    const rows = items.filter((it) => it.group === g);
    if (!rows.length) return null;
    const total = rows.reduce((s, it) => s + (entryMap.get(it.id) || 0), 0);
    return el(
      "section",
      { class: "group" },
      el("h2", { class: "group-title group-title-row" }, el("span", {}, GROUP_LABELS[g]), el("span", {}, formatYen(total))),
      el("div", { class: "card" }, rows.map((it) => monthlyRow(it, month, entryMap, entries, disabled))),
    );
  });

  const note = el("p", { class: "review-note" }, "NISA積立は資産への積み立てとして扱い、振り返りでは支出に含めず別に表示します。");
  view.replaceChildren(
    nav,
    status,
    fillAll || "",
    ...sections.filter(Boolean),
    items.length ? note : el("p", { class: "empty" }, "項目がありません。資産画面の右上の設定から追加してください。"),
  );
}

function monthlyRow(item, month, entryMap, entries, disabled) {
  const has = entryMap.has(item.id);
  const value = has ? entryMap.get(item.id) : null;
  const prev = previousAmount(month, item.id, entries);
  const key = entryId(month, item.id);
  const pending = state.pendingEntries.has(key);

  let negative = value !== null && value < 0;
  const input = el("input", {
    type: "text",
    inputmode: "numeric",
    pattern: "[0-9]*",
    autocomplete: "off",
    class: "amount-input",
    value: value === null ? "" : String(Math.abs(value)),
    placeholder: prev !== null ? `前月 ${formatYen(prev)}` : "未入力",
    "aria-label": `${item.name}の金額（円）`,
    disabled,
  });
  const signBtn = item.allowNegative
    ? el(
        "button",
        {
          type: "button",
          class: "sign-btn",
          "aria-pressed": String(negative),
          "aria-label": "マイナスにする",
          title: "プラスとマイナスを切り替える",
          disabled,
        },
        negative ? "−" : "＋",
      )
    : null;

  const commit = () => {
    let amount;
    try {
      amount = parseAmount(input.value, { allowNegative: item.allowNegative });
    } catch (err) {
      toast(err.message);
      input.value = value === null ? "" : String(Math.abs(value));
      return;
    }
    if (amount !== null && negative && amount > 0) amount = -amount;
    if (amount !== null && amount < 0) negative = true;
    if (amount === value) return;
    setEntryOptimistic(month, item.id, amount);
  };
  input.addEventListener("change", commit);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      input.blur();
    }
  });
  if (signBtn) {
    signBtn.addEventListener("click", () => {
      negative = !negative;
      signBtn.setAttribute("aria-pressed", String(negative));
      signBtn.textContent = negative ? "−" : "＋";
      if (input.value.trim() !== "") commit();
    });
  }

  const sameBtn =
    !has && prev !== null
      ? el(
          "button",
          { type: "button", class: "btn btn-small", disabled, onclick: () => setEntryOptimistic(month, item.id, prev) },
          "前月と同じ",
        )
      : null;

  return el(
    "div",
    { class: `entry-row ${has ? "" : "is-missing"} ${pending ? "is-pending" : ""}`.trim() },
    el(
      "div",
      { class: "entry-head" },
      el(
        "span",
        { class: "row-name" },
        item.name,
        item.deletedAt ? el("span", { class: "badge" }, "削除済み") : null,
        !has ? el("span", { class: "badge badge-warn" }, "未入力") : null,
      ),
      sameBtn,
    ),
    el("div", { class: "entry-input" }, signBtn, el("span", { class: "yen" }, "¥"), input),
  );
}

/** 描き直す。ただし入力中の欄があれば、そこから離れるまで待つ。 */
function renderSoon() {
  if (isEditingInMain()) refreshDeferred = true;
  else render();
}

async function setEntryOptimistic(month, itemId, amount) {
  const key = entryId(month, itemId);
  state.pendingEntries.set(key, amount);
  renderSoon();
  try {
    await storage.setMonthlyEntry(month, itemId, amount);
    state.pendingEntries.delete(key);
    scheduleRefresh();
  } catch (err) {
    console.error(err);
    state.pendingEntries.delete(key);
    renderSoon();
    toast("保存できませんでした。もう一度お試しください。");
  }
}

async function fillAllPrevious(month, items, entries) {
  for (const it of items) state.pendingEntries.set(entryId(month, it.id), previousAmount(month, it.id, entries));
  render();
  let failed = 0;
  for (const it of items) {
    const key = entryId(month, it.id);
    try {
      await storage.setMonthlyEntry(month, it.id, state.pendingEntries.get(key));
    } catch (err) {
      console.error(err);
      failed++;
    }
    state.pendingEntries.delete(key);
  }
  await refresh();
  if (failed) toast(`${failed}件を保存できませんでした。もう一度お試しください。`);
}

// ---- 振り返り ----

function renderReview(today) {
  const view = $("#view-review");
  const month = state.reviewMonth;
  const currentMonth = monthOf(today);
  const s = summarizeMonth({
    month,
    expenses: viewExpenses(),
    entries: viewEntries(),
    categories: state.categories,
    monthlyItems: state.monthlyItems,
  });
  const balances = viewBalances();
  const nw = netWorthAt(month, state.accounts, balances);
  const series = netWorthSeries(month, 12, state.accounts, balances);

  const nav = monthNav(
    month,
    (m) => {
      state.reviewMonth = m;
      refresh();
    },
    { maxMonth: currentMonth },
  );

  const subRow = (name, amount, deleted) =>
    el("div", { class: "kv kv-sub" }, el("span", {}, name, deleted ? el("span", { class: "badge" }, "削除済み") : null), amountText(amount));

  // 収支
  const flow = el(
    "section",
    { class: "group" },
    el("h2", { class: "group-title" }, "収支"),
    el(
      "div",
      { class: "card" },
      el("div", { class: "kv" }, el("span", {}, "収入の合計"), amountText(s.incomeTotal, "strong")),
      s.groups.income.map((r) => subRow(r.name, r.amount, r.deleted)),
      el("div", { class: "kv" }, el("span", {}, "支出の合計"), amountText(s.expenseTotal, "strong")),
      subRow("日々の支出", s.dailyTotal),
      s.groups.fixed.map((r) => subRow(r.name, r.amount, r.deleted)),
      el(
        "div",
        { class: `kv kv-total ${s.savings < 0 ? "is-negative" : ""}` },
        el("span", {}, "貯金できた額"),
        amountText(s.savings, "big"),
      ),
    ),
    el(
      "div",
      { class: "card card-sep" },
      el("div", { class: "kv" }, el("span", {}, "NISA積立（支出に含めない）"), amountText(s.investmentTotal, "strong")),
      s.groups.investment.length > 1 ? s.groups.investment.map((r) => subRow(r.name, r.amount, r.deleted)) : null,
    ),
  );

  // 支出の内訳
  const breakdown = el(
    "section",
    { class: "group" },
    el("h2", { class: "group-title" }, "支出の内訳"),
    el(
      "div",
      { class: "card chart-card" },
      s.breakdown.length ? barChart(s.breakdown) : el("p", { class: "empty" }, "この月の支出はまだありません。"),
    ),
  );

  // 純資産の推移
  const trend = el(
    "section",
    { class: "group" },
    el("h2", { class: "group-title" }, "純資産の推移"),
    el(
      "div",
      { class: "card" },
      el("div", { class: "kv" }, el("span", {}, `資産の合計（${Number(month.slice(5))}月末）`), amountText(nw.assets)),
      el("div", { class: "kv" }, el("span", {}, `負債の合計（${Number(month.slice(5))}月末）`), amountText(nw.liabilities)),
      el("div", { class: `kv kv-total ${nw.net < 0 ? "is-negative" : ""}` }, el("span", {}, "純資産"), amountText(nw.net, "big")),
      el("div", { class: "chart-card" }, lineChart(series, { highlight: month })),
    ),
  );

  const note = el(
    "p",
    { class: "review-note" },
    "未入力の月の入力は0円として計算します。資産・負債を更新しなかった月は、直前に入力した金額を引き継ぎます。",
  );

  view.replaceChildren(nav, flow, breakdown, trend, note);
}

// ---- 資産 ----

function renderAssets(today) {
  const view = $("#view-assets");
  const disabled = !canInput();
  const balances = viewBalances();
  const totals = currentTotals(state.accounts, balances);
  const accounts = activeDefs(state.accounts);

  const summary = el(
    "div",
    { class: "card" },
    el("div", { class: "kv" }, el("span", {}, "資産の合計"), amountText(totals.assets)),
    el("div", { class: "kv" }, el("span", {}, "負債の合計"), amountText(totals.liabilities)),
    el("div", { class: `kv kv-total ${totals.net < 0 ? "is-negative" : ""}` }, el("span", {}, "純資産"), amountText(totals.net, "big")),
  );

  const sections = SIDES.map((side) => {
    const rows = accounts.filter((a) => a.side === side);
    return el(
      "section",
      { class: "group" },
      el("h2", { class: "group-title" }, SIDE_LABELS[side]),
      el(
        "div",
        { class: "card" },
        rows.length
          ? rows.map((a) => {
              const b = latestBalance(balances, a.id);
              return el(
                "button",
                { type: "button", class: "list-row", disabled, onclick: () => openBalanceDialog(a.id) },
                el(
                  "span",
                  { class: "row-body" },
                  el("span", { class: "row-name" }, a.name),
                  el("span", { class: "row-meta" }, b ? `最終更新 ${formatDateShort(b.date)}` : "まだ入力していません"),
                ),
                b ? amountText(b.amount) : el("span", { class: "muted" }, "—"),
              );
            })
          : el("p", { class: "empty" }, `${SIDE_LABELS[side]}の項目はありません。`),
      ),
    );
  });

  const note = el("p", { class: "review-note" }, "項目をタップすると、今の金額を入れて更新できます。過去の金額は履歴として残ります。");
  view.replaceChildren(summary, ...sections, note);
}

let balanceAccountId = null;

function openBalanceDialog(accountId) {
  balanceAccountId = accountId;
  const acc = findDef(state.accounts, accountId);
  if (!acc) return;
  const f = $("#balance-form");
  $("#balance-dialog-title").textContent = `${acc.name}（${SIDE_LABELS[acc.side]}）`;
  f.elements.amount.value = "";
  f.elements.date.value = todayJST();
  f.elements.date.max = todayJST();
  formError("#balance-form-error", "");
  renderBalanceDialog();
  $("#balance-dialog").showModal();
}

function renderBalanceDialog() {
  const acc = findDef(state.accounts, balanceAccountId);
  if (!acc) return;
  const history = viewBalances()
    .filter((b) => b.accountId === acc.id)
    .reverse();
  const latest = latestBalance(viewBalances(), acc.id);
  $("#balance-dialog-current").textContent = latest
    ? `今の金額：${formatYen(latest.amount)}（${formatDateShort(latest.date)} 更新）`
    : "まだ金額を入力していません。";
  const f = $("#balance-form");
  if (!f.elements.amount.value && latest) f.elements.amount.placeholder = String(latest.amount);
  $("#balance-history").replaceChildren(
    ...(history.length
      ? history.map((b) => {
          const pending = b.id.startsWith("tmp_");
          return el(
            "div",
            { class: `kv ${pending ? "is-pending" : ""}` },
            el("span", {}, formatDateShort(b.date)),
            el(
              "span",
              { class: "kv-end" },
              amountText(b.amount),
              el(
                "button",
                {
                  type: "button",
                  class: "icon-btn icon-btn-danger",
                  "aria-label": `${formatDateShort(b.date)}の履歴を削除`,
                  disabled: pending || !canInput(),
                  onclick: () => onDeleteBalance(b),
                },
                "×",
              ),
            ),
          );
        })
      : [el("p", { class: "empty" }, "履歴はまだありません。")]),
  );
}

async function onSubmitBalance(e) {
  e.preventDefault();
  const acc = findDef(state.accounts, balanceAccountId);
  if (!acc) return;
  const f = $("#balance-form");
  let amount;
  try {
    amount = parseAmount(f.elements.amount.value);
  } catch (err) {
    formError("#balance-form-error", err.message);
    return;
  }
  if (amount === null) {
    formError("#balance-form-error", "金額を入力してください。");
    return;
  }
  const date = f.elements.date.value || todayJST();
  if (date > todayJST()) {
    formError("#balance-form-error", "未来の日付は選べません。");
    return;
  }
  formError("#balance-form-error", "");
  f.elements.amount.value = "";
  f.elements.date.value = todayJST();
  const temp = { id: `tmp_${Date.now()}`, accountId: acc.id, date, amount, createdAt: new Date().toISOString() };
  state.pendingBalances.push(temp);
  render();
  renderBalanceDialog();
  try {
    await storage.addBalance(acc.id, date, amount);
    toast(`${acc.name}を ${formatYen(amount)} に更新しました。`);
  } catch (err) {
    console.error(err);
    toast("保存できませんでした。もう一度お試しください。");
  }
  state.pendingBalances = state.pendingBalances.filter((b) => b !== temp);
  await refresh();
  if ($("#balance-dialog").open) renderBalanceDialog();
}

async function onDeleteBalance(b) {
  const ok = await confirmDialog(`${formatDateShort(b.date)}の履歴（${formatYen(b.amount)}）を削除します。よろしいですか？`, "削除する", {
    danger: true,
  });
  if (!ok) return;
  state.pendingBalanceDeletes.add(b.id);
  render();
  renderBalanceDialog();
  try {
    await storage.deleteBalance(b.id);
  } catch (err) {
    console.error(err);
    toast("削除できませんでした。もう一度お試しください。");
  }
  state.pendingBalanceDeletes.delete(b.id);
  await refresh();
  if ($("#balance-dialog").open) renderBalanceDialog();
}

// ---- 設定 ----

const DEF_SECTIONS = [
  {
    kind: "categories",
    title: "支出カテゴリ",
    label: "カテゴリ",
    groups: () => [{ key: "all", label: null, filter: () => true }],
  },
  {
    kind: "monthlyItems",
    title: "月の入力の項目",
    label: "項目",
    groups: () => GROUPS.map((g) => ({ key: g, label: GROUP_LABELS[g], filter: (d) => d.group === g })),
  },
  {
    kind: "accounts",
    title: "資産・負債の項目",
    label: "項目",
    groups: () => SIDES.map((s) => ({ key: s, label: SIDE_LABELS[s], filter: (d) => d.side === s })),
  },
];

function defsOf(kind) {
  return activeDefs(state[kind]);
}

function renderSettings() {
  const view = $("#view-settings");
  const disabled = !canInput();
  const canSave = Boolean(state.downloads);

  const defSections = DEF_SECTIONS.map((sec) => {
    const all = defsOf(sec.kind);
    const groups = sec.groups();
    const blocks = groups.map((g) => {
      const rows = all.filter(g.filter);
      return [
        g.label ? el("div", { class: "subhead" }, g.label) : null,
        rows.length
          ? rows.map((d, i) => defRow(sec, d, i, rows.length, disabled))
          : el("p", { class: "empty small" }, "項目はありません。"),
      ];
    });
    return el(
      "section",
      { class: "settings-section" },
      el(
        "div",
        { class: "group-title group-title-row" },
        el("h2", { class: "group-title-text" }, sec.title),
        el("button", { type: "button", class: "text-btn", disabled, onclick: () => openDefDialog(sec.kind) }, "＋ 追加"),
      ),
      el("div", { class: "card" }, blocks),
    );
  });

  const exportSection = el(
    "section",
    { class: "settings-section" },
    el("h2", { class: "group-title" }, "データの書き出し"),
    el(
      "div",
      { class: "card settings-body" },
      el("p", { class: "muted" }, "JSONは全データ（移行や復元用）、CSVは支出の一覧（Excelで開けます）です。"),
      canSave
        ? [
            el("button", { type: "button", class: "btn btn-block", disabled, onclick: () => exportFile("json") }, "JSONで書き出す"),
            el("button", { type: "button", class: "btn btn-block", disabled, onclick: () => exportFile("csv") }, "CSVで書き出す"),
          ]
        : el("p", { class: "small muted" }, "この表示ではファイルを保存できません。"),
    ),
  );

  const fileInput = el("input", {
    type: "file",
    accept: "application/json,.json",
    disabled,
    "aria-label": "取り込むJSONファイル",
    onchange: onImportFile,
  });
  const importSection = el(
    "section",
    { class: "settings-section" },
    el("h2", { class: "group-title" }, "JSONの取り込み"),
    el(
      "div",
      { class: "card settings-body" },
      el("p", { class: "muted" }, "書き出したJSONを読み込みます。IDが同じものは置き換え、ないものは追加します。"),
      el("label", { class: `btn btn-block file-btn ${disabled ? "is-disabled" : ""}` }, "JSONファイルを選ぶ", fileInput),
    ),
  );

  const s = state.settings || {};
  const infoSection = el(
    "section",
    { class: "settings-section" },
    el("h2", { class: "group-title" }, "情報"),
    el(
      "div",
      { class: "card" },
      el("div", { class: "kv" }, el("span", {}, "月の区切り"), el("span", { class: "muted" }, "1日〜月末")),
      el("div", { class: "kv" }, el("span", {}, "タイムゾーン"), el("span", { class: "muted" }, s.timeZone || "Asia/Tokyo")),
      el(
        "div",
        { class: "kv" },
        el("span", {}, "保存先"),
        el("span", { class: "muted" }, storage.storageName === "memory" ? "メモリ（動作確認用）" : "Claudeページのデータ保存"),
      ),
    ),
  );

  view.replaceChildren(...defSections, exportSection, importSection, infoSection);
}

function defRow(sec, d, index, count, disabled) {
  const meta = sec.kind === "monthlyItems" && d.allowNegative ? "マイナスも入力できる" : null;
  return el(
    "div",
    { class: "item-row" },
    el(
      "button",
      { type: "button", class: "item-main", disabled, onclick: () => openDefDialog(sec.kind, d.id) },
      el("span", { class: "row-name" }, d.name),
      meta ? el("span", { class: "row-meta" }, meta) : null,
    ),
    el(
      "button",
      { type: "button", class: "move-btn", "aria-label": `${d.name}を上へ`, disabled: disabled || index === 0, onclick: () => moveDef(sec, d.id, -1) },
      "↑",
    ),
    el(
      "button",
      {
        type: "button",
        class: "move-btn",
        "aria-label": `${d.name}を下へ`,
        disabled: disabled || index === count - 1,
        onclick: () => moveDef(sec, d.id, 1),
      },
      "↓",
    ),
  );
}

async function moveDef(sec, id, step) {
  // まとまりの中で入れ替え、まとまりの順に並べた全体の順番を保存する
  const all = defsOf(sec.kind);
  const ordered = [];
  for (const g of sec.groups()) {
    const ids = all.filter(g.filter).map((d) => d.id);
    const i = ids.indexOf(id);
    if (i >= 0) {
      const j = i + step;
      if (j < 0 || j >= ids.length) return;
      [ids[i], ids[j]] = [ids[j], ids[i]];
    }
    ordered.push(...ids);
  }
  // 画面を先に並べ替えてから保存する
  const before = state[sec.kind];
  state[sec.kind] = before.map((d) => {
    const i = ordered.indexOf(d.id);
    return i >= 0 ? { ...d, order: i } : d;
  });
  render();
  try {
    await storage.reorderDefs(sec.kind, ordered);
  } catch (err) {
    console.error(err);
    state[sec.kind] = before;
    render();
    toast("並べ替えを保存できませんでした。");
  }
  scheduleRefresh();
}

let editingDef = null; // { kind, id }

function openDefDialog(kind, id = null) {
  const sec = DEF_SECTIONS.find((s) => s.kind === kind);
  const def = id ? findDef(state[kind], id) : null;
  editingDef = { kind, id };
  const f = $("#def-form");
  $("#def-dialog-title").textContent = def ? `${sec.label}の名前を変更` : `${sec.title}を追加`;
  f.elements.name.value = def ? def.name : "";
  // まとまり・種類は追加のときだけ選ぶ（過去の記録の意味が変わらないように）
  $("#def-group-field").hidden = kind !== "monthlyItems" || Boolean(def);
  $("#def-side-field").hidden = kind !== "accounts" || Boolean(def);
  f.elements.group.value = "income";
  f.elements.side.value = "asset";
  f.elements.allowNegative.checked = Boolean(def && def.allowNegative);
  updateNegativeField();
  $("#def-delete").hidden = !def;
  formError("#def-form-error", "");
  $("#def-dialog").showModal();
}

function updateNegativeField() {
  const f = $("#def-form");
  const kind = editingDef && editingDef.kind;
  const def = editingDef && editingDef.id ? findDef(state[kind], editingDef.id) : null;
  const group = def ? def.group : f.elements.group.value;
  $("#def-negative-field").hidden = kind !== "monthlyItems" || group !== "income";
}

async function onSubmitDef(e) {
  e.preventDefault();
  if (!editingDef) return;
  const { kind, id } = editingDef;
  const f = $("#def-form");
  const name = f.elements.name.value.trim();
  if (!name) {
    formError("#def-form-error", "名前を入力してください。");
    return;
  }
  const existing = id ? findDef(state[kind], id) : null;
  const dup = activeDefs(state[kind]).find((d) => d.name === name && d.id !== id);
  if (dup) {
    formError("#def-form-error", "同じ名前の項目がすでにあります。");
    return;
  }
  let def;
  if (existing) {
    def = { ...existing, name };
    if (kind === "monthlyItems" && existing.group === "income") def.allowNegative = f.elements.allowNegative.checked;
  } else {
    def = { name };
    if (kind === "monthlyItems") {
      def.group = f.elements.group.value;
      def.allowNegative = def.group === "income" && f.elements.allowNegative.checked;
    }
    if (kind === "accounts") def.side = f.elements.side.value;
  }
  editingDef = null;
  $("#def-dialog").close();
  try {
    await storage.saveDef(kind, def);
  } catch (err) {
    console.error(err);
    toast(err && err.message && !err.code ? err.message : "保存できませんでした。");
  }
  await refresh();
}

async function onDeleteDef() {
  if (!editingDef || !editingDef.id) return;
  const { kind, id } = editingDef;
  const def = findDef(state[kind], id);
  if (!def) return;
  const ok = await confirmDialog(`「${def.name}」を削除します。\nこれまでの記録は残り、振り返りにも表示されます。よろしいですか？`, "削除する", {
    danger: true,
  });
  if (!ok) return;
  editingDef = null;
  $("#def-dialog").close();
  try {
    await storage.deleteDef(kind, id);
  } catch (err) {
    console.error(err);
    toast("削除できませんでした。");
  }
  await refresh();
}

async function exportFile(kind) {
  if (!state.downloads) return;
  try {
    const data = await storage.exportAll();
    const content = kind === "json" ? buildJson(data) : buildCsv(data);
    const error = await saveFile(state.downloads, exportFilename(kind, todayJST()), content);
    if (error) toast(error);
  } catch (e) {
    console.error(e);
    toast("書き出しに失敗しました。");
  }
}

async function onImportFile(e) {
  const input = e.target;
  const file = input.files && input.files[0];
  input.value = "";
  if (!file) return;
  let data;
  try {
    data = await readImportFile(file);
  } catch (err) {
    toast(err.message || "読み込めませんでした。");
    return;
  }
  const ok = await confirmDialog(
    [
      "次のデータを取り込みます。",
      `支出 ${data.expenses.length}件・月の入力 ${data.monthlyEntries.length}件・残高の履歴 ${data.balances.length}件`,
      `カテゴリ ${data.categories.length}件・月の入力の項目 ${data.monthlyItems.length}件・資産負債の項目 ${data.accounts.length}件`,
      "IDが同じものは上書きされます。よろしいですか？",
    ].join("\n"),
    "取り込む",
  );
  if (!ok) return;
  try {
    toast("取り込み中…");
    await storage.importAll(data);
    toast("取り込みが終わりました。");
  } catch (err) {
    console.error(err);
    toast("取り込みの途中で失敗しました。もう一度お試しください。");
  }
  refresh();
}

// ---- 起動 ----

function switchTab(tab) {
  state.tab = tab;
  window.scrollTo(0, 0);
  refresh();
}

function onStorageChange(event) {
  if (event.type === "ready") {
    if (state.status === "timeout") state.status = "ready";
    scheduleRefresh();
  } else if (event.type === "error") {
    console.error(event.error);
    toast("データの同期でエラーが起きました。");
  } else {
    scheduleRefresh();
  }
}

function setupDialogs() {
  $("#expense-form").addEventListener("submit", onSubmitExpense);
  $("#expense-cancel").addEventListener("click", () => {
    editingExpense = null;
    $("#expense-dialog").close();
  });
  $("#expense-delete").addEventListener("click", onDeleteExpense);

  $("#balance-form").addEventListener("submit", onSubmitBalance);
  $("#balance-cancel").addEventListener("click", () => $("#balance-dialog").close());

  $("#def-form").addEventListener("submit", onSubmitDef);
  $("#def-cancel").addEventListener("click", () => {
    editingDef = null;
    $("#def-dialog").close();
  });
  $("#def-delete").addEventListener("click", onDeleteDef);
  $("#def-form").elements.group.addEventListener("change", updateNegativeField);
}

async function main() {
  for (const btn of document.querySelectorAll(".tab")) {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  }
  $("#settings-btn").addEventListener("click", () => switchTab("settings"));
  $("#back-btn").addEventListener("click", () => switchTab("assets"));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") scheduleRefresh();
  });
  // 入力欄から離れたら、保留していた描き直しを行う
  $("#main").addEventListener("focusout", () => {
    setTimeout(() => {
      if (refreshDeferred && !isEditingInMain()) {
        refreshDeferred = false;
        refresh();
      }
    }, 0);
  });
  setupDialogs();
  render();

  try {
    const ok = await storage.init({ onChange: onStorageChange });
    state.status = ok ? "ready" : "blocked";
  } catch (e) {
    console.error(e);
    state.status = e instanceof storage.LoadError && e.kind === "timeout" ? "timeout" : "error";
  }
  // window.claude は後から用意されるので、保存先への接続を待ってから downloads を取得する
  state.downloads = await getDownloads();
  await refresh();
}

main();
