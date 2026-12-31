/* ============================================================
   My Tab · chrome storage 适配层
   替换 localStorage，统一异步读写 + 变更监听
   ============================================================ */
(function () {
  const hasChrome = typeof chrome !== "undefined"
    && chrome.storage && chrome.storage.local;

  /* 简易内存缓存，保证首次读取后同步可取 */
  const cache = {};
  const changeListeners = [];
  /* 本页面刚写入但 storage.onChanged 事件可能稍后才到的值，用于区分自身写入与其它页面写入 */
  const selfWrites = new Map();

  function markSelfWrite(key, value) {
    const arr = selfWrites.get(key) || [];
    arr.push(value);
    selfWrites.set(key, arr);
  }

  function consumeSelfWrite(key, value) {
    const arr = selfWrites.get(key);
    if (!arr || !arr.length) return false;
    const idx = arr.lastIndexOf(value);
    if (idx < 0) return false;
    arr.splice(idx, 1);
    if (!arr.length) selfWrites.delete(key);
    return true;
  }

  function notifyChanged(keys) {
    changeListeners.forEach(fn => {
      try { fn(keys); } catch (e) { /* 单个监听器失败不影响其他监听 */ }
    });
  }

  /* 其它扩展页面（如快捷收藏弹窗）改写 storage 时更新缓存并通知页面刷新 */
  if (hasChrome && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== "local" || !changes) return;
      const changed = [];
      Object.keys(changes).forEach(key => {
        const change = changes[key] || {};
        const next = change.newValue === undefined ? null : change.newValue;
        if (consumeSelfWrite(key, next)) return;   // 本页面自己的写入事件
        if (cache[key] === next) return;           // 缓存已是最新值
        cache[key] = next;
        changed.push(key);
      });
      if (changed.length) notifyChanged(changed);
    });
  }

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
      markSelfWrite(key, value);
      return new Promise(resolve => {
        const obj = {};
        obj[key] = value;
        chrome.storage.local.set(obj, resolve);
      });
    },

    remove(key) {
      delete cache[key];
      if (!hasChrome) { localStorage.removeItem(key); return Promise.resolve(); }
      markSelfWrite(key, null);
      return new Promise(resolve => chrome.storage.local.remove(key, resolve));
    },

    /* 监听其它上下文对本机 storage 的修改（keys 为发生变化的 key 列表） */
    onChanged(fn) {
      if (typeof fn === "function") changeListeners.push(fn);
    }
  };

  window.Bridge = api;
})();
