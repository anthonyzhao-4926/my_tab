/* ============================================================
   popup.js · 工具栏快捷收藏弹窗（分类手风琴 / 文件夹树）
   - 自动带出当前标签页标题、链接、图标（编码后保存）
   - 链接低调展示，点小铅笔后原地行内编辑
   - 分类树手风琴展开，搜索分类 / 分组，支持新建分组
   - 复用 bridge/store/favicon 数据层，写入后通知已打开的新标签页刷新
   ============================================================ */
(function () {
  const PREF_KEY = "mytab.prefs.v1";
  const DATA_KEY = "mytab.data.v2";
  const QUICK_KEY = "mytab.quick.v1";
  const FEISHU_KEY = "mytab.feishu.v1";
  const DEFAULT_MAX_COLS = 5;
  const AUTO_DELAY = 550;

  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));
  const softDeleted = e => !!(e && Number(e.deletedAt) > 0);

  const nameInput = $("nameInput");
  const iconPrev = $("iconPrev");
  const urlInput = $("urlInput");
  const urlErr = $("urlErr");
  const iconMenu = $("iconMenu");
  const iconFile = $("iconFile");
  const dupNote = $("dupNote");
  const searchInput = $("searchInput");
  const searchClear = $("searchClear");
  const treeEl = $("tree");
  const saveBtn = $("saveBtn");
  const toastEl = $("toast");

  let storeReady = false;
  let icon = "";
  let source = "";          // custom / auto / ""
  let autoName = "";
  let nameEdited = false;
  let tabUrl = "";
  let activeTab = null;
  let linkValue = "";
  let selected = { catId: "", catName: "", groupId: "", groupName: "" };
  let openCat = "";
  let newGroupCat = "";
  let searchQuery = "";
  let searchOpen = new Set();
  let seq = 0;
  let autoTimer = 0;
  let saved = false;
  let suppressed = false;
  let toastTimer = 0;

  /* ---------------- 基础工具 ---------------- */
  function showToast(text, kind) {
    if (!toastEl) return;
    toastEl.textContent = text || "";
    toastEl.className = "toast" + (kind ? " " + kind : "");
    toastEl.hidden = !text;
    clearTimeout(toastTimer);
    if (text) toastTimer = setTimeout(() => { toastEl.hidden = true; }, 1700);
  }
  function showUrlErr(text) {
    if (urlErr) {
      urlErr.textContent = text || "";
      urlErr.hidden = !text;
    }
    if (urlInput) urlInput.classList.toggle("invalid", !!text);
  }
  function hideUrlErr() {
    if (urlErr) {
      urlErr.textContent = "";
      urlErr.hidden = true;
    }
    if (urlInput) urlInput.classList.remove("invalid");
  }
  function normalizeLinkUrl(raw) {
    const s = String(raw || "").trim();
    if (!s || s === "#") return "";
    try { return Store.normalizeUrl(s); } catch (e) { return s; }
  }
  function toHttpUrl(raw) {
    const u = normalizeLinkUrl(raw);
    return /^https?:\/\//i.test(u) ? u : "";
  }
  function comparableUrl(raw) {
    const s = String(raw || "").trim();
    if (!s || s === "#") return "";
    try {
      const u = new URL(Store.normalizeUrl(s));
      u.hash = "";
      return u.href.replace(/\/+$/, "");
    } catch (e) {
      return s.replace(/\/+$/, "");
    }
  }
  function hostOf(url) {
    try { return new URL(normalizeLinkUrl(url)).hostname.replace(/^www\./, ""); } catch (e) { return ""; }
  }
  function readQuickState() {
    try {
      const raw = typeof Bridge !== "undefined" ? Bridge.get(QUICK_KEY) : null;
      if (!raw) return null;
      const obj = JSON.parse(raw);
      return obj && typeof obj === "object" ? obj : null;
    } catch (e) { return null; }
  }
  function readPrefs() {
    let obj = {};
    try {
      const raw = typeof Bridge !== "undefined" ? Bridge.get(PREF_KEY) : null;
      if (raw) obj = JSON.parse(raw) || {};
    } catch (e) { obj = {}; }
    const mc = Math.round(Number(obj.maxCols));
    return {
      maxCols: Number.isFinite(mc)
        ? Math.max(1, Math.min(Store.MAX_COLUMNS, mc))
        : DEFAULT_MAX_COLS,
      defaultCategoryId: String(obj.defaultCategoryId || "")
    };
  }
  function feishuConfigured() {
    try {
      const raw = typeof Bridge !== "undefined" ? Bridge.get(FEISHU_KEY) : null;
      const cfg = raw ? JSON.parse(raw) : null;
      return !!(cfg && cfg.appId && cfg.appSecret && cfg.documentId);
    } catch (e) { return false; }
  }

  async function loadStorageState() {
    await Bridge.loadAll([PREF_KEY, QUICK_KEY, DATA_KEY, FEISHU_KEY]);
    const prefs = readPrefs();
    Store.setMaxColumns(prefs.maxCols);
    if (!storeReady) {
      Store.init();
      storeReady = true;
    } else {
      Store.reload();
    }
    return prefs;
  }

  function queryActiveTab() {
    return new Promise(resolve => {
      try {
        if (typeof chrome === "undefined" || !chrome.tabs || !chrome.tabs.query) {
          resolve(null);
          return;
        }
        chrome.tabs.query({ active: true, currentWindow: true }, tabs => {
          resolve((tabs && tabs[0]) || null);
        });
      } catch (e) { resolve(null); }
    });
  }

  /* ---------------- 数据读取 ---------------- */
  function getCategoriesData() {
    return Store.categories().map(cat => {
      const groups = [];
      (cat.columns || []).forEach(col => {
        (col.groups || []).forEach(g => {
          if (!g || softDeleted(g)) return;
          groups.push({ id: g.id, name: g.title || "未命名分组", catId: cat.id, catName: cat.name });
        });
      });
      return { id: cat.id, name: cat.name, groups };
    });
  }

  function findExistingLink(url) {
    const target = comparableUrl(url);
    if (!target) return null;
    for (const cat of Store.categories()) {
      for (const col of cat.columns || []) {
        for (const g of col.groups || []) {
          if (!g || softDeleted(g)) continue;
          for (const l of g.links || []) {
            if (!l || softDeleted(l)) continue;
            if (comparableUrl(l.url) === target) return { cat, group: g, link: l };
          }
        }
      }
    }
    return null;
  }

  function createGroupInCategory(catId, title) {
    const cat = Store.findCategory(catId);
    if (!cat) return null;
    let col = null;
    for (const c of cat.columns || []) {
      if ((c.groups || []).some(g => g && !softDeleted(g))) { col = c; break; }
    }
    if (!col) {
      col = Store.addColumn(catId, 0);
      if (!col) return null;
    }
    const tones = Store.TONES || ["#3b6cf6"];
    const tone = tones[Math.floor(Math.random() * tones.length)];
    return Store.addGroup(col.id, { title: title || "新分组", tone });
  }

  /* ---------------- 图标 ---------------- */
  function renderIconPreview() {
    if (!iconPrev) return;
    if (icon) {
      iconPrev.classList.add("has-icon");
      iconPrev.innerHTML = `<img alt="" draggable="false" src="${esc(icon)}" />`;
    } else {
      iconPrev.classList.remove("has-icon");
      const name = String((nameInput && nameInput.value) || "").trim();
      const host = hostOf(linkValue);
      const base = name || host || "链";
      let ch = "链";
      try { ch = typeof initial === "function" ? initial(base) : base.slice(0, 1).toUpperCase(); }
      catch (e) { ch = base.slice(0, 1).toUpperCase(); }
      iconPrev.textContent = ch || "链";
    }
  }

  function applyAutoName(title) {
    const next = String(title || "").trim();
    if (!next || !nameInput) return false;
    const cur = String(nameInput.value || "").trim();
    if (nameEdited && cur !== autoName) return false;
    if (cur && cur !== autoName) return false;
    if (cur !== next) {
      nameInput.value = next;
      if (!icon) renderIconPreview();
    }
    autoName = next;
    return true;
  }

  function applyInfo(info, opts) {
    const auto = !!(opts && opts.auto);
    const notify = !!(opts && opts.notify);
    if (!info) return false;
    const data = String(info.icon || "");
    const named = applyAutoName(info.title);
    if (auto && source === "custom") {
      if (notify && named) showToast("已自动获取名称，保留自定义图标", "ok");
      return named;
    }
    if (!data) {
      if (notify) {
        showToast(icon ? "未找到新图标，保留当前图标"
          : (named ? "已获取名称，未找到图标" : "未找到图标，可点击头像上传"), "err");
      }
      return named;
    }
    icon = data;
    source = "auto";
    suppressed = false;
    renderIconPreview();
    if (notify) showToast((auto ? "已自动获取" : "已获取") + (named ? "图标和名称" : "图标"), "ok");
    return true;
  }

  async function encodeImageUrl(url) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 2500);
    try {
      const res = await fetch(url, { credentials: "include", cache: "force-cache", signal: ctrl.signal });
      if (!res.ok) return "";
      const blob = await res.blob();
      if (!blob || !blob.size || blob.size > 1024 * 1024) return "";
      if (typeof SiteIcon === "undefined" || typeof SiteIcon.encodeBlob !== "function") return "";
      return await SiteIcon.encodeBlob(blob);
    } catch (e) {
      return "";
    } finally {
      clearTimeout(timer);
    }
  }

  function encodeImageElement(url) {
    return new Promise(resolve => {
      const img = new Image();
      const timer = setTimeout(() => {
        try { img.src = ""; } catch (e) { }
        resolve("");
      }, 2500);
      img.onload = () => {
        clearTimeout(timer);
        try {
          const w = img.naturalWidth || img.width || 32;
          const h = img.naturalHeight || img.height || 32;
          const scale = Math.min(1, 64 / Math.max(w, h));
          const cw = Math.max(1, Math.round(w * scale));
          const ch = Math.max(1, Math.round(h * scale));
          const cv = document.createElement("canvas");
          cv.width = cw;
          cv.height = ch;
          const ctx = cv.getContext("2d");
          if (!ctx) { resolve(""); return; }
          ctx.clearRect(0, 0, cw, ch);
          ctx.imageSmoothingEnabled = true;
          if ("imageSmoothingQuality" in ctx) ctx.imageSmoothingQuality = "high";
          ctx.drawImage(img, 0, 0, cw, ch);
          const data = cv.toDataURL("image/png");
          resolve(/^data:image\/png;base64,/i.test(data) ? data : "");
        } catch (e) {
          resolve("");
        }
      };
      img.onerror = () => {
        clearTimeout(timer);
        resolve("");
      };
      img.src = url;
    });
  }

  /* 判断图标是否有可见内容：空白 / 全透明 / 纯白图片视为不可用，需回退到请求链接 */
  function isIconUsable(data) {
    return new Promise(resolve => {
      if (!data) { resolve(false); return; }
      const img = new Image();
      const timer = setTimeout(() => {
        try { img.src = ""; } catch (e) { }
        resolve(false);
      }, 1500);
      img.onload = () => {
        clearTimeout(timer);
        try {
          const w = img.naturalWidth || img.width;
          const h = img.naturalHeight || img.height;
          if (!w || !h) { resolve(false); return; }
          const cw = Math.min(32, w);
          const ch = Math.min(32, h);
          const cv = document.createElement("canvas");
          cv.width = cw;
          cv.height = ch;
          const ctx = cv.getContext("2d");
          if (!ctx) { resolve(false); return; }
          ctx.clearRect(0, 0, cw, ch);
          ctx.drawImage(img, 0, 0, cw, ch);
          const px = ctx.getImageData(0, 0, cw, ch).data;
          let visible = false;
          for (let i = 0; i < px.length; i += 4) {
            const r = px[i], g = px[i + 1], b = px[i + 2], a = px[i + 3];
            if (a > 16 && (r < 245 || g < 245 || b < 245)) {
              visible = true;
              break;
            }
          }
          resolve(visible);
        } catch (e) {
          resolve(false);
        }
      };
      img.onerror = () => {
        clearTimeout(timer);
        resolve(false);
      };
      img.src = data;
    });
  }

  /* 使用浏览器本地 favicon 缓存（页面已经加载到的图标），不重新请求目标站点 */
  async function fetchChromeFavicon(pageUrl) {
    try {
      if (typeof chrome === "undefined" || !chrome.runtime || !chrome.runtime.getURL) return "";
      const u = new URL(chrome.runtime.getURL("/_favicon/"));
      u.searchParams.set("pageUrl", pageUrl);
      u.searchParams.set("size", "64");
      const href = u.href;
      let data = await encodeImageUrl(href);
      if (data) return data;
      /* 某些 Chrome 版本不允许 fetch 内部 favicon 页面，改用图片加载 + canvas 编码 */
      return await encodeImageElement(href);
    } catch (e) {
      return "";
    }
  }

  /* 优先取当前标签页已加载的 favIconUrl；再退到浏览器 favicon 缓存 */
  async function getTabFavicon(tab, pageUrl) {
    const raw = String((tab && tab.favIconUrl) || "").trim();
    if (raw) {
      if (/^data:image\//i.test(raw)) {
        const ok = Store.normalizeIcon(raw);
        if (ok) return ok;
      } else if (/^(?:https?:|chrome-extension:)/i.test(raw)) {
        const data = await encodeImageUrl(raw);
        if (data) return data;
      }
    }
    return await fetchChromeFavicon(pageUrl);
  }

  async function fetchIconManually() {
    iconMenu.hidden = true;
    clearTimeout(autoTimer);
    autoTimer = 0;
    const httpUrl = toHttpUrl(linkValue);
    if (!httpUrl) {
      showToast("请先填写有效链接", "err");
      urlInput.focus();
      return;
    }
    if (typeof SiteIcon === "undefined") {
      showToast("当前环境不支持自动获取图标", "err");
      return;
    }
    const my = ++seq;
    try {
      const isTab = comparableUrl(httpUrl) === comparableUrl(tabUrl);
      let info;
      if (isTab) {
        if (activeTab) {
          const cached = await getTabFavicon(activeTab, httpUrl);
          const usable = cached ? await isIconUsable(cached) : false;
          if (my !== seq) return;
          if (usable) {
            icon = cached;
            source = "auto";
            suppressed = false;
            renderIconPreview();
            showToast("已使用当前标签页已加载的图标", "ok");
            return;
          }
        }
        /* 浏览器标签页图标拿不到或无效时，改为向链接发请求获取图标 */
        info = SiteIcon.canFetch()
          ? await SiteIcon.refreshInfo(httpUrl)
          : await SiteIcon.refreshTabInfo(httpUrl);
        if (my !== seq) return;
        if ((!info || !info.icon) && !SiteIcon.canFetch()) {
          const granted = await SiteIcon.ensurePermission();
          if (my !== seq) return;
          if (granted) info = await SiteIcon.refreshInfo(httpUrl);
        }
      } else {
        const granted = await SiteIcon.ensurePermission();
        if (my !== seq) return;
        if (!granted) {
          showToast("未授权读取网页，无法自动获取图标和名称", "err");
          return;
        }
        info = await SiteIcon.refreshInfo(httpUrl);
      }
      if (my !== seq) return;
      applyInfo(info, { auto: false, notify: true });
    } catch (e) {
      if (my === seq) showToast("图标获取失败，可上传自定义图标", "err");
    }
  }

  async function onIconFileChange() {
    const file = iconFile.files && iconFile.files[0];
    iconFile.value = "";
    if (!file) return;
    clearTimeout(autoTimer);
    autoTimer = 0;
    const my = ++seq;
    saveBtn.disabled = true;
    try {
      if (typeof SiteIcon === "undefined") throw new Error("当前环境不支持图标上传");
      const data = await SiteIcon.encodeFile(file);
      if (my !== seq) return;
      icon = data;
      source = "custom";
      suppressed = false;
      renderIconPreview();
      showToast("已使用自定义图标", "ok");
    } catch (e) {
      if (my === seq) showToast((e && e.message) || "图标处理失败", "err");
    } finally {
      if (!saved) paintSave();
    }
  }

  function clearIcon() {
    iconMenu.hidden = true;
    clearTimeout(autoTimer);
    autoTimer = 0;
    seq++;
    icon = "";
    source = "";
    suppressed = true;
    renderIconPreview();
    showToast("已清除图标");
  }

  function scheduleAutoForUrl() {
    clearTimeout(autoTimer);
    autoTimer = 0;
    if (source === "auto") {
      icon = "";
      source = "";
      renderIconPreview();
    }
    const httpUrl = toHttpUrl(linkValue);
    if (!httpUrl || typeof SiteIcon === "undefined") return;
    const isTab = comparableUrl(httpUrl) === comparableUrl(tabUrl);
    if (!SiteIcon.canFetch() && !isTab) return;
    const my = ++seq;
    autoTimer = setTimeout(async () => {
      autoTimer = 0;
      if (my !== seq) return;
      try {
        let info;
        if (isTab && !SiteIcon.canFetch()) info = await SiteIcon.refreshTabInfo(httpUrl);
        else info = await SiteIcon.fetchInfo(httpUrl);
        if (my !== seq) return;
        applyInfo(info, { auto: true, notify: false });
      } catch (e) { /* 自动获取失败保持安静 */ }
    }, AUTO_DELAY);
  }

  function updateDuplicateNote() {
    if (!dupNote) return;
    const url = normalizeLinkUrl(linkValue);
    const found = url ? findExistingLink(url) : null;
    if (found) {
      dupNote.hidden = false;
      dupNote.textContent = `该链接已收藏在「${found.cat.name} / ${found.group.title}」中`;
    } else {
      dupNote.hidden = true;
      dupNote.textContent = "";
    }
  }

  /* ---------------- 手风琴树 ---------------- */
  function highlight(text, kw) {
    const raw = String(text || "");
    if (!kw) return esc(raw);
    const idx = raw.toLowerCase().indexOf(kw.toLowerCase());
    if (idx < 0) return esc(raw);
    return esc(raw.slice(0, idx)) + "<mark>" +
      esc(raw.slice(idx, idx + kw.length)) + "</mark>" + esc(raw.slice(idx + kw.length));
  }

  function matchingCategories(kw) {
    const key = String(kw || "").trim().toLowerCase();
    if (!key) return [];
    return getCategoriesData().filter(cat =>
      cat.name.toLowerCase().includes(key) ||
      cat.groups.some(g => g.name.toLowerCase().includes(key))
    );
  }

  function renderCat(cat, open, groups, kw, isSearch) {
    const isSelectedCat = cat.id === selected.catId;
    const head = `<button class="tree-cat-head${isSelectedCat ? " on" : ""}" type="button"
        data-cat="${cat.id}" role="treeitem" aria-expanded="${open ? "true" : "false"}">
        <span class="t-chev">›</span>
        <span class="t-folder">▤</span>
        <span class="t-name">${highlight(cat.name, kw)}</span>
        <span class="t-num">${cat.groups.length}</span>
      </button>`;

    let body = "";
    if (open) {
      if (groups.length) {
        body += `<div class="tree-groups">${groups.map(g => {
          const active = selected.groupId === g.id;
          return `<button class="tree-group${active ? " on" : ""}" type="button"
              data-cat="${cat.id}" data-group="${g.id}">
              <span class="dot"></span>
              <b>${highlight(g.name, kw)}</b>
              <span class="tg-check">✓</span>
            </button>`;
        }).join("")}</div>`;
      } else if (isSearch) {
        body += `<div class="tree-empty">没有匹配的分组</div>`;
      } else {
        body += `<div class="tree-empty">这个分类还没有分组</div>`;
      }

      if (!isSearch) {
        if (newGroupCat === cat.id) {
          body += `<div class="tree-new">
            <div class="tree-new-input">
              <input id="newGroupInput" type="text" maxlength="20" placeholder="新分组名称" autocomplete="off" />
              <button type="button" id="newGroupOk">确定</button>
              <button type="button" class="quiet" id="newGroupCancel">取消</button>
            </div>
          </div>`;
        } else {
          body += `<div class="tree-new">
            <button type="button" data-new-group="${cat.id}">＋ 新建分组</button>
          </div>`;
        }
      }
    }

    return `<div class="tree-cat${open ? " open" : ""}" role="none">${head}${body}</div>`;
  }

  function paintTree() {
    const kw = searchQuery.trim();
    const key = kw.toLowerCase();
    if (kw) {
      const matches = matchingCategories(kw);
      if (!matches.length) {
        treeEl.innerHTML = `<div class="empty-state"><b>没有找到匹配的分类或分组</b>换个关键词试试，或点 ✕ 清空搜索</div>`;
        return;
      }
      treeEl.innerHTML = matches.map(cat => {
        const catHit = cat.name.toLowerCase().includes(key);
        const groups = catHit ? cat.groups : cat.groups.filter(g => g.name.toLowerCase().includes(key));
        return renderCat(cat, searchOpen.has(cat.id), groups, kw, true);
      }).join("");
      return;
    }

    const cats = getCategoriesData();
    if (!cats.length) {
      treeEl.innerHTML = `<div class="empty-state"><b>还没有分类</b>请先打开 My Tab 创建分类</div>`;
      return;
    }
    treeEl.innerHTML = cats.map(cat => {
      const open = openCat === cat.id;
      return renderCat(cat, open, open ? cat.groups : [], "", false);
    }).join("");
  }

  function paintSave() {
    if (saved) return;
    if (selected.groupId) {
      saveBtn.textContent = `收藏到「${selected.groupName}」`;
      saveBtn.disabled = false;
    } else {
      saveBtn.textContent = "请选择分组";
      saveBtn.disabled = true;
    }
  }

  function selectTarget(catId, groupId) {
    const cat = getCategoriesData().find(c => c.id === catId);
    const group = cat ? cat.groups.find(g => g.id === groupId) : null;
    selected = {
      catId: cat ? cat.id : "",
      catName: cat ? cat.name : "",
      groupId: group ? group.id : "",
      groupName: group ? group.name : ""
    };
  }

  function initTargets(prefs, existing) {
    const cats = getCategoriesData();
    const findCat = id => cats.find(c => c.id === id) || null;
    const findGroup = (cat, gid) => cat ? cat.groups.find(g => g.id === gid) || null : null;
    const quick = readQuickState();

    let selCat = null;
    let selGroup = null;

    if (existing && existing.cat && existing.group) {
      selCat = findCat(existing.cat.id);
      selGroup = selCat ? findGroup(selCat, existing.group.id) : null;
    }
    if (!selCat && quick && quick.catId) {
      selCat = findCat(quick.catId);
      if (selCat) selGroup = findGroup(selCat, quick.groupId);
    }
    if (!selCat && prefs.defaultCategoryId) {
      selCat = findCat(prefs.defaultCategoryId);
    }
    if (!selCat) selCat = cats[0] || null;
    if (!selGroup && selCat) selGroup = selCat.groups[0] || null;

    selected = {
      catId: selCat ? selCat.id : "",
      catName: selCat ? selCat.name : "",
      groupId: selGroup ? selGroup.id : "",
      groupName: selGroup ? selGroup.name : ""
    };
    openCat = "";   // 分类默认全部折叠
    newGroupCat = "";
    searchQuery = "";
    searchOpen = new Set();
    searchInput.value = "";
    searchClear.hidden = true;
    paintTree();
    paintSave();
  }

  async function createNewGroup(catId, title) {
    const name = String(title || "").trim();
    if (!name) {
      const input = document.getElementById("newGroupInput");
      if (input) input.focus();
      showToast("请输入分组名称", "err");
      return;
    }
    /* 弹窗可能已打开一段时间，先读最新数据，避免用旧快照覆盖其它页面刚做的删除 */
    await loadStorageState();
    if (!Store.findCategory(catId)) {
      showToast("分类已不存在，请重新选择", "err");
      return;
    }
    const group = createGroupInCategory(catId, name);
    if (!group) {
      showToast("新建分组失败，请重试", "err");
      return;
    }
    await Bridge.set(DATA_KEY, JSON.stringify(Store.get()));
    const cat = getCategoriesData().find(c => c.id === catId);
    selected = {
      catId: cat ? cat.id : catId,
      catName: cat ? cat.name : "",
      groupId: group.id,
      groupName: group.title || name
    };
    newGroupCat = "";
    openCat = catId;
    paintTree();
    paintSave();
    showToast(`已新建分组「${group.title || name}」`, "ok");
  }

  /* ---------------- 当前标签页 ---------------- */
  async function applyCurrentTab(tab, prefs) {
    activeTab = tab || null;
    const rawUrl = tab && tab.url ? String(tab.url) : "";
    const tabTitle = tab && tab.title ? String(tab.title) : "";
    tabUrl = rawUrl;
    linkValue = rawUrl;
    urlInput.value = rawUrl;
    hideUrlErr();

    let fallbackTitle = tabTitle;
    if (!fallbackTitle && rawUrl) {
      const u = normalizeLinkUrl(rawUrl);
      if (u) { try { fallbackTitle = Store.titleFromUrl(u); } catch (e) { } }
    }
    if (fallbackTitle) {
      nameInput.value = fallbackTitle;
      autoName = fallbackTitle;
    }
    nameEdited = false;
    renderIconPreview();

    const existing = rawUrl ? findExistingLink(normalizeLinkUrl(rawUrl)) : null;
    initTargets(prefs, existing);
    updateDuplicateNote();

    if (!tab || !rawUrl) return;
    const httpUrl = toHttpUrl(rawUrl);
    if (!httpUrl) return;

    const my = ++seq;
    const data = await getTabFavicon(tab, httpUrl);
    const usable = data ? await isIconUsable(data) : false;
    if (my !== seq) return;
    if (usable) {
      icon = data;
      source = "auto";
      suppressed = false;
      renderIconPreview();
      return;
    }

    /* 浏览器标签页图标拿不到或无效：改为向链接发请求获取图标与标题 */
    try {
      const info = SiteIcon.canFetch()
        ? await SiteIcon.fetchInfo(httpUrl)
        : await SiteIcon.fetchTabInfo(httpUrl);
      if (my !== seq) return;
      applyInfo(info, { auto: true, notify: false });
    } catch (e) { /* 忽略 */ }
  }

  /* ---------------- 事件绑定 ---------------- */
  function bindEvents() {
    /* 图标菜单 */
    iconPrev.addEventListener("click", e => {
      e.stopPropagation();
      iconMenu.hidden = !iconMenu.hidden;
    });
    iconMenu.addEventListener("click", e => {
      e.stopPropagation();
      const btn = e.target.closest("[data-act]");
      if (!btn) return;
      const act = btn.dataset.act;
      if (act === "pick") { iconMenu.hidden = true; iconFile.click(); }
      else if (act === "fetch") fetchIconManually();
      else if (act === "clear") clearIcon();
    });
    iconFile.addEventListener("change", onIconFileChange);

    urlInput.addEventListener("input", () => {
      linkValue = urlInput.value.trim();
      hideUrlErr();
      updateDuplicateNote();
      if (!icon) renderIconPreview();
      scheduleAutoForUrl();
    });

    nameInput.addEventListener("input", () => {
      nameEdited = true;
      if (!icon) renderIconPreview();
    });

    /* 搜索 */
    searchInput.addEventListener("input", () => {
      searchQuery = searchInput.value;
      searchClear.hidden = !searchQuery;
      newGroupCat = "";
      if (searchQuery.trim()) {
        searchOpen = new Set(matchingCategories(searchQuery).map(c => c.id));
      } else {
        searchOpen = new Set();
      }
      paintTree();
    });
    searchClear.addEventListener("click", () => {
      searchInput.value = "";
      searchQuery = "";
      searchOpen = new Set();
      searchClear.hidden = true;
      paintTree();
      searchInput.focus();
    });
    searchInput.addEventListener("keydown", e => {
      if (e.key === "Escape") {
        if (searchQuery) {
          e.preventDefault();
          searchClear.click();
        }
      } else if (e.key === "Enter") {
        const first = treeEl.querySelector(".tree-group");
        if (first) {
          e.preventDefault();
          first.click();
        }
      }
    });

    /* 手风琴树 */
    treeEl.addEventListener("click", e => {
      const head = e.target.closest(".tree-cat-head");
      if (head) {
        const id = head.dataset.cat;
        if (searchQuery.trim()) {
          if (searchOpen.has(id)) searchOpen.delete(id);
          else searchOpen.add(id);
        } else {
          openCat = openCat === id ? "" : id;
          newGroupCat = "";
        }
        paintTree();
        return;
      }

      const groupBtn = e.target.closest(".tree-group");
      if (groupBtn) {
        const catId = groupBtn.dataset.cat;
        const groupId = groupBtn.dataset.group;
        selectTarget(catId, groupId);
        if (searchQuery) {
          searchInput.value = "";
          searchQuery = "";
          searchOpen = new Set();
          searchClear.hidden = true;
        }
        openCat = selected.catId;
        newGroupCat = "";
        paintTree();
        paintSave();
        return;
      }

      const newBtn = e.target.closest("[data-new-group]");
      if (newBtn) {
        newGroupCat = newBtn.dataset.newGroup;
        openCat = newGroupCat;
        paintTree();
        const input = document.getElementById("newGroupInput");
        if (input) setTimeout(() => input.focus(), 20);
        return;
      }

      if (e.target.closest("#newGroupOk")) {
        const input = document.getElementById("newGroupInput");
        createNewGroup(newGroupCat, input ? input.value : "");
        return;
      }

      if (e.target.closest("#newGroupCancel")) {
        newGroupCat = "";
        paintTree();
      }
    });

    treeEl.addEventListener("keydown", e => {
      if (e.target.id !== "newGroupInput") return;
      if (e.key === "Enter") {
        e.preventDefault();
        createNewGroup(newGroupCat, e.target.value);
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        newGroupCat = "";
        paintTree();
      }
    });

    saveBtn.addEventListener("click", saveLink);

    document.addEventListener("click", () => { iconMenu.hidden = true; });
    document.addEventListener("keydown", e => {
      if (e.key === "Escape") {
        if (!iconMenu.hidden) {
          e.preventDefault();
          iconMenu.hidden = true;
          return;
        }
        if (newGroupCat) {
          e.preventDefault();
          newGroupCat = "";
          paintTree();
          return;
        }
        if (searchQuery) {
          e.preventDefault();
          searchClear.click();
          return;
        }
        window.close();
        return;
      }
      if (e.key !== "Enter") return;
      const t = e.target;
      if (!t) return;
      if (/^(?:BUTTON|SELECT|TEXTAREA)$/.test(t.tagName || "")) return;
      if (t.id === "newGroupInput" || t.id === "searchInput") return;
      e.preventDefault();
      if (!saveBtn.disabled) saveBtn.click();
    });
  }

  /* ---------------- 保存 ---------------- */
  async function saveLink() {
    if (saved) return;
    hideUrlErr();

    linkValue = urlInput.value.trim();
    const rawUrl = linkValue;
    const url = normalizeLinkUrl(rawUrl);
    if (!rawUrl || !url) {
      showUrlErr("请填写链接");
      urlInput.focus();
      return;
    }
    if (!selected.catId || !selected.groupId) {
      showToast("请先选择分组", "err");
      return;
    }

    saved = true;
    saveBtn.disabled = true;
    saveBtn.textContent = "收藏中…";
    let done = false;
    try {
      /* 保存前读取最新数据，避免覆盖其它页面同时写入的改动 */
      await loadStorageState();

      if (!Store.findCategory(selected.catId)) {
        showToast("原分类已不存在，请重新选择", "err");
        initTargets(readPrefs(), findExistingLink(linkValue));
        updateDuplicateNote();
        return;
      }
      if (!Store.locateGroup(selected.groupId)) {
        showToast("目标分组已不存在，请重新选择", "err");
        initTargets(readPrefs(), findExistingLink(linkValue));
        updateDuplicateNote();
        return;
      }

      /* 保存前若还没有图标（例如刚输入链接就回车），短暂等待一次自动获取 */
      if (!icon && !suppressed && typeof SiteIcon !== "undefined") {
        const httpUrl = toHttpUrl(url);
        const isTab = httpUrl && comparableUrl(httpUrl) === comparableUrl(tabUrl);
        if (httpUrl && (isTab || SiteIcon.canFetch())) {
          try {
            const info = await Promise.race([
              isTab && !SiteIcon.canFetch()
                ? SiteIcon.refreshTabInfo(httpUrl)
                : SiteIcon.fetchInfo(httpUrl),
              new Promise(resolve => setTimeout(() => resolve(null), 1800))
            ]);
            if (info) applyInfo(info, { auto: true, notify: false });
          } catch (e) { /* 拿不到图标照常收藏 */ }
        }
      }

      /* 获取图标可能等待较久，期间其它页面可能删除了条目：写入前重新读取最新数据，
         避免把旧快照整份写回而丢失 deletedAt / purged 删除标记 */
      await loadStorageState();
      if (!Store.findCategory(selected.catId)) {
        showToast("原分类已不存在，请重新选择", "err");
        initTargets(readPrefs(), findExistingLink(linkValue));
        updateDuplicateNote();
        return;
      }
      if (!Store.locateGroup(selected.groupId)) {
        showToast("目标分组已不存在，请重新选择", "err");
        initTargets(readPrefs(), findExistingLink(linkValue));
        updateDuplicateNote();
        return;
      }

      const finalName = nameInput.value.trim()
        || autoName
        || (() => { try { return Store.titleFromUrl(url); } catch (e) { return "新条目"; } })();
      const added = Store.addLink(selected.groupId, { name: finalName, url, icon });
      if (!added) throw new Error("添加失败，请重试");

      const hit = Store.locateGroup(selected.groupId);
      if (hit && hit.group.collapsed) Store.updateGroup(selected.groupId, { collapsed: false });

      await Bridge.set(DATA_KEY, JSON.stringify(Store.get()));
      await Bridge.set(QUICK_KEY, JSON.stringify({
        catId: selected.catId,
        groupId: selected.groupId,
        pendingSync: feishuConfigured()
      }));

      done = true;
      /* 写入成功后通知后台在工具栏图标上短暂显示绿色 ✓，然后立即收起弹窗 */
      try {
        if (typeof chrome !== "undefined" && chrome.runtime
          && typeof chrome.runtime.sendMessage === "function") {
          chrome.runtime.sendMessage({ type: "mytab:quick-saved" });
        }
      } catch (e) { }
      try { window.close(); } catch (e) { }
    } catch (e) {
      showToast((e && e.message) || "收藏失败，请重试", "err");
    } finally {
      if (!done) {
        saved = false;
        saveBtn.classList.remove("done");
        paintSave();
      }
    }
  }

  /* ---------------- 初始化 ---------------- */
  async function init() {
    let prefs = readPrefs();
    try {
      prefs = await loadStorageState();
    } catch (e) {
      showToast("读取数据失败，请刷新后重试", "err");
    }
    bindEvents();
    if (!storeReady) {
      saveBtn.disabled = true;
      return;
    }
    /* 查询可选网页权限状态，确保已授权时可直接走站点读取图标 / 标题 */
    if (typeof LinkMeta !== "undefined" && typeof LinkMeta.init === "function") {
      try { await LinkMeta.init(); } catch (e) { }
    }
    const tab = await queryActiveTab();
    await applyCurrentTab(tab, prefs);
  }

  init();
})();
