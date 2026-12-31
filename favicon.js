/* ============================================================
   favicon.js · 站点图标自动获取与本地编码
   - 输入链接后读取网页声明的 icon / 回退到 /favicon.ico
   - 下载到的图标缩放后编码为 base64 data URL（≤ 64px PNG）
   - 自定义图标走同一条编码流程；失败不阻塞保存
   - 复用 linkMeta 的可选 host 权限（<all_urls>），只在本机直连目标站点
   ============================================================ */
(function () {
  const TIMEOUT_MS = 7000;
  const MAX_HTML = 256 * 1024;
  const MAX_ICON_BYTES = 1024 * 1024;
  const MAX_FILE_BYTES = 4 * 1024 * 1024;
  const MAX_DATA_URL = 180 * 1024;
  const ICON_SIZE = 64;
  const CACHE_TTL = 60 * 60 * 1000;
  const CACHE_LIMIT = 120;

  const cache = new Map();     // 页面 url -> { icon, title, at }
  const inflight = new Map();  // 页面 url -> Promise<{ icon, title }>

  const hasLinkMeta = () => typeof LinkMeta !== "undefined";
  const canFetch = () => hasLinkMeta() && LinkMeta.canFetch();
  const ensurePermission = () => hasLinkMeta()
    ? LinkMeta.ensurePermission()
    : Promise.resolve(false);

  function normalizeHttpUrl(raw) {
    let u = String(raw || "").trim();
    if (!u) return "";
    try {
      if (typeof Store !== "undefined") u = Store.normalizeUrl(u);
      const parsed = new URL(u);
      return /^https?:$/.test(parsed.protocol) ? parsed.href : "";
    } catch (e) {
      return "";
    }
  }

  function readCapped(res, cap) {
    if (!res.body) {
      return res.arrayBuffer().then(ab => new Uint8Array(ab).subarray(0, cap));
    }
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    const pump = () => reader.read().then(({ done, value }) => {
      if (done) return finish();
      if (!value || !value.byteLength) return pump();
      chunks.push(value);
      total += value.byteLength;
      if (total >= cap) {
        try { reader.cancel(); } catch (e) { }
        return finish();
      }
      return pump();
    });
    const finish = () => {
      const out = new Uint8Array(Math.min(total, cap));
      let off = 0;
      for (const c of chunks) {
        const n = Math.min(c.byteLength, out.length - off);
        if (n <= 0) break;
        out.set(c.subarray(0, n), off);
        off += n;
      }
      return out;
    };
    return pump();
  }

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

  function decodeBodySafe(buf, contentType) {
    try { return decodeBody(buf, contentType); }
    catch (e) { return new TextDecoder("utf-8").decode(buf); }
  }

  /* 解析网页声明的图标地址：按质量排序，去重 */
  function extractIcons(html, baseUrl) {
    if (typeof DOMParser === "undefined") return [];
    let doc = null;
    try { doc = new DOMParser().parseFromString(String(html || ""), "text/html"); }
    catch (e) { return []; }
    if (!doc) return [];

    let base = baseUrl;
    const baseEl = doc.querySelector("base[href]");
    if (baseEl) {
      try { base = new URL(baseEl.getAttribute("href"), baseUrl).href; } catch (e) { }
    }

    const found = [];
    doc.querySelectorAll("link[href]").forEach(el => {
      const rel = String(el.getAttribute("rel") || "").toLowerCase();
      const rels = rel.split(/\s+/).filter(Boolean);
      const isApple = rels.includes("apple-touch-icon") || rels.includes("apple-touch-icon-precomposed");
      if (!rels.includes("icon") && !isApple) return;

      const href = String(el.getAttribute("href") || "").trim();
      if (!href) return;
      let abs = "";
      if (/^data:image\//i.test(href)) abs = href;
      else if (/^https?:\/\//i.test(href)) abs = href;
      else {
        try { abs = new URL(href, base).href; } catch (e) { return; }
      }
      if (!abs) return;

      let score = 60;
      const sizes = String(el.getAttribute("sizes") || "").toLowerCase();
      if (sizes.includes("any")) {
        score = 92;
      } else {
        const m = sizes.match(/(\d+)\s*x\s*(\d+)/);
        if (m) {
          const s = Math.max(Number(m[1]), Number(m[2]));
          score = s >= 64
            ? 86 - Math.min(30, (s - 64) / 8)
            : 52 + s / 4;
        }
      }
      const type = String(el.getAttribute("type") || "").toLowerCase();
      if (/svg/.test(type) || /\.svg(?:\?|#|$)/i.test(abs)) score += 14;
      if (isApple) score -= 6;
      found.push({ url: abs, score });
    });

    found.sort((a, b) => b.score - a.score);
    const seen = new Set();
    const out = [];
    found.forEach(x => {
      if (seen.has(x.url)) return;
      seen.add(x.url);
      out.push(x.url);
    });
    return out;
  }

  /* 从已读取的 HTML 中提取可直接作为条目名称的标题；失败时回退域名标题 */
  function extractPageTitle(html, url) {
    let title = "";
    if (html) {
      try {
        if (typeof LinkMeta !== "undefined" && typeof LinkMeta.extractTitle === "function") {
          const info = LinkMeta.extractTitle(html);
          if (info && info.ok && info.title) title = info.title;
        } else if (typeof DOMParser !== "undefined") {
          const doc = new DOMParser().parseFromString(html, "text/html");
          const meta = doc.querySelector('meta[property="og:title"]')
            || doc.querySelector('meta[name="twitter:title"]');
          const raw = (meta && meta.getAttribute("content")) || doc.title || "";
          title = String(raw).replace(/\s+/g, " ").trim();
        }
      } catch (e) { /* 标题解析失败时走回退 */ }
    }
    if (!title) {
      try {
        if (typeof Store !== "undefined") {
          title = Store.clipTitle(Store.titleFromUrl(url), 50);
        }
      } catch (e) { }
    }
    return title || "";
  }

  async function fetchPage(url) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        credentials: "include",
        redirect: "follow",
        signal: ctrl.signal,
        headers: { Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5" }
      });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const ct = res.headers.get("content-type") || "";
      if (ct && !/(?:text\/html|application\/xhtml\+xml)/i.test(ct)) {
        throw new Error("不是网页");
      }
      const buf = await readCapped(res, MAX_HTML);
      return { html: decodeBodySafe(buf, ct), url: res.url || url };
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchIconBlob(iconUrl) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(iconUrl, {
        credentials: "include",
        redirect: "follow",
        signal: ctrl.signal,
        headers: { Accept: "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8" }
      });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const ct = (res.headers.get("content-type") || "").toLowerCase();
      if (/^(?:text\/html|application\/json|text\/plain)/.test(ct)) {
        throw new Error("不是图片");
      }
      const len = Number(res.headers.get("content-length") || 0);
      if (len > MAX_ICON_BYTES) throw new Error("图标过大");
      const buf = await readCapped(res, MAX_ICON_BYTES + 1);
      if (!buf.byteLength || buf.byteLength > MAX_ICON_BYTES) {
        throw new Error("图标为空或过大");
      }
      return new Blob([buf], {
        type: ct.split(";")[0].trim() || "application/octet-stream"
      });
    } finally {
      clearTimeout(timer);
    }
  }

  function blobToDataURL(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("图标编码失败"));
      reader.readAsDataURL(blob);
    });
  }

  function loadImage(blob) {
    return new Promise((resolve, reject) => {
      const objectUrl = URL.createObjectURL(blob);
      const img = new Image();
      img.onload = () => resolve({
        img,
        cleanup: () => { try { URL.revokeObjectURL(objectUrl); } catch (e) { } }
      });
      img.onerror = () => {
        try { URL.revokeObjectURL(objectUrl); } catch (e) { }
        reject(new Error("无法解析图片"));
      };
      img.src = objectUrl;
    });
  }

  async function encodeSvg(blob) {
    const typed = /svg/.test(String(blob.type || "").toLowerCase())
      ? blob
      : new Blob([blob], { type: "image/svg+xml" });
    const url = await blobToDataURL(typed);
    if (!/^data:image\/svg\+xml;base64,[a-z0-9+/=]+$/i.test(url)) {
      throw new Error("无法编码 SVG 图标");
    }
    if (url.length > MAX_DATA_URL) throw new Error("图标过大，请选择更小的图片");
    return url;
  }

  /* 把任意图片 Blob 缩放并编码成 data URL */
  async function encodeBlob(blob) {
    if (!blob || !blob.size) throw new Error("图片为空");
    if (blob.size > MAX_FILE_BYTES) throw new Error("图片过大，请选择 4MB 以内的图片");
    const type = String(blob.type || "").toLowerCase();
    if (type.includes("svg")) return encodeSvg(blob);

    const loaded = await loadImage(blob);
    try {
      const w = loaded.img.naturalWidth || loaded.img.width;
      const h = loaded.img.naturalHeight || loaded.img.height;
      if (!w || !h) throw new Error("无法解析图片");
      const scale = Math.min(1, ICON_SIZE / Math.max(w, h));
      const cw = Math.max(1, Math.round(w * scale));
      const ch = Math.max(1, Math.round(h * scale));
      const canvas = document.createElement("canvas");
      canvas.width = cw;
      canvas.height = ch;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("无法处理图片");
      ctx.clearRect(0, 0, cw, ch);
      ctx.imageSmoothingEnabled = true;
      if ("imageSmoothingQuality" in ctx) ctx.imageSmoothingQuality = "high";
      ctx.drawImage(loaded.img, 0, 0, cw, ch);
      const data = canvas.toDataURL("image/png");
      if (!/^data:image\/png;base64,/i.test(data)) throw new Error("图标编码失败");
      if (data.length > MAX_DATA_URL) throw new Error("图标过大，请选择更小的图片");
      return data;
    } finally {
      loaded.cleanup();
    }
  }

  /* 自定义图标文件 -> 编码后的 data URL */
  async function encodeFile(file) {
    if (!file) throw new Error("请选择图片文件");
    const type = String(file.type || "").toLowerCase();
    const isIco = /\.(?:ico|icon)$/i.test(file.name || "");
    if (type && !/^image\//.test(type) && !isIco) {
      throw new Error("请选择图片文件（PNG / JPG / ICO / SVG 等）");
    }
    if (file.size > MAX_FILE_BYTES) throw new Error("图片过大，请选择 4MB 以内的图片");
    const normalized = (/\.svg$/i.test(file.name || "") && type !== "image/svg+xml")
      ? new Blob([file], { type: "image/svg+xml" })
      : file;
    return encodeBlob(normalized);
  }

  /* 编码结果校验：只接受 data:image/...;base64 */
  function normalizeIcon(raw) {
    let s = String(raw || "").trim();
    if (!s) return "";
    s = s.replace(/\s+/g, "");
    if (s.length > MAX_DATA_URL) return "";
    if (!/^data:image\/(?:png|jpe?g|gif|webp|svg\+xml|x-icon|vnd\.microsoft\.icon);base64,[a-z0-9+/=]+$/i.test(s)) {
      return "";
    }
    return s;
  }

  function pruneCache() {
    if (cache.size <= CACHE_LIMIT) return;
    [...cache.entries()]
      .sort((a, b) => (a[1].at || 0) - (b[1].at || 0))
      .slice(0, cache.size - CACHE_LIMIT)
      .forEach(([k]) => cache.delete(k));
  }

  async function resolveInfo(rawUrl, force, opts) {
    const url = normalizeHttpUrl(rawUrl);
    if (!url) return { icon: "", title: "" };
    const allowWithoutPermission = !!(opts && opts.allowWithoutPermission);

    if (!force) {
      const hit = cache.get(url);
      if (hit && Date.now() - (hit.at || 0) <= CACHE_TTL) {
        return { icon: hit.icon || "", title: hit.title || "" };
      }
      if (inflight.has(url)) return inflight.get(url);
    }
    if (!canFetch() && !allowWithoutPermission) return { icon: "", title: "" };

    const p = (async () => {
      let html = "";
      let finalUrl = url;
      try {
        const page = await fetchPage(url);
        html = page.html;
        finalUrl = page.url;
      } catch (e) { /* 页面读不到时仍尝试 /favicon.ico */ }

      const title = extractPageTitle(html, finalUrl || url);
      const candidates = html ? extractIcons(html, finalUrl) : [];
      try {
        const origin = new URL(finalUrl).origin;
        if (origin && /^https?:/i.test(origin)) candidates.push(origin + "/favicon.ico");
      } catch (e) { }

      let icon = "";
      const seen = new Set();
      for (const cand of candidates) {
        if (!cand || seen.has(cand)) continue;
        seen.add(cand);
        if (/^data:image\//i.test(cand)) {
          const ok = normalizeIcon(cand);
          if (ok) { icon = ok; break; }
          continue;
        }
        if (!/^https?:\/\//i.test(cand)) continue;
        try {
          const blob = await fetchIconBlob(cand);
          const data = await encodeBlob(blob);
          if (data) { icon = data; break; }
        } catch (e) { /* 尝试下一个候选 */ }
      }
      return { icon, title };
    })();

    inflight.set(url, p);
    try {
      const info = await p;
      cache.set(url, { icon: info.icon || "", title: info.title || "", at: Date.now() });
      pruneCache();
      return { icon: info.icon || "", title: info.title || "" };
    } catch (e) {
      return { icon: "", title: extractPageTitle("", url) };
    } finally {
      if (inflight.get(url) === p) inflight.delete(url);
    }
  }

  function fetchInfo(rawUrl) {
    return resolveInfo(rawUrl, false);
  }

  function refreshInfo(rawUrl) {
    const url = normalizeHttpUrl(rawUrl);
    if (url) cache.delete(url);
    return resolveInfo(rawUrl, true);
  }

  /* 快捷收藏弹窗：用户点击扩展按钮时已获得当前标签页的 activeTab 权限，
     可以直接读取当前标签页来源的页面与图标；其它来源仍受正常权限约束 */
  function fetchTabInfo(rawUrl) {
    return resolveInfo(rawUrl, false, { allowWithoutPermission: true });
  }

  function refreshTabInfo(rawUrl) {
    const url = normalizeHttpUrl(rawUrl);
    if (url) cache.delete(url);
    return resolveInfo(rawUrl, true, { allowWithoutPermission: true });
  }

  function fetchIcon(rawUrl) {
    return fetchInfo(rawUrl).then(info => info.icon || "");
  }

  function refreshIcon(rawUrl) {
    return refreshInfo(rawUrl).then(info => info.icon || "");
  }

  window.SiteIcon = {
    canFetch,
    ensurePermission,
    fetchIcon,
    refreshIcon,
    fetchInfo,
    refreshInfo,
    fetchTabInfo,
    refreshTabInfo,
    encodeFile,
    encodeBlob,
    normalizeIcon,
    extractIcons
  };
})();
