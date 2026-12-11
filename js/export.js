// 書き出しと取り込み。
// JSON：{version: 1, exportedAt, settings, categories, expenses, monthlyItems, monthlyEntries, accounts, balances}
//       ファイル名 asset-manager-YYYYMMDD.json
// CSV ：支出の一覧（列 date,amount,categoryId,categoryName,memo）。Excel 向けに UTF-8 の BOM をつける
// ファイルの保存は downloads 機能で、ボタンを押したときだけ行う。

import { sortExpenses, todayJST, validateExport } from "./logic.js";

export function exportFilename(ext, today = todayJST()) {
  return `asset-manager-${today.replace(/-/g, "")}.${ext}`;
}

export function buildJson(data) {
  return JSON.stringify(data, null, 2);
}

function csvField(value) {
  let s = value === null || value === undefined ? "" : String(value);
  // 表計算ソフトで式として扱われないようにする（金額の列は数値なので対象外）
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+$/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function buildCsv(data) {
  const cats = new Map(data.categories.map((c) => [c.id, c]));
  const lines = [["date", "amount", "categoryId", "categoryName", "memo"].join(",")];
  for (const e of sortExpenses(data.expenses)) {
    const c = cats.get(e.categoryId);
    lines.push([e.date, e.amount, e.categoryId, c ? c.name : "", e.memo].map(csvField).join(","));
  }
  return "﻿" + lines.join("\r\n") + "\r\n";
}

/** downloads 機能を取得する。使えなければ null。 */
export async function getDownloads() {
  const c = globalThis.claude;
  if (!c || typeof c.use !== "function") return null;
  try {
    return (await c.use("downloads")) || null;
  } catch {
    return null;
  }
}

/** ファイルを保存する。断られたときなどは理由を表す文を返す（成功は null）。 */
export async function saveFile(downloads, filename, data) {
  try {
    await downloads.save({ filename, data });
    return null;
  } catch (e) {
    const code = e && e.code;
    if (code === "declined") return "保存をキャンセルしました。";
    if (code === "rate_limited") return "少し待ってからもう一度お試しください。";
    if (code === "host_unavailable") return "この表示ではファイルを保存できません。ブラウザかパソコンで開いてください。";
    return "ファイルを保存できませんでした。";
  }
}

/** 取り込むファイルを読み、形式を確かめて返す。 */
export async function readImportFile(file) {
  const text = await file.text();
  let data;
  try {
    data = JSON.parse(text.replace(/^﻿/, ""));
  } catch {
    throw new Error("JSONとして読み込めませんでした。");
  }
  return validateExport(data);
}
