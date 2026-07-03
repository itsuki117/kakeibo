/* db.js — IndexedDB ラッパー
 * データは全て IndexedDB に保存し、sync.js がファイル/GitHubへ複製する。
 * 削除は物理削除せず deleted フラグ(墓標)で管理 → 同期時に削除も伝搬できる。
 */
"use strict";

const KDB = (() => {
  const DB_NAME = "kakeibo-db";
  const DB_VER = 1;
  let dbPromise = null;

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VER);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains("tx")) {
          const s = db.createObjectStore("tx", { keyPath: "id" });
          s.createIndex("date", "date");
        }
        if (!db.objectStoreNames.contains("img")) {
          db.createObjectStore("img"); // key = tx id, value = Blob
        }
        if (!db.objectStoreNames.contains("kv")) {
          db.createObjectStore("kv"); // 設定・FileSystemハンドル等
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }

  function reqP(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function store(name, mode) {
    const db = await open();
    return db.transaction(name, mode).objectStore(name);
  }

  return {
    /** 全取引(墓標含む) */
    async txAll() {
      return reqP((await store("tx", "readonly")).getAll());
    },
    /** 有効な取引のみ */
    async txActive() {
      const all = await this.txAll();
      return all.filter((t) => !t.deleted);
    },
    async txGet(id) {
      return reqP((await store("tx", "readonly")).get(id));
    },
    async txPut(tx) {
      return reqP((await store("tx", "readwrite")).put(tx));
    },
    async txPutAll(list) {
      const s = await store("tx", "readwrite");
      await Promise.all(list.map((t) => reqP(s.put(t))));
    },
    /** 論理削除(墓標化) */
    async txDelete(id) {
      const t = await this.txGet(id);
      if (!t) return;
      t.deleted = true;
      t.updatedAt = Date.now();
      await this.txPut(t);
      await this.imgDelete(id);
    },

    async imgPut(id, blob) {
      return reqP((await store("img", "readwrite")).put(blob, id));
    },
    async imgGet(id) {
      return reqP((await store("img", "readonly")).get(id));
    },
    async imgDelete(id) {
      return reqP((await store("img", "readwrite")).delete(id));
    },

    async kvGet(key) {
      return reqP((await store("kv", "readonly")).get(key));
    },
    async kvSet(key, value) {
      return reqP((await store("kv", "readwrite")).put(value, key));
    },
  };
})();
