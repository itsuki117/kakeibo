/* sync.js — データを消さないための3層目・2層目
 *   ① IndexedDB(常時) … db.js
 *   ② ローカルフォルダ自動バックアップ(File System Access API, PC向け)
 *   ③ GitHubリポジトリ同期(スマホ⇔PC共有 + 全履歴保存)
 * データ形式はプレーンな JSON / CSV。何十年後でも読める。
 */
"use strict";

const KSYNC = (() => {
  const DATA_FILE = "kakeibo-data.json";

  /* ============ 共通: エクスポート形式 ============ */

  async function buildExportObject() {
    const all = await KDB.txAll(); // 墓標も含める(同期のため)
    all.sort((a, b) => (a.date < b.date ? -1 : 1));
    return {
      app: "kakeibo",
      formatVersion: 1,
      exportedAt: new Date().toISOString(),
      transactions: all,
    };
  }

  function toCSV(transactions) {
    const esc = (s) => `"${String(s ?? "").replace(/"/g, '""')}"`;
    const rows = transactions
      .filter((t) => !t.deleted)
      .sort((a, b) => (a.date < b.date ? -1 : 1))
      .map((t) => [t.date, esc(t.store), esc(t.category), t.amount, esc(t.memo)].join(","));
    // BOM付き: Excelで文字化けしない
    return "﻿日付,店名,カテゴリ,金額,メモ\n" + rows.join("\n") + "\n";
  }

  /** マージ: id単位で updatedAt が新しい方を採用(削除の墓標も伝搬) */
  function mergeTransactions(localList, remoteList) {
    const map = new Map();
    for (const t of localList) map.set(t.id, t);
    for (const t of remoteList || []) {
      const cur = map.get(t.id);
      if (!cur || (t.updatedAt || 0) > (cur.updatedAt || 0)) map.set(t.id, t);
    }
    return [...map.values()];
  }

  /* ============ ② ローカルフォルダ自動バックアップ ============ */

  const supportsFS = "showDirectoryPicker" in window;

  async function chooseBackupDir() {
    if (!supportsFS) {
      throw new Error("このブラウザはフォルダ保存に未対応です(PCのChrome/Edgeを使ってください)。スマホではGitHub同期をお使いください。");
    }
    const handle = await window.showDirectoryPicker({ mode: "readwrite" });
    await KDB.kvSet("backupDir", handle);
    return handle;
  }

  async function getBackupDir(askPermission) {
    const handle = await KDB.kvGet("backupDir");
    if (!handle) return null;
    let perm = await handle.queryPermission({ mode: "readwrite" });
    if (perm !== "granted" && askPermission) {
      perm = await handle.requestPermission({ mode: "readwrite" });
    }
    return perm === "granted" ? handle : null;
  }

  async function writeFile(dirHandle, name, content) {
    const fh = await dirHandle.getFileHandle(name, { create: true });
    const w = await fh.createWritable();
    await w.write(content);
    await w.close();
  }

  /** フォルダへJSON+CSVを書き出す。月次スナップショットも残す。 */
  async function backupToDir(interactive) {
    const dir = await getBackupDir(interactive);
    if (!dir) return false;
    const obj = await buildExportObject();
    const json = JSON.stringify(obj, null, 1);
    const ym = new Date().toISOString().slice(0, 7).replace("-", "");
    await writeFile(dir, DATA_FILE, json);
    await writeFile(dir, `kakeibo-snapshot-${ym}.json`, json); // 月ごとの世代バックアップ
    await writeFile(dir, "kakeibo-data.csv", toCSV(obj.transactions));
    return true;
  }

  /** レシート画像もフォルダへ保存 */
  async function backupImageToDir(id, blob) {
    try {
      const dir = await getBackupDir(false);
      if (!dir) return;
      const sub = await dir.getDirectoryHandle("receipts", { create: true });
      const ext = blob.type.includes("png") ? "png" : "jpg";
      await writeFile(sub, `${id}.${ext}`, blob);
    } catch (e) {
      console.warn("画像バックアップ失敗:", e);
    }
  }

  /* ============ ③ GitHub同期 ============ */

  function getGhConfig() {
    try {
      return JSON.parse(localStorage.getItem("kakeibo-gh") || "null");
    } catch {
      return null;
    }
  }

  function setGhConfig(cfg) {
    localStorage.setItem("kakeibo-gh", JSON.stringify(cfg));
  }

  function ghHeaders(cfg) {
    return {
      Authorization: `Bearer ${cfg.token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    };
  }

  function ghUrl(cfg) {
    return `https://api.github.com/repos/${cfg.repo}/contents/data/${DATA_FILE}`;
  }

  // UTF-8 <-> Base64
  function b64encode(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = "";
    const CHUNK = 0x8000;
    for (let i = 0; i < bytes.length; i += CHUNK) {
      bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
    }
    return btoa(bin);
  }

  function b64decode(b64) {
    const bin = atob(b64.replace(/\n/g, ""));
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  }

  async function ghFetchRemote(cfg) {
    const res = await fetch(`${ghUrl(cfg)}?ref=${encodeURIComponent(cfg.branch)}`, {
      headers: ghHeaders(cfg),
      cache: "no-store",
    });
    if (res.status === 404) return { sha: null, data: null };
    if (!res.ok) throw new Error(`GitHub取得失敗: ${res.status} ${await res.text()}`);
    const body = await res.json();
    return { sha: body.sha, data: JSON.parse(b64decode(body.content)) };
  }

  async function ghPush(cfg, sha, obj) {
    const payload = {
      message: `kakeibo: ${new Date().toISOString()} (${obj.transactions.filter((t) => !t.deleted).length}件)`,
      content: b64encode(JSON.stringify(obj, null, 1)),
      branch: cfg.branch,
    };
    if (sha) payload.sha = sha;
    const res = await fetch(ghUrl(cfg), {
      method: "PUT",
      headers: ghHeaders(cfg),
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`GitHub送信失敗: ${res.status} ${await res.text()}`);
  }

  /** 取得→マージ→ローカル反映→送信 */
  async function githubSync() {
    const cfg = getGhConfig();
    if (!cfg || !cfg.repo || !cfg.token) {
      throw new Error("GitHub設定が未入力です。");
    }
    const { sha, data } = await ghFetchRemote(cfg);
    const local = await KDB.txAll();
    const merged = mergeTransactions(local, data ? data.transactions : []);
    await KDB.txPutAll(merged);
    const obj = await buildExportObject();
    await ghPush(cfg, sha, obj);
    return merged.filter((t) => !t.deleted).length;
  }

  /* ============ 手動エクスポート / インポート ============ */

  function download(name, content, type) {
    const blob = new Blob([content], { type });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  async function exportJSON() {
    const obj = await buildExportObject();
    const stamp = new Date().toISOString().slice(0, 10);
    download(`kakeibo-${stamp}.json`, JSON.stringify(obj, null, 1), "application/json");
  }

  async function exportCSV() {
    const obj = await buildExportObject();
    const stamp = new Date().toISOString().slice(0, 10);
    download(`kakeibo-${stamp}.csv`, toCSV(obj.transactions), "text/csv");
  }

  /** JSONファイルを読み込んで統合(上書きではなくマージ) */
  async function importJSON(file) {
    const text = await file.text();
    const data = JSON.parse(text);
    if (!data || !Array.isArray(data.transactions)) {
      throw new Error("kakeibo形式のJSONではありません。");
    }
    const local = await KDB.txAll();
    const merged = mergeTransactions(local, data.transactions);
    await KDB.txPutAll(merged);
    return merged.filter((t) => !t.deleted).length;
  }

  return {
    supportsFS,
    chooseBackupDir,
    getBackupDir,
    backupToDir,
    backupImageToDir,
    getGhConfig,
    setGhConfig,
    githubSync,
    exportJSON,
    exportCSV,
    importJSON,
  };
})();
