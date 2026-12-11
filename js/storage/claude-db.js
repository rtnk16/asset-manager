// ベータ版の保存先：Claude の自分専用ページのデータ保存機能（db）。
// ページに宣言する権限：{db: {}, user: {}, downloads: true}
//
// 保存場所（本人だけが読み書きできる data/users/<id>/ 以下）
//   コレクション data/users/<id>/lists/categories     支出カテゴリ
//               data/users/<id>/lists/expenses       支出（1件1ドキュメント）
//               data/users/<id>/lists/monthlyItems   月の入力の項目
//               data/users/<id>/lists/monthlyEntries 月の入力（ID は 月_項目ID）
//               data/users/<id>/lists/accounts       資産・負債の項目
//               data/users/<id>/lists/balances       残高の履歴
//   ドキュメント data/users/<id>/settings             設定
//
// 変更の購読（onSnapshot）は init() で1回だけ行い、以後は手元の写しから読む。
// 支出だけは表示中の月の分を読む：月ごとの問い合わせを、その月を初めて表示したときに1回だけ購読する。
// 書き込みは値が変わったときだけ、同じドキュメントへは1件ずつ行い、set には完全な形を渡す。

import { buildSeedDefs } from "../seed.js";
import {
  DEFAULT_SETTINGS,
  DEF_KINDS,
  addMonths,
  entryId,
  isAmount,
  isDate,
  isMonth,
  monthOf,
  monthRange,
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
import { countOf } from "./memory.js";

const LOAD_TIMEOUT_MS = 10000;
const MAX_MONTH_SUBSCRIPTIONS = 24; // 1画面あたり64件までの購読の上限に余裕を残す

export class LoadError extends Error {
  constructor(kind, cause) {
    super(kind === "timeout" ? "データの読み込みに時間がかかっています。" : "データを読み込めませんでした。");
    this.kind = kind; // "timeout" | "error"
    this.cause = cause;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const noop = () => {};
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function waitForClaude(ms) {
  const start = Date.now();
  while (!globalThis.claude || typeof globalThis.claude.use !== "function") {
    if (Date.now() - start > ms) return null;
    await sleep(100);
  }
  return globalThis.claude;
}

function monthsBetween(fromMonth, toMonth) {
  const out = [];
  for (let m = fromMonth; m <= toMonth && out.length < 600; m = addMonths(m, 1)) out.push(m);
  return out;
}

export function createClaudeDbStorage({ timeoutMs = LOAD_TIMEOUT_MS } = {}) {
  let cols = null; // { categories, expenses, monthlyItems, monthlyEntries, accounts, balances }
  let settingsRef = null;

  const defs = { categories: new Map(), monthlyItems: new Map(), accounts: new Map() };
  const entries = new Map();
  const balances = new Map();
  let settings = null; // null = ドキュメントがまだない

  // 支出：月ごとの写しと購読
  const expenseMonths = new Map(); // month → { docs: Map, ready: Promise, unsubscribe, usedAt }

  const LISTS = [...DEF_KINDS, "monthlyEntries", "balances", "settings"];
  const seen = Object.fromEntries(LISTS.map((k) => [k, false]));
  const confirmed = Object.fromEntries(LISTS.map((k) => [k, false]));
  let ready = false;
  let timedOut = false;
  let seeding = false;
  let onChange = noop;
  let emitScheduled = false;

  // 同じドキュメントへの書き込みを1件ずつ順に行うための待ち行列
  const queues = new Map();
  function enqueue(path, fn) {
    const prev = queues.get(path) || Promise.resolve();
    const next = prev.then(fn, fn);
    queues.set(path, next);
    const cleanup = () => {
      if (queues.get(path) === next) queues.delete(path);
    };
    next.then(cleanup, cleanup);
    return next;
  }

  // 一時的なエラー（unavailable）のときだけ、少し待って1回だけやり直す
  async function withRetry(fn) {
    try {
      return await fn();
    } catch (e) {
      if (e && e.code === "unavailable") {
        await sleep(300 + Math.random() * 700);
        return fn();
      }
      throw e;
    }
  }

  const writeDoc = (ref, body) => enqueue(ref.path, () => withRetry(() => ref.set(body)));
  const deleteDoc = (ref) => enqueue(ref.path, () => withRetry(() => ref.delete()));

  function emit(type = "data", extra = {}) {
    if (type !== "data") {
      onChange({ type, ...extra });
      return;
    }
    if (emitScheduled) return;
    emitScheduled = true;
    setTimeout(() => {
      emitScheduled = false;
      onChange({ type: "data" });
    }, 0);
  }

  const today = () => todayJST();
  const stamp = () => new Date().toISOString();
  const checkKind = (kind) => {
    if (!DEF_KINDS.includes(kind)) throw new Error(`不明な種類です: ${kind}`);
  };

  async function maybeSeed() {
    // 初期データの登録は、設定に seeded がなく、キャッシュでない読み込みで定義が0件と確認できたときだけ。
    // 時間切れやエラーのときは登録しない。
    if (seeding || timedOut) return;
    if (!DEF_KINDS.every((k) => confirmed[k]) || !confirmed.settings) return;
    if (settings && settings.seeded) return;
    if (DEF_KINDS.some((k) => defs[k].size > 0)) return;
    seeding = true;
    try {
      const seed = buildSeedDefs(today());
      for (const k of DEF_KINDS) {
        for (const d of seed[k]) {
          await writeDoc(cols[k].doc(d.id), d);
          defs[k].set(d.id, d);
        }
      }
      const next = { ...DEFAULT_SETTINGS, ...(settings || {}), seeded: true };
      await writeDoc(settingsRef, next);
      settings = next;
      emit();
    } finally {
      seeding = false;
    }
  }

  // ---- 支出（月ごとの購読） ----

  function findExpense(id) {
    for (const m of expenseMonths.values()) if (m.docs.has(id)) return m.docs.get(id);
    return null;
  }

  function evictOldMonths(keep) {
    if (expenseMonths.size <= MAX_MONTH_SUBSCRIPTIONS) return;
    const victims = [...expenseMonths.entries()]
      .filter(([m]) => !keep.has(m))
      .sort((a, b) => a[1].usedAt - b[1].usedAt);
    while (expenseMonths.size > MAX_MONTH_SUBSCRIPTIONS && victims.length) {
      const [m, entry] = victims.shift();
      entry.unsubscribe();
      expenseMonths.delete(m);
    }
  }

  /** その月の支出を購読する（月ごとに1回だけ）。最初の写しが届くか、時間切れで解決する。 */
  function ensureMonth(month) {
    const existing = expenseMonths.get(month);
    if (existing) {
      existing.usedAt = Date.now();
      return existing.ready;
    }
    const { from, to } = monthRange(month);
    const entry = { docs: new Map(), usedAt: Date.now(), unsubscribe: noop, failed: false };
    entry.ready = new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(finish, timeoutMs);
      entry.unsubscribe = cols.expenses
        .where("date", ">=", from)
        .where("date", "<=", to)
        .onSnapshot(
          (snap) => {
            entry.docs.clear();
            for (const d of snap.docs) {
              const v = d.data();
              if (v) entry.docs.set(d.id, normalizeExpense({ ...v, id: d.id }));
            }
            finish();
            emit();
          },
          (e) => {
            entry.failed = true;
            // 購読が終わったので、次に表示するときに購読し直せるよう写しを捨てる
            if (expenseMonths.get(month) === entry) expenseMonths.delete(month);
            finish();
            emit("error", { error: e });
          },
        );
    });
    expenseMonths.set(month, entry);
    return entry.ready;
  }

  function putExpenseLocal(e) {
    for (const m of expenseMonths.values()) m.docs.delete(e.id);
    const target = expenseMonths.get(monthOf(e.date));
    if (target) target.docs.set(e.id, e);
  }

  async function readAllExpenses() {
    const snap = await withRetry(() => cols.expenses.get());
    return snap.docs.filter((d) => d.exists).map((d) => normalizeExpense({ ...d.data(), id: d.id }));
  }

  return {
    name: "claude-db",

    /**
     * 保存先に接続する。使えなければ false を返す。
     * 読み込みが10秒を超えたら LoadError("timeout") を投げる（購読はそのまま続け、
     * 後からデータが届いたら onChange({type:"ready"}) で知らせる。再読み込みはしない）。
     */
    async init(options = {}) {
      onChange = options.onChange || noop;
      const claude = await waitForClaude(5000);
      if (!claude) return false;

      let db = null;
      let user = null;
      try {
        [db, user] = await Promise.all([claude.use("db"), claude.use("user")]);
      } catch {
        return false;
      }
      if (!db || !user) return false;

      let uid = null;
      try {
        uid = await user.id();
      } catch {
        uid = null;
      }
      if (!uid) return false;

      try {
        const base = `data/users/${uid}`;
        cols = {};
        for (const name of ["categories", "expenses", "monthlyItems", "monthlyEntries", "accounts", "balances"]) {
          cols[name] = db.collection(`${base}/lists/${name}`);
        }
        settingsRef = db.doc(`${base}/settings`);
      } catch {
        return false;
      }

      return new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          timedOut = true;
          reject(new LoadError("timeout"));
        }, timeoutMs);

        const fail = (e) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(new LoadError("error", e));
          } else {
            emit("error", { error: e });
          }
        };

        const check = () => {
          if (ready) return;
          // 定義と設定はキャッシュでない読み込みを待つ。月の入力と残高は最初の写しが届けば表示を始める
          if (!(DEF_KINDS.every((k) => confirmed[k]) && confirmed.settings && seen.monthlyEntries && seen.balances)) return;
          ready = true;
          if (settled) {
            // 時間切れの後に届いた：初期データの登録はしない
            emit("ready");
            return;
          }
          settled = true;
          clearTimeout(timer);
          maybeSeed().then(
            () => resolve(true),
            (e) => {
              emit("error", { error: e });
              resolve(true);
            },
          );
        };

        const listen = (key, col, map, normalize) => {
          col.onSnapshot((snap) => {
            map.clear();
            for (const d of snap.docs) {
              const v = d.data();
              if (v) map.set(d.id, normalize({ ...v, id: d.id }));
            }
            seen[key] = true;
            if (!snap.metadata.fromCache) confirmed[key] = true;
            check();
            emit();
          }, fail);
        };

        for (const k of DEF_KINDS) listen(k, cols[k], defs[k], (v) => normalizeDef(k, v));
        listen("monthlyEntries", cols.monthlyEntries, entries, normalizeEntry);
        listen("balances", cols.balances, balances, normalizeBalance);

        settingsRef.onSnapshot((snap) => {
          settings = snap.exists ? { ...snap.data() } : null;
          seen.settings = true;
          if (!snap.metadata.fromCache) confirmed.settings = true;
          check();
          emit();
        }, fail);
      });
    },

    async listDefs(kind, { includeDeleted = false } = {}) {
      checkKind(kind);
      return sortDefs([...defs[kind].values()].filter((d) => includeDeleted || !d.deletedAt)).map((d) => ({ ...d }));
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
      if (existing && sameJson(existing, saved)) return { ...saved };
      await writeDoc(cols[kind].doc(saved.id), saved);
      map.set(saved.id, saved);
      emit();
      return { ...saved };
    },

    async deleteDef(kind, id) {
      checkKind(kind);
      const d = defs[kind].get(id);
      if (!d || d.deletedAt) return;
      const next = { ...d, deletedAt: today() };
      await writeDoc(cols[kind].doc(id), next);
      defs[kind].set(id, next);
      emit();
    },

    async reorderDefs(kind, ids) {
      checkKind(kind);
      const changes = [];
      ids.forEach((id, i) => {
        const d = defs[kind].get(id);
        if (d && d.order !== i) changes.push({ ...d, order: i });
      });
      // 別々のドキュメントなので並行して書く
      await Promise.all(changes.map((d) => writeDoc(cols[kind].doc(d.id), d)));
      for (const d of changes) defs[kind].set(d.id, d);
      if (changes.length) emit();
    },

    /** 期間内の支出を返す。表示する月の分だけを購読して読む。 */
    async getExpenses(from, to) {
      const months = monthsBetween(monthOf(from), monthOf(to));
      await Promise.all(months.map(ensureMonth));
      evictOldMonths(new Set(months));
      const out = [];
      for (const m of months) {
        const entry = expenseMonths.get(m);
        if (!entry) continue;
        for (const e of entry.docs.values()) if (e.date >= from && e.date <= to) out.push({ ...e });
      }
      return sortExpenses(out);
    },

    async saveExpense(e) {
      const existing = e.id ? findExpense(e.id) : null;
      const t = stamp();
      const merged = normalizeExpense({
        ...(existing || {}),
        ...e,
        id: e.id || newId("exp"),
        createdAt: existing?.createdAt || e.createdAt || t,
        updatedAt: existing?.updatedAt || null,
      });
      validateExpense(merged);
      if (existing && sameJson({ ...existing, updatedAt: null }, { ...merged, updatedAt: null })) return { ...existing };
      const saved = { ...merged, updatedAt: t };
      await writeDoc(cols.expenses.doc(saved.id), saved);
      putExpenseLocal(saved);
      emit();
      return { ...saved };
    },

    async deleteExpense(id) {
      await deleteDoc(cols.expenses.doc(id));
      for (const m of expenseMonths.values()) m.docs.delete(id);
      emit();
    },

    async getMonthlyEntries(fromMonth, toMonth) {
      return [...entries.values()]
        .filter((e) => e.month >= fromMonth && e.month <= toMonth)
        .sort((a, b) => (a.id < b.id ? -1 : 1))
        .map((e) => ({ ...e }));
    },

    async setMonthlyEntry(month, itemId, amount) {
      if (!isMonth(month) || !itemId) throw new Error("月の入力の指定が正しくありません。");
      const id = entryId(month, itemId);
      const ref = cols.monthlyEntries.doc(id);
      if (amount === null || amount === undefined) {
        if (!entries.has(id)) return;
        await deleteDoc(ref);
        entries.delete(id);
        emit();
        return;
      }
      if (!isAmount(amount)) throw new Error("金額は整数で入力してください。");
      if (entries.get(id)?.amount === amount) return;
      const body = normalizeEntry({ month, itemId, amount, updatedAt: stamp() });
      await writeDoc(ref, body);
      entries.set(id, body);
      emit();
    },

    async getBalances(accountId) {
      const list = [...balances.values()].filter((b) => !accountId || b.accountId === accountId);
      return sortBalances(list).map((b) => ({ ...b }));
    },

    async addBalance(accountId, date, amount) {
      if (!accountId || !isDate(date)) throw new Error("残高の指定が正しくありません。");
      if (!isAmount(amount)) throw new Error("金額は整数で入力してください。");
      const b = normalizeBalance({ id: newId("bal"), accountId, date, amount, createdAt: stamp() });
      await writeDoc(cols.balances.doc(b.id), b);
      balances.set(b.id, b);
      emit();
      return { ...b };
    },

    async deleteBalance(id) {
      if (!balances.has(id)) return;
      await deleteDoc(cols.balances.doc(id));
      balances.delete(id);
      emit();
    },

    async getSettings() {
      return { ...DEFAULT_SETTINGS, ...(settings || {}) };
    },

    async saveSettings(s) {
      const next = { ...DEFAULT_SETTINGS, ...(settings || {}), ...s };
      if (settings && sameJson(settings, next)) return;
      await writeDoc(settingsRef, next);
      settings = next;
      emit();
    },

    async exportAll() {
      // 支出は表示中の月の分しか手元にないので、書き出しのときだけ全件を1回読む
      const allExpenses = await readAllExpenses();
      return {
        version: 1,
        exportedAt: new Date().toISOString(),
        settings: { ...DEFAULT_SETTINGS, ...(settings || {}) },
        categories: sortDefs([...defs.categories.values()]),
        expenses: sortExpenses(allExpenses),
        monthlyItems: sortDefs([...defs.monthlyItems.values()]),
        monthlyEntries: [...entries.values()].sort((a, b) => (a.id < b.id ? -1 : 1)),
        accounts: sortDefs([...defs.accounts.values()]),
        balances: sortBalances([...balances.values()]),
      };
    },

    /** 取り込み：ID が同じものは置き換え、ないものは追加する（同じ内容のものは書かない）。 */
    async importAll(raw, { onProgress } = {}) {
      const data = validateExport(raw);
      const currentExpenses = new Map((await readAllExpenses()).map((e) => [e.id, e]));
      const tasks = [];
      const plan = (col, map, item, local) => {
        if (sameJson(map.get(item.id), item)) return;
        tasks.push(() => writeDoc(col.doc(item.id), item).then(local));
      };
      for (const k of DEF_KINDS) for (const d of data[k]) plan(cols[k], defs[k], d, () => defs[k].set(d.id, d));
      for (const e of data.expenses) plan(cols.expenses, currentExpenses, e, () => putExpenseLocal(e));
      for (const e of data.monthlyEntries) plan(cols.monthlyEntries, entries, e, () => entries.set(e.id, e));
      for (const b of data.balances) plan(cols.balances, balances, b, () => balances.set(b.id, b));

      // 同時に書くのは4件まで
      let done = 0;
      let index = 0;
      const worker = async () => {
        while (index < tasks.length) {
          const t = tasks[index++];
          await t();
          done++;
          if (onProgress) onProgress(done, tasks.length);
        }
      };
      await Promise.all(Array.from({ length: Math.min(4, tasks.length) }, worker));
      const nextSettings = { ...DEFAULT_SETTINGS, ...(settings || {}), ...data.settings, seeded: true };
      if (!settings || !sameJson(settings, nextSettings)) {
        await writeDoc(settingsRef, nextSettings);
        settings = nextSettings;
      }
      emit();
      return { ...countOf(data), written: tasks.length };
    },
  };
}
