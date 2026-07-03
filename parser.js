/* parser.js — OCRテキストからレシート情報(日付・店名・合計)を推定する
 * OCRは完璧ではないため、結果はフォームでユーザーが必ず確認・修正する前提。
 */
"use strict";

const KAKEIBO_CATEGORIES = [
  "食費", "外食", "日用品", "交通", "医療",
  "衣服", "趣味・娯楽", "光熱費", "通信", "その他",
];

/** 全角→半角などの正規化 */
function kNormalize(text) {
  return text
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[Ａ-Ｚａ-ｚ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/￥/g, "¥")
    .replace(/[，、]/g, ",")
    .replace(/[．]/g, ".")
    .replace(/[ー―−]/g, "-")
    .replace(/[　]/g, " ");
}

function kPad(n) {
  return String(n).padStart(2, "0");
}

/** 行から金額らしき数値を取り出す(電話番号などは除外) */
function kAmountFromLine(line) {
  if (/(TEL|Tel|tel|電話|℡|No\.|NO\.|レジ|会員|ポイント|Pt|pt)/.test(line)) return null;
  const matches = line.match(/¥?\s*([0-9][0-9,]{0,9})\s*円?/g);
  if (!matches) return null;
  let best = null;
  for (const m of matches) {
    const numStr = m.replace(/[^0-9,]/g, "").replace(/,/g, "");
    if (!numStr) continue;
    // 電話番号・バーコード対策: 8桁以上は無視
    if (numStr.length >= 8) continue;
    const n = parseInt(numStr, 10);
    if (!Number.isFinite(n) || n <= 0) continue;
    if (best === null || n > best) best = n;
  }
  return best;
}

/** 日付抽出: 西暦・令和・平成に対応 */
function kExtractDate(text) {
  let m = text.match(/(20\d{2})[年\/\-.](\d{1,2})[月\/\-.](\d{1,2})/);
  if (m) return `${m[1]}-${kPad(m[2])}-${kPad(m[3])}`;
  m = text.match(/令和\s*(\d{1,2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  if (m) return `${2018 + Number(m[1])}-${kPad(m[2])}-${kPad(m[3])}`;
  m = text.match(/平成\s*(\d{1,2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  if (m) return `${1988 + Number(m[1])}-${kPad(m[2])}-${kPad(m[3])}`;
  // 2桁西暦 (例: 26/07/04)
  m = text.match(/\b(\d{2})[\/.](\d{1,2})[\/.](\d{1,2})\b/);
  if (m && Number(m[2]) <= 12 && Number(m[3]) <= 31) {
    return `20${m[1]}-${kPad(m[2])}-${kPad(m[3])}`;
  }
  return null;
}

/** 合計金額抽出 */
function kExtractTotal(lines) {
  const strongKeys = /(合\s*計|ごうけい|総合計|領収金額|お支払い?金?額|お会計)/;
  const weakKeys = /(小\s*計|現金|クレジット|お買上|お買い上げ)/;

  let strong = null;
  let weak = null;
  for (const line of lines) {
    const amount = kAmountFromLine(line);
    if (amount === null) continue;
    if (strongKeys.test(line)) {
      // 「合計」系は複数あれば最大を採用(税込合計が最後に来ることが多い)
      if (strong === null || amount > strong) strong = amount;
    } else if (weakKeys.test(line)) {
      if (weak === null || amount > weak) weak = amount;
    }
  }
  if (strong !== null) return strong;
  if (weak !== null) return weak;

  // フォールバック: 全行の中の最大金額
  let max = null;
  for (const line of lines) {
    const amount = kAmountFromLine(line);
    if (amount !== null && (max === null || amount > max)) max = amount;
  }
  return max;
}

/** 店名抽出: 先頭付近の「それらしい」行 */
function kExtractStore(lines) {
  const skip = /(領収|レシート|明細|TEL|Tel|電話|\d{2,4}-\d{2,4}|様|担当|レジ|^\d+$|^[\s¥\d,.-]+$)/;
  for (const line of lines.slice(0, 6)) {
    if (line.length < 2 || line.length > 30) continue;
    if (skip.test(line)) continue;
    if (kExtractDate(line)) continue;
    return line;
  }
  return "";
}

/** 店名からカテゴリを推定 */
function kGuessCategory(store) {
  const rules = [
    [/(スーパー|マート|イオン|西友|ライフ|マルエツ|業務|生協|コープ|食品)/, "食費"],
    [/(セブン|ローソン|ファミリーマート|ファミマ|コンビニ|ミニストップ|デイリー)/, "食費"],
    [/(レストラン|食堂|ラーメン|寿司|すし|焼肉|カフェ|珈琲|コーヒー|マクドナルド|スタバ|サイゼ|ガスト|吉野家|すき家|松屋)/, "外食"],
    [/(ドラッグ|薬局|マツモトキヨシ|ウエルシア|ツルハ|サンドラッグ|コスモス)/, "日用品"],
    [/(百均|ダイソー|セリア|キャンドゥ|ホームセンター|カインズ|コーナン|ニトリ|無印)/, "日用品"],
    [/(JR|鉄道|バス|タクシー|交通|ETC|ガソリン|エネオス|出光|シェル)/, "交通"],
    [/(病院|クリニック|医院|歯科|診療)/, "医療"],
    [/(ユニクロ|GU|しまむら|洋服|衣料)/, "衣服"],
    [/(書店|ブック|ゲーム|映画|カラオケ)/, "趣味・娯楽"],
    [/(電力|電気|ガス|水道)/, "光熱費"],
    [/(ドコモ|docomo|au|ソフトバンク|楽天モバイル|通信)/, "通信"],
  ];
  for (const [re, cat] of rules) {
    if (re.test(store)) return cat;
  }
  return "その他";
}

/** メインエントリ: OCRテキスト → {date, store, total, category} */
function parseReceipt(rawText) {
  const text = kNormalize(rawText || "");
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const date = kExtractDate(text);
  const store = kExtractStore(lines);
  const total = kExtractTotal(lines);
  const category = kGuessCategory(store);

  return { date, store, total, category };
}

/* Node.js でのテスト用エクスポート(ブラウザでは無視される) */
if (typeof module !== "undefined" && module.exports) {
  module.exports = { parseReceipt, kNormalize, kExtractDate, kExtractTotal, kExtractStore, kGuessCategory, KAKEIBO_CATEGORIES };
}
