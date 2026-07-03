# 🧾 レシート家計簿

レシートを撮影して記録できる、**データを絶対に失わない**ことを最優先に設計した家計簿Webアプリ(PWA)。

## 設計方針: なぜ何十年でも使えるのか

1. **ビルド不要の素のHTML/CSS/JS** — フレームワークやビルドツールに依存しないため、ブラウザさえあれば動き続ける
2. **データは開かれた形式(JSON/CSV)** — 専用アプリがなくてもメモ帳やExcelで読める
3. **3層のデータ保護**

| 層 | 保存先 | 役割 |
|---|---|---|
| ① | ブラウザ内 (IndexedDB) | 普段の動作用。オフラインでも使える |
| ② | PCのフォルダ (自動書き出し) | 保存のたびに JSON/CSV/月次スナップショット/レシート画像を書き出し |
| ③ | GitHubリポジトリ | スマホ⇔PCの共有 + **全変更履歴が永久に残る**(git履歴からいつでも復元可) |

②か③のどちらか(できれば両方)を設定してください。未設定だと画面上部に警告が出ます。

## 使い方

1. 「📷 レシートを撮影 / 写真を選択」でレシートを読み取る(OCRはブラウザ内のTesseract.js・無料)
2. 読み取り結果(日付・店名・金額・カテゴリ)を**確認・修正**して保存
3. 「一覧」で月ごとの記録、「集計」でカテゴリ別・12ヶ月推移を確認

※ OCRの初回実行は日本語辞書のダウンロードで1〜2分かかります(2回目以降はキャッシュされ高速)。
※ 精度は写真の明るさ・ピントに大きく依存します。読み取れなくても手入力できます。

## 公開手順(GitHub Pages)

スマホから使うには HTTPS で公開する必要があります。

```bash
cd kakeibo
git init
git add .
git commit -m "レシート家計簿"
# GitHubで新規リポジトリ(例: kakeibo)を作成後:
git remote add origin https://github.com/<ユーザー名>/kakeibo.git
git push -u origin main
```

GitHubのリポジトリページ → Settings → Pages → Branch を `main` にして Save。
数分後 `https://<ユーザー名>.github.io/kakeibo/` で使えます。
スマホのブラウザで開き「ホーム画面に追加」すればアプリのように使えます。

> アプリ本体のリポジトリは公開でも問題ありません(データは含まれない)。

## ② フォルダ自動バックアップの設定(PC)

1. PCのChrome/Edgeでアプリを開く
2. 設定タブ →「バックアップ先フォルダを選ぶ」(例: `Documents/kakeibo-backup`)
3. 以後、保存のたびに自動で書き出されます:
   - `kakeibo-data.json` — 全データ(マスター)
   - `kakeibo-snapshot-YYYYMM.json` — 月ごとの世代バックアップ
   - `kakeibo-data.csv` — Excelで開ける形式
   - `receipts/` — レシート画像

## ③ GitHub同期の設定(スマホ⇔PC共有)

1. GitHubで**プライベート**リポジトリを作成(例: `kakeibo-data`)
2. GitHub → Settings → Developer settings → Fine-grained personal access tokens で新規トークンを作成
   - Repository access: `kakeibo-data` のみ
   - Permissions: **Contents → Read and write** のみ
3. アプリの設定タブでリポジトリ(`ユーザー名/kakeibo-data`)とトークンを入力して保存
4. 「保存のたびに自動で同期する」にチェック推奨

スマホ・PCそれぞれの端末で同じ設定をすれば、データが共有されます。
同期は「取得→統合→送信」方式で、後から更新した記録が優先されます(消える方向には働きません)。

## データの復元方法

- **JSONから**: 設定タブ →「JSONを読み込む(統合)」でバックアップJSONを選択
- **GitHubから**: 設定を入れて「今すぐ同期」するだけ
- **過去の任意時点に戻す**: GitHubリポジトリの `data/kakeibo-data.json` の History から
  過去のバージョンをダウンロードし、「JSONを読み込む」で取り込む

## データ形式仕様(将来の自分のために)

`kakeibo-data.json`:

```json
{
  "app": "kakeibo",
  "formatVersion": 1,
  "exportedAt": "2026-07-04T12:00:00.000Z",
  "transactions": [
    {
      "id": "UUID",
      "date": "2026-07-04",
      "store": "スーパー○○",
      "amount": 1234,
      "category": "食費",
      "memo": "",
      "deleted": false,
      "updatedAt": 1780000000000
    }
  ]
}
```

- `deleted: true` は削除済みの印(墓標)。同期のために残している
- `updatedAt` はミリ秒UNIX時刻。同期の競合時はこの値が大きい方を採用
- CSVは有効な記録のみ(`日付,店名,カテゴリ,金額,メモ`、UTF-8 BOM付き)

## ファイル構成

```
index.html   画面
style.css    デザイン
db.js        IndexedDB(ブラウザ内保存)
parser.js    レシートOCRテキストの解析
sync.js      バックアップ・GitHub同期・エクスポート
app.js       画面制御・OCR実行
sw.js        オフライン対応(Service Worker)
manifest.json / icon-*.png  PWA用
```
