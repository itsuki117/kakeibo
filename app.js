/* app.js — 画面制御・OCR・保存 */
"use strict";

(() => {
  const $ = (id) => document.getElementById(id);

  let currentImageBlob = null; // 保存待ちのレシート画像
  let listMonth = thisMonth();
  let statsMonth = thisMonth();
  let ocrWorker = null;

  function thisMonth() {
    return new Date().toISOString().slice(0, 7); // YYYY-MM
  }

  function shiftMonth(ym, diff) {
    const [y, m] = ym.split("-").map(Number);
    const d = new Date(y, m - 1 + diff, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  }

  function yen(n) {
    return Number(n || 0).toLocaleString("ja-JP");
  }

  /* ===== タブ切替 ===== */
  document.querySelectorAll("#tabs button").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#tabs button").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
      btn.classList.add("active");
      $(`tab-${btn.dataset.tab}`).classList.add("active");
      if (btn.dataset.tab === "list") renderList();
      if (btn.dataset.tab === "stats") renderStats();
      if (btn.dataset.tab === "settings") renderSettings();
    });
  });

  /* ===== カテゴリ ===== */
  const catSelect = $("tx-category");
  for (const c of KAKEIBO_CATEGORIES) {
    const opt = document.createElement("option");
    opt.value = c;
    opt.textContent = c;
    catSelect.appendChild(opt);
  }

  /* ===== OCR ===== */
  $("receipt-file").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    currentImageBlob = file;

    const preview = $("receipt-preview");
    preview.src = URL.createObjectURL(file);
    preview.hidden = false;

    const status = $("ocr-status");
    status.hidden = false;
    status.textContent = "読み取り準備中…(初回は辞書のダウンロードに時間がかかります)";

    try {
      if (!ocrWorker) {
        ocrWorker = await Tesseract.createWorker("jpn", 1, {
          logger: (m) => {
            if (m.status === "recognizing text") {
              status.textContent = `読み取り中… ${Math.round(m.progress * 100)}%`;
            }
          },
        });
      }
      const { data } = await ocrWorker.recognize(file);
      const parsed = parseReceipt(data.text);

      if (parsed.date) $("tx-date").value = parsed.date;
      if (parsed.store) $("tx-store").value = parsed.store;
      if (parsed.total) $("tx-amount").value = parsed.total;
      $("tx-category").value = parsed.category;

      status.textContent = "✅ 読み取り完了。内容を確認・修正して保存してください。";
    } catch (err) {
      console.error(err);
      status.textContent = "⚠️ 読み取りに失敗しました。手入力してください。(" + err.message + ")";
    }
    e.target.value = ""; // 同じファイルを再選択できるように
  });

  /* ===== 保存 ===== */
  $("tx-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const editingId = $("tx-id").value;
    const tx = {
      id: editingId || crypto.randomUUID(),
      date: $("tx-date").value,
      store: $("tx-store").value.trim(),
      amount: Number($("tx-amount").value),
      category: $("tx-category").value,
      memo: $("tx-memo").value.trim(),
      deleted: false,
      updatedAt: Date.now(),
    };
    await KDB.txPut(tx);

    if (currentImageBlob) {
      await KDB.imgPut(tx.id, currentImageBlob);
      KSYNC.backupImageToDir(tx.id, currentImageBlob);
    }

    resetForm();
    afterDataChange("保存しました");
  });

  $("cancel-edit").addEventListener("click", resetForm);

  function resetForm() {
    $("tx-form").reset();
    $("tx-id").value = "";
    $("tx-date").value = new Date().toISOString().slice(0, 10);
    $("receipt-preview").hidden = true;
    $("ocr-status").hidden = true;
    $("cancel-edit").hidden = true;
    $("save-btn").textContent = "保存する";
    currentImageBlob = null;
  }

  /* ===== データ変更後の共通処理(自動バックアップ・自動同期) ===== */
  let backupTimer = null;
  function afterDataChange(msg) {
    renderList();
    updateWarning();
    const status = $("ocr-status");
    if (msg) {
      status.hidden = false;
      status.textContent = `✅ ${msg}`;
    }
    clearTimeout(backupTimer);
    backupTimer = setTimeout(async () => {
      try {
        await KSYNC.backupToDir(false);
      } catch (e) {
        console.warn("自動バックアップ失敗:", e);
      }
      const cfg = KSYNC.getGhConfig();
      if (cfg && cfg.auto) {
        try {
          await KSYNC.githubSync();
        } catch (e) {
          console.warn("自動同期失敗:", e);
        }
      }
    }, 1500);
  }

  /* ===== 一覧 ===== */
  $("list-prev").addEventListener("click", () => { listMonth = shiftMonth(listMonth, -1); renderList(); });
  $("list-next").addEventListener("click", () => { listMonth = shiftMonth(listMonth, 1); renderList(); });

  async function renderList() {
    $("list-month").textContent = listMonth.replace("-", "年") + "月";
    const txs = (await KDB.txActive())
      .filter((t) => t.date && t.date.startsWith(listMonth))
      .sort((a, b) => (a.date < b.date ? 1 : -1));

    $("list-total").textContent = yen(txs.reduce((s, t) => s + t.amount, 0));

    const box = $("tx-list");
    box.innerHTML = "";
    if (!txs.length) {
      box.innerHTML = '<p class="empty">この月の記録はありません</p>';
      return;
    }
    for (const t of txs) {
      const row = document.createElement("div");
      row.className = "tx-row";
      row.innerHTML = `
        <div class="tx-main">
          <div class="tx-store"></div>
          <div class="tx-sub"></div>
        </div>
        <div class="tx-amount"></div>
        <button class="edit">編集</button>
        <button class="del">削除</button>`;
      row.querySelector(".tx-store").textContent = t.store || "(店名なし)";
      row.querySelector(".tx-sub").textContent = `${t.date} ・ ${t.category}${t.memo ? " ・ " + t.memo : ""}`;
      row.querySelector(".tx-amount").textContent = `¥${yen(t.amount)}`;
      row.querySelector(".edit").addEventListener("click", () => startEdit(t));
      row.querySelector(".del").addEventListener("click", async () => {
        if (!confirm(`「${t.store || t.date}」を削除しますか?`)) return;
        await KDB.txDelete(t.id);
        afterDataChange();
      });
      box.appendChild(row);
    }
  }

  function startEdit(t) {
    $("tx-id").value = t.id;
    $("tx-date").value = t.date;
    $("tx-store").value = t.store;
    $("tx-amount").value = t.amount;
    $("tx-category").value = t.category;
    $("tx-memo").value = t.memo;
    $("cancel-edit").hidden = false;
    $("save-btn").textContent = "更新する";
    document.querySelector('#tabs button[data-tab="input"]').click();
  }

  /* ===== 集計 ===== */
  $("stats-prev").addEventListener("click", () => { statsMonth = shiftMonth(statsMonth, -1); renderStats(); });
  $("stats-next").addEventListener("click", () => { statsMonth = shiftMonth(statsMonth, 1); renderStats(); });

  function barRow(label, value, max, cls) {
    const pct = max > 0 ? Math.round((value / max) * 100) : 0;
    const div = document.createElement("div");
    div.className = `bar-row ${cls || ""}`;
    div.innerHTML = `
      <div class="bar-label"><span></span><span>¥${yen(value)}</span></div>
      <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>`;
    div.querySelector(".bar-label span").textContent = label;
    return div;
  }

  async function renderStats() {
    $("stats-month").textContent = statsMonth.replace("-", "年") + "月";
    const all = await KDB.txActive();

    // カテゴリ別
    const monthTxs = all.filter((t) => t.date && t.date.startsWith(statsMonth));
    const byCat = new Map();
    for (const t of monthTxs) byCat.set(t.category, (byCat.get(t.category) || 0) + t.amount);
    const catBox = $("stats-categories");
    catBox.innerHTML = "";
    if (!byCat.size) {
      catBox.innerHTML = '<p class="empty">この月の記録はありません</p>';
    } else {
      const entries = [...byCat.entries()].sort((a, b) => b[1] - a[1]);
      const max = entries[0][1];
      for (const [cat, sum] of entries) catBox.appendChild(barRow(cat, sum, max));
    }

    // 直近12ヶ月推移
    const trendBox = $("stats-trend");
    trendBox.innerHTML = "";
    const months = [];
    let ym = statsMonth;
    for (let i = 0; i < 12; i++) { months.unshift(ym); ym = shiftMonth(ym, -1); }
    const sums = months.map((m) => all.filter((t) => t.date && t.date.startsWith(m)).reduce((s, t) => s + t.amount, 0));
    const max = Math.max(...sums, 1);
    months.forEach((m, i) => {
      trendBox.appendChild(barRow(m.replace("-", "/"), sums[i], max, "trend"));
    });
  }

  /* ===== 設定 ===== */
  $("choose-backup-dir").addEventListener("click", async () => {
    try {
      await KSYNC.chooseBackupDir();
      await KSYNC.backupToDir(true);
      $("backup-status").textContent = "✅ フォルダを設定し、バックアップしました。以後、保存のたびに自動で書き出します。";
    } catch (e) {
      $("backup-status").textContent = "⚠️ " + e.message;
    }
    updateWarning();
  });

  $("backup-now").addEventListener("click", async () => {
    try {
      const ok = await KSYNC.backupToDir(true);
      $("backup-status").textContent = ok
        ? "✅ バックアップしました。"
        : "⚠️ バックアップ先が未設定です。先にフォルダを選んでください。";
    } catch (e) {
      $("backup-status").textContent = "⚠️ " + e.message;
    }
  });

  $("gh-save").addEventListener("click", () => {
    KSYNC.setGhConfig({
      repo: $("gh-repo").value.trim(),
      branch: $("gh-branch").value.trim() || "main",
      token: $("gh-token").value.trim(),
      auto: $("gh-auto").checked,
    });
    $("gh-status").textContent = "✅ 設定を保存しました(トークンはこの端末のブラウザ内のみに保存されます)。";
    updateWarning();
  });

  $("gh-sync").addEventListener("click", async () => {
    $("gh-status").textContent = "同期中…";
    try {
      const count = await KSYNC.githubSync();
      $("gh-status").textContent = `✅ 同期完了(${count}件)。`;
      renderList();
      renderDataInfo();
    } catch (e) {
      $("gh-status").textContent = "⚠️ " + e.message;
    }
  });

  $("export-json").addEventListener("click", () => KSYNC.exportJSON());
  $("export-csv").addEventListener("click", () => KSYNC.exportCSV());

  $("import-json").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const count = await KSYNC.importJSON(file);
      alert(`読み込み完了。現在 ${count} 件の記録があります。`);
      renderList();
      renderDataInfo();
    } catch (err) {
      alert("⚠️ " + err.message);
    }
    e.target.value = "";
  });

  async function renderSettings() {
    const cfg = KSYNC.getGhConfig();
    if (cfg) {
      $("gh-repo").value = cfg.repo || "";
      $("gh-branch").value = cfg.branch || "main";
      $("gh-token").value = cfg.token || "";
      $("gh-auto").checked = !!cfg.auto;
    }
    const dir = await KSYNC.getBackupDir(false);
    $("backup-status").textContent = dir
      ? `✅ バックアップ先: 「${dir.name}」フォルダ(保存のたびに自動書き出し)`
      : KSYNC.supportsFS
        ? "バックアップ先フォルダが未設定です。"
        : "このブラウザはフォルダ保存に未対応です。GitHub同期または手動エクスポートを使ってください。";
    renderDataInfo();
  }

  async function renderDataInfo() {
    const txs = await KDB.txActive();
    const dates = txs.map((t) => t.date).filter(Boolean).sort();
    $("data-info").textContent = txs.length
      ? `記録件数: ${txs.length} 件\n期間: ${dates[0]} 〜 ${dates[dates.length - 1]}`
      : "まだ記録がありません。";
  }

  async function updateWarning() {
    const txs = await KDB.txActive();
    const dir = await KSYNC.getBackupDir(false);
    const cfg = KSYNC.getGhConfig();
    const hasBackup = !!dir || !!(cfg && cfg.repo && cfg.token);
    $("backup-warning").hidden = !(txs.length > 0 && !hasBackup);
  }

  /* ===== 起動 ===== */
  resetForm();
  updateWarning();

  // 起動時: GitHub自動同期が有効なら最新を取り込む
  (async () => {
    const cfg = KSYNC.getGhConfig();
    if (cfg && cfg.auto && cfg.repo && cfg.token && navigator.onLine) {
      try {
        await KSYNC.githubSync();
        renderList();
      } catch (e) {
        console.warn("起動時同期失敗:", e);
      }
    }
  })();

  // PWA: Service Worker登録
  if ("serviceWorker" in navigator && location.protocol === "https:") {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
})();
