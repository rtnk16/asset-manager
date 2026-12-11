# 資産管理アプリ（ベータ版 v0.1）

日々の支出、月々の収入・固定費・NISA積立、資産・負債の残高を記録し、月ごとの収支・支出の内訳・純資産の推移を振り返る、本人1名用のWebアプリ。

## 仕様の出どころ

- 要件定義書：https://claude.ai/artifact/YSq7TfijSkeUUYE5NYzF86
- 基本設計書：https://claude.ai/artifact/CPwqYv3rYvHg6M79N63d9L
- 実装指示書：https://claude.ai/artifact/8FwfpJ4NxsMeQ1WKTkVS2K

3つの間で食い違いがあれば、基本設計書を優先する。

## 決まりごと

- 素のHTML・CSS・JavaScript（ESモジュール）。ビルドの仕組み、外部ライブラリ、CDNは使わない。グラフはSVGで自作する。
- 3つの層に分ける。画面層（js/app.js）とロジック層（js/logic.js）は、データ層の窓口（js/storage/index.js）の関数だけでデータを読み書きし、保存先には直接触れない。
- ロジック層は保存先に依存しない純粋な関数だけにする。
- 保存した文字列（メモや項目名）を画面に出すときは textContent を使い、HTMLとして埋め込まない（SVGの文字も同じ）。
- 金額は円の整数。表示は3桁区切り（¥12,300）。日付は日本時間の `YYYY-MM-DD`、月は `YYYY-MM`。月の区切りは1日〜月末。
- 公開リポジトリなので、書き出したデータファイルや実際の金額を含むファイルはコミットしない。テストの金額は架空の値にする。

## ファイル構成

```
index.html               画面の土台と下部タブ（支出・月の入力・振り返り・資産）
css/style.css            スマホ向けのスタイル（幅375px基準、タップ部分は44px以上）
js/app.js                画面層：描画と操作の受け付け
js/logic.js              ロジック層：月の集計・純資産の計算
js/charts.js             横棒と折れ線のSVG描画
js/storage/index.js      データ層の窓口（?storage=memory でメモリ版に切り替え）
js/storage/claude-db.js  ベータ版の保存先（Claudeページのデータ保存機能）
js/storage/memory.js     動作確認とテスト用の保存先（メモリ上）
js/seed.js               初期データ（基本設計書5章）
js/export.js             書き出しと取り込み
tests/logic.test.js      ロジック層のテスト
```

## データ層の関数

`init({onChange})`、`listDefs(kind, {includeDeleted})`（kind は categories・monthlyItems・accounts）、`saveDef(kind, def)`、`deleteDef(kind, id)`（deletedAt を入れるだけ）、`reorderDefs(kind, ids)`、`getExpenses(from, to)`、`saveExpense(e)`、`deleteExpense(id)`、`getMonthlyEntries(fromMonth, toMonth)`、`setMonthlyEntry(month, itemId, amount)`（amount が null なら消す）、`getBalances(accountId?)`、`addBalance(accountId, date, amount)`、`deleteBalance(id)`、`getSettings()` / `saveSettings(s)`、`exportAll()` / `importAll(data)`。

onChange は `{type: "data" | "ready" | "error"}` を受け取る。

## ベータ版の保存先（claude-db.js）

- ページに宣言する権限：`{db: {}, user: {}, downloads: true}`
- コレクション `data/users/<id>/lists/` 以下に categories・expenses・monthlyItems・monthlyEntries（ID は `月_項目ID`）・accounts・balances。設定はドキュメント `data/users/<id>/settings`。
- 定義・月の入力・残高・設定の購読は init で1回だけ。支出は表示中の月の分だけを、月ごとの問い合わせ（date の範囲）でその月を初めて表示したときに1回だけ購読する（最大24か月分を保持し、古いものから購読をやめる）。
- 読み込みは10秒で時間切れにし、再読み込みはしない。書き込みは値が変わったときだけ、同じドキュメントへは1件ずつ。`set` には完全な形を渡す。
- 初期データの登録は、設定に seeded がなく、キャッシュでない読み込みで定義が0件と確認できたときだけ。時間切れやエラーのときは登録しない。
- 書き出しのときだけ、支出の全件を1回読む。

## 計算（基本設計書4章）

- 支出の合計 = 日々の支出 + 固定費（group が fixed）。収入の合計 = group が income（株のマイナスはそのまま差し引く）。貯金できた額 = 収入 − 支出。NISA積立（investment）は別に表示し、計算に含めない。
- 支出の内訳は、カテゴリごとの合計と支出の合計に対する割合。固定費は「固定費」1本にまとめる。金額の大きい順に並べる。
- 月の入力が未入力の項目は0円。
- 月末残高は、その月の末日以前で最も新しい履歴の金額。同じ日に複数あれば最後に追加したもの（そのため残高の履歴には createdAt を持たせている）。履歴がない項目は0。
- 削除済みの項目も、その月に記録や履歴があれば集計に含める。資産・負債の項目は、月末にまだ削除されていなかった月は直前の金額を引き継ぎ、削除後は、その月に履歴がある場合だけ含める（資料に定めがないため補った）。

## 資料に定めがなく補ったこと

- 月の入力の項目は、追加日より前の月にもさかのぼって入力できる（追加日では絞らない）。
- 「月の入力」タブの目印は、今月に未入力の項目が残っているときに付ける。
- 月の入力の項目のまとまり（収入・固定費・NISA積立）と、資産・負債の項目の種類は、追加するときだけ選べる（過去の記録の意味が変わらないように）。
- 株のようにマイナスを入れる項目には、数字キーボードにマイナスがない端末のために「＋／−」の切り替えボタンを付けた。
- 未入力の項目が2件以上あり前月に値があるときは、「未入力のn件を前月と同じにする」ボタンでまとめて確定できる。

## 確認のしかた

- テスト：`node --test tests/logic.test.js`
- 画面：`python3 -m http.server` で配信し、`index.html?storage=memory` を開く（データはメモリ上のみ）。
