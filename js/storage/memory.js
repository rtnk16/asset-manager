// 動作確認とテスト用の保存先（メモリ上）。ページを閉じると消える。
// claude-db.js と同じ関数を同じ形で公開する。

import { buildSeedDefs } from "../seed.js";
import {
  DEFAULT_SETTINGS,
  DEF_KINDS,
  entryId,
  isAmount,
  isDate,
  isMonth,
  newId,
  normalizeBalance,
  normalizeDef,
  normalizeEntry,
  normalizeExpense,
  sortBalances,
  sortDefs,
  sortExpenses,
  todayJST,
  validateExpense,
  validateExport,
} from "../logic.js";

export function createMemoryStorage({ seed = true, now = () => new Date() } = {}) {
  const defs = { categories: new Map(), monthlyItems: new Map(), accounts: new Map() };
  const expenses = new Map();
  const entries = new Map();
  const balances = new Map();
  let settings = null;
  let onChange = () => {};

  const today = () => todayJST(now());
  const stamp = () => now().toISOString();
  const clone = (v) => structuredClone(v);
  const notify = () => onChange({ type: "data" });
  const checkKind = (kind) => {
    if (!DEF_KINDS.includes(kind)) throw new Error(`不明な種類です: ${kind}`);
  };

  return {
    name: "memory",

    async init(options = {}) {
      onChange = options.onChange || (() => {});
      const empty = DEF_KINDS.every((k) => defs[k].size === 0);
      if (seed && !settings?.seeded && empty) {
        const s = buildSeedDefs(today());
        for (const k of DEF_KINDS) for (const d of s[k]) defs[k].set(d.id, d);
        settings = { ...DEFAULT_SETTINGS, ...settings, seeded: true };
      }
      onChange({ type: "ready" });
      return true;
    },

    async listDefs(kind, { includeDeleted = false } = {}) {
      checkKind(kind);
      return sortDefs([...defs[kind].values()].filter((d) => includeDeleted || !d.deletedAt)).map(clone);
    },

    async saveDef(kind, def) {
      checkKind(kind);
      const map = defs[kind];
      const existing = def.id ? map.get(def.id) : null;
      const base = existing || {
        id: def.id || newId(kind.slice(0, 3)),
        createdAt: today(),
        deletedAt: null,
        order: Math.max(-1, ...[...map.values()].map((d) => d.order ?? 0)) + 1,
      };
      const saved = normalizeDef(kind, { ...base, ...def, id: base.id, createdAt: def.createdAt || base.createdAt });
      if (!saved.name) throw new Error("名前を入力してください。");
      map.set(saved.id, saved);
      notify();
      return clone(saved);
    },

    async deleteDef(kind, id) {
      checkKind(kind);
      const d = defs[kind].get(id);
      if (!d || d.deletedAt) return;
      defs[kind].set(id, { ...d, deletedAt: today() });
      notify();
    },

    async reorderDefs(kind, ids) {
      checkKind(kind);
      ids.forEach((id, i) => {
        const d = defs[kind].get(id);
        if (d && d.order !== i) defs[kind].set(id, { ...d, order: i });
      });
      notify();
    },

    async getExpenses(from, to) {
      return sortExpenses([...expenses.values()].filter((e) => e.date >= from && e.date <= to)).map(clone);
    },

    async saveExpense(e) {
      const existing = e.id ? expenses.get(e.id) : null;
      const t = stamp();
      const saved = normalizeExpense({
        ...(existing || {}),
        ...e,
        id: e.id || newId("exp"),
        createdAt: existing?.createdAt || e.createdAt || t,
        updatedAt: t,
      });
      validateExpense(saved);
      expenses.set(saved.id, saved);
      notify();
      return clone(saved);
    },

    async deleteExpense(id) {
      if (expenses.delete(id)) notify();
    },

    async getMonthlyEntries(fromMonth, toMonth) {
      return [...entries.values()]
        .filter((e) => e.month >= fromMonth && e.month <= toMonth)
        .sort((a, b) => (a.id < b.id ? -1 : 1))
        .map(clone);
    },

    async setMonthlyEntry(month, itemId, amount) {
      if (!isMonth(month) || !itemId) throw new Error("月の入力の指定が正しくありません。");
      const id = entryId(month, itemId);
      if (amount === null || amount === undefined) {
        if (entries.delete(id)) notify();
        return;
      }
      if (!isAmount(amount)) throw new Error("金額は整数で入力してください。");
      if (entries.get(id)?.amount === amount) return;
      entries.set(id, normalizeEntry({ month, itemId, amount, updatedAt: stamp() }));
      notify();
    },

    async getBalances(accountId) {
      const list = [...balances.values()].filter((b) => !accountId || b.accountId === accountId);
      return sortBalances(list).map(clone);
    },

    async addBalance(accountId, date, amount) {
      if (!accountId || !isDate(date)) throw new Error("残高の指定が正しくありません。");
      if (!isAmount(amount)) throw new Error("金額は整数で入力してください。");
      const b = normalizeBalance({ id: newId("bal"), accountId, date, amount, createdAt: stamp() });
      balances.set(b.id, b);
      notify();
      return clone(b);
    },

    async deleteBalance(id) {
      if (balances.delete(id)) notify();
    },

    async getSettings() {
      return { ...DEFAULT_SETTINGS, ...clone(settings || {}) };
    },

    async saveSettings(s) {
      settings = { ...DEFAULT_SETTINGS, ...(settings || {}), ...clone(s) };
      notify();
    },

    async exportAll() {
      return {
        version: 1,
        exportedAt: now().toISOString(),
        settings: { ...DEFAULT_SETTINGS, ...clone(settings || {}) },
        categories: sortDefs([...defs.categories.values()]).map(clone),
        expenses: sortExpenses([...expenses.values()]).map(clone),
        monthlyItems: sortDefs([...defs.monthlyItems.values()]).map(clone),
        monthlyEntries: [...entries.values()].sort((a, b) => (a.id < b.id ? -1 : 1)).map(clone),
        accounts: sortDefs([...defs.accounts.values()]).map(clone),
        balances: sortBalances([...balances.values()]).map(clone),
      };
    },

    /** 取り込み：ID が同じものは置き換え、ないものは追加する。 */
    async importAll(raw) {
      const data = validateExport(raw);
      for (const k of DEF_KINDS) for (const d of data[k]) defs[k].set(d.id, d);
      for (const e of data.expenses) expenses.set(e.id, e);
      for (const e of data.monthlyEntries) entries.set(e.id, e);
      for (const b of data.balances) balances.set(b.id, b);
      settings = { ...DEFAULT_SETTINGS, ...(settings || {}), ...data.settings, seeded: true };
      notify();
      return countOf(data);
    },
  };
}

export function countOf(data) {
  return {
    categories: data.categories.length,
    monthlyItems: data.monthlyItems.length,
    accounts: data.accounts.length,
    expenses: data.expenses.length,
    monthlyEntries: data.monthlyEntries.length,
    balances: data.balances.length,
  };
}
