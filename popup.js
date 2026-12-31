/* ============================================================
   popup.js · 工具栏快捷收藏弹窗
   - 读取当前标签页标题 / 链接 / 图标，自动编码图标
   - 选择分类与分组（记住上次位置），支持上传自定义图标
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

  const urlInput = $("urlInput");
  const urlErr = $("urlErr");
  const nameInput = $("nameInput");
  const iconPrev = $("iconPrev");
  const iconStatus = $("iconStatus");
  const fetchIconBtn = $("fetchIconBtn");
  const pickIconBtn = $("pickIconBtn");
  const clearIconBtn = $("clearIconBtn");
  const iconFile = $("iconFile");
  const catSel = $("catSel");
  const groupSel = $("groupSel");
  const newGroupBtn = $("newGroupBtn");
  const newGroupRow = $("newGroupRow");
  const newGroupInput = $("newGroupInput");
  const newGroupOk = $("newGroupOk");
  const newGroupCancel = $("newGroupCancel");
  const dupNote = $("dupNote");
  const msgEl = $("msg");
  const saveBtn = $("saveBtn");
  const openMyTab = $("openMyTab");

  let storeReady = false;
  let icon = "";
  let source = "";          // custom / auto / ""
  let autoName = "";
  let nameEdited = false;
  let tabUrl = "";
  let seq = 0;
  let autoTimer = 0;
  let saved = false;
  let suppressed = false;

  /* ---------------- 工具 ---------------- */
  function showMsg(text, kind) {
    if (!msgEl) return;
    msgEl.textContent = text || "";
    msgEl.className = "msg" + (kind ? " " + kind : "");
    msgEl.hidden = !text;
  }
  function hideMsg() {
    if (!msgEl) return;
    msgEl.textContent = "";
    msgEl.hidden = true;
  }
  function setStatus(text, kind) {
    if (!iconStatus) return;
    iconStatus.textContent = text;
    iconStatus.className = "iconstatus" + (kind ? " " + kind : "");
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
    try { return new URL(url).hostname.replace(/^www\./, ""); } catch (e) { return ""; }
  }
  function liveGroups(cat) {
    const out = [];
    if (!cat) return out;
    (cat.columns || []).forEach(col => {
      (col.groups || []).forEach(g => {
        if (g && !softDeleted(g)) out.push(g);
      });
    });
    return out;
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

  /* ---------------- 图标 ---------------- */
  function renderPreview() {
    if (!iconPrev) return;
    if (icon) {
      iconPrev.classList.add("has-icon");
      iconPrev.innerHTML = `<img alt="" draggable="false" src="${esc(icon)}" />`;
      if (clearIconBtn) clearIconBtn.hidden = false;
    } else {
      iconPrev.classList.remove("has-icon");
      const name = String((nameInput && nameInput.value) || "").trim();
      const host = hostOf(normalizeLinkUrl(urlInput.value));
      iconPrev.textContent = initial(name || host || "链");
      if (clearIconBtn) clearIconBtn.hidden = true;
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
      if (!icon) renderPreview();
    }
    autoName = next;
    return true;
  }

  function applyInfo(info, auto) {
    if (!info) return false;
    const data = String(info.icon || "");
    const named = applyAutoName(info.title);
    if (auto && source === "custom") {
      if (named) setStatus("已自动获取名称，保留自定义图标", "ok");
      return named;
    }
    const nameLabel = named ? "图标和名称" : "图标";
    if (!data) {
      setStatus(icon
        ? "未找到新图标，保留当前图标"
        : (named ? "已获取名称，未找到图标，可上传自定义图标" : "未找到图标，可上传自定义图标"),
      "warn");
      return named;
    }
    icon = data;
    source = "auto";
    suppressed = false;
    renderPreview();
    setStatus((auto ? "已自动获取" : "已获取") + nameLabel, "ok");
    return true;
  }

  async function encodeTabFavicon(favUrl) {
    const raw = String(favUrl || "").trim();
    if (!raw) return "";
    if (/^data:image\//i.test(raw)) return Store.normalizeIcon(raw);
    if (!/^https?:\/\//i.test(raw)) return "";
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 2500);
    try {
      const res = await fetch(raw, { credentials: "include", signal: ctrl.signal });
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

  /* ---------------- 目标分类 / 分组 ---------------- */
  function fillCategories(selectedCatId) {
    const cats = Store.categories();
    if (!cats.length) {
      catSel.innerHTML = `<option value="">暂无分类</option>`;
      catSel.disabled = true;
      return;
    }
    catSel.disabled = false;
    catSel.innerHTML = cats.map(c =>
      `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join("");
    if (selectedCatId && cats.some(c => c.id === selectedCatId)) {
      catSel.value = selectedCatId;
    } else {
      catSel.selectedIndex = 0;
    }
  }

  function fillGroups(catId, selectedGroupId) {
    const cat = Store.findCategory(catId);
    const groups = liveGroups(cat);
    if (!groups.length) {
      groupSel.innerHTML = `<option value="__auto__">暂无分组（保存时新建「快捷收藏」）</option>`;
      groupSel.value = "__auto__";
      return;
    }
    groupSel.innerHTML = groups.map(g =>
      `<option value="${esc(g.id)}">${esc(g.title)}</option>`).join("");
    if (selectedGroupId && groups.some(g => g.id === selectedGroupId)) {
      groupSel.value = selectedGroupId;
    } else {
      groupSel.selectedIndex = 0;
    }
  }

  function initTargets(prefs, existing) {
    const quick = readQuickState();
    let catId = "";
    let groupId = "";
    if (existing && existing.cat && existing.group) {
      catId = existing.cat.id;
      groupId = existing.group.id;
    } else if (quick && quick.catId && Store.findCategory(quick.catId)) {
      catId = quick.catId;
      groupId = quick.groupId || "";
    } else if (prefs.defaultCategoryId && Store.findCategory(prefs.defaultCategoryId)) {
      catId = prefs.defaultCategoryId;
    } else {
      const cats = Store.categories();
      catId = cats[0] ? cats[0].id : "";
    }
    fillCategories(catId);
    fillGroups(catSel.value, groupId);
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

  function updateDuplicateNote() {
    if (!dupNote) return;
    const url = normalizeLinkUrl(urlInput.value);
    const found = url ? findExistingLink(url) : null;
    if (found) {
      dupNote.hidden = false;
      dupNote.textContent = `该链接已收藏在「${found.cat.name} / ${found.group.title}」中`;
    } else {
      dupNote.hidden = true;
      dupNote.textContent = "";
    }
  }

  /* ---------------- 当前标签页 ---------------- */
  async function applyCurrentTab(tab, prefs) {
    const rawUrl = tab && tab.url ? String(tab.url) : "";
    const tabTitle = tab && tab.title ? String(tab.title) : "";
    tabUrl = rawUrl;

    if (rawUrl) {
      urlInput.value = rawUrl;
      let fallbackTitle = tabTitle;
      if (!fallbackTitle) {
        const u = normalizeLinkUrl(rawUrl);
        if (u) { try { fallbackTitle = Store.titleFromUrl(u); } catch (e) { } }
      }
      nameInput.value = fallbackTitle || "";
      autoName = fallbackTitle || "";
    }
    nameEdited = false;
    if (!icon) renderPreview();

    const existing = rawUrl ? findExistingLink(normalizeLinkUrl(rawUrl)) : null;
    initTargets(prefs, existing);
    updateDuplicateNote();

    if (!tab) {
      setStatus("请输入链接，或点击「获取图标」");
      return;
    }
    if (!rawUrl) {
      setStatus("无法读取当前标签页，请手动填写链接");
      return;
    }
    const httpUrl = toHttpUrl(rawUrl);
    if (!httpUrl) {
      setStatus("当前页面不支持自动获取图标和名称");
      return;
    }

    setStatus("正在获取当前标签页图标…", "busy");
    const my = ++seq;
    let data = "";
    if (tab.favIconUrl) data = await encodeTabFavicon(tab.favIconUrl);
    if (my !== seq) return;
    if (data) {
      icon = data;
      source = "auto";
      suppressed = false;
      renderPreview();
      setStatus("已获取当前标签页图标", "ok");
      return;
    }

    setStatus("正在获取图标和名称…", "busy");
    try {
      const info = await SiteIcon.fetchTabInfo(httpUrl);
      if (my !== seq) return;
      applyInfo(info, true);
    } catch (e) {
      if (my === seq) setStatus("未找到图标，可上传自定义图标", "warn");
    }
  }

  /* ---------------- 事件绑定 ---------------- */
  function bindEvents() {
    openMyTab.addEventListener("click", () => {
      try {
        if (typeof chrome !== "undefined" && chrome.tabs && chrome.tabs.create && chrome.runtime) {
          chrome.tabs.create({ url: chrome.runtime.getURL("newtab.html") });
          window.close();
          return;
        }
      } catch (e) { }
      window.open("newtab.html", "_blank");
    });

    catSel.addEventListener("change", () => {
      fillGroups(catSel.value, "");
      updateDuplicateNote();
    });

    groupSel.addEventListener("change", () => {
      hideMsg();
    });

    newGroupBtn.addEventListener("click", () => {
      newGroupRow.hidden = false;
      newGroupInput.value = "";
      newGroupInput.focus();
    });
    newGroupCancel.addEventListener("click", hideNewGroup);
    newGroupOk.addEventListener("click", createNewGroup);
    newGroupInput.addEventListener("keydown", e => {
      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        createNewGroup();
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        hideNewGroup();
      }
    });

    nameInput.addEventListener("input", () => {
      nameEdited = true;
      if (!icon) renderPreview();
    });

    urlInput.addEventListener("input", () => {
      urlErr.hidden = true;
      urlInput.classList.remove("invalid");
      hideMsg();
      suppressed = false;
      updateDuplicateNote();
      if (!icon) renderPreview();
      scheduleAutoForUrl();
    });

    fetchIconBtn.addEventListener("click", fetchIconManually);
    pickIconBtn.addEventListener("click", () => iconFile.click());
    iconFile.addEventListener("change", onIconFileChange);
    clearIconBtn.addEventListener("click", () => {
      clearTimeout(autoTimer);
      autoTimer = 0;
      seq++;
      icon = "";
      source = "";
      suppressed = true;
      renderPreview();
      setStatus("已清除图标，可点击「获取图标」或上传自定义图标");
    });

    saveBtn.addEventListener("click", saveLink);

    document.addEventListener("keydown", e => {
      if (e.key === "Escape") {
        if (!newGroupRow.hidden) {
          e.preventDefault();
          hideNewGroup();
        } else {
          window.close();
        }
        return;
      }
      if (e.key !== "Enter") return;
      const t = e.target;
      if (t && /^(?:BUTTON|SELECT|TEXTAREA)$/.test(t.tagName || "")) return;
      e.preventDefault();
      if (!saveBtn.disabled) saveBtn.click();
    });
  }

  function hideNewGroup() {
    newGroupRow.hidden = true;
    newGroupInput.value = "";
  }

  async function createNewGroup() {
    const catId = catSel.value;
    if (!catId) {
      showMsg("请先选择分类", "err");
      return;
    }
    const title = newGroupInput.value.trim() || "新分组";
    const group = createGroupInCategory(catId, title);
    if (!group) {
      showMsg("新建分组失败，请重试", "err");
      return;
    }
    await Bridge.set(DATA_KEY, JSON.stringify(Store.get()));
    hideNewGroup();
    fillGroups(catId, group.id);
    showMsg(`已新建分组「${title}」`, "ok");
  }

  function scheduleAutoForUrl() {
    clearTimeout(autoTimer);
    autoTimer = 0;
    const my = ++seq;
    if (source === "auto") {
      icon = "";
      source = "";
      renderPreview();
    }
    const httpUrl = toHttpUrl(urlInput.value);
    if (!httpUrl) {
      setStatus("输入链接后自动获取图标和名称");
      return;
    }
    if (typeof SiteIcon === "undefined") {
      setStatus("可点击「获取图标」重新获取");
      return;
    }
    const isTab = comparableUrl(httpUrl) === comparableUrl(tabUrl);
    const canNet = SiteIcon.canFetch() || isTab;
    if (!canNet) {
      setStatus("可点击「获取图标」重新获取");
      return;
    }
    const customOnly = source === "custom";
    if (!customOnly) setStatus("正在获取图标和名称…", "busy");
    autoTimer = setTimeout(async () => {
      autoTimer = 0;
      if (my !== seq) return;
      try {
        let info;
        if (isTab && !SiteIcon.canFetch()) info = await SiteIcon.refreshTabInfo(httpUrl);
        else info = await SiteIcon.fetchInfo(httpUrl);
        if (my !== seq) return;
        applyInfo(info, true);
      } catch (e) {
        if (my === seq) setStatus("图标获取失败，可上传自定义图标", "warn");
      }
    }, AUTO_DELAY);
  }

  async function fetchIconManually() {
    clearTimeout(autoTimer);
    autoTimer = 0;
    const httpUrl = toHttpUrl(urlInput.value);
    if (!httpUrl) {
      setStatus("请先输入有效链接", "warn");
      return;
    }
    const my = ++seq;
    const customOnly = source === "custom";
    if (!customOnly) setStatus("正在获取图标和名称…", "busy");
    try {
      if (typeof SiteIcon === "undefined") {
        setStatus("当前环境不支持自动获取图标", "warn");
        return;
      }
      const isTab = comparableUrl(httpUrl) === comparableUrl(tabUrl);
      let info;
      if (isTab) {
        info = SiteIcon.canFetch()
          ? await SiteIcon.refreshInfo(httpUrl)
          : await SiteIcon.refreshTabInfo(httpUrl);
      } else {
        const granted = await SiteIcon.ensurePermission();
        if (my !== seq) return;
        if (!granted) {
          setStatus("未授权读取网页，无法自动获取图标和名称", "warn");
          return;
        }
        info = await SiteIcon.refreshInfo(httpUrl);
      }
      if (my !== seq) return;
      applyInfo(info, false);
    } catch (e) {
      if (my === seq) setStatus("图标获取失败，可上传自定义图标", "warn");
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
    setStatus("正在处理图标…", "busy");
    try {
      if (typeof SiteIcon === "undefined") throw new Error("当前环境不支持图标上传");
      const data = await SiteIcon.encodeFile(file);
      if (my !== seq) return;
      icon = data;
      source = "custom";
      suppressed = false;
      renderPreview();
      setStatus("已使用自定义图标", "ok");
    } catch (e) {
      if (my === seq) setStatus("自定义图标处理失败", "warn");
      showMsg((e && e.message) || "图标处理失败", "err");
    } finally {
      saveBtn.disabled = false;
    }
  }

  /* ---------------- 保存 ---------------- */
  async function saveLink() {
    if (saved) return;
    clearTimeout(autoTimer);
    autoTimer = 0;
    seq++;
    hideMsg();
    urlErr.hidden = true;
    urlInput.classList.remove("invalid");

    const rawUrl = urlInput.value.trim();
    if (!rawUrl || rawUrl === "#") {
      urlErr.textContent = "请填写链接";
      urlErr.hidden = false;
      urlInput.classList.add("invalid");
      urlInput.focus();
      return;
    }
    const url = normalizeLinkUrl(rawUrl);
    if (!url) {
      urlErr.textContent = "请填写有效链接";
      urlErr.hidden = false;
      urlInput.classList.add("invalid");
      urlInput.focus();
      return;
    }

    let catId = catSel.value;
    let groupId = groupSel.value;
    if (!catId) {
      showMsg("请选择分类", "err");
      return;
    }

    saved = true;
    saveBtn.disabled = true;
    saveBtn.textContent = "收藏中…";
    let done = false;
    try {
      /* 保存前重新读取最新数据，避免覆盖其它页面同时写入的改动 */
      await loadStorageState();

      if (!Store.findCategory(catId)) {
        const cats = Store.categories();
        catId = cats[0] ? cats[0].id : "";
        fillCategories(catId);
        fillGroups(catId, "");
        showMsg("原分类已不存在，请重新选择目标分组", "err");
        return;
      }

      if (groupId === "__auto__") {
        const g = createGroupInCategory(catId, "快捷收藏");
        if (!g) throw new Error("无法创建分组");
        groupId = g.id;
        fillGroups(catId, groupId);
      } else if (!groupId) {
        showMsg("请选择目标分组", "err");
        return;
      } else if (!Store.locateGroup(groupId)) {
        fillCategories(catId);
        fillGroups(catId, "");
        showMsg("目标分组已不存在，请重新选择", "err");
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
            if (info) applyInfo(info, true);
          } catch (e) { /* 拿不到图标时照常收藏 */ }
        }
      }

      const finalName = nameInput.value.trim()
        || autoName
        || (() => { try { return Store.titleFromUrl(url); } catch (e) { return "新条目"; } })();
      const added = Store.addLink(groupId, { name: finalName, url, icon });
      if (!added) throw new Error("添加失败，请重试");

      const hit = Store.locateGroup(groupId);
      if (hit && hit.group.collapsed) Store.updateGroup(groupId, { collapsed: false });

      await Bridge.set(DATA_KEY, JSON.stringify(Store.get()));
      await Bridge.set(QUICK_KEY, JSON.stringify({
        catId,
        groupId,
        pendingSync: feishuConfigured()
      }));

      done = true;
      saveBtn.textContent = "已收藏 ✓";
      const where = hit ? `${hit.cat.name} / ${hit.group.title}` : "";
      showMsg(where ? `已收藏到「${where}」` : "已收藏", "ok");
      setTimeout(() => {
        try { window.close(); } catch (e) { }
      }, 550);
    } catch (e) {
      showMsg((e && e.message) || "收藏失败，请重试", "err");
    } finally {
      if (!done) {
        saved = false;
        saveBtn.disabled = false;
        saveBtn.textContent = "收藏";
      }
    }
  }

  /* ---------------- 初始化 ---------------- */
  async function init() {
    let prefs = readPrefs();
    try {
      prefs = await loadStorageState();
    } catch (e) {
      showMsg("读取数据失败，请刷新后重试", "err");
    }
    bindEvents();
    if (!storeReady) return;
    const tab = await queryActiveTab();
    await applyCurrentTab(tab, prefs);
  }

  init();
})();
