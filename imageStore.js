/* ============================================================
   imageStore.js · 背景图片持久化（IndexedDB）
   - 图片以 Blob 形式存入 IndexedDB，不受 chrome.storage 体积限制
   - prefs 中只保存图片记录 key
   ============================================================ */
(function () {
  const DB_NAME = "mytab-db";
  const DB_VER = 1;
  const STORE = "images";
  const BACKGROUND_KEY = "background";

  let dbPromise = null;

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === "undefined") { reject(new Error("no indexedDB")); return; }
      const req = indexedDB.open(DB_NAME, DB_VER);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }

  function tx(mode) {
    return openDB().then(db => db.transaction(STORE, mode).objectStore(STORE));
  }

  const ImageStore = {
    /* 存图，返回 key */
    async save(key, blob) {
      const store = await tx("readwrite");
      return new Promise((resolve, reject) => {
        const req = store.put(blob, key);
        req.onsuccess = () => resolve(key);
        req.onerror = () => reject(req.error);
      });
    },

    /* 取图，返回 Blob 或 null */
    async get(key) {
      try {
        const store = await tx("readonly");
        return await new Promise((resolve, reject) => {
          const req = store.get(key);
          req.onsuccess = () => resolve(req.result || null);
          req.onerror = () => reject(req.error);
        });
      } catch (e) {
        return null;
      }
    },

    async remove(key) {
      try {
        const store = await tx("readwrite");
        return await new Promise(resolve => {
          const req = store.delete(key);
          req.onsuccess = () => resolve(true);
          req.onerror = () => resolve(false);
        });
      } catch (e) {
        return false;
      }
    },

    /* 读背景图并转成可用于 CSS 的 objectURL */
    async getBackgroundURL() {
      const blob = await ImageStore.get(BACKGROUND_KEY);
      if (!blob) return null;
      return URL.createObjectURL(blob);
    },

    /* 读背景原图 Blob（供启动时预解码后切换）/ 生成缩略图 */
    async getBackgroundBlob() {
      return ImageStore.get(BACKGROUND_KEY);
    },

    async saveBackground(file) {
      return ImageStore.save(BACKGROUND_KEY, file);
    },

    async clearBackground() {
      return ImageStore.remove(BACKGROUND_KEY);
    }
  };

  window.ImageStore = ImageStore;
})();
