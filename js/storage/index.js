// データ層の窓口。使う保存先を選び、どの保存先でも同じ関数を公開する。
// 画面層とロジック層はここの関数だけを使い、保存先の仕組みには直接触れない。
//
// 保存先の選び方
//   既定            … claude-db（Claude の自分専用ページのデータ保存機能）
//   ?storage=memory … memory（動作確認用。ページを閉じると消える）
// 将来ほかのサービスへ移すときは、同じ関数を持つファイルを storage/ に足し、ここで選ぶだけにする。

import { createClaudeDbStorage, LoadError } from "./claude-db.js";
import { createMemoryStorage } from "./memory.js";

function pickBackend() {
  const params = new URLSearchParams(globalThis.location ? globalThis.location.search : "");
  if (params.get("storage") === "memory") return createMemoryStorage();
  return createClaudeDbStorage();
}

const backend = pickBackend();

export { LoadError };
export const storageName = backend.name;

/** 保存先に接続する。使えなければ false を返す。options.onChange でデータの変化を受け取る。 */
export const init = (options) => backend.init(options);

/** 定義の一覧を表示順で返す。kind は categories・monthlyItems・accounts。 */
export const listDefs = (kind, options) => backend.listDefs(kind, options);
/** 定義を追加または更新する。 */
export const saveDef = (kind, def) => backend.saveDef(kind, def);
/** 定義を削除する（deletedAt を入れるだけで記録は消さない）。 */
export const deleteDef = (kind, id) => backend.deleteDef(kind, id);
/** 渡された順に order を振り直す。 */
export const reorderDefs = (kind, ids) => backend.reorderDefs(kind, ids);

/** 期間内の支出を返す。 */
export const getExpenses = (from, to) => backend.getExpenses(from, to);
/** 支出の追加・更新。 */
export const saveExpense = (e) => backend.saveExpense(e);
/** 支出の削除。 */
export const deleteExpense = (id) => backend.deleteExpense(id);

/** 期間内の月の入力を返す。 */
export const getMonthlyEntries = (fromMonth, toMonth) => backend.getMonthlyEntries(fromMonth, toMonth);
/** 月の入力を保存する。amount が null なら消す。 */
export const setMonthlyEntry = (month, itemId, amount) => backend.setMonthlyEntry(month, itemId, amount);

/** 残高の履歴を返す（accountId を省くと全項目）。 */
export const getBalances = (accountId) => backend.getBalances(accountId);
/** 残高の履歴を追加する。 */
export const addBalance = (accountId, date, amount) => backend.addBalance(accountId, date, amount);
/** 残高の履歴を削除する。 */
export const deleteBalance = (id) => backend.deleteBalance(id);

/** 設定の読み書き。 */
export const getSettings = () => backend.getSettings();
export const saveSettings = (s) => backend.saveSettings(s);

/** 全データの書き出しと取り込み。 */
export const exportAll = () => backend.exportAll();
export const importAll = (data, options) => backend.importAll(data, options);
