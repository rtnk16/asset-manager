// 初期データ（基本設計書5章）。初回起動時に一度だけ登録する。
// ID は固定にしておき、万一二重に登録処理が走っても同じドキュメントを上書きするだけで済むようにする。

const SEED = {
  categories: [
    { id: "seed-cat-food", name: "食費" },
    { id: "seed-cat-daily", name: "日用品" },
    { id: "seed-cat-transport", name: "交通" },
    { id: "seed-cat-social", name: "交際費" },
    { id: "seed-cat-hobby", name: "趣味" },
  ],
  monthlyItems: [
    { id: "seed-mi-salary", name: "給与", group: "income", allowNegative: false },
    { id: "seed-mi-stock", name: "副業（株）", group: "income", allowNegative: true },
    { id: "seed-mi-loan", name: "ローンの支払い", group: "fixed", allowNegative: false },
    { id: "seed-mi-other-fixed", name: "その他の固定費", group: "fixed", allowNegative: false },
    { id: "seed-mi-nisa", name: "NISA積立", group: "investment", allowNegative: false },
  ],
  accounts: [
    { id: "seed-acc-house", name: "家（見積もり額）", side: "asset" },
    { id: "seed-acc-car", name: "車（見積もり額）", side: "asset" },
    { id: "seed-acc-nisa", name: "NISA口座", side: "asset" },
    { id: "seed-acc-loan", name: "ローン", side: "liability" },
  ],
};

/** 初期データを、保存する完全な形で返す。createdAt は登録した日（今日）。 */
export function buildSeedDefs(today) {
  const out = {};
  for (const [kind, list] of Object.entries(SEED)) {
    out[kind] = list.map((d, i) => ({ ...d, order: i, createdAt: today, deletedAt: null }));
  }
  return out;
}
