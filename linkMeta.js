/* ============================================================
   linkMeta.js · 读取链接网页的标题 / 摘要
   - 只在用户收集链接时申请一次可选 host 权限（<all_urls>）
   - 提取 og:title / <title> / description / 正文，整理成 ≤ 50 字
   - 失败不阻塞收集：调用方保留根据链接生成的兜底标题
   ============================================================ */
(function () {
  const MAX_TITLE = 50;
  const TIMEOUT_MS = 9000;
  const MAX_BYTES = 512 * 1024;
  const CACHE_TTL = 60 * 60 * 1000;
  const CACHE_LIMIT = 300;

  /* 常见拦截页 / 登录页标题：没有信息量，改用兜底标题 */
  const GENERIC_TITLE = /^(?:just a moment|attention required|access denied|403 forbidden|404 not found|not found|error|sign in|log in|登录|请登录|页面不存在|页面未找到)$/i;

  const cache = new Map();     // url -> meta
  const inflight = new Map();  // url -> Promise<meta>

  let granted = null;  // null 未知 / true 已授权 / false 未授权
  let denied = false;  // 本次会话已明确拒绝

  const cleanText = s => String(s || "").replace(/\s+/g, " ").trim();

  function hasApi() {
    return typeof chrome !== "undefined" && !!chrome.permissions
      && typeof chrome.permissions.contains === "function"
      && typeof chrome.permissions.request === "function";
  }

  function canFetch() { return granted === true; }

  /* 启动时查一次已有授权；超时也不把状态钉死，后续仍可申请 */
  function init() {
    if (!hasApi()) { granted = false; return Promise.resolve(false); }
    return new Promise(resolve => {
      let done = false;
      const finish = (known, ok) => {
        if (done) return;
        done = true;
        if (known) granted = !!ok;
        resolve(!!ok);
      };
      setTimeout(() => finish(false, granted === true), 1500);
      try {
        chrome.permissions.contains({ origins: ["<all_urls>"] }, ok => finish(true, ok));
      } catch (e) {
        finish(true, false);
      }
    });
  }

  /* 必须在用户点击 / 按键的手势里同步调用，否则 Chrome 会拒绝弹窗 */
  function ensurePermission() {
    if (granted === true) return Promise.resolve(true);
    if (denied) return Promise.resolve(false);
    if (!hasApi()) return Promise.resolve(false);
    return new Promise(resolve => {
      try {
        chrome.permissions.request({ origins: ["<all_urls>"] }, ok => {
          granted = !!ok;
          if (!ok) denied = true;
          resolve(!!ok);
        });
      } catch (e) {
        denied = true;
        resolve(false);
      }
    });
  }

  /* ---------- 解析 HTML ---------- */
  function extract(html) {
    if (typeof DOMParser === "undefined") return {};
    let doc = null;
    try { doc = new DOMParser().parseFromString(String(html || ""), "text/html"); } catch (e) { return {}; }
    if (!doc) return {};

    const metaContent = sel => {
      let el = null;
      try { el = doc.querySelector(sel); } catch (e) { return ""; }
      return el ? cleanText(el.getAttribute("content")) : "";
    };
    const text = el => (el ? cleanText(el.textContent) : "");

    const title = metaContent('meta[property="og:title"]')
      || metaContent('meta[name="twitter:title"]')
      || metaContent('meta[itemprop="name"]')
      || cleanText(doc.title);

    const desc = metaContent('meta[property="og:description"]')
      || metaContent('meta[name="description"]')
      || metaContent('meta[name="twitter:description"]');

    /* 完全没有标题时才用正文兜底，避免把登录页 / 导航文字当成摘要 */
    let body = "";
    if (!title) {
      body = text(doc.querySelector("h1")) || text(doc.body).slice(0, 300);
    }

    return { title, desc, body };
  }

  function compose(info) {
    let title = cleanText(info.title);
    if (GENERIC_TITLE.test(title)) title = "";
    const desc = cleanText(info.desc);
    const best = title || desc || cleanText(info.body);
    if (!best) return { ok: false, title: "", fullTitle: "" };
    return {
      ok: true,
      title: window.Store.clipTitle(best, MAX_TITLE),
      fullTitle: title || desc
    };
  }

  /* ---------- charset ---------- */
  function decodeBody(buf, contentType) {
    let charset = (String(contentType || "").match(/charset=["']?([\w-]+)/i) || [])[1];
    if (!charset) {
      const head = new TextDecoder("latin1").decode(buf.subarray(0, 4096));
      charset = (head.match(/<meta[^>]+charset=["']?([\w-]+)/i) || [])[1];
    }
    charset = String(charset || "utf-8").toLowerCase();
    if (/^gb(2312|k)$/.test(charset)) charset = "gb18030";
    if (charset === "utf8") charset = "utf-8";
    try { return new TextDecoder(charset).decode(buf); }
    catch (e) { return new TextDecoder("utf-8").decode(buf); }
  }

  /* 只读前 512KB：标题 / description 都在文档头部，不必拉完整页 */
  async function readCapped(res, cap) {
    if (!res.body) {
      const buf = new Uint8Array(await res.arrayBuffer());
      return buf.subarray(0, cap);
    }
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    while (total < cap) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || !value.byteLength) continue;
      chunks.push(value);
      total += value.byteLength;
      if (total >= cap) { try { reader.cancel(); } catch (e) { } break; }
    }
    const out = new Uint8Array(Math.min(total, cap));
    let off = 0;
    for (const c of chunks) {
      const n = Math.min(c.byteLength, out.length - off);
      if (n <= 0) break;
      out.set(c.subarray(0, n), off);
      off += n;
    }
    return out;
  }

  /* ---------- 网络 ---------- */
  async function doFetch(url) {
    if (granted !== true) throw new Error("未授权读取网页");
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        credentials: "include",   // 私密页面（如文档、笔记）也能取到真实标题
        redirect: "follow",
        signal: ctrl.signal,
        headers: { Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.6" }
      });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const ct = res.headers.get("content-type") || "";
      if (ct && !/(?:text\/html|application\/xhtml\+xml|text\/plain|application\/xml|text\/xml)/i.test(ct)) {
        throw new Error("不是网页");
      }
      const buf = await readCapped(res, MAX_BYTES);
      const html = decodeBody(buf, ct);
      return compose(extract(html));
    } finally {
      clearTimeout(timer);
    }
  }

  function peek(url) {
    const hit = cache.get(String(url || ""));
    if (!hit) return null;
    if (Date.now() - (hit.at || 0) > CACHE_TTL) { cache.delete(String(url || "")); return null; }
    return hit;
  }

  function pruneCache() {
    if (cache.size <= CACHE_LIMIT) return;
    [...cache.entries()]
      .sort((a, b) => (a[1].at || 0) - (b[1].at || 0))
      .slice(0, cache.size - CACHE_LIMIT)
      .forEach(([k]) => cache.delete(k));
  }

  /* 供 favicon.js 复用已抓取到的 HTML：只提取标题，不重复请求网页 */
  function extractTitle(html) {
    return compose(extract(html));
  }

  function resolve(url) {
    const key = String(url || "");
    const empty = { ok: false, title: "", fullTitle: "", at: Date.now() };
    if (!key) return Promise.resolve(empty);

    const hit = peek(key);
    if (hit) return Promise.resolve(hit);
    if (inflight.has(key)) return inflight.get(key);

    const p = doFetch(key)
      .then(info => ({ ...info, at: Date.now() }))
      .catch(() => ({ ...empty, at: Date.now() }))
      .then(meta => {
        cache.set(key, meta);
        pruneCache();
        inflight.delete(key);
        return meta;
      });

    inflight.set(key, p);
    return p;
  }

  function resolveAll(urls) {
    const uniq = [...new Set((urls || []).map(u => String(u || "")).filter(Boolean))];
    return Promise.all(uniq.map(u => resolve(u).then(meta => [u, meta])))
      .then(pairs => Object.fromEntries(pairs));
  }

  function prefetch(url) {
    if (!canFetch()) return Promise.resolve(null);
    const hit = peek(url);
    if (hit) return Promise.resolve(hit);
    return resolve(url);
  }

  window.LinkMeta = {
    MAX_TITLE,
    init, canFetch, hasApi, ensurePermission,
    peek, resolve, resolveAll, prefetch,
    extract, extractTitle
  };
})();
