/* ============================================================
   My Tab · chrome storage 适配层
   替换 localStorage，统一异步读写 + 变更监听
   ============================================================ */
(function () {
  const hasChrome = typeof chrome !== "undefined"
    && chrome.storage && chrome.storage.local;

  /* 简易内存缓存，保证首次读取后同步可取 */
  const cache = {};

  const api = {
    ready: Promise.resolve(),

    /* 读取全部，启动时调用一次 */
    loadAll(keys) {
      if (!hasChrome) {
        keys.forEach(k => { cache[k] = localStorage.getItem(k); });
        api.ready = Promise.resolve();
        return api.ready;
      }
      api.ready = new Promise(resolve => {
        chrome.storage.local.get(keys, res => {
          keys.forEach(k => { cache[k] = res[k] === undefined ? null : res[k]; });
          resolve();
        });
      });
      return api.ready;
    },

    get(key) {
      if (!hasChrome) return cache[key] !== undefined ? cache[key] : localStorage.getItem(key);
      return cache[key] !== undefined ? cache[key] : null;
    },

    set(key, value) {
      cache[key] = value;
      if (!hasChrome) {
        try { localStorage.setItem(key, value); } catch (e) {}
        return Promise.resolve();
      }
      return new Promise(resolve => {
        const obj = {};
        obj[key] = value;
        chrome.storage.local.set(obj, resolve);
      });
    },

    remove(key) {
      delete cache[key];
      if (!hasChrome) { localStorage.removeItem(key); return Promise.resolve(); }
      return new Promise(resolve => chrome.storage.local.remove(key, resolve));
    }
  };

  window.Bridge = api;
})();
