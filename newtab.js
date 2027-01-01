
/* ===================== 工具 ===================== */
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
));

let toastTimer;
function toast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 1600);
}

const randomTone = () => Store.TONES[Math.floor(Math.random() * Store.TONES.length)];
const root = document.documentElement;

/* 软删：deletedAt 非 0 表示已删除，界面按此隐藏（数据仍保留给同步） */
const softDeleted = e => !!(e && Number(e.deletedAt) > 0);

/* ===================== 设置持久化 ===================== */
const PREF_KEY = "mytab.prefs.v1";
const QUICK_KEY = "mytab.quick.v1";
const HISTORY_KEY = "mytab.searchHistory.v1";
const HISTORY_LIMIT_MIN = 1;
const HISTORY_LIMIT_MAX = 50;
const PRESETS = [
  { name: "纯白", value: "#ffffff" },
  { name: "云白", value: "#f7f9fc" },
  { name: "雾蓝", value: "#eef4fb" },
  { name: "海蓝", value: "#e8f0f9" },
  { name: "星蓝", value: "#e2ebf7" },
  { name: "灰蓝", value: "#dfe6ee" },
  { name: "远山", value: "#d6dee8" },
  { name: "暮山", value: "#cbd5e1" }
];

const DEFAULTS = {
  colw: 220, gap: 16,
  maxCols: 5,
  blkAlpha: 100,
  railCollapsed: false,
  bgIndex: 4, bgValue: "", bgCustom: false,
  scrim: 0,
  engine: "google",
  searchHistoryEnabled: true,
  searchHistoryLimit: 10,
  searchMatchEnabled: true,
  defaultCategoryId: "",
  secOpen: {},
  fsLastSync: 0,
  fsDocLink: "",
  updateLastCheck: 0,
  updateLatestVersion: "",
  updateLatestTag: "",
  updateLatestUrl: "",
  updateLatestDate: "",
  updateLastManualCheck: 0,
  dirPromptSeen: false
};

let prefs = { ...DEFAULTS };

/* 自定义背景：缩略图（data URL）单独存一个键，启动时同步可用；
   高清原图由 IndexedDB 异步恢复后无缝替换 */
const BG_THUMB_KEY = "mytab.bgthumb";
let bgThumb = "";      // 缩略图 data URL
let bgBlobUrl = "";    // 运行时高清背景 objectURL

function loadPrefs() {
  try {
    const raw = (typeof Bridge !== "undefined")
      ? Bridge.get(PREF_KEY)
      : localStorage.getItem(PREF_KEY);
    if (raw) prefs = { ...DEFAULTS, ...JSON.parse(raw) };
  } catch (e) { }
  /* 旧版深色预设被移除后，保存的索引可能越界，回退到默认背景 */
  if (!Number.isInteger(prefs.bgIndex) || prefs.bgIndex < 0 || prefs.bgIndex >= PRESETS.length) {
    prefs.bgIndex = DEFAULTS.bgIndex;
  }
  /* 独立拷贝分区折叠状态，避免修改 DEFAULTS 里的共享对象 */
  prefs.secOpen = (prefs.secOpen && typeof prefs.secOpen === "object")
    ? { ...prefs.secOpen } : {};
  /* 可配置的列数上限：1 ~ 10（硬上限见 Store.MAX_COLUMNS） */
  const maxCols = Math.round(Number(prefs.maxCols));
  prefs.maxCols = Number.isFinite(maxCols)
    ? Math.max(1, Math.min(Store.MAX_COLUMNS, maxCols))
    : DEFAULTS.maxCols;
  const historyLimit = Math.round(Number(prefs.searchHistoryLimit));
  prefs.searchHistoryLimit = Number.isFinite(historyLimit)
    ? Math.max(HISTORY_LIMIT_MIN, Math.min(HISTORY_LIMIT_MAX, historyLimit))
    : DEFAULTS.searchHistoryLimit;
  prefs.searchHistoryEnabled = prefs.searchHistoryEnabled !== false;
  prefs.searchMatchEnabled = prefs.searchMatchEnabled !== false;
}
function savePrefs() {
  const json = JSON.stringify(prefs);
  try {
    if (typeof Bridge !== "undefined") Bridge.set(PREF_KEY, json);
    else localStorage.setItem(PREF_KEY, json);
  } catch (e) { }
}

/* ===================== 搜索历史 ===================== */
let searchHistory = [];

function normalizeHistory(list) {
  const out = [];
  const seen = new Set();
  (Array.isArray(list) ? list : []).forEach(item => {
    if (typeof item !== "string") return;
    const text = item.trim();
    if (!text || seen.has(text)) return;
    seen.add(text);
    out.push(text);
  });
  return out;
}

function loadSearchHistory() {
  try {
    const raw = (typeof Bridge !== "undefined")
      ? Bridge.get(HISTORY_KEY)
      : localStorage.getItem(HISTORY_KEY);
    searchHistory = raw ? normalizeHistory(JSON.parse(raw)) : [];
  } catch (e) {
    searchHistory = [];
  }
  const limit = prefs.searchHistoryLimit || DEFAULTS.searchHistoryLimit;
  if (searchHistory.length > limit) searchHistory = searchHistory.slice(0, limit);
}

function saveSearchHistory() {
  const json = JSON.stringify(searchHistory);
  try {
    if (typeof Bridge !== "undefined") Bridge.set(HISTORY_KEY, json);
    else localStorage.setItem(HISTORY_KEY, json);
  } catch (e) { }
}

function trimSearchHistory() {
  const limit = prefs.searchHistoryLimit || DEFAULTS.searchHistoryLimit;
  if (searchHistory.length <= limit) return false;
  searchHistory = searchHistory.slice(0, limit);
  return true;
}

function addSearchHistory(query) {
  if (!prefs.searchHistoryEnabled) return;
  const text = String(query || "").trim();
  if (!text) return;
  searchHistory = [text, ...searchHistory.filter(item => item !== text)];
  trimSearchHistory();
  saveSearchHistory();
  renderSearchHistory();
}

function clearSearchHistory() {
  searchHistory = [];
  saveSearchHistory();
  closeSearchHistory();
}

function syncHistorySettings() {
  const sw = document.getElementById("sHistoryEnabled");
  const label = document.getElementById("vHistoryEnabled");
  const range = document.getElementById("sHistoryLimit");
  const value = document.getElementById("vHistoryLimit");
  const limitRow = document.getElementById("historyLimitRow");
  if (sw) {
    sw.classList.toggle("on", !!prefs.searchHistoryEnabled);
    sw.setAttribute("aria-checked", String(!!prefs.searchHistoryEnabled));
  }
  if (label) label.textContent = prefs.searchHistoryEnabled ? "开启" : "关闭";
  if (limitRow) {
    limitRow.classList.toggle("disabled", !prefs.searchHistoryEnabled);
    limitRow.setAttribute("aria-disabled", String(!prefs.searchHistoryEnabled));
  }
  if (range) {
    range.min = String(HISTORY_LIMIT_MIN);
    range.max = String(HISTORY_LIMIT_MAX);
    range.value = String(prefs.searchHistoryLimit);
    range.disabled = !prefs.searchHistoryEnabled;
  }
  if (value) value.textContent = prefs.searchHistoryLimit + " 条";
}

function syncMatchSettings() {
  const sw = document.getElementById("sMatchEnabled");
  const label = document.getElementById("vMatchEnabled");
  if (sw) {
    sw.classList.toggle("on", !!prefs.searchMatchEnabled);
    sw.setAttribute("aria-checked", String(!!prefs.searchMatchEnabled));
  }
  if (label) label.textContent = prefs.searchMatchEnabled ? "开启" : "关闭";
}

/* ===================== 设置分区折叠 ===================== */
/* 默认展开常用外观设置，背景 / 书签 / 飞书 / 数据默认收起，控制面板高度 */
const SEC_DEFAULT_OPEN = {
  layout: true, search: false,
  bg: false, bookmarks: false,
  feishu: false, data: false,
  about: true
};

function initSections() {
  document.querySelectorAll(".dbody > .sec").forEach(sec => {
    const key = sec.dataset.sec;
    const head = sec.querySelector("h4");
    if (!key || !head) return;

    /* 标题之后的内容包进可折叠容器 */
    if (!sec.querySelector(":scope > .secBody")) {
      const body = document.createElement("div");
      body.className = "secBody";
      let node = head.nextSibling;
      while (node) {
        const next = node.nextSibling;
        body.appendChild(node);
        node = next;
      }
      sec.appendChild(body);
    }

    /* 折叠箭头 */
    if (!head.querySelector(".secChev")) {
      head.insertAdjacentHTML("beforeend",
        `<span class="secChev" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" ` +
        `stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">` +
        `<path d="m6 9 6 6 6-6"/></svg></span>`);
    }

    const saved = prefs.secOpen && key in prefs.secOpen ? !!prefs.secOpen[key] : null;
    const open = saved === null ? SEC_DEFAULT_OPEN[key] !== false : saved;
    sec.classList.toggle("collapsed", !open);
    head.setAttribute("role", "button");
    head.setAttribute("tabindex", "0");
    head.setAttribute("aria-expanded", String(open));

    const toggle = () => {
      const willOpen = sec.classList.contains("collapsed");
      sec.classList.toggle("collapsed", !willOpen);
      head.setAttribute("aria-expanded", String(willOpen));
      if (!prefs.secOpen) prefs.secOpen = {};
      prefs.secOpen[key] = willOpen;
      savePrefs();
    };
    head.addEventListener("click", toggle);
    head.addEventListener("keydown", e => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); }
    });
  });
}

/* ===================== 关于 · 版本检查与弱提示 ===================== */
/* 自动检查每天最多一次；发现新版本只在设置按钮 / 关于标题上点一个小圆点，
   并在关于区显示轻量文字，不弹窗、不 toast、不自动打开设置 */
const aboutVersionEl = document.getElementById("aboutVersion");
const fabSettingsEl = document.getElementById("fab");
const btnCoffeeEl = document.getElementById("btnCoffee");
const aboutMoreBtn = document.getElementById("btnAboutMore");
const aboutMenuEl = document.getElementById("aboutMenu");
const aboutReleaseLink = document.getElementById("aboutReleaseLink");
const aboutStatusEl = document.getElementById("aboutStatus");
const updateStatusEl = document.getElementById("updateStatus");
const updateActionsEl = document.getElementById("updateActions");
const btnCheckUpdate = document.getElementById("btnCheckUpdate");
const btnCheckUpdateLabel = document.getElementById("btnCheckUpdateLabel");
const btnUpgrade = document.getElementById("btnUpgrade");
const updateNotesLink = document.getElementById("updateNotesLink");
const UPDATE_RELEASES_URL = "https://github.com/anthonyzhao-4926/my_tab/releases";
const UPDATE_CHECK_INTERVAL = 24 * 60 * 60 * 1000;
const UPDATE_AUTO_DELAY = 1600;
const UPDATE_MANUAL_COOLDOWN = 30 * 1000;
const UPDATE_LOCK_NAME = "mytab.update-check.v1";

let updateChecking = false;
let updateUpgrading = false;

function appVersion() {
  const v = (typeof Updater !== "undefined" && Updater.currentVersion)
    ? Updater.currentVersion() : "";
  if (v) return v;
  return aboutVersionEl ? aboutVersionEl.textContent.replace(/^v/i, "").trim() : "";
}

/* 关于区显示扩展清单里的真实版本号；普通网页预览时保留 HTML 默认文本 */
function applyAboutVersion() {
  const v = appVersion();
  if (aboutVersionEl && v) aboutVersionEl.textContent = "v" + v;
}

function hasNewerVersion() {
  if (typeof Updater === "undefined") return false;
  const current = appVersion();
  const latest = prefs.updateLatestVersion || "";
  return !!latest && !!current && Updater.compareVersions(latest, current) > 0;
}

function setUpdateStatus(text, kind) {
  if (!updateStatusEl) return;
  updateStatusEl.textContent = text || "";
  updateStatusEl.className = "updateStatus" + (kind ? " " + kind : "");
  if (aboutStatusEl) aboutStatusEl.hidden = !text;
}

function syncCheckButton() {
  if (!btnCheckUpdate) return;
  const busy = updateChecking;
  btnCheckUpdate.disabled = busy || updateUpgrading;
  btnCheckUpdate.classList.toggle("busy", busy);
  if (btnCheckUpdateLabel) btnCheckUpdateLabel.textContent = busy ? "检查中…" : "检查更新";
}

function closeAboutMenu() {
  if (!aboutMenuEl || aboutMenuEl.hidden) return false;
  aboutMenuEl.hidden = true;
  if (aboutMoreBtn) aboutMoreBtn.setAttribute("aria-expanded", "false");
  return true;
}

function openAboutMenu() {
  if (!aboutMenuEl || !aboutMoreBtn) return;
  aboutMenuEl.classList.remove("up");
  aboutMenuEl.hidden = false;
  aboutMoreBtn.setAttribute("aria-expanded", "true");
  const rect = aboutMenuEl.getBoundingClientRect();
  const dbody = document.querySelector(".dbody");
  const bodyBottom = dbody ? dbody.getBoundingClientRect().bottom : window.innerHeight;
  const limit = Math.min(window.innerHeight, bodyBottom);
  if (rect.bottom > limit - 8) aboutMenuEl.classList.add("up");
}

function renderUpdateIndicator() {
  const current = appVersion();
  if (aboutVersionEl && current) aboutVersionEl.textContent = "v" + current;
  const latest = prefs.updateLatestVersion || "";
  const newer = hasNewerVersion();
  const verLabel = newer ? "v" + latest : "";

  if (aboutVersionEl) {
    aboutVersionEl.classList.toggle("has-update", newer);
    aboutVersionEl.title = newer ? `发现新版本 ${verLabel}` : "";
  }
  if (fabSettingsEl) {
    fabSettingsEl.classList.toggle("has-update", newer);
    fabSettingsEl.title = newer ? `设置 · 发现新版本 ${verLabel}` : "设置";
  }
  if (updateActionsEl) updateActionsEl.hidden = !newer;
  if (updateNotesLink) {
    updateNotesLink.href = newer && prefs.updateLatestUrl
      ? prefs.updateLatestUrl : UPDATE_RELEASES_URL;
    updateNotesLink.textContent = newer
      ? `查看 v${latest} 更新说明 ↗` : "查看版本记录 ↗";
  }
  if (btnUpgrade && !updateUpgrading) {
    btnUpgrade.disabled = !newer;
    btnUpgrade.textContent = "一键升级";
  }
  syncCheckButton();
}

function saveUpdateInfo(rel) {
  prefs.updateLastCheck = Date.now();
  if (rel) {
    prefs.updateLatestVersion = rel.version || "";
    prefs.updateLatestTag = rel.tag || rel.version || "";
    prefs.updateLatestUrl = rel.url || "";
    prefs.updateLatestDate = rel.publishedAt || "";
  }
  savePrefs();
}

async function runWithUpdateLock(task) {
  if (typeof navigator !== "undefined" && navigator.locks &&
    typeof navigator.locks.request === "function") {
    let ran = false;
    try {
      await navigator.locks.request(UPDATE_LOCK_NAME, { ifAvailable: true }, async lock => {
        if (!lock) return;
        ran = true;
        await task();
      });
      return ran;
    } catch (e) {
      if (ran) return true;
    }
  }
  await task();
  return true;
}

async function checkForUpdate({ manual = false } = {}) {
  if (updateChecking || updateUpgrading) return;
  if (typeof Updater === "undefined") {
    if (manual) setUpdateStatus("更新模块未加载", "err");
    return;
  }
  if (manual) {
    const lastManual = Number(prefs.updateLastManualCheck) || 0;
    const remain = UPDATE_MANUAL_COOLDOWN - (Date.now() - lastManual);
    if (remain > 0) {
      setUpdateStatus(`检查太频繁，请 ${Math.ceil(remain / 1000)} 秒后再试`, "busy");
      return;
    }
  }
  updateChecking = true;
  syncCheckButton();
  const task = async () => {
    if (manual) {
      prefs.updateLastManualCheck = Date.now();
      savePrefs();
      setUpdateStatus("正在检查最新版本…", "busy");
    }
    try {
      const rel = await Updater.checkLatest();
      saveUpdateInfo(rel);
      renderUpdateIndicator();
      if (hasNewerVersion()) {
        setUpdateStatus(`发现新版本 v${rel.version}，可一键升级`, "new");
      } else if (manual) {
        setUpdateStatus("", "");
      } else if (updateStatusEl &&
        (updateStatusEl.classList.contains("new") || updateStatusEl.classList.contains("busy"))) {
        setUpdateStatus("", "");
      }
    } catch (err) {
      /* 自动检查失败保持静默；记录本次尝试时间，避免每次打开新标签页都请求 */
      prefs.updateLastCheck = Date.now();
      savePrefs();
      if (manual) {
        const msg = (err && err.message) ? err.message : "网络异常";
        setUpdateStatus("检查更新失败：" + msg, "err");
      }
    }
  };
  try {
    const ran = await runWithUpdateLock(task);
    if (!ran && manual) {
      setUpdateStatus("其他标签页正在检查更新，请稍候", "busy");
    }
  } finally {
    updateChecking = false;
    syncCheckButton();
  }
}

function setUpgradeBusy(busy) {
  updateUpgrading = busy;
  if (btnUpgrade) {
    btnUpgrade.disabled = busy || !hasNewerVersion();
    if (!busy) btnUpgrade.textContent = "一键升级";
  }
  syncCheckButton();
}

async function startUpgrade() {
  if (updateUpgrading || updateChecking) return;
  if (typeof Updater === "undefined" || !hasNewerVersion()) return;
  const version = prefs.updateLatestVersion || "";
  const tag = prefs.updateLatestTag || version;
  if (!tag) {
    setUpdateStatus("缺少版本信息，请重新检查更新", "err");
    return;
  }
  setUpgradeBusy(true);
  if (btnUpgrade) btnUpgrade.textContent = "升级中…";
  try {
    const res = await Updater.upgrade({
      tag,
      version,
      onStatus: (text, kind) => setUpdateStatus(text, kind || "busy")
    });
    setUpdateStatus(`已更新到 v${res.version}，正在重新加载扩展…`, "ok");
    if (btnUpgrade) btnUpgrade.textContent = "正在重新加载…";
    setTimeout(() => {
      if (Updater.reloadExtension()) return;
      updateUpgrading = false;
      setUpgradeBusy(false);
      renderUpdateIndicator();
      setUpdateStatus("文件已更新，请在扩展管理页重新加载 My Tab", "ok");
    }, 700);
  } catch (err) {
    updateUpgrading = false;
    setUpgradeBusy(false);
    renderUpdateIndicator();
    const cancelled = err && err.code === "CANCELLED";
    setUpdateStatus((err && err.message) || "升级失败", cancelled ? "" : "err");
  }
}

function initUpdateUI() {
  applyAboutVersion();
  renderUpdateIndicator();
  if (btnCoffeeEl) btnCoffeeEl.onclick = openCoffeeDialog;
  if (aboutMoreBtn && aboutMenuEl) {
    aboutMoreBtn.onclick = (e) => {
      e.stopPropagation();
      if (aboutMenuEl.hidden) openAboutMenu();
      else closeAboutMenu();
    };
    aboutMenuEl.addEventListener("click", (e) => e.stopPropagation());
    document.addEventListener("pointerdown", (e) => {
      if (aboutMenuEl.hidden) return;
      if (aboutMenuEl.contains(e.target) || aboutMoreBtn.contains(e.target)) return;
      closeAboutMenu();
    });
  }
  if (aboutReleaseLink) aboutReleaseLink.addEventListener("click", closeAboutMenu);
  if (btnCheckUpdate) {
    btnCheckUpdate.onclick = () => {
      closeAboutMenu();
      checkForUpdate({ manual: true });
    };
  }
  if (btnUpgrade) btnUpgrade.onclick = startUpgrade;
  if (hasNewerVersion()) {
    setUpdateStatus(`发现新版本 v${prefs.updateLatestVersion}，可一键升级`, "new");
  }
  const last = Number(prefs.updateLastCheck) || 0;
  if (Date.now() - last < UPDATE_CHECK_INTERVAL) return;
  setTimeout(() => {
    if (updateChecking || updateUpgrading) return;
    checkForUpdate({ manual: false });
  }, UPDATE_AUTO_DELAY);
}

/* ===================== 应用设置 ===================== */
function applyLayout() {
  root.style.setProperty("--colw", prefs.colw + "px");
  root.style.setProperty("--gap", prefs.gap + "px");
  root.style.setProperty("--blk-alpha", String(prefs.blkAlpha / 100));

  document.getElementById("vColw").textContent = prefs.colw + " px";
  document.getElementById("vGap").textContent = prefs.gap + " px";
  document.getElementById("vBlkAlpha").textContent = prefs.blkAlpha + " %";
  document.getElementById("sColw").value = prefs.colw;
  document.getElementById("sGap").value = prefs.gap;
  document.getElementById("sBlkAlpha").value = prefs.blkAlpha;
  document.getElementById("vMaxcols").textContent = prefs.maxCols + " 列";
  document.getElementById("sMaxcols").max = String(Store.MAX_COLUMNS);
  document.getElementById("sMaxcols").value = prefs.maxCols;

  document.body.classList.toggle("collapsed", !!prefs.railCollapsed);

  syncStageWidth();
}

/* 内容总宽度 = 列数 × 列宽 + 间隔；搜索栏与列共用这个宽度并居中。
   空分类 → 首次出现分组时跳过 max-width 过渡，避免分组先铺满再收窄的闪现。 */
let stageColCount = -1;
function syncStageWidth() {
  const cat = Store.findCategory(current);
  const liveCols = cat ? cat.columns.filter(col => col.groups.some(g => !softDeleted(g))) : [];
  const n = liveCols.length;
  const stage = document.querySelector(".stage");
  const snap = !!stage && (stageColCount === 0 || n === 0);
  if (snap) stage.classList.add("snap-width");
  /* 一列都没有时按整行宽度排，否则搜索栏会跟着缩成一条细带 */
  if (!n) {
    root.style.setProperty("--stagew", "100%");
    stageColCount = 0;
    if (snap) {
      void stage.offsetWidth;
      requestAnimationFrame(() => stage.classList.remove("snap-width"));
    }
    return;
  }
  const w = n * prefs.colw + (n - 1) * prefs.gap;
  root.style.setProperty("--stagew", w + "px");
  stageColCount = n;
  if (snap) {
    void stage.offsetWidth;
    requestAnimationFrame(() => stage.classList.remove("snap-width"));
  }
}

/* 搜索引擎选择 */
function renderEngines() {
  const list = document.getElementById("engineList");
  const cur = SEARCH_ENGINES.find(e => e.id === prefs.engine) || SEARCH_ENGINES[0];

  list.innerHTML = SEARCH_ENGINES.map(e => `
      <button data-eng="${e.id}" class="${e.id === cur.id ? "on" : ""}">
        <span class="en">${esc(e.name.slice(0, 1))}</span>
        <span class="nm">${esc(e.name)}</span>
        <span class="ck">✓</span>
      </button>`).join("");

  document.getElementById("vEngine").textContent = cur.name;
}

document.getElementById("engineList")?.addEventListener("click", e => {
  const b = e.target.closest("[data-eng]");
  if (!b) return;
  prefs.engine = b.dataset.eng;
  savePrefs();
  renderEngines();
});

document.getElementById("sHistoryEnabled")?.addEventListener("click", () => {
  prefs.searchHistoryEnabled = !prefs.searchHistoryEnabled;
  savePrefs();
  syncHistorySettings();
  if (!prefs.searchHistoryEnabled) closeSearchHistory();
  else renderSearchHistory();
});

document.getElementById("sMatchEnabled")?.addEventListener("click", () => {
  prefs.searchMatchEnabled = !prefs.searchMatchEnabled;
  savePrefs();
  syncMatchSettings();
  renderSearchHistory();
});

document.getElementById("sHistoryLimit")?.addEventListener("input", e => {
  if (!prefs.searchHistoryEnabled) return;
  const v = Math.round(Number(e.target.value));
  prefs.searchHistoryLimit = Number.isFinite(v)
    ? Math.max(HISTORY_LIMIT_MIN, Math.min(HISTORY_LIMIT_MAX, v))
    : DEFAULTS.searchHistoryLimit;
  if (trimSearchHistory()) saveSearchHistory();
  savePrefs();
  syncHistorySettings();
  renderSearchHistory();
});

/* 默认分类：打开新标签页时进入的分类；无效或未设置时回退到第一个分类 */
function resolveDefaultCategoryId(cats) {
  const list = cats || Store.categories();
  if (!list.length) return null;
  const id = prefs.defaultCategoryId;
  if (id && list.some(c => c.id === id)) return id;
  return list[0].id;
}

function renderDefaultCategory() {
  const pick = document.getElementById("defaultCatPick");
  const btn = document.getElementById("sDefaultCat");
  const menu = document.getElementById("defaultCatMenu");
  const label = document.getElementById("vDefaultCat");
  if (!pick || !btn || !menu) return;
  const list = Store.categories();
  if (prefs.defaultCategoryId && !list.some(c => c.id === prefs.defaultCategoryId)) {
    prefs.defaultCategoryId = "";
    savePrefs();
  }
  const curId = prefs.defaultCategoryId || "";
  const cur = list.find(c => c.id === curId);
  const autoName = "自动（第一个分类）";
  const displayName = cur ? cur.name : autoName;
  const arrow = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"
      stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>`;
  btn.innerHTML = `
      <span class="cs-ic">${esc(displayName.slice(0, 1))}</span>
      <span class="cs-nm">${esc(displayName)}</span>
      <span class="cs-arrow">${arrow}</span>`;
  if (label) label.textContent = cur ? cur.name : "自动";

  const options = [{ id: "", name: autoName }, ...list.map(c => ({ id: c.id, name: c.name }))];
  menu.innerHTML = options.map(o => {
    const on = o.id === curId;
    return `<button type="button" class="catselect-opt${on ? " on" : ""}" data-cat-id="${esc(o.id)}"
        role="option" aria-selected="${on ? "true" : "false"}">
      <span class="cs-ic">${esc(o.name.slice(0, 1))}</span>
      <span class="cs-nm">${esc(o.name)}</span>
      <span class="cs-ck">✓</span>
    </button>`;
  }).join("");
}

const defaultCatPick = document.getElementById("defaultCatPick");
const defaultCatBtn = document.getElementById("sDefaultCat");
const defaultCatMenu = document.getElementById("defaultCatMenu");

function setDefaultCategoryMenu(open) {
  if (!defaultCatPick || !defaultCatBtn) return;
  defaultCatPick.classList.toggle("open", !!open);
  defaultCatBtn.setAttribute("aria-expanded", String(!!open));
  if (open && defaultCatMenu) {
    const cur = defaultCatMenu.querySelector(".catselect-opt.on");
    if (cur) setTimeout(() => cur.scrollIntoView({ block: "nearest" }), 0);
  }
}

function closeDefaultCategoryMenu() {
  if (!defaultCatPick || !defaultCatPick.classList.contains("open")) return false;
  setDefaultCategoryMenu(false);
  return true;
}

function chooseDefaultCategory(id) {
  prefs.defaultCategoryId = id || "";
  savePrefs();
  renderDefaultCategory();
  setDefaultCategoryMenu(false);
  const hit = Store.findCategory(prefs.defaultCategoryId);
  toast(hit ? `默认分类已设为「${hit.name}」` : "默认分类已设为自动");
}

defaultCatBtn?.addEventListener("click", e => {
  e.stopPropagation();
  setDefaultCategoryMenu(!defaultCatPick.classList.contains("open"));
});

defaultCatMenu?.addEventListener("click", e => {
  const opt = e.target.closest("[data-cat-id]");
  if (!opt) return;
  chooseDefaultCategory(opt.dataset.catId);
});

document.addEventListener("click", e => {
  if (!defaultCatPick || !defaultCatPick.classList.contains("open")) return;
  if (defaultCatPick.contains(e.target)) return;
  setDefaultCategoryMenu(false);
});

function applyBg() {
  const bg = document.getElementById("bg");
  /* 自定义背景：优先用持久化缩略图，首帧即可显示；高清原图就绪后自动替换 */
  const custom = prefs.bgCustom
    ? (bgThumb || (/^data:/.test(prefs.bgValue || "") ? prefs.bgValue : ""))
    : "";
  const value = custom || PRESETS[prefs.bgIndex || 0].value;

  const isImage = /^(blob:|data:|https?:)/.test(value);
  const isSolid = /^#[0-9a-f]{3,8}$/i.test(value);
  bg.style.backgroundImage = isImage ? `url("${value}")` : (isSolid ? "none" : value);
  bg.style.backgroundColor = isSolid ? value : "";

  syncBgUi();
  bg.style.setProperty("--bg-scrim", `rgba(255,255,255,${prefs.scrim / 100})`);
  document.getElementById("vScrim").textContent = prefs.scrim + " %";
  document.getElementById("sScrim").value = prefs.scrim;
}

function syncBgUi() {
  document.querySelectorAll("#bgrid button").forEach((b, i) => {
    b.classList.toggle("on", !prefs.bgCustom && i === prefs.bgIndex);
  });
  /* 自定义图时显示「清除」按钮 */
  const clr = document.getElementById("bgClear");
  if (clr) clr.style.display = prefs.bgCustom ? "" : "none";
}

function preloadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(url);
    img.onerror = () => reject(new Error("图片加载失败"));
    img.src = url;
  });
}

/* 预解码完成后再换上高清图，避免设置后现场解码造成可见延迟；旧 URL 及时释放 */
async function showCustomBg(blob) {
  const url = URL.createObjectURL(blob);
  try {
    await preloadImage(url);
  } catch (e) {
    URL.revokeObjectURL(url);
    return false;
  }
  const old = bgBlobUrl;
  bgBlobUrl = url;
  document.getElementById("bg").style.backgroundImage = `url("${url}")`;
  if (old) URL.revokeObjectURL(old);
  return true;
}

/* 生成持久化缩略图：长边 ≤1600、JPEG，启动时无需等待 IndexedDB 读大图 */
function makeBgThumb(blob) {
  return new Promise(resolve => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      try {
        const draw = (max, q) => {
          const sc = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
          const w = Math.max(2, Math.round(img.naturalWidth * sc));
          const h = Math.max(2, Math.round(img.naturalHeight * sc));
          const cv = document.createElement("canvas");
          cv.width = w; cv.height = h;
          cv.getContext("2d").drawImage(img, 0, 0, w, h);
          return cv.toDataURL("image/jpeg", q);
        };
        let data = draw(1600, .72);
        if (data.length > 1.2 * 1024 * 1024) data = draw(1200, .6);
        resolve(data);
      } catch (e) {
        resolve("");
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => { URL.revokeObjectURL(url); resolve(""); };
    img.src = url;
  });
}

/* 启动时从 IndexedDB 恢复自定义背景（异步，不阻塞首屏） */
async function restoreCustomBg() {
  if (!prefs.bgCustom || !window.ImageStore) return;
  const blob = await ImageStore.getBackgroundBlob();
  if (!blob) {
    /* 图已丢失：有缩略图就当低清版继续用，否则回退预设 */
    if (!bgThumb) {
      prefs.bgCustom = false;
      prefs.bgValue = "";
      savePrefs();
      applyBg();
    }
    return;
  }
  await showCustomBg(blob);
  /* 旧数据没有缩略图时补一份，下次启动即可秒显 */
  if (!bgThumb) {
    const data = await makeBgThumb(blob);
    if (data) {
      bgThumb = data;
      if (typeof Bridge !== "undefined") Bridge.set(BG_THUMB_KEY, data);
    }
  }
}

/* 背景预设按钮 */
(function buildBgGrid() {
  const grid = document.getElementById("bgrid");
  PRESETS.forEach((p, i) => {
    const b = document.createElement("button");
    b.style.background = p.value;
    b.title = p.name;
    b.onclick = () => {
      prefs.bgIndex = i; prefs.bgCustom = false;
      savePrefs(); applyBg();
    };
    grid.appendChild(b);
  });
})();

/* 设置项绑定 */
document.getElementById("sColw").oninput = e => {
  prefs.colw = Number(e.target.value); savePrefs(); applyLayout(); measureNarrow();
};
document.getElementById("sGap").oninput = e => {
  prefs.gap = Number(e.target.value); savePrefs(); applyLayout(); measureNarrow();
};
document.getElementById("sMaxcols").oninput = e => {
  /* Store 会把超出的列并入最后一列（不丢分组），并返回夹紧后的值 */
  prefs.maxCols = Store.setMaxColumns(Number(e.target.value));
  savePrefs(); applyLayout(); renderFlow();
};
document.getElementById("sBlkAlpha").oninput = e => {
  prefs.blkAlpha = Number(e.target.value); savePrefs(); applyLayout();
};
document.getElementById("sScrim").oninput = e => {
  prefs.scrim = Number(e.target.value); savePrefs(); applyBg();
};
document.getElementById("collapse").onclick = () => {
  prefs.railCollapsed = !prefs.railCollapsed;
  savePrefs(); applyLayout();
};
document.getElementById("railOpen").onclick = () => {
  prefs.railCollapsed = false;
  savePrefs(); applyLayout();
};
/* 选择本地图片 -> 存入 IndexedDB，刷新后仍可用 */
document.getElementById("bgFile").onchange = async e => {
  const f = e.target.files[0];
  if (!f) return;

  if (f.size > 12 * 1024 * 1024) {
    toast("图片过大，请选择 12MB 以内的图片");
    return;
  }
  if (!f.type.startsWith("image/")) {
    toast("请选择图片文件");
    return;
  }

  try {
    if (window.ImageStore) await ImageStore.saveBackground(f);
    prefs.bgCustom = true;
    prefs.bgValue = "";           // objectURL 不跨会话，不再持久化
    savePrefs();
    syncBgUi();
    showCustomBg(f);               // 原图预解码后立即显示
    /* 异步生成缩略图，下次启动首帧即显 */
    makeBgThumb(f).then(data => {
      if (!data) return;
      bgThumb = data;
      if (typeof Bridge !== "undefined") Bridge.set(BG_THUMB_KEY, data);
    });
    toast("背景已保存");
  } catch (err) {
    toast("保存失败：" + (err && err.message || "未知错误"));
  }
};

/* 清除自定义背景 */
const bgClearBtn = document.getElementById("bgClear");
if (bgClearBtn) {
  bgClearBtn.onclick = async () => {
    if (window.ImageStore) await ImageStore.clearBackground();
    prefs.bgCustom = false;
    prefs.bgValue = "";
    bgThumb = "";
    if (typeof Bridge !== "undefined") Bridge.remove(BG_THUMB_KEY);
    if (bgBlobUrl) { URL.revokeObjectURL(bgBlobUrl); bgBlobUrl = ""; }
    savePrefs();
    applyBg();
    toast("已恢复预设背景");
  };
}

/* ===================== 抽屉开关 ===================== */
const drawer = document.getElementById("drawer");
const dmask = document.getElementById("dmask");

function openDrawer() { closeInbox(); drawer.classList.add("open"); dmask.classList.add("open"); refreshSoftUI(); refreshBatchIconsUI(); }
function closeDrawer() { closeDefaultCategoryMenu(); closeAboutMenu(); drawer.classList.remove("open"); dmask.classList.remove("open"); }

document.getElementById("fab").onclick = openDrawer;
document.getElementById("closeDrawer").onclick = closeDrawer;
dmask.onclick = () => { closeDrawer(); closeInbox(); };

/* ===================== 收集箱 ===================== */
const inboxEl = document.getElementById("inbox");
const ibxText = document.getElementById("ibxText");
const ibxDetect = document.getElementById("ibxDetect");
const ibxAdd = document.getElementById("ibxAdd");
const ibxList = document.getElementById("ibxList");
const ibxSearchBtn = document.getElementById("ibxSearchBtn");
const ibxSearchRow = document.getElementById("ibxSearchRow");
const ibxSearchInput = document.getElementById("ibxSearchInput");
const ibxSearchClear = document.getElementById("ibxSearchClear");
const ibxClearBtn = document.getElementById("ibxClear");

let inboxSearchOpen = false;
let inboxQuery = "";
let inboxEditingId = null;
let inboxEditDraft = "";

function openInbox() {
  closeDrawer();
  inboxEl.classList.add("open");
  dmask.classList.add("open");
  renderInbox();
  updateDetect();
  setTimeout(() => ibxText.focus(), 260);
}
function closeInbox() {
  inboxEl.classList.remove("open");
  if (!drawer.classList.contains("open")) dmask.classList.remove("open");
  cancelInboxEdit(true);
  setInboxSearchOpen(false, true);
}
function toggleInbox() {
  if (inboxEl.classList.contains("open")) closeInbox(); else openInbox();
}

document.getElementById("fabInbox").onclick = toggleInbox;
document.getElementById("closeInbox").onclick = closeInbox;

/* 输入时实时预览识别结果 */
const ICON_LINK = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/>
    <path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>
  </svg>`;
const ICON_TEXT = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <path d="M4 6h16M4 12h12M4 18h8"/>
  </svg>`;
const ICON_EDIT = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
    <path d="M4 20h4.2L19 9.2 14.8 5 4 15.8z"/>
    <path d="m13 6.8 4.2 4.2"/>
  </svg>`;
const ICON_TRASH = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
    <path d="M4.5 7h15M9.5 7V5.2a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1V7M6.5 7l.8 11.3a1.7 1.7 0 0 0 1.7 1.6h6a1.7 1.7 0 0 0 1.7-1.6L17.5 7"/>
    <path d="M10 10.8v5.4M14 10.8v5.4"/>
  </svg>`;

const hasLinkMeta = () => typeof LinkMeta !== "undefined";

/* 正在读取标题的条目 id：只影响当次页面的“读取中”淡显，刷新后不再残留 */
const fetchingInbox = new Set();

/* 站点图标：已知站点用固定配色，其余按域名散列取色 */
const IBX_FAV_MAP = {
  "developer.mozilla.org": { ch: "M", bg: "#e7f7f0", fg: "#0f8a5f" },
  "sspai.com": { ch: "少", bg: "#ffeef0", fg: "#d14343" },
  "github.com": { ch: "G", bg: "#eef1f5", fg: "#24292f" },
  "my.feishu.cn": { ch: "飞", bg: "#e8f1ff", fg: "#2563eb" },
  "feishu.cn": { ch: "飞", bg: "#e8f1ff", fg: "#2563eb" },
  "yuque.com": { ch: "语", bg: "#eef7ea", fg: "#4d9a2e" },
  "figma.com": { ch: "F", bg: "#fdeee7", fg: "#f24e1e" },
  "juejin.cn": { ch: "掘", bg: "#e9f2ff", fg: "#1e6fff" }
};
const IBX_FAV_PALETTE = [
  ["#e8f1ff", "#2563eb"], ["#eef7ea", "#4d9a2e"], ["#fdeee7", "#f24e1e"],
  ["#e9f2ff", "#1e6fff"], ["#ffeef0", "#d14343"], ["#f3edff", "#7c4dff"],
  ["#e7f7f0", "#0f8a5f"], ["#fff4e5", "#c77700"]
];

function ibxHostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch (e) { return String(url || ""); }
}

function ibxFavFor(url) {
  const h = ibxHostOf(url);
  if (IBX_FAV_MAP[h]) return IBX_FAV_MAP[h];
  let sum = 0;
  for (const ch of h) sum += ch.codePointAt(0);
  const [bg, fg] = IBX_FAV_PALETTE[sum % IBX_FAV_PALETTE.length];
  return { ch: (h[0] || "?").toUpperCase(), bg, fg };
}

/* 二次编辑回显：优先原始输入，旧数据用「文字 + 网址行」拼接 */
function inboxRawOf(it) {
  if (typeof it.raw === "string" && it.raw.trim()) return it.raw;
  return [it.text || "", ...(it.links || []).map(l => l.url)].filter(Boolean).join("\n");
}

function inboxMatches(it, q) {
  const needle = String(q || "").trim().toLowerCase();
  if (!needle) return true;
  const hay = [
    it.text || "",
    ...(it.links || []).flatMap(l => [l.title || "", l.url || "", ibxHostOf(l.url)])
  ].join(" ").toLowerCase();
  return hay.includes(needle);
}

/* 输入框里出现链接时，停顿一下先读取网页标题，预览和收集都用这份结果 */
let previewTimer = 0;
function schedulePreview(url) {
  clearTimeout(previewTimer);
  if (!url || !hasLinkMeta() || !LinkMeta.canFetch() || LinkMeta.peek(url)) return;
  previewTimer = setTimeout(() => {
    LinkMeta.prefetch(url).then(() => {
      if (inboxEl.classList.contains("open")) updateDetect();
    });
  }, 550);
}

function updateDetect() {
  if (!ibxText || !ibxDetect || !ibxAdd) return;
  const v = ibxText.value.trim();

  if (!v) {
    ibxDetect.className = "chint";
    ibxDetect.innerHTML = `${ICON_LINK}<span>文字和链接可以混在一起，一次可粘贴多条链接</span>`;
    ibxAdd.classList.remove("on");
    return;
  }

  const parsed = Store.parseInput(v);
  const n = parsed.links.length;
  if (n) {
    ibxDetect.className = "chint hit";
    ibxDetect.innerHTML =
      `${ICON_LINK}<span>将存为 1 条：${parsed.text ? "文字 + " : ""}<b>${n} 个链接</b></span>`;
    schedulePreview(parsed.links[0].url);
  } else {
    ibxDetect.className = "chint";
    ibxDetect.innerHTML = `${ICON_TEXT}<span>将存为 1 条文本</span>`;
  }
  ibxAdd.classList.add("on");
}

function autoSizeInboxInput() {
  if (!ibxText) return;
  ibxText.style.height = "auto";
  const h = Math.max(64, Math.min(ibxText.scrollHeight, 150));
  ibxText.style.height = h + "px";
}

ibxText?.addEventListener("input", () => {
  autoSizeInboxInput();
  updateDetect();
});

ibxText?.addEventListener("keydown", e => {
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    submitInbox();
  }
});

ibxText?.addEventListener("paste", () => setTimeout(() => {
  autoSizeInboxInput();
  updateDetect();
}, 0));

/* ---------- 搜索 ---------- */
function syncInboxSearchUI() {
  if (!ibxSearchRow) return;
  ibxSearchRow.hidden = !inboxSearchOpen;
  ibxSearchBtn?.classList.toggle("on", inboxSearchOpen);
  ibxSearchBtn?.setAttribute("aria-expanded", String(inboxSearchOpen));
  if (ibxSearchClear) ibxSearchClear.classList.toggle("hide", !inboxQuery);
}

function setInboxSearchOpen(open, silent) {
  inboxSearchOpen = !!open;
  if (!inboxSearchOpen) {
    inboxQuery = "";
    if (ibxSearchInput) ibxSearchInput.value = "";
  }
  if (silent) {
    syncInboxSearchUI();
    return;
  }
  syncInboxSearchUI();
  renderInbox();
  if (inboxSearchOpen) setTimeout(() => ibxSearchInput?.focus(), 0);
}

ibxSearchBtn?.addEventListener("click", () => {
  setInboxSearchOpen(!inboxSearchOpen);
});

ibxSearchInput?.addEventListener("input", () => {
  inboxQuery = ibxSearchInput.value;
  syncInboxSearchUI();
  renderInbox();
});

ibxSearchClear?.addEventListener("click", () => {
  inboxQuery = "";
  if (ibxSearchInput) {
    ibxSearchInput.value = "";
    ibxSearchInput.focus();
  }
  syncInboxSearchUI();
  renderInbox();
});

ibxSearchInput?.addEventListener("keydown", e => {
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    setInboxSearchOpen(false);
  }
});

/* ---------- 收集 ---------- */
function submitInbox() {
  const raw = ibxText.value.trim();
  if (!raw) return;

  /* 文字和链接一起保留：链接从文字里摘出来，剩余文字照常存 */
  const parsed = Store.parseInput(raw);
  if (!parsed.text && !parsed.links.length) return;

  /* 可选 host 权限的申请必须发生在点击 / 按键的手势里 */
  const permission = (parsed.links.length && hasLinkMeta())
    ? LinkMeta.ensurePermission()
    : Promise.resolve(false);

  const item = Store.addInbox({ text: parsed.text, links: parsed.links, raw });
  if (!item) return;
  if (parsed.links.length) fetchingInbox.add(item.id);

  ibxText.value = "";
  autoSizeInboxInput();
  updateDetect();
  renderInbox();

  if (!parsed.links.length) {
    toast("已收集文字");
    return;
  }

  const n = item.links.length;
  const canRead = hasLinkMeta() && LinkMeta.hasApi();
  toast(parsed.text
    ? `已收集文字 + ${n} 个链接`
    : (canRead ? "已收集链接，正在读取网页…" : "已收集链接"));

  permission.then(granted => {
    if (!granted) {
      fetchingInbox.delete(item.id);
      failPendingLinks(item);
      if (hasLinkMeta() && LinkMeta.hasApi()) {
        toast("未授权读取网页，标题已根据链接生成");
      }
      return;
    }
    LinkMeta.resolveAll(item.links.map(l => l.url)).then(map => {
      fetchingInbox.delete(item.id);
      /* 读取期间条目可能已被删除 */
      if (!Store.inbox().some(x => x.id === item.id)) return;

      let anyOK = false;
      const next = item.links.map(l => {
        const meta = map[l.url];
        if (!meta || !meta.ok || !meta.title) return { ...l, state: "failed" };
        anyOK = true;
        return { ...l, title: meta.title, fullTitle: meta.fullTitle || "", state: "done" };
      });

      Store.updateInbox(item.id, { links: next });
      renderInbox();
      if (!anyOK) toast("未能读取网页，标题已根据链接生成");
    });
  });
}

/* 没有授权 / 读取失败时，让链接退出「读取中」的淡显状态 */
function failPendingLinks(item) {
  if (!item || !Store.inbox().some(x => x.id === item.id)) return;
  const next = item.links.map(l => l.state === "pending" ? { ...l, state: "failed" } : l);
  Store.updateInbox(item.id, { links: next });
  renderInbox();
}

ibxAdd.onclick = submitInbox;

ibxClearBtn.onclick = () => {
  const items = Store.inbox();
  if (!items.length) return;
  confirmDialog("清空收集箱", `共 ${items.length} 条内容会被删除，确定吗？`, () => {
    Store.clearInbox();
    cancelInboxEdit(true);
    renderInbox();
    toast("已清空");
  });
};

/* ---------- 二次编辑 ---------- */
function startInboxEdit(id) {
  const it = Store.inbox().find(x => x.id === id);
  if (!it) return;
  inboxEditingId = id;
  inboxEditDraft = inboxRawOf(it);
  renderInbox();
  const card = ibxList.querySelector(".ibxcard.editing");
  const ta = card?.querySelector(".ef-text");
  if (ta) {
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }
  if (card) ibxList.scrollTop = Math.max(0, card.offsetTop - 46);
}

function cancelInboxEdit(silent) {
  if (inboxEditingId == null) return;
  inboxEditingId = null;
  inboxEditDraft = "";
  if (!silent) renderInbox();
}

function saveInboxEdit() {
  const id = inboxEditingId;
  if (!id) return;
  const it = Store.inbox().find(x => x.id === id);
  if (!it) {
    cancelInboxEdit();
    return;
  }
  const ta = ibxList.querySelector(".ibxcard.editing .ef-text");
  const raw = String(ta ? ta.value : inboxEditDraft).trim();
  const parsed = Store.parseInput(raw);
  const prev = new Map((it.links || []).map(l => [l.url, l]));
  const links = parsed.links.map(l => {
    const old = prev.get(l.url);
    if (old) {
      return {
        url: old.url,
        title: old.title,
        fullTitle: old.fullTitle || "",
        state: old.state || "done"
      };
    }
    return { url: l.url, title: "", state: "done" };
  });

  if (!parsed.text && !links.length) {
    Store.removeInbox(id);
    inboxEditingId = null;
    inboxEditDraft = "";
    renderInbox();
    toast("已删除空条目");
    return;
  }

  Store.updateInbox(id, { text: parsed.text, links, raw });
  inboxEditingId = null;
  inboxEditDraft = "";
  renderInbox();
  toast("已保存修改");
}

/* ---------- 列表渲染 ---------- */
function dayLabel(ts) {
  const d = new Date(ts);
  const p = n => String(n).padStart(2, "0");
  const today = new Date();
  const W = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
  const dkey = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const tkey = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const y = new Date(today);
  y.setDate(today.getDate() - 1);
  const ykey = new Date(y.getFullYear(), y.getMonth(), y.getDate()).getTime();
  const md = `${p(d.getMonth() + 1)}-${p(d.getDate())} ${W[d.getDay()]}`;
  if (dkey === tkey) return `今天 · ${md}`;
  if (dkey === ykey) return `昨天 · ${md}`;
  return `${d.getFullYear()}-${md}`;
}

function emptyInboxHTML() {
  return `<div class="ibxempty">
      <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor"
           stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">
        <path d="M3.5 12.5 5.2 5.6A1.6 1.6 0 0 1 6.8 4.3h10.4a1.6 1.6 0 0 1 1.6 1.3l1.7 6.9"/>
        <path d="M3.5 12.5h4.2l1 2.1h6.6l1-2.1h4.2v5.3a1.7 1.7 0 0 1-1.7 1.7H5.2a1.7 1.7 0 0 1-1.7-1.7z"/>
      </svg>
      <div class="etitle">还没有收集任何内容</div>
      <div class="etip">在上面的文本框粘贴文字或链接，点右侧按钮收集</div>
    </div>`;
}

function noResultsHTML(q) {
  return `<div class="ibxempty small">
      <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor"
           stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">
        <circle cx="11" cy="11" r="6.5"/>
        <path d="m16 16 4 4"/>
      </svg>
      <div class="etitle">没有找到包含「${esc(q)}」的内容</div>
      <div class="etip">换个关键词，或清除搜索看看</div>
      <button class="ebtn" data-act="clear-search" type="button">清除搜索</button>
    </div>`;
}

function renderInboxItem(it) {
  if (inboxEditingId === it.id) {
    const raw = inboxEditDraft != null ? inboxEditDraft : inboxRawOf(it);
    return `<div class="ibxcard editing" data-id="${it.id}">
        <div class="editbox">
          <textarea class="ef-text" rows="4" placeholder="文字或链接，可一次多条…">${esc(raw)}</textarea>
          <div class="efoot">
            <div class="efacts">
              <button class="btn-ghost" data-act="edit-cancel" type="button">取消</button>
              <button class="btn-primary" data-act="edit-save" data-id="${it.id}" type="button">保存</button>
            </div>
          </div>
        </div>
      </div>`;
  }

  const links = Array.isArray(it.links) ? it.links : [];
  const hasLinks = links.length > 0;
  const textBlock = it.text ? `<div class="txt">${esc(it.text)}</div>` : "";
  const linksBlock = hasLinks
    ? `<div class="links">${links.map(l => {
      const host = ibxHostOf(l.url);
      const fav = ibxFavFor(l.url);
      const pending = fetchingInbox.has(it.id) && l.state === "pending";
      const label = l.title || Store.titleFromUrl(l.url) || host;
      const stateNote = pending ? " · 读取中…" : (l.state === "failed" ? " · 未读到标题" : "");
      return `<div class="lkrow${pending ? " pending" : ""}">
            <span class="fav" style="background:${fav.bg};color:${fav.fg}">${esc(fav.ch)}</span>
            <span class="lkmeta">
              <a class="lktitle" href="${esc(l.url)}" target="_blank" rel="noopener"
                 title="${esc(l.fullTitle || l.url)}">${esc(label)}</a>
              <span class="lkhost">${esc(host)}${stateNote}</span>
            </span>
          </div>`;
    }).join("")}</div>`
    : "";
  const note = hasLinks ? "" : `<span class="noteico">${ICON_TEXT}</span>`;

  return `<div class="ibxcard" data-id="${it.id}">
      <div class="bd">
        ${hasLinks ? textBlock : `<div class="txtrow">${note}${textBlock}</div>`}
        ${linksBlock}
      </div>
      <div class="rail">
        <button class="iact" data-act="edit" data-id="${it.id}" title="编辑" type="button" aria-label="编辑">${ICON_EDIT}</button>
        <button class="iact danger" data-act="del" data-id="${it.id}" title="删除" type="button" aria-label="删除">${ICON_TRASH}</button>
      </div>
    </div>`;
}

function renderInbox() {
  if (!ibxList) return;
  const items = Store.inbox();
  if (inboxEditingId && !items.some(it => it.id === inboxEditingId)) {
    inboxEditingId = null;
    inboxEditDraft = "";
  }
  const total = items.length;
  const q = inboxQuery.trim();
  const vis = items.filter(it => inboxMatches(it, q));

  const countEl = document.getElementById("ibxCount");
  if (countEl) countEl.textContent = q ? `${vis.length} / ${total} 条` : `${total} 条`;
  if (ibxClearBtn) ibxClearBtn.disabled = !total;
  syncInboxSearchUI();

  if (!total) {
    ibxList.innerHTML = emptyInboxHTML();
    return;
  }
  if (!vis.length) {
    ibxList.innerHTML = noResultsHTML(q);
    return;
  }

  // 按天分组（保持 Store.inbox 的时间倒序）
  const groups = [];
  vis.forEach(it => {
    const key = dayLabel(it.createdAt);
    let g = groups[groups.length - 1];
    if (!g || g.key !== key) { g = { key, items: [] }; groups.push(g); }
    g.items.push(it);
  });

  ibxList.innerHTML = groups.map(g => `
      <div class="ibxday">
        <span class="daylab">${esc(g.key)}</span>
        <span class="dayline"></span>
      </div>
      ${g.items.map(renderInboxItem).join("")}
    `).join("");
}

ibxList.addEventListener("click", e => {
  const btn = e.target.closest("[data-act]");
  if (!btn) return;
  const act = btn.dataset.act;
  const id = btn.dataset.id;
  if (act === "edit") {
    startInboxEdit(id);
  } else if (act === "del") {
    Store.removeInbox(id);
    if (inboxEditingId === id) cancelInboxEdit(true);
    renderInbox();
    toast("已删除");
  } else if (act === "edit-cancel") {
    cancelInboxEdit();
  } else if (act === "edit-save") {
    saveInboxEdit();
  } else if (act === "clear-search") {
    inboxQuery = "";
    if (ibxSearchInput) {
      ibxSearchInput.value = "";
      ibxSearchInput.focus();
    }
    syncInboxSearchUI();
    renderInbox();
  }
});

ibxList.addEventListener("input", e => {
  const t = e.target;
  if (t && t.classList && t.classList.contains("ef-text")) {
    inboxEditDraft = t.value;
  }
});

/* 初始徽标由 boot() 在 Store.init() 之后调用 */

/* ===================== 状态 ===================== */
/* current 在 boot() 里 Store.init() 之后才会赋值 */
let current = null;
let dragCtx = null;

/* ===================== 弹窗 ===================== */
const mask = document.getElementById("mask");
const dlg = document.getElementById("dlg");

function closeDialog() {
  mask.classList.remove("open");
  dlg.className = "dlg";
  dlg.innerHTML = "";
}
mask?.addEventListener("mousedown", e => { if (e.target === mask) closeDialog(); });

function openCoffeeDialog() {
  dlg.className = "dlg coffeeDlg";
  dlg.innerHTML = `
      <div class="coffeeHead">
        <div>
          <h3>请作者喝咖啡</h3>
          <span>感谢使用 My Tab</span>
        </div>
        <button type="button" class="coffeeClose" id="coffeeClose" aria-label="关闭">✕</button>
      </div>
      <div class="coffeeBody">
        <img src="icons/reward.png" alt="请作者喝咖啡赞赏码" />
        <p>如果这个小工具帮到了你，欢迎请作者喝杯咖啡。</p>
      </div>`;
  mask.classList.add("open");
  const closeBtn = dlg.querySelector("#coffeeClose");
  if (closeBtn) closeBtn.onclick = closeDialog;
}

function openDirSetupDialog() {
  dlg.className = "dlg dirDlg";
  dlg.innerHTML = `
      <h3>开启一键更新</h3>
      <div class="body">
        <div class="dirIntro">
          <span class="dirIconWrap" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
              stroke-linecap="round" stroke-linejoin="round">
              <path d="M3.5 7.5A2 2 0 0 1 5.5 5.5h4l2 2.2h6.5a2 2 0 0 1 2 2v7.3a2 2 0 0 1-2 2h-12a2 2 0 0 1-2-2z" />
            </svg>
          </span>
          <div class="dirText">
            <b>请再选择一次加载 My Tab 时用的文件夹，之后就能一键更新。</b>
          </div>
        </div>
        <div class="dirStatus" id="dirSetupMsg" role="status" aria-live="polite"></div>
      </div>
      <div class="acts">
        <button type="button" id="dirSetupLater">以后再说</button>
        <button type="button" class="primary" id="dirSetupPick">选择文件夹</button>
      </div>`;
  mask.classList.add("open");

  const msgEl = dlg.querySelector("#dirSetupMsg");
  const pickBtn = dlg.querySelector("#dirSetupPick");
  const laterBtn = dlg.querySelector("#dirSetupLater");
  const setMsg = (text, kind) => {
    if (!msgEl) return;
    msgEl.textContent = text || "";
    msgEl.className = "dirStatus" + (kind ? " " + kind : "");
  };
  if (laterBtn) laterBtn.onclick = closeDialog;
  if (pickBtn) {
    pickBtn.onclick = async () => {
      if (pickBtn.disabled) return;
      pickBtn.disabled = true;
      pickBtn.textContent = "请选择文件夹…";
      setMsg("", "");
      try {
        await Updater.chooseDir();
        closeDialog();
        toast("已记住位置，之后可直接一键更新");
      } catch (err) {
        const code = err && err.code;
        let text = (err && err.message) || "选择文件夹失败，请重试";
        if (code === "CANCELLED") {
          text = "已取消选择，可以重新选择。";
        } else if (code === "WRONG_DIR") {
          text = "选错文件夹了，请再选择一次加载 My Tab 时用的那个文件夹。";
        } else if (code === "SECURITY") {
          text = "未获得文件夹访问权限，请重试。";
        } else if (code === "NO_FSA") {
          text = "当前浏览器不支持一键更新，请前往 GitHub 手动更新。";
        }
        setMsg(text, code === "CANCELLED" ? "busy" : "err");
        pickBtn.disabled = false;
        pickBtn.textContent = "选择文件夹";
      }
    };
  }
}

async function maybePromptDirSetup() {
  const isExtension = typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.id;
  if (!isExtension) return;
  if (typeof Updater === "undefined" || typeof Updater.hasSavedDir !== "function") return;
  if (typeof window.showDirectoryPicker !== "function") return;
  if (prefs.dirPromptSeen) return;
  setTimeout(async () => {
    if (prefs.dirPromptSeen) return;
    let hasSaved = false;
    try {
      hasSaved = await Updater.hasSavedDir();
    } catch (e) { /* 读取失败时按未设置处理 */ }
    if (hasSaved) return;
    prefs.dirPromptSeen = true;
    savePrefs();
    openDirSetupDialog();
  }, 700);
}

document.addEventListener("keydown", e => {
  if (e.key !== "Escape") return;
  if (closeDefaultCategoryMenu()) return;
  if (mask.classList.contains("open")) { closeDialog(); return; }
  if (closeAboutMenu()) return;
  if (inboxEl.classList.contains("open")) {
    if (inboxEditingId != null) { cancelInboxEdit(); return; }
    if (inboxSearchOpen || inboxQuery) { setInboxSearchOpen(false); return; }
    closeInbox();
    return;
  }
  if (drawer.classList.contains("open")) closeDrawer();
});

function openDialog({ title, fields, tones, tone, onSave, onDelete, saveText, customHTML, wide }) {
  const toneList = tones ? `
      <div class="fld">
        <label>配色</label>
        <div class="tones" id="toneRow">
          ${Store.TONES.map(t => `<button type="button" data-tone="${t}"
              class="${t === tone ? "on" : ""}" style="background:${t}"></button>`).join("")}
        </div>
      </div>` : "";

  dlg.className = "dlg" + (wide ? " wide" : "");
  dlg.innerHTML = `
      <h3>${esc(title)}</h3>
      <div class="body">
        ${fields.map(f => `
          <div class="fld">
            <label>${esc(f.label)}${f.required ? `<span class="req">*</span>` : ""}</label>
            <input id="f_${f.key}" value="${esc(f.value || "")}"
                   placeholder="${esc(f.placeholder || "")}"${f.required ? " required" : ""} />
            ${f.tip ? `<span class="tip">${esc(f.tip)}</span>` : ""}
          </div>`).join("")}
        ${customHTML || ""}
        ${toneList}
      </div>
      <div class="acts">
        ${onDelete ? `<button class="danger" id="dlgDel">删除</button>` : ""}
        <button id="dlgCancel">取消</button>
        <button class="primary" id="dlgSave">${esc(saveText || "保存")}</button>
      </div>`;

  mask.classList.add("open");

  let picked = tone;
  if (tones) {
    dlg.querySelectorAll("#toneRow button").forEach(b => {
      b.onclick = () => {
        picked = b.dataset.tone;
        dlg.querySelectorAll("#toneRow button").forEach(x => x.classList.toggle("on", x === b));
      };
    });
  }

  const collect = () => {
    const out = {};
    fields.forEach(f => { out[f.key] = dlg.querySelector("#f_" + f.key).value.trim(); });
    return out;
  };

  const first = fields.length ? dlg.querySelector("#f_" + fields[0].key) : null;
  if (first) setTimeout(() => { first.focus(); first.select(); }, 30);

  dlg.querySelector("#dlgSave").onclick = () => {
    const values = collect();
    if (tones) values.tone = picked;
    /* onSave 返回 false 时保持弹窗打开（用于校验失败） */
    const result = onSave(values);
    if (result === false) return;
    closeDialog();
  };
  dlg.querySelector("#dlgCancel").onclick = closeDialog;

  const del = dlg.querySelector("#dlgDel");
  if (del) del.onclick = () => { onDelete(); closeDialog(); };

  dlg.querySelectorAll("input").forEach(inp => {
    inp.onkeydown = e => {
      if (e.key === "Enter") { e.preventDefault(); dlg.querySelector("#dlgSave").click(); }
    };
  });
}

/* ===================== 条目图标（添加 / 编辑条目） ===================== */
const LINK_ICON_ACCEPT = "image/png,image/jpeg,image/webp,image/gif,image/svg+xml,image/x-icon,image/vnd.microsoft.icon,.ico,.png,.jpg,.jpeg,.webp,.gif,.svg";

function linkIconFieldHTML() {
  return `
      <div class="fld linkiconfld">
        <label>图标</label>
        <div class="linkiconrow">
          <span class="linkiconprev" id="lfPrev" aria-hidden="true"></span>
          <div class="linkiconmeta">
            <span class="linkiconstatus" id="lfStatus">输入链接后自动获取图标和名称</span>
            <div class="linkiconacts">
              <button type="button" class="linkiconbtn" id="lfFetch">获取图标</button>
              <button type="button" class="linkiconbtn" id="lfPick">上传图标</button>
              <button type="button" class="linkiconbtn quiet" id="lfClear" hidden>清除</button>
            </div>
          </div>
          <input type="file" id="lfFile" accept="${LINK_ICON_ACCEPT}" hidden />
        </div>
      </div>`;
}

function isHttpUrl(url) {
  const u = Store.normalizeUrl(String(url || "").trim());
  return /^https?:\/\//i.test(u);
}

/* 保存后补抓图标：ensurePermission 必须在保存点击的手势里同步调用 */
function requestLinkIconAfterSave(linkId, url) {
  if (typeof SiteIcon === "undefined" || !isHttpUrl(url)) return;
  const target = Store.normalizeUrl(url);
  let permission;
  try { permission = SiteIcon.ensurePermission(); }
  catch (e) { return; }
  Promise.resolve(permission).then(granted => {
    if (!granted) return null;
    return SiteIcon.fetchInfo(target);
  }).then(info => {
    if (!info) return;
    const hit = Store.locateLink(linkId);
    if (!hit || softDeleted(hit.link)) return;
    const patch = {};
    if (info.icon && !hit.link.icon) patch.icon = info.icon;
    if (info.title && (!hit.link.name || hit.link.name === "新条目" || hit.link.name === "未命名")) {
      patch.name = info.title;
    }
    if (!Object.keys(patch).length) return;
    Store.updateLink(linkId, patch);
    renderFlow();
  }).catch(() => { });
}

function bindLinkIconDialog(initialIcon, initialName) {
  const prev = dlg.querySelector("#lfPrev");
  const statusEl = dlg.querySelector("#lfStatus");
  const fetchBtn = dlg.querySelector("#lfFetch");
  const pickBtn = dlg.querySelector("#lfPick");
  const clearBtn = dlg.querySelector("#lfClear");
  const fileInput = dlg.querySelector("#lfFile");
  const urlInput = dlg.querySelector("#f_url");
  const nameInput = dlg.querySelector("#f_name");
  const saveBtn = dlg.querySelector("#dlgSave");

  let icon = Store.normalizeIcon(initialIcon);
  let source = icon ? "custom" : ""; // custom / auto / ""
  let autoTimer = 0;
  let seq = 0;
  let suppressed = false; // 用户主动清除后，保存时不再自动补图标
  let autoName = "";      // 最近一次自动填入的名称
  let nameEdited = !!String(initialName || "").trim();

  const hostOf = url => {
    try { return new URL(url).hostname.replace(/^www\./, ""); } catch (e) { return ""; }
  };
  const currentUrl = () => {
    const raw = String((urlInput && urlInput.value) || "").trim();
    if (!raw || raw === "#") return "";
    const u = Store.normalizeUrl(raw);
    return /^https?:\/\//i.test(u) ? u : "";
  };
  const setStatus = (text, kind) => {
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.className = "linkiconstatus" + (kind ? " " + kind : "");
  };
  const renderPreview = () => {
    if (!prev) return;
    if (icon) {
      prev.classList.add("has-icon");
      prev.innerHTML = `<img alt="" draggable="false" src="${esc(icon)}" />`;
      if (clearBtn) clearBtn.hidden = false;
    } else {
      prev.classList.remove("has-icon");
      const name = String((nameInput && nameInput.value) || "").trim();
      const host = hostOf(currentUrl());
      prev.textContent = initial(name || host || "链");
      if (clearBtn) clearBtn.hidden = true;
    }
  };
  const applyAutoName = title => {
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
  };

  async function doFetch({ force, requestPermission, auto }) {
    const url = currentUrl();
    if (!url) {
      setStatus(requestPermission ? "请先输入有效链接" : "输入链接后自动获取图标和名称",
        requestPermission ? "warn" : "");
      return "";
    }
    clearTimeout(autoTimer);
    autoTimer = 0;
    const my = ++seq;
    const customOnly = auto && source === "custom";
    setStatus(customOnly ? "正在自动获取名称…" : "正在获取图标和名称…", "busy");
    if (typeof SiteIcon === "undefined") {
      setStatus("当前环境不支持自动获取图标和名称", "warn");
      return "";
    }
    if (!SiteIcon.canFetch()) {
      if (!requestPermission) {
        setStatus("保存时将自动获取图标和名称，也可点击「获取图标」");
        return "";
      }
      const granted = await SiteIcon.ensurePermission();
      if (my !== seq || !prev || !prev.isConnected) return "";
      if (!granted) {
        setStatus("未授权读取网页，无法自动获取图标和名称", "warn");
        return "";
      }
    }
    try {
      const info = force ? await SiteIcon.refreshInfo(url) : await SiteIcon.fetchInfo(url);
      if (my !== seq || !prev || !prev.isConnected) return "";
      const data = (info && info.icon) || "";
      const named = applyAutoName(info && info.title);
      const nameLabel = named ? "图标和名称" : "图标";
      if (auto && source === "custom") {
        if (named) setStatus("已自动获取名称，保留自定义图标", "ok");
        else if (!data) setStatus("未找到图标，可上传自定义图标", "warn");
        return data;
      }
      if (!data) {
        setStatus(icon
          ? "未找到新图标，保留当前图标"
          : (named ? "已获取名称，未找到图标，可上传自定义图标" : "未找到图标，可上传自定义图标"),
        "warn");
        return "";
      }
      icon = data;
      source = "auto";
      suppressed = false;
      renderPreview();
      setStatus((auto ? "已自动获取" : "已获取") + nameLabel, "ok");
      return data;
    } catch (e) {
      if (my === seq && prev && prev.isConnected) {
        setStatus(icon ? "图标获取失败，保留当前图标" : "图标获取失败，可上传自定义图标", "warn");
      }
      return "";
    }
  }

  renderPreview();
  if (icon) setStatus("已设置图标，可点击「获取图标」更新");
  else if (!currentUrl()) setStatus("输入链接后自动获取图标和名称");

  nameInput?.addEventListener("input", () => {
    nameEdited = true;
    if (!icon) renderPreview();
  });

  urlInput?.addEventListener("input", () => {
    suppressed = false;
    if (!icon) renderPreview();
    clearTimeout(autoTimer);
    autoTimer = 0;
    seq++;
    if (source === "auto") {
      icon = "";
      source = "";
      renderPreview();
    }
    const url = currentUrl();
    if (!url) {
      setStatus("输入链接后自动获取图标和名称");
      return;
    }
    if (typeof SiteIcon === "undefined" || !SiteIcon.canFetch()) {
      setStatus("保存时将自动获取图标和名称，也可点击「获取图标」");
      return;
    }
    setStatus(source === "custom" ? "正在自动获取名称…" : "正在获取图标和名称…", "busy");
    const my = ++seq;
    autoTimer = setTimeout(() => {
      autoTimer = 0;
      if (my !== seq || !prev || !prev.isConnected) return;
      doFetch({ force: false, requestPermission: false, auto: true });
    }, 500);
  });

  fetchBtn?.addEventListener("click", () => {
    clearTimeout(autoTimer);
    autoTimer = 0;
    doFetch({ force: true, requestPermission: true, auto: false });
  });

  pickBtn?.addEventListener("click", () => {
    if (fileInput) fileInput.click();
  });

  fileInput?.addEventListener("change", async () => {
    const file = fileInput.files && fileInput.files[0];
    fileInput.value = "";
    if (!file) return;
    clearTimeout(autoTimer);
    autoTimer = 0;
    const my = ++seq;
    if (saveBtn) saveBtn.disabled = true;
    setStatus("正在处理图标…", "busy");
    try {
      if (typeof SiteIcon === "undefined") throw new Error("当前环境不支持图标上传");
      const data = await SiteIcon.encodeFile(file);
      if (my !== seq || !prev || !prev.isConnected) return;
      icon = data;
      source = "custom";
      suppressed = false;
      renderPreview();
      setStatus("已使用自定义图标", "ok");
    } catch (e) {
      if (my === seq && prev && prev.isConnected) {
        setStatus("自定义图标处理失败", "warn");
      }
      toast((e && e.message) || "图标处理失败");
    } finally {
      if (saveBtn && prev && prev.isConnected) saveBtn.disabled = false;
    }
  });

  clearBtn?.addEventListener("click", () => {
    clearTimeout(autoTimer);
    autoTimer = 0;
    seq++;
    icon = "";
    source = "";
    suppressed = true;
    renderPreview();
    setStatus("已清除图标，可点击「获取图标」或上传自定义图标");
  });

  return {
    getIcon: () => icon,
    isSuppressed: () => suppressed
  };
}

function openLinkDialog({ groupId, link }) {
  const isEdit = !!link;
  const initialUrl = isEdit
    ? (() => {
      const u = Store.normalizeUrl(link.url || "");
      return u === "#" ? "" : u;
    })()
    : "";
  const initialName = isEdit ? (link.name || "") : "";
  let iconCtl = null;

  openDialog({
    title: isEdit ? "编辑条目" : "添加条目",
    fields: [
      {
        key: "url", label: "链接", required: true, value: initialUrl, placeholder: "https://…",
        tip: "必填；输入后自动获取图标和名称"
      },
      {
        key: "name", label: "名称", value: initialName,
        placeholder: "自动获取网页标题，也可手动填写"
      }
    ],
    customHTML: linkIconFieldHTML(),
    saveText: isEdit ? "保存" : "添加",
    onSave: v => {
      const url = (v.url || "").trim();
      if (!url || url === "#") {
        toast("请填写链接");
        return false;
      }
      const name = v.name || (isEdit ? link.name : "新条目");
      const icon = iconCtl ? iconCtl.getIcon() : Store.normalizeIcon(link && link.icon);
      const autoFetch = !icon && !(iconCtl && iconCtl.isSuppressed());
      const fetchUrl = isHttpUrl(url) ? Store.normalizeUrl(url) : "";

      if (isEdit) {
        Store.updateLink(link.id, { name, url, icon });
        renderFlow();
        if (autoFetch && fetchUrl) requestLinkIconAfterSave(link.id, fetchUrl);
        return;
      }

      const added = Store.addLink(groupId, { name, url, icon });
      if (!added) return;
      /* 向折叠的分组添加后自动展开，否则看不到新条目 */
      const hit = Store.locateGroup(groupId);
      if (hit && hit.group.collapsed) Store.updateGroup(groupId, { collapsed: false });
      renderFlow();
      toast("已添加条目");
      if (autoFetch && fetchUrl) requestLinkIconAfterSave(added.id, fetchUrl);
    },
    onDelete: isEdit
      ? () => { Store.removeLink(link.id); renderFlow(); toast("已删除条目"); }
      : undefined
  });

  iconCtl = bindLinkIconDialog(isEdit ? link.icon : "", initialName);
}

function confirmDialog(title, text, onOk) {
  dlg.className = "dlg";
  dlg.innerHTML = `
      <h3>${esc(title)}</h3>
      <div class="body"><span style="font-size:13px;color:var(--ink-2);line-height:1.7">${esc(text)}</span></div>
      <div class="acts">
        <button id="dlgCancel">取消</button>
        <button class="primary" id="dlgSave">确定</button>
      </div>`;
  mask.classList.add("open");
  dlg.querySelector("#dlgCancel").onclick = closeDialog;
  dlg.querySelector("#dlgSave").onclick = () => { onOk(); closeDialog(); };
}

/* 同步冲突弹窗：逐项对比本地 / 远端，用于裁决拉取合并时用哪边的值（推送始终覆盖远端）。
   返回 Promise<{ mode: "local"|"remote"|"mixed", sides } | null> */
function openConflictDialog(cf) {
  return new Promise(resolve => {
    const cut = (s, n) => {
      const t = String(s == null ? "" : s);
      return t.length > n ? t.slice(0, n) + "…" : t;
    };
    const safeTone = c => /^#[0-9a-f]{3,8}$/i.test(String(c || "")) ? c : "#8794a8";
    const valHTML = (p, side) => {
      if (p.tone) {
        const c = safeTone(side === "r" ? p.r : p.l);
        return `<div class="cfval tone"><i style="background:${c}"></i>${esc(c)}</div>`;
      }
      const t = cut(side === "r" ? p.r : p.l, 80);
      const lab = p.label ? `<span class="cfmini">${esc(p.label)}</span>` : "";
      return `<div class="cfval${p.url ? " url" : ""}">${lab}${t ? esc(t) : "<em>（空）</em>"}</div>`;
    };
    const pairHTML = p => `
        <div class="cfpair">
          <div class="cfcell"><span class="cflab">本地</span>${valHTML(p, "l")}</div>
          <div class="cfcell"><span class="cflab">远端</span>${valHTML(p, "r")}</div>
        </div>`;
    const pickHTML = (kind, id) => `
        <span class="cfpick" data-kind="${kind}" data-id="${esc(id)}">
          <button type="button" data-side="local" class="on">本地</button>
          <button type="button" data-side="remote">远端</button>
        </span>`;
    const cardHTML = (tag, name, pairs, kind, id) => `
        <div class="cfcard">
          <div class="cfhead">
            <span class="cftag">${tag}</span>
            <span class="cfname">${esc(cut(name, 22)) || "未命名"}</span>
            ${pickHTML(kind, id)}
          </div>
          ${pairs.map(pairHTML).join("")}
        </div>`;

    const cards = [];
    cf.cats.forEach(x => cards.push(
      cardHTML("分类", x.local, [{ l: x.local, r: x.remote }], "cats", x.id)
    ));
    cf.groups.forEach(x => {
      const pairs = [];
      if (x.titleDiff) pairs.push({ l: x.local, r: x.remote });
      if (x.toneDiff) pairs.push({ tone: true, l: x.localTone, r: x.remoteTone });
      if (x.collapsedDiff) pairs.push({
        label: "折叠态",
        l: x.localCollapsed ? "折叠" : "展开",
        r: x.remoteCollapsed ? "折叠" : "展开"
      });
      cards.push(cardHTML("分组", x.local, pairs, "groups", x.id));
    });
    cf.links.forEach(x => {
      const pairs = [];
      if (x.nameDiff) pairs.push({ l: x.local, r: x.remote });
      if (x.urlDiff) pairs.push({ url: true, l: x.localUrl, r: x.remoteUrl });
      if (x.iconDiff) pairs.push({
        label: "图标",
        l: x.localHasIcon ? "已设置图标" : "未设置图标",
        r: x.remoteHasIcon ? "已设置图标" : "未设置图标"
      });
      cards.push(cardHTML("条目", x.local, pairs, "links", x.id));
    });
    cf.inbox.forEach(x => cards.push(
      cardHTML("收集箱", x.local, [{ l: x.local, r: x.remote }], "inbox", x.id)
    ));

    const MAX = 8;
    const more = cards.length > MAX
      ? `<div class="cfmore">另有 ${cards.length - MAX} 处差异未展示</div>` : "";

    /* 逐项选择：默认本地；force 时全部覆盖为该方向 */
    const picks = new Map();
    const kinds = ["cats", "groups", "links", "inbox"];
    function buildSides(force) {
      const out = { cats: {}, groups: {}, links: {}, inbox: {} };
      kinds.forEach(k => cf[k].forEach(x => {
        out[k][x.id] = force || picks.get(k + ":" + x.id) || "local";
      }));
      return out;
    }
    function applyPicks() {
      const sides = buildSides(null);
      let r = 0, l = 0;
      kinds.forEach(k => Object.values(sides[k])
        .forEach(s => s === "remote" ? r++ : l++));
      const mode = r === 0 ? "local" : l === 0 ? "remote" : "mixed";
      finish({ mode, sides });
      closeDialog();
    }

    dlg.className = "dlg";
    dlg.innerHTML = `
        <h3>同步冲突</h3>
        <div class="body">
          <div class="cfsub">检测到 <b>${cf.total}</b> 处内容不一致，默认全部以本地为准，可逐项切换后点「应用选择」：</div>
          <div class="cflist">${cards.slice(0, MAX).join("")}${more}</div>
          <div class="cfnote">未冲突的内容会自动合并，双方独有的分类、分组、条目都会保留。</div>
        </div>
        <div class="acts cfacts">
          <button id="dlgCancel" class="quiet">取消</button>
          <button data-batch="local">以本地为准</button>
          <button data-batch="remote">以远端为准</button>
          <button data-apply class="primary">应用选择</button>
        </div>`;
    mask.classList.add("open");

    let settled = false;
    const obs = new MutationObserver(() => {
      if (!mask.classList.contains("open")) finish(null);
    });
    obs.observe(mask, { attributes: true, attributeFilter: ["class"] });
    function finish(v) {
      if (settled) return;
      settled = true;
      obs.disconnect();
      resolve(v);
    }

    dlg.querySelectorAll(".cfpick").forEach(p => {
      p.addEventListener("click", e => {
        const b = e.target.closest("[data-side]");
        if (!b) return;
        p.querySelectorAll("button").forEach(x => x.classList.toggle("on", x === b));
        picks.set(p.dataset.kind + ":" + p.dataset.id, b.dataset.side);
      });
    });
    dlg.querySelectorAll("[data-batch]").forEach(b => {
      b.onclick = () => {
        finish({ mode: b.dataset.batch, sides: buildSides(b.dataset.batch) });
        closeDialog();
      };
    });
    dlg.querySelector("[data-apply]").onclick = applyPicks;
    dlg.querySelector("#dlgCancel").onclick = () => { finish(null); closeDialog(); };
  });
}

/* ===================== 左栏 ===================== */
function renderNav() {
  const list = Store.categories();
  if (!list.some(c => c.id === current)) current = resolveDefaultCategoryId(list);

  document.getElementById("navlist").innerHTML = list.map(c => `
      <li>
        <button class="cat ${c.id === current ? "on" : ""}" data-id="${c.id}"
                title="${esc(c.name)}">
          <span class="ic">${esc(c.name.slice(0, 1))}</span>
          <span class="nm">${esc(c.name)}</span>
        </button>
        <span class="catops">
          <button data-act="renamecat" data-id="${c.id}" title="重命名">✎</button>
          <button data-act="delcat" data-id="${c.id}"
                  title="${list.length <= 1 ? "至少保留一个分类" : "删除分类"}"
                  ${list.length <= 1 ? "disabled" : ""}>✕</button>
        </span>
      </li>`).join("");
  renderDefaultCategory();
}

document.getElementById("navlist")?.addEventListener("click", e => {
  const op = e.target.closest("[data-act]");
  if (op) {
    e.stopPropagation();
    const id = op.dataset.id;
    const cat = Store.findCategory(id);
    if (!cat) return;

    if (op.dataset.act === "renamecat") {
      openDialog({
        title: "重命名分类",
        fields: [{ key: "name", label: "分类名称", value: cat.name }],
        onSave: v => { Store.renameCategory(id, v.name); renderNav(); renderFlow(); }
      });
    } else {
      if (Store.categories().length <= 1) {
        toast("至少保留一个分类");
        return;
      }
      confirmDialog("删除分类", `「${cat.name}」及其下所有分组与条目都会被删除，确定吗？`, () => {
        if (!Store.removeCategory(id)) {
          toast("至少保留一个分类");
          return;
        }
        renderNav(); renderFlow();
        toast("已删除分类");
      });
    }
    return;
  }
  const btn = e.target.closest("button.cat");
  if (btn) { current = btn.dataset.id; renderNav(); renderFlow(); }
});

document.getElementById("addcat").onclick = () => {
  openDialog({
    title: "新建分类",
    fields: [{ key: "name", label: "分类名称", value: "", placeholder: "例如：阅读 / 学习 / 财务" }],
    saveText: "创建",
    onSave: v => {
      const cat = Store.addCategory(v.name || "新分类");
      current = cat.id;
      renderNav(); renderFlow();
      toast("已创建分类");
    }
  });
};

/* ===================== 渲染 ===================== */
/* 六点拖拽手柄 */
const GRIP_SVG = `<svg viewBox="0 0 10 10" fill="currentColor">
    <circle cx="3.4" cy="2.3" r="1"/><circle cx="6.6" cy="2.3" r="1"/>
    <circle cx="3.4" cy="5"   r="1"/><circle cx="6.6" cy="5"   r="1"/>
    <circle cx="3.4" cy="7.7" r="1"/><circle cx="6.6" cy="7.7" r="1"/>
  </svg>`;

/* 一键打开分组内全部链接：叠放标签页 + 小箭头 */
const OPEN_ALL_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <rect x="3" y="8.5" width="10.5" height="10.5" rx="2.4"/>
    <path d="M7.6 8.5V5.8a2 2 0 0 1 2-2h6.6a2 2 0 0 1 2 2V13a2 2 0 0 1-2 2h-2.7"/>
    <path d="M12.6 16h4.4M15 13.6l2.4 2.4L15 18.4"/>
  </svg>`;

/* 竖向三个点：收起分组编辑 / 删除 */
const MORE_SVG = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <circle cx="12" cy="5" r="1.8"/><circle cx="12" cy="12" r="1.8"/>
    <circle cx="12" cy="19" r="1.8"/>
  </svg>`;

const EDIT_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
    <path d="M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17v3z"/>
    <path d="M13.5 6.5l3 3"/>
  </svg>`;

const TRASH_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
    <path d="M4 7h16"/><path d="M9 7V4.8h6V7"/>
    <path d="M6 7l1 12.2h10L18 7"/>
    <path d="M10 11v5M14 11v5"/>
  </svg>`;

function isOpenableUrl(url) {
  const u = Store.normalizeUrl(url);
  return !!u && u !== "#";
}

function openUrlInNewTab(url, active) {
  const u = Store.normalizeUrl(url);
  if (!isOpenableUrl(u)) return false;
  try {
    if (typeof chrome !== "undefined" && chrome.tabs && chrome.tabs.create) {
      chrome.tabs.create({ url: u, active: active !== false });
      return true;
    }
  } catch (e) { /* 回退到 window.open */ }
  window.open(u, "_blank", "noopener,noreferrer");
  return true;
}

function openableLinksOf(group) {
  return ((group && group.links) || []).filter(l => !softDeleted(l) && isOpenableUrl(l.url));
}

function linkIconOf(l) {
  return typeof Store.normalizeIcon === "function"
    ? Store.normalizeIcon(l && l.icon)
    : "";
}

function renderLink(l, g) {
  /* 空链接（或旧数据占位 "#"）不生成 href，点击不跳转 */
  const url = Store.normalizeUrl(l.url || "");
  const has = url && url !== "#";
  const icon = linkIconOf(l);
  const sqHTML = icon
    ? `<span class="sq has-icon"><img src="${esc(icon)}" alt="" draggable="false" /></span>`
    : `<span class="sq" style="background:${tint(g.tone, .13)};color:${g.tone}">${esc(initial(l.name))}</span>`;
  return `<a class="li${has ? "" : " nolink"}"${has
    ? ` href="${esc(url)}" target="_blank" rel="noopener"`
    : ` title="未设置链接，点 ✎ 补充"`} data-id="${l.id}" data-group="${g.id}"
               draggable="false">
      <span class="lead">
        ${sqHTML}
        <span class="grip" title="拖动排序">${GRIP_SVG}</span>
      </span>
      <span class="lb">${esc(l.name)}</span>
      <span class="lops">
        <button data-act="editlink" data-id="${l.id}" title="编辑">✎</button>
        <button data-act="dellink" data-id="${l.id}" title="删除">✕</button>
      </span>
    </a>`;
}

function renderGroup(g, colId) {
  const collapsed = !!g.collapsed;
  const links = g.links.filter(l => !softDeleted(l));
  const openable = links.filter(l => isOpenableUrl(l.url));
  const toggleTitle = collapsed
    ? `点击展开分组（${links.length} 个链接）`
    : "点击折叠分组";
  return `<section class="blk${collapsed ? " collapsed" : ""}" data-id="${g.id}" data-col="${colId}" style="--tone:${g.tone}">
      <div class="bh">
        <button type="button" class="bhmain" data-act="togglegroup" data-id="${g.id}"
                title="${toggleTitle}" aria-expanded="${collapsed ? "false" : "true"}"
                aria-label="${esc(g.title)}，${collapsed ? "已折叠，点击展开" : "已展开，点击折叠"}">
          <i></i>
          <b>${esc(g.title)}</b>
          <span class="gcount" title="${links.length} 个链接">${links.length}</span>
        </button>
        <span class="ops">
          <button data-act="addlink" data-id="${g.id}" title="添加条目">＋</button>
          <button data-act="openallgroup" data-id="${g.id}"
                  title="${openable.length ? `一键打开全部 ${openable.length} 个链接` : "该分组暂无可打开的链接"}"
                  ${openable.length ? "" : "disabled"}>${OPEN_ALL_SVG}</button>
          <button data-act="groupmenu" data-id="${g.id}" title="更多操作"
                  aria-haspopup="menu" aria-expanded="false">${MORE_SVG}</button>
        </span>
      </div>
      <div class="items" data-group="${g.id}">${links.map(l => renderLink(l, g)).join("")}</div>
    </section>`;
}

/* 折叠 / 展开：只切换当前块样式，并写回数据（会触发持久化与自动同步） */
function toggleGroupCollapse(id) {
  const hit = Store.locateGroup(id);
  if (!hit) return;
  const next = !hit.group.collapsed;
  Store.updateGroup(id, { collapsed: next });
  const blk = flow.querySelector(`.blk[data-id="${id}"]`);
  if (!blk) return;
  blk.classList.toggle("collapsed", next);
  const main = blk.querySelector(".bhmain");
  if (main) {
    const n = hit.group.links.filter(l => !softDeleted(l)).length;
    main.title = next ? `点击展开分组（${n} 个链接）` : "点击折叠分组";
    main.setAttribute("aria-expanded", String(!next));
    main.setAttribute("aria-label",
      `${hit.group.title}，${next ? "已折叠，点击展开" : "已展开，点击折叠"}`);
  }
}

/* 分组「更多」菜单：编辑 / 删除收进竖向三点 */
let groupMenuEl = null;
let groupMenuAnchor = null;

function closeGroupMenu(restoreFocus) {
  if (!groupMenuEl) return;
  const anchor = groupMenuAnchor;
  groupMenuEl.remove();
  groupMenuEl = null;
  groupMenuAnchor = null;
  if (anchor) {
    anchor.setAttribute("aria-expanded", "false");
    if (restoreFocus) anchor.focus();
  }
}

function openGroupMenu(anchor, groupId) {
  if (groupMenuEl && groupMenuAnchor === anchor) {
    closeGroupMenu();
    return;
  }
  closeGroupMenu();
  const menu = document.createElement("div");
  menu.className = "gmenu";
  menu.setAttribute("role", "menu");
  menu.dataset.groupId = groupId;
  menu.innerHTML = `
    <button type="button" role="menuitem" data-gact="editgroup" data-id="${groupId}">
      ${EDIT_SVG}<span>编辑分组</span>
    </button>
    <button type="button" role="menuitem" data-gact="delgroup" data-id="${groupId}" class="danger">
      ${TRASH_SVG}<span>删除分组</span>
    </button>`;
  document.body.appendChild(menu);
  groupMenuEl = menu;
  groupMenuAnchor = anchor;
  anchor.setAttribute("aria-expanded", "true");

  const r = anchor.getBoundingClientRect();
  const mw = menu.offsetWidth;
  const mh = menu.offsetHeight;
  let left = r.right - mw;
  left = Math.max(8, Math.min(window.innerWidth - mw - 8, left));
  let top = r.bottom + 5;
  if (top + mh > window.innerHeight - 8) top = Math.max(8, r.top - mh - 5);
  menu.style.left = left + "px";
  menu.style.top = top + "px";

  const first = menu.querySelector("button");
  if (first) setTimeout(() => first.focus(), 0);
}

function editGroupById(id) {
  const hit = Store.locateGroup(id);
  if (!hit) return;
  openDialog({
    title: "编辑分组",
    fields: [{ key: "title", label: "分组名称", value: hit.group.title }],
    tones: true, tone: hit.group.tone,
    onSave: v => {
      Store.updateGroup(id, { title: v.title || hit.group.title, tone: v.tone });
      renderFlow();
    },
    onDelete: () => {
      Store.removeGroup(id);
      Store.pruneEmptyColumns(current);
      renderFlow(); toast("已删除分组");
    }
  });
}

function deleteGroupById(id) {
  const hit = Store.locateGroup(id);
  if (!hit) return;
  confirmDialog("删除分组", `「${hit.group.title}」及其 ${hit.group.links.filter(l => !softDeleted(l)).length} 个条目会被删除。`, () => {
    Store.removeGroup(id);
    Store.pruneEmptyColumns(current);
    renderFlow(); toast("已删除分组");
  });
}

function openAllGroupLinks(id) {
  const hit = Store.locateGroup(id);
  if (!hit) return;
  const urls = openableLinksOf(hit.group).map(l => Store.normalizeUrl(l.url));
  if (!urls.length) {
    toast("该分组没有可打开的链接");
    return;
  }
  urls.forEach(url => openUrlInNewTab(url, false));
  toast(`已打开 ${urls.length} 个链接`);
}

document.addEventListener("pointerdown", e => {
  if (!groupMenuEl) return;
  if (groupMenuEl.contains(e.target)) return;
  if (groupMenuAnchor && groupMenuAnchor.contains(e.target)) return;
  closeGroupMenu();
});
document.addEventListener("keydown", e => {
  if (e.key === "Escape" && groupMenuEl) {
    e.preventDefault();
    closeGroupMenu(true);
  }
});
window.addEventListener("resize", () => closeGroupMenu());
window.addEventListener("blur", () => closeGroupMenu());
document.addEventListener("scroll", () => closeGroupMenu(), true);

function renderFlow() {
  closeGroupMenu();
  const cat = Store.findCategory(current);
  const flow = document.getElementById("flow");
  if (!cat) {
    flow.style.setProperty("--cols", 1);
    syncStageWidth();
    flow.innerHTML = "";
    measureNarrow();
    return;
  }

  /* 软删项保留在数据里，但界面上不占列 / 不占位 */
  const liveCols = cat.columns
    .map(col => ({ col, groups: col.groups.filter(g => !softDeleted(g)) }))
    .filter(x => x.groups.length);

  /* 0 列时 grid 的 repeat(0, …) 不合法，先按 1 列排 */
  flow.style.setProperty("--cols", Math.max(1, liveCols.length));

  syncStageWidth();

  /* 分类里没有可见的分组：界面给一个新建入口 */
  if (!liveCols.length) {
    flow.innerHTML = `
      <div class="flow-empty">
        <div class="fe-t">这个分类还没有分组</div>
        <button class="fe-add" data-act="addcolgroup" data-id="${cat.id}">＋ 新建分组</button>
      </div>`;
    measureNarrow();
    return;
  }

  flow.innerHTML = liveCols.map(({ col, groups }) => `
      <div class="col" data-col="${col.id}">
        <button class="colgrip" type="button" title="拖动调整列顺序" aria-label="拖动调整列顺序">${GRIP_SVG}</button>
        ${groups.map(g => renderGroup(g, col.id)).join("")}
        <button class="coladd" data-act="addgroup" data-id="${col.id}" title="在此列添加分组">＋</button>
      </div>`).join("");

  measureNarrow();
}

function measureNarrow() {
  const flow = document.getElementById("flow");
  const firstCol = flow.querySelector(".col");
  const w = firstCol ? firstCol.getBoundingClientRect().width : 999;
  flow.dataset.narrow = w < 232 ? "1" : "0";
}

/* ===================== 点击操作 ===================== */
const flow = document.getElementById("flow");

flow?.addEventListener("click", e => {
  // 点击拖拽手柄不触发链接跳转
  if (e.target.closest(".li .grip")) {
    e.preventDefault();
    e.stopPropagation();
    return;
  }

  const op = e.target.closest("[data-act]");
  if (!op) {
    /* 点分组标题栏（非按钮区）切换折叠 */
    const bh = e.target.closest(".blk .bh");
    if (bh && flow.contains(bh) && !e.target.closest(".ops")) {
      toggleGroupCollapse(bh.closest(".blk").dataset.id);
      return;
    }
    /* 空链接条目：点击不跳转，提示补充 */
    if (e.target.closest(".li.nolink")) {
      e.preventDefault();
      toast("该条目还未设置链接，点 ✎ 补充");
    }
    return;
  }

  e.preventDefault();
  e.stopPropagation();

  const act = op.dataset.act;
  const id = op.dataset.id;

  if (act === "addgroup") {
    openDialog({
      title: "添加分组",
      fields: [{ key: "title", label: "分组名称", value: "", placeholder: "例如：常用入口" }],
      tones: true, tone: randomTone(),
      saveText: "添加",
      onSave: v => {
        Store.addGroup(id, { title: v.title || "新分组", tone: v.tone });
        renderFlow(); toast("已添加分组");
      }
    });
    return;
  }

  if (act === "addcolgroup") {
    openDialog({
      title: "添加分组",
      fields: [{ key: "title", label: "分组名称", value: "", placeholder: "例如 ：常用入口" }],
      tones: true, tone: randomTone(),
      saveText: "添加",
      onSave: v => {
        /* 先建一列再把分组放进去：空列不会被留下 */
        const col = Store.addColumn(current, 0);
        if (!col) return;
        Store.addGroup(col.id, { title: v.title || "新分组", tone: v.tone });
        renderFlow(); toast("已添加分组");
      }
    });
    return;
  }

  if (act === "editgroup") {
    closeGroupMenu();
    editGroupById(id);
    return;
  }

  if (act === "delgroup") {
    closeGroupMenu();
    deleteGroupById(id);
    return;
  }

  if (act === "groupmenu") {
    openGroupMenu(op, id);
    return;
  }

  if (act === "openallgroup") {
    closeGroupMenu();
    openAllGroupLinks(id);
    return;
  }

  if (act === "togglegroup") {
    toggleGroupCollapse(id);
    return;
  }

  if (act === "addlink") {
    openLinkDialog({ groupId: id });
    return;
  }

  if (act === "editlink") {
    const hit = Store.locateLink(id);
    if (!hit) return;
    openLinkDialog({ link: hit.link });
    return;
  }

  if (act === "dellink") {
    Store.removeLink(id); renderFlow(); toast("已删除条目");
  }
});

document.addEventListener("click", e => {
  const op = e.target.closest(".gmenu [data-gact]");
  if (!op) return;
  e.preventDefault();
  e.stopPropagation();
  const act = op.dataset.gact;
  const id = op.dataset.id;
  closeGroupMenu();
  if (act === "editgroup") editGroupById(id);
  else if (act === "delgroup") deleteGroupById(id);
});

/* ===================== 拖拽 ===================== */
/* 自定义 pointer 拖拽：按住条目手柄或分组标题移动；
   拖到左侧分类上悬停会自动切页，切页后拖拽继续，可放到新页面任意位置 */
const DRAG_THRESHOLD = 5;
const CAT_SWITCH_DELAY = 450;
let dragActive = false;
let dragSource = null;
let dragGhost = null;
let dragGrab = { x: 0, y: 0 };
let pendingDrag = null;
let hoverCatId = null;
let catTimer = null;
let dropEl = null;
let insertHint = null;
let suppressClickUntil = 0;

flow?.addEventListener("pointerdown", e => {
  if (e.button !== 0) return;
  if (e.target.closest(".ops button, .lops button")) return;
  const colGrip = e.target.closest(".colgrip");
  const colEl = colGrip && colGrip.closest(".col");
  const li = e.target.closest(".li");
  const lead = e.target.closest(".li .lead");
  const blk = e.target.closest(".blk");
  const bh = e.target.closest(".bh");

  if (colGrip && colEl) {
    pendingDrag = { type: "column", id: colEl.dataset.col, el: colEl, x: e.clientX, y: e.clientY };
  } else if (lead && li) {
    /* 左侧图标区域（字母/手柄切换位）按下即可拖 */
    pendingDrag = { type: "link", id: li.dataset.id, el: li, x: e.clientX, y: e.clientY };
  } else if (bh && blk) {
    pendingDrag = { type: "group", id: blk.dataset.id, el: blk, x: e.clientX, y: e.clientY };
  } else {
    return;
  }
  e.preventDefault(); // 从手柄/标题按下时不选中文字
});

document.addEventListener("pointermove", e => {
  if (pendingDrag && !dragActive) {
    if (Math.hypot(e.clientX - pendingDrag.x, e.clientY - pendingDrag.y) < DRAG_THRESHOLD) return;
    beginDrag(e);
  }
  if (!dragActive) return;
  e.preventDefault();
  paintGhost(e);
  paintTarget(e);
});

document.addEventListener("pointerup", e => {
  if (!dragActive) { pendingDrag = null; return; }
  endDrag(e, true);
});

document.addEventListener("pointercancel", () => {
  pendingDrag = null;
  if (dragActive) endDrag(null, false);
});

/* 真正拖动过之后的 click（如恰好松开在链接上）不触发导航 */
document.addEventListener("click", e => {
  if (Date.now() < suppressClickUntil) {
    e.preventDefault();
    e.stopPropagation();
  }
}, true);

document.addEventListener("keydown", e => {
  if (e.key === "Escape" && dragActive) endDrag(null, false);
});

window.addEventListener("blur", () => {
  pendingDrag = null;
  if (dragActive) endDrag(null, false);
});

function beginDrag(e) {
  const p = pendingDrag;
  if (!p) return;
  dragActive = true;
  suppressClickUntil = Date.now() + 350;
  dragCtx = { type: p.type, id: p.id, cat: current };
  dragSource = p.el;

  const r = p.el.getBoundingClientRect();
  dragGrab = { x: p.x - r.left, y: p.y - r.top };

  dragGhost = p.el.cloneNode(true);
  dragGhost.classList.add("drag-ghost");
  dragGhost.classList.remove("dragging");
  dragGhost.style.width = r.width + "px";
  document.body.appendChild(dragGhost);

  p.el.classList.add("dragging");
  document.body.classList.add("dragging-now");
  paintGhost(e);
}

function paintGhost(e) {
  if (!dragGhost) return;
  dragGhost.style.left = (e.clientX - dragGrab.x) + "px";
  dragGhost.style.top = (e.clientY - dragGrab.y) + "px";
}

/* ---- 拖动分组时右侧出现的新建列投放区 ---- */
let newColZone = null;
function newColZoneRect() {
  const cols = [...flow.querySelectorAll(".col")];
  if (!cols.length) return null;
  const fr = flow.getBoundingClientRect();
  const last = cols[cols.length - 1].getBoundingClientRect();
  const w = Math.max(104, Math.min(180, prefs.colw, window.innerWidth - 16));
  let left = last.right + 10;
  if (left + w > window.innerWidth - 8) left = Math.max(8, window.innerWidth - w - 8);
  const maxBottom = Math.max(...cols.map(c => c.getBoundingClientRect().bottom));
  return {
    left,
    top: Math.max(fr.top - 8, 8),
    width: w,
    height: Math.max(120, maxBottom - fr.top + 8)
  };
}

function inNewColZone(x, y) {
  const r = newColZoneRect();
  if (!r) return false;
  return x >= r.left - 4 && x <= window.innerWidth &&
    y >= r.top - 16 && y <= r.top + r.height + 40;
}

function paintNewColZone(rect, capped, active) {
  if (!rect) { hideNewColZone(); return; }
  if (!newColZone) {
    newColZone = document.createElement("div");
    newColZone.className = "newcol-zone";
    newColZone.innerHTML = '<span class="ncz-plus">＋</span><span class="ncz-txt"></span>';
    document.body.appendChild(newColZone);
  }
  newColZone.classList.toggle("cap", !!capped);
  newColZone.classList.toggle("active", !!active && !capped);
  const txt = capped
    ? `已满 ${Store.getMaxColumns()} 列\n无法新建`
    : (active ? "松开\n新建一列" : "拖到这里\n新建一列");
  const span = newColZone.querySelector(".ncz-txt");
  if (span.textContent !== txt) span.textContent = txt;
  newColZone.style.left = rect.left + "px";
  newColZone.style.top = rect.top + "px";
  newColZone.style.width = rect.width + "px";
  newColZone.style.height = rect.height + "px";
  newColZone.classList.add("on");
}

function hideNewColZone() {
  if (newColZone) newColZone.classList.remove("on", "active", "cap");
}

/* 高亮放置目标；悬停在左侧分类上时启动自动切页 */
function paintTarget(e) {
  const under = document.elementFromPoint(e.clientX, e.clientY);
  const catBtn = under && under.closest(".nav button.cat");
  if (catBtn) {
    hideNewColZone();
    if (dragCtx.type === "column") {
      setDrop(null);
      clearCategoryMark();
      hideInsertHint();
      hideColumnHint();
      return;
    }
    setDrop(null);
    markCategory(catBtn);
    return;
  }
  clearCategoryMark();

  if (dragCtx.type === "column") {
    setDrop(null);
    hideInsertHint();
    hideNewColZone();
    const slot = columnMoveSlotAt(e.clientX, e.clientY);
    if (slot) showColumnHint(slot, "松开移动到这里");
    else hideColumnHint();
    return;
  }

  if (dragCtx.type === "group") {
    const cat = Store.findCategory(current);
    const capped = !cat || Store.countColumns(cat) >= Store.getMaxColumns();
    const rect = newColZoneRect();
    const inZone = !!rect && inNewColZone(e.clientX, e.clientY);
    paintNewColZone(rect, capped, inZone);
    setDrop(null);
    hideColumnHint();
    if (inZone) { hideInsertHint(); return; }
    /* 分组拖拽只移动分组：列内空白、列间缝隙或列下方空白都归到最近的列 */
    const col = (under && flow.contains(under) && under.closest(".col"))
      || colAtPoint(e.clientX, e.clientY);
    if (col) showInsertHint(col, indexAt(col, ".blk", e.clientY));
    else hideInsertHint();
    return;
  }

  if (!under) { setDrop(null); return; }
  /* 条目：只能放进已有分组（含空块）；靠近块的空白吸附到该块，其余位置不高亮、松手取消 */
  const blk = under.closest(".blk");
  if (blk && flow.contains(blk)) {
    /* 折叠的分组不接收条目，避免条目被放进看不见的位置 */
    setDrop(blk.classList.contains("collapsed") ? null : blk.querySelector(".items"));
    return;
  }
  const col = (flow.contains(under) && under.closest(".col"))
    || colAtPoint(e.clientX, e.clientY);
  const near = col && nearestBlk(col, e.clientY);
  setDrop(near ? near.querySelector(".items") : null);
}

function setDrop(el) {
  if (dropEl === el) return;
  if (dropEl) dropEl.classList.remove("drop");
  dropEl = el;
  if (dropEl) dropEl.classList.add("drop");
}

function markCategory(btn) {
  document.querySelectorAll(".nav button.cat.catdrop").forEach(b => {
    if (b !== btn) b.classList.remove("catdrop");
  });
  btn.classList.add("catdrop");
  if (hoverCatId === btn.dataset.id) return;
  hoverCatId = btn.dataset.id;
  clearCatTimer();
  if (hoverCatId === current) return;
  catTimer = setTimeout(() => {
    catTimer = null;
    current = btn.dataset.id;
    renderNav();
    renderFlow();
    if (dragGhost) dragGhost.classList.add("over-page");
    hoverCatId = null;
    dropEl = null;
    hideInsertHint();
    hideColumnHint();
    hideNewColZone();
  }, CAT_SWITCH_DELAY);
}

function clearCatTimer() {
  if (catTimer) { clearTimeout(catTimer); catTimer = null; }
}

function clearCategoryMark() {
  clearCatTimer();
  hoverCatId = null;
  document.querySelectorAll(".nav button.cat.catdrop")
    .forEach(b => b.classList.remove("catdrop"));
}

function indexAt(container, selector, y) {
  const kids = [...container.querySelectorAll(":scope > " + selector)]
    .filter(k => !k.classList.contains("dragging"));
  for (let i = 0; i < kids.length; i++) {
    const r = kids[i].getBoundingClientRect();
    if (y < r.top + r.height / 2) return i;
  }
  return kids.length;
}

/* 列内离 y 最近的块（排除正在拖的块）；距离超过阈值时归为“空白” */
const NEAR_BLK_GAP = 16;
function nearestBlk(col, y) {
  let best = null, bestD = Infinity;
  for (const k of col.querySelectorAll(":scope > .blk")) {
    if (k.classList.contains("dragging")) continue;
    if (k.classList.contains("collapsed")) continue;   // 折叠块不作为条目放置目标
    const r = k.getBoundingClientRect();
    const d = y < r.top ? r.top - y : (y > r.bottom ? y - r.bottom : 0);
    if (d < bestD) { bestD = d; best = k; }
  }
  return best && bestD <= NEAR_BLK_GAP ? best : null;
}

/* 按水平坐标找所属列（拖到列下方空白处也能落到该列末尾） */
function colAtPoint(x, y) {
  const fr = flow.getBoundingClientRect();
  if (y < fr.top - 16) return null;
  const cols = [...flow.querySelectorAll(".col")];
  if (!cols.length) return null;
  let best = null, bestD = Infinity;
  for (const col of cols) {
    const r = col.getBoundingClientRect();
    const d = x < r.left ? r.left - x : (x > r.right ? x - r.right : 0);
    if (d < bestD) { bestD = d; best = col; }
  }
  return bestD <= 60 ? best : null;
}

/* 拖动列时的落点：按其余列的水平中点判断插入位置，整片列区域都能命中 */
function columnMoveSlotAt(x, y) {
  const fr = flow.getBoundingClientRect();
  if (y < fr.top - 16) return null;
  if (y > window.innerHeight - 4) return null;
  const cols = [...flow.querySelectorAll(".col")].filter(c => !c.classList.contains("dragging"));
  if (!cols.length) return null;
  const rects = cols.map(c => c.getBoundingClientRect());
  let index = rects.length;
  for (let i = 0; i < rects.length; i++) {
    if (x < rects[i].left + rects[i].width / 2) { index = i; break; }
  }
  const w = rects[0].width;
  if (index <= 0) {
    const first = rects[0];
    return { index: 0, left: Math.max(8, first.left - w - 12), width: w, top: fr.top };
  }
  if (index >= rects.length) {
    const last = rects[rects.length - 1];
    return {
      index: rects.length,
      left: Math.min(window.innerWidth - w - 8, last.right + 4),
      width: w, top: fr.top
    };
  }
  const mid = (rects[index - 1].right + rects[index].left) / 2;
  return { index, left: mid - w / 2, width: w, top: fr.top };
}

/* 拖动列时的落点占位提示 */
let columnHint = null;
function showColumnHint(slot, label) {
  if (!columnHint) {
    columnHint = document.createElement("div");
    columnHint.className = "column-hint";
    columnHint.innerHTML = "<span></span>";
    document.body.appendChild(columnHint);
  }
  const text = label || "松开移动到这里";
  const span = columnHint.querySelector("span");
  if (span.textContent !== text) span.textContent = text;

  const cols = [...flow.querySelectorAll(".col")];
  const fr = flow.getBoundingClientRect();
  const maxBottom = cols.length
    ? Math.max(...cols.map(c => c.getBoundingClientRect().bottom)) : fr.top + 150;
  columnHint.style.left = slot.left + "px";
  columnHint.style.top = fr.top + "px";
  columnHint.style.width = slot.width + "px";
  columnHint.style.height = Math.max(150, maxBottom - fr.top) + "px";
  columnHint.classList.add("on");
}

function hideColumnHint() {
  if (columnHint) columnHint.classList.remove("on");
}

/* 拖分组时的插入位置提示线 */
function showInsertHint(col, idx) {
  const kids = [...col.querySelectorAll(":scope > .blk")]
    .filter(k => !k.classList.contains("dragging"));
  const cr = col.getBoundingClientRect();
  let y;
  if (!kids.length) y = cr.top + 8;
  else if (idx >= kids.length) y = kids[kids.length - 1].getBoundingClientRect().bottom + 6;
  else y = kids[idx].getBoundingClientRect().top - 6;
  if (!insertHint) {
    insertHint = document.createElement("div");
    insertHint.className = "insert-hint";
    insertHint.innerHTML = '<span class="tag">松开放在这里</span>';
    document.body.appendChild(insertHint);
  }
  insertHint.style.left = cr.left + "px";
  insertHint.style.top = y + "px";
  insertHint.style.width = cr.width + "px";
  insertHint.classList.add("on");
}

function hideInsertHint() {
  if (insertHint) insertHint.classList.remove("on");
}

function endDrag(e, commit) {
  const ctx = dragCtx;
  const fromCat = ctx ? ctx.cat : null;
  clearCategoryMark();
  setDrop(null);
  hideInsertHint();
  hideColumnHint();
  hideNewColZone();

  if (commit && ctx && e) {
    const under = document.elementFromPoint(e.clientX, e.clientY);
    dropAt(under, ctx, e, fromCat);
  }

  if (dragGhost) { dragGhost.remove(); dragGhost = null; }
  if (dragSource) dragSource.classList.remove("dragging");
  dragSource = null;
  document.body.classList.remove("dragging-now");
  pendingDrag = null;
  dragActive = false;
  dragCtx = null;
}

/* 松手放置：先看左侧分类，再看新页面内的具体位置 */
function dropAt(under, ctx, e, fromCat) {
  /* 拖动列：只调整列顺序，不新建列、不跨分类移动 */
  if (ctx.type === "column") {
    const slot = columnMoveSlotAt(e.clientX, e.clientY);
    if (!slot) return false;
    if (!Store.moveColumn(ctx.id, slot.index)) return false;
    renderFlow();
    toast("已调整列顺序");
    return true;
  }

  /* 分类按钮优先（拖到左栏分类上松手 = 移入该分类） */
  const catBtn = under && under.closest(".nav button.cat");
  if (catBtn) {
    const toCat = catBtn.dataset.id;
    if (toCat === fromCat) return false;
    const ok = ctx.type === "group"
      ? Store.moveGroupToCategory(ctx.id, toCat)
      : Store.moveLinkToCategory(ctx.id, toCat);
    if (!ok) return false;
    if (toCat === current) renderFlow();
    toast("已移动到「" + ((Store.findCategory(toCat) || {}).name || "分类") + "」");
    return true;
  }

  if (!under) return false;

  if (ctx.type === "group") {
    /* 右侧新建列投放区：只有在这里松手才会新建列 */
    if (inNewColZone(e.clientX, e.clientY)) {
      const cat = Store.findCategory(current);
      if (!cat || Store.countColumns(cat) >= Store.getMaxColumns()) return false;
      /* 拖到另一个分类再新建列：先把块挪进当前分类，列才会建在看得见的这一页 */
      if (fromCat && fromCat !== current) {
        if (!Store.moveGroupToCategory(ctx.id, current)) return false;
      }
      const curCat = Store.findCategory(current);
      const col = Store.createColumnWith(ctx.id, curCat ? Store.countColumns(curCat) : undefined);
      if (col) {
        renderFlow();
        toast("已新建一列");
        return true;
      }
      return false;
    }
    const col = (flow.contains(under) && under.closest(".col")) || colAtPoint(e.clientX, e.clientY);
    if (col) {
      const idx = indexAt(col, ".blk", e.clientY);
      Store.moveGroup(ctx.id, col.dataset.col, idx);
      Store.pruneEmptyColumns(fromCat);
      renderFlow();
      return true;
    }
    /* 目标分类一列都没有（空分类）：把分组移进去并补一列承载 */
    const cat = Store.findCategory(current);
    if (cat && Store.countColumns(cat) === 0) {
      if (Store.moveGroupToCategory(ctx.id, current)) {
        renderFlow();
        return true;
      }
    }
    return false;
  }

  const blk = under.closest(".blk");
  if (blk && flow.contains(blk) && !blk.classList.contains("collapsed")) {
    const idx = indexAt(blk.querySelector(".items"), ".li", e.clientY);
    Store.moveLink(ctx.id, blk.dataset.id, idx);
    renderFlow();
    return true;
  }

  /* 列内空白或列下方空白：只会吸附到靠近的已有块；其余位置松手取消（不新建分组） */
  const col = (flow.contains(under) && under.closest(".col")) || colAtPoint(e.clientX, e.clientY);
  if (col) {
    const near = nearestBlk(col, e.clientY);
    if (near) {
      const items = near.querySelector(".items");
      const idx = indexAt(items, ".li", e.clientY);
      Store.moveLink(ctx.id, near.dataset.id, idx);
      renderFlow();
      return true;
    }
  }
  return false;
}

/* ===================== 左栏分类拖拽排序 ===================== */
const navListEl = document.getElementById("navlist");
const CAT_DRAG_THRESHOLD = 5;
let catPendingDrag = null;
let catDragActive = false;
let catDragId = null;
let catDragSourceEl = null;
let catDragGhost = null;
let catDragGrab = { x: 0, y: 0 };
let catDropIndex = null;
let catInsertLine = null;

navListEl?.addEventListener("pointerdown", e => {
  if (e.button !== 0) return;
  if (e.target.closest(".catops button")) return;
  const btn = e.target.closest("button.cat");
  if (!btn || !navListEl.contains(btn)) return;
  catPendingDrag = { id: btn.dataset.id, el: btn, x: e.clientX, y: e.clientY };
});

document.addEventListener("pointermove", e => {
  if (catPendingDrag && !catDragActive) {
    if (Math.hypot(e.clientX - catPendingDrag.x, e.clientY - catPendingDrag.y) < CAT_DRAG_THRESHOLD) {
      return;
    }
    beginCatDrag(e);
  }
  if (!catDragActive) return;
  e.preventDefault();
  paintCatGhost(e);
  paintCatDrop(e);
});

document.addEventListener("pointerup", e => {
  if (catDragActive) { endCatDrag(e, true); return; }
  catPendingDrag = null;
});

document.addEventListener("pointercancel", () => {
  if (catDragActive) endCatDrag(null, false);
  else catPendingDrag = null;
});

document.addEventListener("keydown", e => {
  if (e.key === "Escape" && catDragActive) endCatDrag(null, false);
});

window.addEventListener("blur", () => {
  if (catDragActive) endCatDrag(null, false);
  else catPendingDrag = null;
});

function beginCatDrag(e) {
  const p = catPendingDrag;
  if (!p) return;
  catDragActive = true;
  suppressClickUntil = Date.now() + 350;
  catDragId = p.id;
  catDragSourceEl = p.el;
  const r = p.el.getBoundingClientRect();
  catDragGrab = { x: p.x - r.left, y: p.y - r.top };

  catDragGhost = p.el.cloneNode(true);
  catDragGhost.classList.remove("on", "catdrop", "cat-dragging");
  catDragGhost.classList.add("drag-ghost", "cat-drag-ghost");
  catDragGhost.removeAttribute("data-id");
  catDragGhost.removeAttribute("title");
  catDragGhost.style.width = r.width + "px";
  document.body.appendChild(catDragGhost);

  p.el.classList.add("cat-dragging");
  document.body.classList.add("dragging-now");
  paintCatGhost(e);
  paintCatDrop(e);
}

function paintCatGhost(e) {
  if (!catDragGhost) return;
  catDragGhost.style.left = (e.clientX - catDragGrab.x) + "px";
  catDragGhost.style.top = (e.clientY - catDragGrab.y) + "px";
}

function hideCatInsert() {
  if (catInsertLine) catInsertLine.classList.remove("on");
}

function paintCatDrop(e) {
  if (!navListEl) return;
  const items = [...navListEl.querySelectorAll("li")].filter(li => {
    const btn = li.querySelector("button.cat");
    return btn && btn.dataset.id !== catDragId;
  });
  const listRect = navListEl.getBoundingClientRect();
  const navRect = navListEl.closest(".nav")?.getBoundingClientRect() || listRect;
  const firstRect = items.length ? items[0].getBoundingClientRect() : listRect;
  const lastRect = items.length ? items[items.length - 1].getBoundingClientRect() : listRect;
  const inRange = e.clientX >= navRect.left - 80 && e.clientX <= navRect.right + 80 &&
    e.clientY >= firstRect.top - 100 && e.clientY <= lastRect.bottom + 100;
  if (!items.length || !inRange) {
    catDropIndex = null;
    hideCatInsert();
    return;
  }

  let idx = items.length;
  for (let i = 0; i < items.length; i++) {
    const r = items[i].getBoundingClientRect();
    if (e.clientY < r.top + r.height / 2) { idx = i; break; }
  }
  catDropIndex = idx;

  let y;
  if (idx < items.length) y = items[idx].getBoundingClientRect().top - 1;
  else y = items[items.length - 1].getBoundingClientRect().bottom + 1;
  if (!catInsertLine) {
    catInsertLine = document.createElement("div");
    catInsertLine.className = "cat-insert-line";
    document.body.appendChild(catInsertLine);
  }
  const lr = navListEl.getBoundingClientRect();
  catInsertLine.style.left = lr.left + "px";
  catInsertLine.style.top = y + "px";
  catInsertLine.style.width = lr.width + "px";
  catInsertLine.classList.add("on");
}

function endCatDrag(e, commit) {
  const id = catDragId;
  const idx = catDropIndex;
  if (catDragActive) suppressClickUntil = Date.now() + 350;
  if (catDragGhost) { catDragGhost.remove(); catDragGhost = null; }
  if (catDragSourceEl) { catDragSourceEl.classList.remove("cat-dragging"); catDragSourceEl = null; }
  document.body.classList.remove("dragging-now");
  hideCatInsert();
  catPendingDrag = null;
  catDragActive = false;
  catDragId = null;
  catDropIndex = null;
  if (!commit || !id || idx === null) return;
  if (Store.moveCategory(id, idx)) {
    renderNav();
    toast("已调整分类顺序");
  }
}

/* 尺寸变化重算 */
let rtm;
window.addEventListener("resize", () => {
  clearTimeout(rtm);
  rtm = setTimeout(measureNarrow, 120);
});

/* ===================== 数据操作 ===================== */
document.getElementById("btnExport").onclick = () => {
  const blob = new Blob([Store.exportJSON()], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "my-tab-data.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast("已导出 JSON");
};

document.getElementById("btnImport").onclick = () => {
  const inp = document.createElement("input");
  inp.type = "file";
  inp.accept = ".json,application/json";
  inp.onchange = () => {
    const f = inp.files[0];
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        Store.importJSON(reader.result);
        current = resolveDefaultCategoryId();
        renderNav(); renderFlow();
        toast("导入成功");
      } catch (err) {
        toast("文件格式不正确");
      }
    };
    reader.readAsText(f);
  };
  inp.click();
};

document.getElementById("btnReset").onclick = () => {
  confirmDialog("重置为空结构",
    `将清空所有分类、分组与条目，恢复成「1 个分类 · ${Store.getMaxColumns()} 列 · 每列 1 个空块」。确定吗？`, () => {
      Store.reset();
      current = resolveDefaultCategoryId();
      renderNav(); renderFlow(); renderInbox();
      toast("已重置为空结构");
    });
};

/* ---- 数据设置：软删数据概览 / 清理 ---- */
const softSummaryEl = document.getElementById("softSummary");
const softBreakdownEl = document.getElementById("softBreakdown");

function refreshSoftUI() {
  const list = Store.listSoftDeleted();
  const cats = list.cats.length;
  const groups = list.groups.length;
  const links = list.links.length;
  const total = cats + groups + links;

  if (softSummaryEl) {
    softSummaryEl.textContent = total ? `软删 ${total} 项` : "无软删";
    softSummaryEl.classList.toggle("has-soft", total > 0);
  }
  if (softBreakdownEl) {
    softBreakdownEl.textContent = total
      ? `分类 ${cats} · 分组 ${groups} · 条目 ${links}`
      : "暂无软删数据";
  }
}

const RECYCLE_ICON = {
  restore: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3.2-6.9"/><path d="M3 4v5h5"/></svg>`,
  folder: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 7.5A1.5 1.5 0 0 1 5 6h4l1.8 2h8.2a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z"/></svg>`,
  layers: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 4 8 4-8 4-8-4z"/><path d="m4 12 8 4 8-4"/><path d="m4 16 8 4 8-4"/></svg>`,
  empty: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.5A1.5 1.5 0 0 1 5 7h4l1.8 2H19a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 19 20H5a1.5 1.5 0 0 1-1.5-1.5z"/><path d="M9.5 14.5h5"/></svg>`
};

const RECYCLE_TAB_META = {
  cat: {
    emptyTitle: "暂无被软删的分类",
    emptyHint: "删除的分类会出现在这里，可逐个恢复并连同其下分组与条目一起回到原位置。"
  },
  grp: {
    emptyTitle: "暂无被软删的分组",
    emptyHint: "删除的分组会出现在这里，可逐个恢复并连同组内条目一起回到所属分类。"
  },
  lnk: {
    emptyTitle: "暂无被软删的条目",
    emptyHint: "删除的条目会出现在这里，可逐个恢复回到原分组。"
  }
};

const RECYCLE_LINK_COLORS = [
  "#3b6cf6", "#8b5cf6", "#0ea5a5", "#e0a13f",
  "#e0563f", "#e07a3f", "#2f9e44", "#64748b"
];

let recycleType = "cat";

function recycleLinkColor(key) {
  const s = String(key || "");
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return RECYCLE_LINK_COLORS[h % RECYCLE_LINK_COLORS.length];
}

function recycleInitial(name) {
  const s = String(name || "?").trim();
  return (s.charAt(0) || "?").toUpperCase();
}

function softTimeText(ts) {
  const diff = Math.max(0, Date.now() - (Number(ts) || 0));
  const min = Math.floor(diff / 60000);
  if (min < 1) return "刚刚";
  if (min < 60) return `${min} 分钟前`;
  const hour = Math.floor(min / 60);
  if (hour < 24) return `${hour} 小时前`;
  const day = Math.floor(hour / 24);
  if (day < 7) return `${day} 天前`;
  return `${Math.floor(day / 7)} 周前`;
}

function softFullTime(ts) {
  const d = new Date(Number(ts) || 0);
  const p = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function recycleRowHtml(type, item) {
  const time = `<span class="rcTime" title="删除于 ${esc(softFullTime(item.deletedAt))}">${esc(softTimeText(item.deletedAt))}</span>`;
  const button = `<button type="button" class="rcRestore" data-id="${esc(item.id)}">${RECYCLE_ICON.restore}恢复</button>`;

  if (type === "cat") {
    return `
      <div class="rcItem" data-id="${esc(item.id)}">
        <span class="rcItemIcon cat" aria-hidden="true">${RECYCLE_ICON.folder}</span>
        <span class="rcItemText">
          <span class="rcItemTitle">${esc(item.name)}</span>
          <span class="rcItemMeta">
            <span class="rcPath">原位置：分类列表</span>
            <span class="rcDot"></span>
            <span>含 ${item.groupCount} 个分组 · ${item.linkCount} 个条目</span>
          </span>
        </span>
        ${time}
        ${button}
      </div>`;
  }

  if (type === "grp") {
    const tone = /^#[0-9a-f]{3,8}$/i.test(String(item.tone || "")) ? item.tone : "#64748b";
    return `
      <div class="rcItem" data-id="${esc(item.id)}">
        <span class="rcItemIcon grp" style="color:${tone}" aria-hidden="true">${RECYCLE_ICON.layers}</span>
        <span class="rcItemText">
          <span class="rcItemTitle">${esc(item.title)}</span>
          <span class="rcItemMeta">
            <span class="rcPath">所属分类：${esc(item.catName)}</span>
            <span class="rcDot"></span>
            <span>含 ${item.linkCount} 个条目</span>
          </span>
        </span>
        ${time}
        ${button}
      </div>`;
  }

  const icon = item.icon
    ? `<span class="rcItemIcon lnk has-img" aria-hidden="true"><img src="${esc(item.icon)}" alt=""></span>`
    : `<span class="rcItemIcon lnk" style="background:${recycleLinkColor(item.name || item.url)}" aria-hidden="true">${esc(recycleInitial(item.name || item.url))}</span>`;
  return `
    <div class="rcItem" data-id="${esc(item.id)}">
      ${icon}
      <span class="rcItemText">
        <span class="rcItemTitle">${esc(item.name)}</span>
        <span class="rcItemMeta">
          <span class="rcPath">所属分组：${esc(item.catName)} / ${esc(item.groupTitle)}</span>
          <span class="rcDot"></span>
          <span>${esc(item.url)}</span>
        </span>
      </span>
      ${time}
      ${button}
    </div>`;
}

function renderRecycleDialog() {
  if (!dlg.classList.contains("recycleDlg") || !mask.classList.contains("open")) return;
  const list = Store.listSoftDeleted();
  const counts = {
    cat: list.cats.length,
    grp: list.groups.length,
    lnk: list.links.length
  };
  const total = counts.cat + counts.grp + counts.lnk;

  dlg.querySelectorAll(".rcTab").forEach(btn => {
    const type = btn.dataset.type;
    const on = type === recycleType;
    btn.classList.toggle("active", on);
    btn.setAttribute("aria-selected", on ? "true" : "false");
    const badge = btn.querySelector(".rcTabCount");
    if (badge) {
      badge.textContent = String(counts[type]);
      badge.classList.toggle("zero", counts[type] === 0);
    }
  });

  const listEl = dlg.querySelector("#rcList");
  if (listEl) {
    const items = recycleType === "cat"
      ? list.cats
      : recycleType === "grp"
        ? list.groups
        : list.links;
    if (!items.length) {
      const meta = RECYCLE_TAB_META[recycleType];
      listEl.innerHTML = `
        <div class="rcEmpty">
          ${RECYCLE_ICON.empty}
          <b>${esc(meta.emptyTitle)}</b>
          <span>${esc(meta.emptyHint)}</span>
        </div>`;
    } else {
      listEl.innerHTML = items.map(item => recycleRowHtml(recycleType, item)).join("");
    }
  }

  const foot = dlg.querySelector("#rcFootNote");
  if (foot) {
    foot.innerHTML = total
      ? `共 ${total} 项被软删内容 · <b>仅支持逐项恢复</b>，不提供批量恢复`
      : "暂无被软删内容";
  }
}

function openRecycleDialog() {
  const all = Store.listSoftDeleted();
  const counts = { cat: all.cats.length, grp: all.groups.length, lnk: all.links.length };
  if (!counts[recycleType]) {
    recycleType = ["cat", "grp", "lnk"].find(k => counts[k] > 0) || "cat";
  }

  dlg.className = "dlg recycleDlg";
  dlg.innerHTML = `
    <div class="rcHead">
      <div class="rcTitleWrap">
        <span class="rcIcon" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
            stroke-linecap="round" stroke-linejoin="round">
            <path d="M3 12a9 9 0 1 0 3.2-6.9" />
            <path d="M3 4v5h5" />
            <path d="M12 8v4l2.6 1.6" />
          </svg>
        </span>
        <div class="rcTitleText">
          <h3>恢复软删数据</h3>
          <p>仅支持逐个恢复，不支持批量恢复；恢复后回到原来的位置</p>
        </div>
      </div>
      <button type="button" class="rcClose" id="rcClose" aria-label="关闭">✕</button>
    </div>
    <div class="rcTabs" role="tablist" aria-label="软删数据类型">
      <button type="button" class="rcTab active" data-type="cat" role="tab" aria-selected="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
          stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M3.5 7.5A1.5 1.5 0 0 1 5 6h4l1.8 2h8.2a1.5 1.5 0 0 1 1.5 1.5v8A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z" />
        </svg>
        分类软删
        <span class="rcTabCount" data-count="cat">0</span>
      </button>
      <button type="button" class="rcTab" data-type="grp" role="tab" aria-selected="false">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
          stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="m12 4 8 4-8 4-8-4z" />
          <path d="m4 12 8 4 8-4" />
          <path d="m4 16 8 4 8-4" />
        </svg>
        分组软删
        <span class="rcTabCount" data-count="grp">0</span>
      </button>
      <button type="button" class="rcTab" data-type="lnk" role="tab" aria-selected="false">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
          stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M10 14a4 4 0 0 0 5.7 0l3-3A4 4 0 0 0 13 5.3l-1.4 1.4" />
          <path d="M14 10a4 4 0 0 0-5.7 0l-3 3A4 4 0 0 0 11 18.7l1.4-1.4" />
        </svg>
        条目软删
        <span class="rcTabCount" data-count="lnk">0</span>
      </button>
    </div>
    <div class="rcBody">
      <div class="rcList" id="rcList"></div>
    </div>
    <div class="rcFoot">
      <span class="rcFootNote" id="rcFootNote"></span>
      <button type="button" class="rcCloseBtn" id="rcClose2">关闭</button>
    </div>`;
  mask.classList.add("open");

  dlg.querySelector("#rcClose").onclick = closeDialog;
  dlg.querySelector("#rcClose2").onclick = closeDialog;
  dlg.querySelectorAll(".rcTab").forEach(btn => {
    btn.onclick = () => {
      recycleType = btn.dataset.type;
      renderRecycleDialog();
    };
  });

  const listEl = dlg.querySelector("#rcList");
  listEl.addEventListener("click", e => {
    const btn = e.target.closest(".rcRestore");
    if (!btn || btn.disabled) return;
    const row = btn.closest(".rcItem");
    if (!row) return;
    const kind = recycleType;
    const id = btn.dataset.id;
    btn.disabled = true;
    btn.textContent = "恢复中…";
    row.classList.add("removing");

    setTimeout(() => {
      const res = Store.restoreSoftDeleted(kind, id);
      if (!res) {
        renderRecycleDialog();
        refreshSoftUI();
        toast("恢复失败，内容可能已不存在");
        return;
      }
      renderNav();
      renderFlow();
      renderInbox();
      renderRecycleDialog();
      refreshSoftUI();
      if (kind === "cat") {
        const extra = (res.groups || res.links)
          ? `，含 ${res.groups} 个分组、${res.links} 个条目`
          : "";
        toast(`已恢复分类「${res.name}」${extra}`);
      } else if (kind === "grp") {
        const extra = res.links ? `，含 ${res.links} 个条目` : "";
        toast(`已恢复分组「${res.title}」${extra}`);
      } else {
        toast(`已恢复条目「${res.name}」`);
      }
    }, 200);
  });

  renderRecycleDialog();
  const closeBtn = dlg.querySelector("#rcClose");
  if (closeBtn) closeBtn.focus({ preventScroll: true });
}

document.getElementById("btnRecycle").onclick = () => openRecycleDialog();

document.getElementById("btnPurgeSoft").onclick = () => {
  const c = Store.countSoftDeleted();
  if (!c.total) {
    toast("没有需要清理的软删数据");
    return;
  }
  const list = Store.listSoftDeleted();
  const parts = [];
  if (list.cats.length) parts.push(`${list.cats.length} 个分类`);
  if (list.groups.length) parts.push(`${list.groups.length} 个分组`);
  if (list.links.length) parts.push(`${list.links.length} 个条目`);
  if (c.inbox) parts.push(`${c.inbox} 条收集箱内容`);
  const countText = parts.length ? parts.join("、") : "软删数据";
  const childNote = (list.cats.length + list.groups.length) > 0
    ? "（含被父级连带删除的子项）" : "";
  const syncNote = autoSyncCfg() ? "清理结果会在下一次同步时写回云端。" : "";
  confirmDialog(
    "清理全部软删数据",
    `将彻底删除 ${countText}${childNote}，且无法恢复。${syncNote}确定吗？`,
    () => {
      const r = Store.purgeSoftDeleted();
      if (!Store.findCategory(current)) {
        current = resolveDefaultCategoryId();
      }
      renderNav(); renderFlow(); renderInbox();
      refreshSoftUI();
      toast(`已清理 ${r.total} 项软删数据`);
    }
  );
};

/* 面板打开时软删数量 / 图标数量可能已变化，实时刷新提示 */
Store.subscribe(() => {
  if (drawer.classList.contains("open")) {
    refreshSoftUI();
    if (!batchIconsRunning) refreshBatchIconsUI();
  }
});

/* ===================== 批量获取条目图标 ===================== */
const batchIconsBtn = document.getElementById("btnBatchIcons");
const batchIconsSummary = document.getElementById("iconBatchSummary");
const batchIconsHint = document.getElementById("iconBatchHint");
const BATCH_ICON_CONCURRENCY = 4;
let batchIconsRunning = false;
let batchIconsCancel = false;

function isBatchIconUrl(url) {
  const raw = String(url || "").trim();
  if (!raw || raw === "#") return false;
  const u = Store.normalizeUrl(raw);
  return /^https?:\/\//i.test(u) && !u.startsWith("javascript:");
}

function collectBatchIconTargets() {
  let total = 0;
  let missing = 0;
  const urlMap = new Map();
  Store.categories().forEach(cat => {
    (cat.columns || []).forEach(col => {
      (col.groups || []).forEach(g => {
        if (softDeleted(g)) return;
        (g.links || []).forEach(l => {
          if (!l || softDeleted(l)) return;
          total++;
          if (l.icon) return;
          if (!isBatchIconUrl(l.url)) return;
          missing++;
          const key = Store.normalizeUrl(String(l.url).trim());
          if (!urlMap.has(key)) urlMap.set(key, []);
          urlMap.get(key).push(l.id);
        });
      });
    });
  });
  return {
    total,
    missing,
    urls: [...urlMap.entries()].map(([url, ids]) => ({ url, ids }))
  };
}

function refreshBatchIconsUI() {
  if (!batchIconsBtn || batchIconsRunning) return;
  const t = collectBatchIconTargets();
  if (batchIconsSummary) {
    batchIconsSummary.textContent = t.missing
      ? `缺少 ${t.missing} 个`
      : (t.total ? "图标已齐全" : "暂无条目");
    batchIconsSummary.classList.toggle("ok", !t.missing && t.total > 0);
  }
  if (batchIconsHint) {
    batchIconsHint.className = "iconBatchHint";
    batchIconsHint.textContent = !t.total
      ? "还没有条目，先添加或导入一些条目吧。"
      : (t.missing
        ? `共 ${t.total} 个条目，其中 ${t.missing} 个还没有图标。`
        : `共 ${t.total} 个条目，所有条目都已设置图标。`);
  }
  batchIconsBtn.textContent = t.missing ? "开始获取" : "无需获取";
  batchIconsBtn.disabled = !t.missing;
  batchIconsBtn.classList.remove("stop");
}

async function runBatchIcons(targets) {
  batchIconsRunning = true;
  batchIconsCancel = false;
  const queue = targets.urls.slice();
  const total = queue.length;
  let done = 0;
  let success = 0;
  let failed = 0;
  const buffer = [];

  const applyBuffer = () => {
    if (!buffer.length) return;
    const n = Store.updateLinkIcons(buffer);
    buffer.length = 0;
    if (n) renderFlow();
  };
  const setProgress = () => {
    if (batchIconsSummary) {
      batchIconsSummary.textContent = `获取中 ${done} / ${total}`;
      batchIconsSummary.classList.remove("ok");
    }
    if (batchIconsHint) {
      batchIconsHint.className = "iconBatchHint busy";
      batchIconsHint.textContent = `正在获取站点图标… 成功 ${success} 个${failed ? ` · 失败 ${failed} 个` : ""}`;
    }
  };

  batchIconsBtn.disabled = false;
  batchIconsBtn.textContent = "停止";
  batchIconsBtn.classList.add("stop");
  setProgress();

  const worker = async () => {
    while (!batchIconsCancel) {
      const item = queue.shift();
      if (!item) return;
      let icon = "";
      try {
        const info = await SiteIcon.refreshInfo(item.url);
        icon = info && info.icon ? Store.normalizeIcon(info.icon) : "";
      } catch (e) {
        icon = "";
      }
      done++;
      if (icon) {
        item.ids.forEach(id => buffer.push({ id, icon }));
        success += item.ids.length;
      } else {
        failed += item.ids.length;
      }
      if (buffer.length >= 12) applyBuffer();
      if (!batchIconsRunning) return;
      setProgress();
    }
  };

  const workers = [];
  const n = Math.min(BATCH_ICON_CONCURRENCY, queue.length);
  for (let i = 0; i < n; i++) workers.push(worker());
  await Promise.all(workers);
  applyBuffer();

  const stopped = batchIconsCancel;
  batchIconsRunning = false;
  batchIconsBtn.disabled = false;
  batchIconsBtn.classList.remove("stop");
  refreshBatchIconsUI();
  if (batchIconsHint) {
    batchIconsHint.className = "iconBatchHint " + (failed ? "err" : "ok");
    batchIconsHint.textContent = stopped
      ? `已停止：成功获取 ${success} 个图标${failed ? `，失败 ${failed} 个` : ""}。`
      : `批量获取完成：成功获取 ${success} 个图标${failed ? `，失败 ${failed} 个` : ""}。`;
  }
  renderFlow();
  if (stopped) toast(`已停止，已获取 ${success} 个图标`);
  else if (success) toast(`已为 ${success} 个条目获取图标`);
  else toast("未获取到新图标");
}

batchIconsBtn?.addEventListener("click", () => {
  if (batchIconsRunning) {
    batchIconsCancel = true;
    batchIconsBtn.disabled = true;
    batchIconsBtn.textContent = "正在停止…";
    return;
  }
  const targets = collectBatchIconTargets();
  if (!targets.missing) {
    refreshBatchIconsUI();
    return;
  }
  if (typeof SiteIcon === "undefined") {
    toast("当前环境不支持自动获取图标");
    return;
  }
  /* ensurePermission 必须在点击手势中同步调用 */
  let permission;
  if (typeof LinkMeta !== "undefined" && LinkMeta.canFetch()) {
    permission = Promise.resolve(true);
  } else if (typeof LinkMeta !== "undefined" && LinkMeta.hasApi()) {
    permission = LinkMeta.ensurePermission();
  } else {
    permission = Promise.resolve(false);
  }
  Promise.resolve(permission).then(granted => {
    if (!granted) {
      if (batchIconsHint) {
        batchIconsHint.className = "iconBatchHint err";
        batchIconsHint.textContent = "未授权读取网页，无法自动获取图标。";
      }
      toast("未授权读取网页，无法批量获取图标");
      return;
    }
    runBatchIcons(targets);
  });
});

/* ===================== 浏览器书签导入 ===================== */
/* 递归读取书签树，收集所有含链接的文件夹 */
function collectFolders(node, path, out) {
  const title = (node.title || "").trim();
  const here = title && node.id !== "0" ? path.concat(title) : path;

  const children = node.children || [];
  const links = children.filter(c => c.url);
  const subs = children.filter(c => !c.url);

  if (links.length) {
    out.push({
      id: node.id,
      name: title || "未命名文件夹",
      path: here.join(" / "),
      parentPath: path.join(" / "),
      depth: here.length,
      links: links.map(l => ({
        name: (l.title || "").trim() || l.url,
        url: l.url
      }))
    });
  }
  subs.forEach(s => collectFolders(s, here, out));
  return out;
}

function readBookmarks() {
  return new Promise((resolve, reject) => {
    if (typeof chrome === "undefined" || !chrome.bookmarks) {
      reject(new Error("当前环境无法访问书签（需在扩展中使用）"));
      return;
    }
    chrome.bookmarks.getTree(tree => {
      const err = chrome.runtime && chrome.runtime.lastError;
      if (err) { reject(new Error(err.message)); return; }
      const folders = collectFolders(tree[0], [], []);
      resolve(folders);
    });
  });
}

/* 智能排版：按视口高度估算，自动分列、拆分大文件夹并折叠部分分组 */
const BM_SPLIT_MAX = 10;    // 单个分组最多 10 条书签，超出均分成多组
const BM_HEAD_H = 34;       // 分组标题栏估算高度
const BM_LINK_H = 32;       // 单条书签估算高度
const BM_GROUP_GAP = 12;    // 列内分组间距
const BM_COL_PAD = 24;      // 列底部留白

function bmViewportBudget() {
  const vh = (typeof window !== "undefined" && window.innerHeight) || 900;
  return Math.max(340, vh - 250);
}

function bmBlockHeight(g) {
  const n = (g.links || []).length;
  return g.collapsed ? BM_HEAD_H : BM_HEAD_H + 7 + n * BM_LINK_H;
}

function bmColumnHeight(groups) {
  if (!groups.length) return 0;
  return groups.reduce((sum, g) => sum + bmBlockHeight(g), 0)
    + (groups.length - 1) * BM_GROUP_GAP + BM_COL_PAD;
}

function bmExistingForHeight(col) {
  return (col.groups || [])
    .filter(g => g && !softDeleted(g))
    .map(g => ({
      collapsed: !!g.collapsed,
      links: (g.links || []).filter(l => l && !softDeleted(l))
    }));
}

function bmBuildGroups(folders, smart) {
  const out = [];
  folders.forEach((folder, fi) => {
    const links = (folder.links || []).slice();
    if (!links.length) return;
    const tone = Store.TONES[fi % Store.TONES.length];
    if (smart && links.length > BM_SPLIT_MAX) {
      const chunks = Math.ceil(links.length / BM_SPLIT_MAX);
      const base = Math.floor(links.length / chunks);
      const rem = links.length % chunks;
      let at = 0;
      for (let i = 0; i < chunks; i++) {
        const size = base + (i < rem ? 1 : 0);
        out.push({
          title: `${folder.name} · ${i + 1}/${chunks}`,
          tone,
          links: links.slice(at, at + size),
          sourceId: folder.id,
          sourceName: folder.name,
          chunkIndex: i,
          chunks,
          collapsed: false
        });
        at += size;
      }
    } else {
      out.push({
        title: folder.name,
        tone,
        links,
        sourceId: folder.id,
        sourceName: folder.name,
        chunkIndex: 0,
        chunks: 1,
        collapsed: false
      });
    }
  });
  return out;
}

/* 生成导入方案（供预览与实际导入共用） */
function bmPlanImport(folders, targetCat, smart) {
  const groups = bmBuildGroups(folders, smart);
  if (!groups.length) return null;

  const budget = bmViewportBudget();
  const maxCols = Math.max(1, Store.getMaxColumns());

  const existingCols = targetCat ? targetCat.columns
    .map(col => ({
      colId: col.id,
      existing: bmExistingForHeight(col),
      groups: []
    }))
    .filter(c => c.existing.length) : [];
  const existingLive = existingCols.length;

  const totalCols = existingLive === 0
    ? Math.min(maxCols, groups.length)
    : Math.min(maxCols, existingLive + groups.length);

  const columns = existingCols.slice();
  while (columns.length < totalCols) {
    columns.push({ colId: null, existing: [], groups: [] });
  }

  /* 先把分组按估算高度分到负载最轻的列；智能模式下初始都按折叠态估算 */
  const loads = columns.map(c => bmColumnHeight(c.existing));
  const estimateWeight = g => BM_HEAD_H + BM_GROUP_GAP +
    (smart ? 0 : g.links.length * BM_LINK_H + 7);
  groups.forEach(g => {
    let target = 0;
    for (let i = 1; i < columns.length; i++) {
      if (loads[i] < loads[target]) target = i;
    }
    columns[target].groups.push(g);
    loads[target] += estimateWeight(g);
  });

  const existingHasExpanded = existingCols.some(c => c.existing.some(g => !g.collapsed));

  if (smart) {
    columns.forEach(c => c.groups.forEach(g => { g.collapsed = true; }));

    const heightOfColumn = c => bmColumnHeight(
      c.existing.concat(c.groups.map(g => ({ collapsed: g.collapsed, links: g.links })))
    );

    const items = [];
    columns.forEach(c => c.groups.forEach((g, gi) => {
      items.push({ g, c, gi, order: items.length });
    }));
    /* 优先展开每列第一个分组，再按书签数从少到多尝试展开更多小分组 */
    const firstPerCol = items.filter(it => it.gi === 0);
    const rest = items.filter(it => it.gi > 0)
      .sort((a, b) => (a.g.links.length - b.g.links.length) || (a.order - b.order));
    let anyExpanded = existingHasExpanded;
    firstPerCol.concat(rest).forEach(it => {
      it.g.collapsed = false;
      if (heightOfColumn(it.c) <= budget) {
        anyExpanded = true;
      } else {
        it.g.collapsed = true;
      }
    });

    /* 不能全部折叠：至少强制展开一组（选展开后总高度最低的） */
    if (!anyExpanded && items.length) {
      let best = null;
      let bestScore = Infinity;
      items.forEach(it => {
        const score = heightOfColumn(it.c) + it.g.links.length * BM_LINK_H + 7;
        if (score < bestScore) { bestScore = score; best = it; }
      });
      if (best) best.g.collapsed = false;
    }
  } else {
    columns.forEach(c => c.groups.forEach(g => { g.collapsed = false; }));
  }

  const allGroups = columns.flatMap(c => c.groups);
  const heights = columns.map(c => bmColumnHeight(
    c.existing.concat(c.groups.map(g => ({ collapsed: g.collapsed, links: g.links })))
  ));
  const maxHeight = heights.length ? Math.max(...heights) : 0;

  return {
    columns,
    groups: allGroups,
    totalGroups: allGroups.length,
    totalLinks: allGroups.reduce((s, g) => s + g.links.length, 0),
    collapsedCount: allGroups.filter(g => g.collapsed).length,
    totalCols: columns.length,
    budget,
    maxHeight,
    fits: maxHeight <= budget,
    smart
  };
}

document.getElementById("btnBookmarks").onclick = async () => {
  let folders;
  try {
    folders = await readBookmarks();
  } catch (e) {
    toast(e.message || "读取书签失败");
    return;
  }

  if (!folders.length) {
    toast("没有找到可导入的书签文件夹");
    return;
  }

  const cats = Store.categories();
  const picked = new Set(folders.map(f => f.id));   // 默认全选
  let asNewCategory = true;
  let smart = true;
  const initialCat = cats.find(c => c.id === current) || cats[0] || null;
  let targetCat = initialCat ? initialCat.id : null;
  const defaultCatName = "浏览器书签";

  const folderRows = folders.map(f => {
    const chunks = Math.ceil(f.links.length / BM_SPLIT_MAX);
    const pathText = f.parentPath || f.path || "根目录";
    return `
      <label class="bmRow" data-fid="${esc(f.id)}"
             data-search="${esc((f.name + " " + (f.path || "")).toLowerCase())}"
             title="${esc(f.path || f.name)}">
        <input type="checkbox" checked data-fid="${esc(f.id)}" />
        <span class="bmCheck" aria-hidden="true">
          <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2"
            stroke-linecap="round" stroke-linejoin="round"><path d="m2.5 6.3 2.4 2.4 4.6-5"/></svg>
        </span>
        <span class="bmFolderIcon" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
            stroke-linecap="round" stroke-linejoin="round">
            <path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>
          </svg>
        </span>
        <span class="bmRowText">
          <span class="bmRowName">${esc(f.name)}</span>
          <span class="bmRowPath">${esc(pathText)}</span>
        </span>
        <span class="bmRowMeta">
          <span class="bmSplitTag"${chunks > 1 ? "" : " hidden"}>拆 ${chunks} 组</span>
          <span class="bmCount">${f.links.length}</span>
        </span>
      </label>`;
  }).join("");

  const catOptions = cats.map(c => `
      <button type="button" class="bmCatOpt${c.id === targetCat ? " on" : ""}" data-cat="${esc(c.id)}">
        <span class="bmCatIcon">${esc(c.name.slice(0, 1))}</span>
        <span class="bmCatText">
          <span class="bmCatName">${esc(c.name)}</span>
          <span class="bmCatMeta">${Store.countGroups(c)} 组 · ${Store.countCategory(c)} 条</span>
        </span>
      </button>`).join("");

  openDialog({
    title: "导入浏览器书签",
    fields: [],
    wide: true,
    customHTML: `
        <div class="bmTop">
          <span class="bmTopIcon" aria-hidden="true">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
              stroke-linecap="round" stroke-linejoin="round">
              <path d="M6.5 4.5h11a1.5 1.5 0 0 1 1.5 1.5v14l-7-4-7 4V6a1.5 1.5 0 0 1 1.5-1.5z"/>
            </svg>
          </span>
          <span class="bmTopText">
            <b>选择要导入的文件夹</b>
            <span>已选 <strong id="bmSelCount">0</strong> 个文件夹 · <strong id="bmSelLinks">0</strong> 条书签</span>
          </span>
        </div>

        <div class="bmToolbar">
          <label class="bmSearch">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
              stroke-linecap="round" aria-hidden="true">
              <circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/>
            </svg>
            <input id="bmSearch" type="text" placeholder="搜索文件夹…" autocomplete="off" spellcheck="false" />
          </label>
          <button type="button" class="bmSelectAll" id="bmSelectAll">取消全选</button>
        </div>

        <div class="bmList" id="bmList">${folderRows}</div>
        <div class="bmEmpty" id="bmEmpty" hidden>没有匹配的文件夹</div>

        <div class="bmOptions">
          <div class="bmOptHead">
            <span class="bmOptLabel">导入到</span>
            <div class="seg bmSeg" id="bmMode">
              <button type="button" data-mode="new" class="on">新建分类</button>
              <button type="button" data-mode="exist">现有分类</button>
            </div>
          </div>

          <div class="bmNameRow" id="bmNewWrap">
            <label for="bmCatName">分类名称</label>
            <input id="bmCatName" type="text" maxlength="20" value="${defaultCatName}"
              placeholder="浏览器书签" autocomplete="off" />
          </div>

          <div class="bmExistWrap" id="bmExistWrap" hidden>
            <div class="bmCatList" id="bmCatList">${catOptions || `<span class="bmCatEmpty">暂无其他分类</span>`}</div>
          </div>

          <div class="bmSmartRow">
            <span class="bmOptText">
              <b>智能整理</b>
              <i>自动分列、拆分大文件夹并折叠部分分组，尽量一屏看完</i>
            </span>
            <button type="button" class="bmSwitch on" id="bmSmart" role="switch"
              aria-checked="true" aria-label="智能整理"><span></span></button>
          </div>

          <div class="bmPreview" id="bmPreview">
            <span class="bmPreviewIcon" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
                stroke-linecap="round" stroke-linejoin="round">
                <rect x="3.5" y="4" width="7" height="16" rx="1.8"/>
                <rect x="13.5" y="4" width="7" height="10" rx="1.8"/>
              </svg>
            </span>
            <span class="bmPreviewText" id="bmPreviewText"></span>
            <span class="bmPreviewTag" id="bmFitTag"></span>
          </div>
        </div>
      `,
    saveText: "导入",
    onSave: () => {
      const chosen = folders.filter(f => picked.has(f.id));
      if (!chosen.length) { toast("请至少选择一个文件夹"); return false; }

      let catId;
      if (asNewCategory) {
        const nameEl = dlg.querySelector("#bmCatName");
        const name = (nameEl && nameEl.value.trim()) || defaultCatName;
        const cat = Store.addCategory(name);
        catId = cat.id;
      } else {
        catId = targetCat;
      }

      const cat = Store.findCategory(catId);
      if (!cat) { toast("目标分类不存在，请重新选择"); return false; }

      const plan = bmPlanImport(chosen, asNewCategory ? null : cat, smart);
      if (!plan) { toast("没有可导入的书签"); return false; }

      const colSpecs = plan.columns
        .filter(c => c.groups.length)
        .map(c => ({
          colId: c.colId,
          reuseEmpty: !!c.colId,
          groups: c.groups.map(g => ({
            title: g.title,
            tone: g.tone,
            collapsed: g.collapsed,
            links: g.links
          }))
        }));

      const res = Store.importGroups(catId, colSpecs);
      if (!res) { toast("导入失败，请重试"); return false; }

      current = catId;
      renderNav(); renderFlow();
      const foldNote = plan.collapsedCount ? `，${plan.collapsedCount} 个分组已折叠` : "";
      toast(`已导入 ${chosen.length} 个文件夹 · ${res.links} 条书签${foldNote}`);
    }
  });

  /* ---- 弹窗内交互 ---- */
  const listEl = dlg.querySelector("#bmList");
  const emptyEl = dlg.querySelector("#bmEmpty");
  const searchEl = dlg.querySelector("#bmSearch");
  const selectAllEl = dlg.querySelector("#bmSelectAll");
  const modeEl = dlg.querySelector("#bmMode");
  const newWrap = dlg.querySelector("#bmNewWrap");
  const existWrap = dlg.querySelector("#bmExistWrap");
  const catListEl = dlg.querySelector("#bmCatList");
  const smartEl = dlg.querySelector("#bmSmart");
  const previewEl = dlg.querySelector("#bmPreview");
  const previewTextEl = dlg.querySelector("#bmPreviewText");
  const fitTagEl = dlg.querySelector("#bmFitTag");
  const saveBtn = dlg.querySelector("#dlgSave");

  function visibleRows() {
    return [...listEl.querySelectorAll(".bmRow")].filter(r => !r.hidden);
  }

  function updateSelectAllLabel() {
    const rows = visibleRows();
    const allOn = rows.length > 0 && rows.every(r => picked.has(r.dataset.fid));
    selectAllEl.textContent = allOn ? "取消全选" : "全选";
    selectAllEl.disabled = rows.length === 0;
  }

  function updateSplitTags() {
    folders.forEach(f => {
      const row = listEl.querySelector(`.bmRow[data-fid="${CSS.escape(String(f.id))}"]`);
      if (!row) return;
      const tag = row.querySelector(".bmSplitTag");
      if (!tag) return;
      const chunks = Math.ceil(f.links.length / BM_SPLIT_MAX);
      const show = smart && chunks > 1;
      tag.hidden = !show;
      if (show) tag.textContent = `拆 ${chunks} 组`;
    });
  }

  function refreshPreview(chosen) {
    if (!chosen.length) {
      previewEl.classList.add("is-empty");
      previewTextEl.textContent = "选择文件夹后即可预览导入效果";
      fitTagEl.textContent = "";
      fitTagEl.className = "bmPreviewTag";
      return;
    }
    const existingCat = asNewCategory ? null : Store.findCategory(targetCat);
    const plan = bmPlanImport(chosen, existingCat, smart);
    previewEl.classList.remove("is-empty");
    if (!plan) {
      previewTextEl.textContent = "没有可导入的书签";
      fitTagEl.textContent = "";
      fitTagEl.className = "bmPreviewTag";
      return;
    }
    if (smart) {
      previewTextEl.textContent =
        `预计 ${plan.totalCols} 列 · ${plan.totalGroups} 个分组 · 折叠 ${plan.collapsedCount} 个 · ${plan.totalLinks} 条书签`;
      fitTagEl.textContent = plan.fits ? "一屏看完" : "已尽量压缩";
      fitTagEl.className = "bmPreviewTag " + (plan.fits ? "ok" : "warn");
    } else {
      previewTextEl.textContent =
        `原样导入 · 预计 ${plan.totalCols} 列 · ${plan.totalGroups} 个分组 · ${plan.totalLinks} 条书签`;
      fitTagEl.textContent = "全部展开";
      fitTagEl.className = "bmPreviewTag";
    }
  }

  function refreshMeta() {
    const chosen = folders.filter(f => picked.has(f.id));
    const totalLinks = chosen.reduce((s, f) => s + f.links.length, 0);
    dlg.querySelector("#bmSelCount").textContent = chosen.length;
    dlg.querySelector("#bmSelLinks").textContent = totalLinks;
    if (saveBtn) {
      saveBtn.textContent = chosen.length ? `导入 ${totalLinks} 条` : "导入";
      saveBtn.disabled = chosen.length === 0;
    }
    refreshPreview(chosen);
    updateSelectAllLabel();
  }

  function applyFilter() {
    const kw = (searchEl.value || "").trim().toLowerCase();
    let visible = 0;
    listEl.querySelectorAll(".bmRow").forEach(row => {
      const show = !kw || (row.dataset.search || "").includes(kw);
      row.hidden = !show;
      if (show) visible++;
    });
    emptyEl.hidden = visible > 0;
    updateSelectAllLabel();
  }

  updateSplitTags();
  refreshMeta();

  listEl.addEventListener("change", e => {
    const cb = e.target.closest('input[type="checkbox"]');
    if (!cb) return;
    const fid = cb.dataset.fid;
    if (cb.checked) picked.add(fid); else picked.delete(fid);
    refreshMeta();
  });

  searchEl.addEventListener("input", applyFilter);

  selectAllEl.addEventListener("click", () => {
    const rows = visibleRows();
    if (!rows.length) return;
    const allOn = rows.every(r => picked.has(r.dataset.fid));
    rows.forEach(row => {
      const fid = row.dataset.fid;
      const cb = row.querySelector('input[type="checkbox"]');
      if (allOn) {
        picked.delete(fid);
        if (cb) cb.checked = false;
      } else {
        picked.add(fid);
        if (cb) cb.checked = true;
      }
    });
    refreshMeta();
  });

  modeEl.addEventListener("click", e => {
    const b = e.target.closest("[data-mode]");
    if (!b) return;
    asNewCategory = b.dataset.mode === "new";
    modeEl.querySelectorAll("button").forEach(x => x.classList.toggle("on", x === b));
    newWrap.hidden = !asNewCategory;
    existWrap.hidden = asNewCategory;
    refreshMeta();
  });

  if (catListEl) {
    catListEl.addEventListener("click", e => {
      const b = e.target.closest("[data-cat]");
      if (!b) return;
      targetCat = b.dataset.cat;
      catListEl.querySelectorAll(".bmCatOpt").forEach(x => x.classList.toggle("on", x === b));
      refreshMeta();
    });
  }

  smartEl.addEventListener("click", () => {
    smart = !smart;
    smartEl.classList.toggle("on", smart);
    smartEl.setAttribute("aria-checked", String(smart));
    updateSplitTags();
    refreshMeta();
  });
};

/* ===================== 飞书同步 ===================== */
const fsStatusEl = document.getElementById("fsStatus");
const fsSecSummary = document.getElementById("fsSecSummary");
const fsConnSub = document.getElementById("fsConnSub");
const fsEditBtn = document.getElementById("btnFsConfig");
const fsSyncBtn = document.getElementById("btnFeishuSync");
const fsOverwriteBtn = document.getElementById("btnFeishuOverwrite");
const fsBtns = [fsSyncBtn, fsOverwriteBtn, fsEditBtn].filter(Boolean);

function fsConfigured(cfg) {
  return !!(cfg && cfg.appId && cfg.appSecret && cfg.documentId);
}

/* 上次同步时间：今天 / 昨天 / 月-日 */
function fsLastSyncText() {
  const ts = Number(prefs.fsLastSync) || 0;
  if (!ts) return "尚未同步";
  const d = new Date(ts), now = new Date();
  const p = n => String(n).padStart(2, "0");
  const hm = `${p(d.getHours())}:${p(d.getMinutes())}`;
  if (d.toDateString() === now.toDateString()) return `上次同步 今天 ${hm}`;
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `上次同步 昨天 ${hm}`;
  return `上次同步 ${d.getMonth() + 1}-${p(d.getDate())} ${hm}`;
}

function markFsSynced() {
  prefs.fsLastSync = Date.now();
  savePrefs();
  updateFsConnection();
}

/* 连接行 + 标题胶囊：云端数据 / 已连接 / 上次同步 */
function updateFsConnection() {
  const ok = fsConfigured(Feishu.load());
  fsSecSummary.textContent = ok ? "已连接" : "未配置";
  fsSecSummary.classList.toggle("ok", ok);
  fsConnSub.textContent = ok
    ? fsLastSyncText()
    : "未配置 · 点「修改」填写连接信息";
}

/* 连接配置弹窗：贴文档链接 → 检查 my-tab-data.json → 保存 */
function openFsConfigDialog() {
  const cfg = Feishu.load();
  const savedDocId = cfg.documentId || "";
  const initialLink = (savedDocId && prefs.fsDocLink && Feishu.parseDocLink(prefs.fsDocLink) === savedDocId)
    ? prefs.fsDocLink
    : (savedDocId ? `https://my.feishu.cn/docx/${savedDocId}` : "");

  let loadedDocId = savedDocId;
  let fileInfo = null;

  dlg.className = "dlg";
  dlg.innerHTML = `
      <h3>飞书连接配置</h3>
      <div class="body fsbody">
        <div class="fld">
          <label for="fsdAppId">App ID</label>
          <input id="fsdAppId" spellcheck="false" autocomplete="off"
                 value="${esc(cfg.appId)}" placeholder="cli_xxxxxxxxxxxxxxxx" />
        </div>
        <div class="fld">
          <label for="fsdAppSecret">App Secret</label>
          <input id="fsdAppSecret" type="password" spellcheck="false" autocomplete="off"
                 value="${esc(cfg.appSecret)}" placeholder="应用密钥，仅保存在本机" />
        </div>
        <div class="fld">
          <label for="fsdLink">飞书文档链接</label>
          <input id="fsdLink" spellcheck="false" autocomplete="off"
                 value="${esc(initialLink)}" placeholder="如 https://xxx.feishu.cn/docx/xxxxxxxx" />
        </div>

        <div class="fscontrols">
          <div class="fsactions">
            <button type="button" class="fsreadbtn" id="fsReadBlocks">检查数据文件</button>
            <a class="fsreadbtn" id="fsAuthBtn" target="_blank" rel="noopener noreferrer">前往飞书授权 ↗</a>
            <a class="dlgfsguide" href="https://my.feishu.cn/docx/E9Uddt6E5oIG4SxPVXOcqphvnAf"
               target="_blank" rel="noopener">配置教程 ↗</a>
          </div>
          <div class="fsperm">
            <span class="fspermlabel">同步所需权限</span>
            <code>docx:document:write_only</code><span class="sep">·</span>
            <code>docs:doc</code><span class="sep">·</span>
            <code>docx:document:readonly</code>
          </div>
        </div>

        <div class="fsblockarea" id="fsBlockArea"></div>

        <div class="fsdlgmsg" id="fsDlgMsg"></div>
      </div>
      <div class="acts">
        <button id="dlgCancel">取消</button>
        <button class="primary" id="dlgSave">保存配置</button>
      </div>`;
  mask.classList.add("open");

  const q = id => dlg.querySelector("#" + id);
  const saveBtn = q("dlgSave");
  const readBtn = q("fsReadBlocks");
  const authBtn = q("fsAuthBtn");
  const blockArea = q("fsBlockArea");
  const linkInput = q("fsdLink");

  const readBase = () => ({
    appId: q("fsdAppId").value.trim(),
    appSecret: q("fsdAppSecret").value.trim(),
    link: linkInput.value.trim()
  });
  const currentDocId = () => Feishu.parseDocLink(readBase().link);

  const setMsg = (text, kind, links) => {
    const el = q("fsDlgMsg");
    if (!el) return;   // 弹窗可能已被关闭
    el.textContent = text || "";
    el.className = "fsdlgmsg" + (kind ? " " + kind : "");
    appendFsHelpLinks(el, links);
  };

  const updateSaveState = () => {
    const { appId, appSecret, link } = readBase();
    saveBtn.disabled = !appId || !appSecret || !Feishu.parseDocLink(link);
  };

  const updateAuthLink = () => {
    const url = Feishu.buildAuthUrl(q("fsdAppId").value);
    if (url) {
      authBtn.href = url;
      authBtn.removeAttribute("aria-disabled");
      authBtn.classList.remove("is-disabled");
    } else {
      authBtn.removeAttribute("href");
      authBtn.setAttribute("aria-disabled", "true");
      authBtn.classList.add("is-disabled");
    }
  };

  const renderFileInfo = () => {
    if (!fileInfo) return;
    if (!fileInfo.file) {
      blockArea.innerHTML = `
        <div class="fsresult quiet">
          <span class="fsresultIco">i</span>
          <div class="fsresultText">
            <b>文档里还没有 ${esc(Feishu.DATA_FILE_NAME)}</b>
            <span>保存后点「同步数据」，首次同步会用本地数据自动上传一个。</span>
          </div>
        </div>`;
      return;
    }
    const n = fileInfo.count;
    blockArea.innerHTML = `
      <div class="fsresult ok">
        <span class="fsresultIco">✓</span>
        <div class="fsresultText">
          <b>${n > 1 ? `已找到 ${n} 个 ${esc(Feishu.DATA_FILE_NAME)}，将使用最后一个`
            : `已找到 ${esc(Feishu.DATA_FILE_NAME)}`}</b>
          <span>同步时先与本地合并，再上传新文件并删除旧文件。</span>
        </div>
      </div>`;
  };

  const readBlocks = async () => {
    const { appId, appSecret, link } = readBase();
    const docId = Feishu.parseDocLink(link);
    if (!docId) {
      setMsg("链接格式不对，请粘贴包含 /docx/ 的飞书文档链接", "err");
      return;
    }
    if (!appId || !appSecret) {
      setMsg("请先填写 App ID 与 App Secret", "err");
      return;
    }

    readBtn.disabled = true;
    saveBtn.disabled = true;
    readBtn.textContent = "检查中…";
    blockArea.innerHTML = `<div class="fsblockloading">正在查找 my-tab-data.json…</div>`;
    setMsg("");
    try {
      const info = await Feishu.findDataFile({
        appId, appSecret, documentId: docId
      });
      loadedDocId = docId;
      fileInfo = info;
      renderFileInfo();
    } catch (err) {
      fileInfo = null;
      blockArea.innerHTML = "";
      setMsg(fsErrorText(err), "err", fsErrorLinks(err));
    } finally {
      readBtn.disabled = false;
      readBtn.textContent = "检查数据文件";
      updateSaveState();
    }
  };

  saveBtn.onclick = async () => {
    const { appId, appSecret, link } = readBase();
    const docId = Feishu.parseDocLink(link);
    if (!docId) {
      setMsg("链接格式不对，请粘贴包含 /docx/ 的飞书文档链接", "err");
      return;
    }
    if (!appId || !appSecret) {
      setMsg("请先填写 App ID 与 App Secret", "err");
      return;
    }

    saveBtn.disabled = true;
    try {
      const prev = Feishu.load();
      const targetChanged = prev.documentId !== docId || prev.appId !== appId;
      await Feishu.save({ appId, appSecret, documentId: docId });
      prefs.fsDocLink = link;
      /* 换了文档 / 应用后，旧的“上次同步”不再适用 */
      if (targetChanged) prefs.fsLastSync = 0;
      savePrefs();
      updateFsConnection();
      closeDialog();
      toast("飞书配置已保存");
    } catch (err) {
      saveBtn.disabled = false;
      setMsg(fsErrorText(err), "err", fsErrorLinks(err));
    }
  };

  q("dlgCancel").onclick = closeDialog;
  readBtn.onclick = readBlocks;

  linkInput.addEventListener("input", () => {
    const docId = currentDocId();
    if (docId !== loadedDocId) {
      fileInfo = null;
      blockArea.innerHTML = "";
      setMsg(docId ? "链接已修改，可重新检查数据文件。" : "", docId ? "busy" : "");
    }
    updateSaveState();
  });

  updateSaveState();

  dlg.querySelectorAll("input").forEach(inp => {
    inp.addEventListener("input", updateSaveState);
    inp.onkeydown = e => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      if (inp.id === "fsdLink") readBtn.click();
      else saveBtn.click();
    };
  });
  q("fsdAppId").addEventListener("input", updateAuthLink);
  authBtn.addEventListener("click", e => {
    if (!readBase().appId) {
      e.preventDefault();
      setMsg("请先填写 App ID，再前往飞书授权", "err");
      q("fsdAppId").focus();
    }
  });
  updateAuthLink();
  setTimeout(() => {
    const first = q("fsdAppId");
    if (first) { first.focus(); first.select(); }
  }, 30);
}

fsEditBtn.onclick = openFsConfigDialog;

/* 成功提示自动消失；错误 / 进行中提示保持，直到出现下一条状态 */
const FS_OK_HIDE_MS = 5000;
let fsStatusTimer = 0;

function setFsStatus(msg, kind, links) {
  clearTimeout(fsStatusTimer);
  fsStatusTimer = 0;
  fsStatusEl.textContent = msg || "";
  fsStatusEl.className = "fshint" + (kind ? " " + kind : "");
  appendFsHelpLinks(fsStatusEl, links);
  if (kind === "ok" && msg) {
    fsStatusTimer = setTimeout(() => {
      fsStatusTimer = 0;
      fsStatusEl.textContent = "";
      fsStatusEl.className = "fshint";
    }, FS_OK_HIDE_MS);
  }
}

function fsErrorText(err) {
  const parts = [err.message || "请求失败"];
  if (err.code !== undefined) parts.push("code " + err.code);
  if (err.logId) parts.push("log_id " + err.logId);
  return parts.join(" · ");
}

/* 把接口错误里的帮助 / 权限申请链接转成可点击按钮 */
function fsErrorLinks(err) {
  const links = [];
  const seen = new Set();
  const add = (rawUrl, description) => {
    const url = String(rawUrl || "").trim();
    if (!url || seen.has(url)) return;
    try {
      const u = new URL(url);
      if (u.protocol !== "https:" && u.protocol !== "http:") return;
    } catch (e) { return; }
    seen.add(url);
    links.push({ url, description: String(description || "") });
  };

  if (err && Array.isArray(err.helpLinks)) {
    err.helpLinks.forEach(h => {
      if (typeof h === "string") add(h, "");
      else if (h) add(h.url, h.description);
    });
  }
  if (err && err.authUrl) add(err.authUrl, "");

  /* 兼容只把链接写在报错文本里的情况 */
  const text = String((err && err.message) || "");
  const re = /https?:\/\/[^\s"'<>]+/g;
  let m;
  while ((m = re.exec(text))) add(m[0].replace(/[.,;!?，。；！？)）]+$/, ""), "");
  return links;
}

function fsIsAuthLink(url) {
  try {
    return /^\/app\/[^/]+\/auth\/?$/.test(new URL(url).pathname);
  } catch (e) {
    return false;
  }
}

function appendFsHelpLinks(el, links) {
  if (!Array.isArray(links) || !links.length) return;
  const box = document.createElement("div");
  box.className = "fshelp";
  links.forEach(link => {
    const url = typeof link === "string" ? link : (link && link.url);
    if (!url) return;
    const a = document.createElement("a");
    a.className = "fsauthbtn";
    a.href = url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.textContent = fsIsAuthLink(url) ? "前往飞书授权 ↗" : "查看帮助 ↗";
    if (link && link.description) a.title = link.description;
    box.appendChild(a);
  });
  if (box.childElementCount) el.appendChild(box);
}

function fsWrapError(err, message) {
  const e = new Error(message);
  e.code = err.code;
  e.logId = err.logId;
  if (Array.isArray(err.helpLinks)) e.helpLinks = err.helpLinks;
  if (err.authUrl) e.authUrl = err.authUrl;
  return e;
}

/* 合并后刷新界面：保持当前分类；分类被删除时回退到默认分类或第一个 */
function afterMergeRender() {
  if (!Store.findCategory(current)) {
    const cats = Store.categories();
    current = resolveDefaultCategoryId(cats);
  }
  renderNav(); renderFlow(); renderInbox();
}

/* 手动请求（同步 / 上传 / 校验）与自动同步互斥，
   避免两边同时读写同一个数据文件，导致自动同步用旧数据覆盖远端 */
let manualFsBusy = false;

/* 多个新标签页 / 窗口可能同时自动同步，用 Web Locks 串行化飞书文件读写，
   避免旧页面先读远端、后上传，把新页面刚写入的删除标记再覆盖掉 */
const FEISHU_SYNC_LOCK = "mytab-feishu-sync";
function withFeishuLock(fn) {
  if (typeof navigator !== "undefined" && navigator.locks &&
      typeof navigator.locks.request === "function") {
    return navigator.locks.request(FEISHU_SYNC_LOCK, () => fn());
  }
  return Promise.resolve().then(fn);
}

async function withFsBusy(fn) {
  fsBtns.forEach(b => { b.disabled = true; });
  manualFsBusy = true;
  if (autoSyncTimer) { clearTimeout(autoSyncTimer); autoSyncTimer = null; }
  setFsStatus("请求中…", "busy");
  try {
    /* 等待进行中的自动同步结束，避免两个写回请求并发 */
    if (autoSyncPromise) { try { await autoSyncPromise; } catch (e) { /* 已内部处理 */ } }
    await withFeishuLock(() => fn());
  } catch (err) {
    setFsStatus(fsErrorText(err), "err", fsErrorLinks(err));
    toast("飞书请求失败");
  } finally {
    fsBtns.forEach(b => { b.disabled = false; });
    manualFsBusy = false;
    /* 手动同步期间本地又有修改：补一轮自动同步 */
    if (Store.exportJSON() !== lastPushedJSON) scheduleAutoSync();
  }
}

/* 宽松解析远端 JSON：容忍前后带注释或说明文字 */
function parseRemoteData(text) {
  const raw = String(text || "").trim();
  if (!raw) return null;
  const tryParse = s => { try { return JSON.parse(s); } catch (e) { return null; } };

  let obj = tryParse(raw);
  if (obj === null) {
    const a = raw.indexOf("{");
    const b = raw.lastIndexOf("}");
    if (a >= 0 && b > a) obj = tryParse(raw.slice(a, b + 1));
  }
  if (typeof obj === "string") obj = tryParse(obj);
  return obj;
}

function fsStatsText(r) {
  const b = r.before, a = r.after;
  return `分类 ${b.cats}→${a.cats} · 分组 ${b.groups}→${a.groups} · ` +
    `条目 ${b.links}→${a.links} · 收集箱 ${b.inbox}→${a.inbox}`;
}

/* 找文档里最后一个 my-tab-data.json 并下载内容；没有这个文件时 text 为空 */
async function fetchRemoteFile(cfg) {
  const found = await Feishu.findDataFile(cfg);
  if (!found.file) return { found, text: "" };
  const text = await Feishu.readDataFile(cfg, found.file);
  return { found, text: String(text == null ? "" : text) };
}

/* 用本地数据上传一份新的 my-tab-data.json（首次初始化用），并记录已推送内容 */
async function pushLocalData(cfg) {
  const json = Store.exportJSON();
  const out = await Feishu.uploadDataFile(cfg, json);
  await Feishu.save(cfg);
  markFsSynced();
  lastPushedJSON = json;
  return out;
}

/* 拉取：下载最后一个 my-tab-data.json 并集合并（软删优先：任一端删除都会同步标记；软删数据保留，需手动清理），
   同 id 冲突弹窗逐项裁决（决定合并进本地用哪边的值）。
   推送：文件不能原地改，所以上传一份新的 my-tab-data.json，再删除原来那份旧文件；
   文档里还没有数据文件时用本地数据完成首次上传。 */
fsSyncBtn.onclick = () => withFsBusy(async () => {
  const cfg = Feishu.load();
  const { found, text } = await fetchRemoteFile(cfg);

  if (!found.file) {
    /* 首次同步：文档里还没有 my-tab-data.json，直接用本地数据上传一份 */
    const out = await pushLocalData(cfg);
    const n = Store.countAll(Store.get());
    setFsStatus(
      `已初始化飞书数据（分类 ${n.cats} · 分组 ${n.groups} · 条目 ${n.links}）\n` +
        `已上传 ${Feishu.DATA_FILE_NAME} · revision ${out.revisionId}`,
      "ok"
    );
    toast("首次同步：本地数据已上传到飞书");
    return;
  }

  const remote = parseRemoteData(text);
  if (!remote || !Array.isArray(remote.categories)) {
    /* 文件里有内容却解析不出 My Tab 数据：不覆盖远端，避免误删内容 */
    throw new Error("远端 my-tab-data.json 内容不是有效的 My Tab 数据（不是 JSON 或缺少 categories），已取消同步，未修改远端");
  }

  /* 冲突裁决只影响拉取合并的结果，推送阶段一律用合并后的本地数据 */
  const conflicts = Store.detectConflicts(remote);
  let choice = null;
  if (conflicts.total > 0) {
    setFsStatus(`检测到 ${conflicts.total} 处冲突，等待选择…`, "busy");
    choice = await openConflictDialog(conflicts);
    if (!choice) {
      setFsStatus("已取消同步，未修改任何数据", "");
      return;
    }
  }

  /* 拉取合并：远端独有内容并入本地；同 id 冲突按弹窗选择取一边 */
  const stats = Store.mergeRemote(remote, choice ? choice.sides : "local");
  afterMergeRender();

  /* 推送：先上传新的 my-tab-data.json，上传成功后再删除原来那份旧文件 */
  const mergedJSON = Store.exportJSON();
  let out;
  try {
    out = await Feishu.uploadDataFile(cfg, mergedJSON);
  } catch (err) {
    throw fsWrapError(err, `本地已合并（${fsStatsText(stats)}），但上传新文件失败：${err.message}`);
  }
  await Feishu.save(cfg);
  markFsSynced();
  lastPushedJSON = mergedJSON;

  try {
    await Feishu.deleteDataFile(cfg, found.file);
  } catch (err) {
    throw fsWrapError(err,
      `新文件已上传（revision ${out.revisionId}），但删除旧的 my-tab-data.json 失败：${err.message}`);
  }

  const mode = !choice ? ""
    : choice.mode === "remote" ? "（冲突以远端为准）"
      : choice.mode === "local" ? "（冲突以本地为准）"
        : "（冲突按各项选择）";
  setFsStatus(
    `同步完成${mode} · ${fsStatsText(stats)}\n已上传新文件并删除旧文件 · revision ${out.revisionId}`,
    "ok"
  );
  toast("已合并远端并写回飞书");
});

/* 云端覆盖本地：读取远端 → 整体替换本地，不写回远端。
   破坏性操作，先确认；远端数据无效时本地保持不变。 */
fsOverwriteBtn.onclick = () => {
  const cfg = Feishu.load();
  if (!cfg.documentId) {
    setFsStatus("请先在「修改」里填写飞书文档链接", "err");
    toast("请先配置飞书连接");
    return;
  }
  confirmDialog(
    "使用云端覆盖本地",
    "将读取飞书文档里的 my-tab-data.json 并整体覆盖本机：本地未同步的修改会全部丢失，且不会写回云端。确定继续吗？",
    () => { runCloudOverwrite(cfg); }
  );
};

async function runCloudOverwrite(cfg) {
  await withFsBusy(async () => {
    const { found, text } = await fetchRemoteFile(cfg);
    if (!found.file) throw new Error("文档里还没有 my-tab-data.json，无法覆盖本地");
    const remote = parseRemoteData(text);
    if (!remote || !Array.isArray(remote.categories)) {
      throw new Error(String(text || "").trim()
        ? "远端 my-tab-data.json 内容不是有效的 My Tab 数据，已取消覆盖，本地未修改"
        : "远端 my-tab-data.json 内容为空，无法覆盖本地");
    }

    /* 一切以云端为准：不并集、不保留本地独有内容 */
    Store.replaceAll(remote);
    afterMergeRender();
    /* 这次是云端 → 本地，不反向写回；记录已对齐，避免自动同步立刻回写 */
    lastPushedJSON = Store.exportJSON();
    await Feishu.save(cfg);
    markFsSynced();

    const n = Store.countAll(Store.get());
    setFsStatus(
      `已用云端覆盖本地 · 分类 ${n.cats} · 分组 ${n.groups} · 条目 ${n.links} · 收集箱 ${n.inbox}`,
      "ok"
    );
    toast("已用云端覆盖本地");
  });
}

/* ---------------- 自动同步：修改后 1 秒内合并写回飞书 ---------------- */
/* 成功静默（不 toast / 不改状态）；失败静默 30 秒限频提示。
   手动同步写入后记录 lastPushedJSON，避免自动同步重复写 */
const AUTO_SYNC_DELAY = 1000;
const AUTO_ERR_QUIET = 30000;
let autoSyncTimer = null;
let autoSyncing = false;
let autoSyncPromise = null;
let autoEnabled = false;
let lastPushedJSON = null;
let lastAutoErrAt = 0;

function autoSyncCfg() {
  const c = Feishu.load();
  return (c.appId && c.appSecret && c.documentId) ? c : null;
}

function scheduleAutoSync() {
  if (!autoEnabled) return;
  if (manualFsBusy || autoSyncing) return; // 手动同步进行中：结束后会补排
  if (!autoSyncCfg()) return;
  if (autoSyncTimer) return; // 等待期间的修改合并成一次
  autoSyncTimer = setTimeout(runAutoSync, AUTO_SYNC_DELAY);
}

/* 自动同步与手动同步同语义：先读远端 → 并集合并（软删优先，同 id 冲突保留本地）→ 上传新文件并删旧文件。
   绝不拿本地数据直接覆盖远端；远端读取失败或内容不合法时跳过本轮。 */
function runAutoSync() {
  if (autoSyncPromise) return autoSyncPromise;
  autoSyncPromise = withFeishuLock(() => doAutoSync())
    .finally(() => { autoSyncPromise = null; });
  return autoSyncPromise;
}

async function doAutoSync() {
  autoSyncTimer = null;
  const cfg = autoSyncCfg();
  if (!cfg) return;
  if (autoSyncing || manualFsBusy) return;

  const pendingJSON = Store.exportJSON();
  if (pendingJSON === lastPushedJSON) return;

  autoSyncing = true;
  try {
    let remote = null, remoteText = "";
    let found = null;
    try {
      const got = await fetchRemoteFile(cfg);
      found = got.found;
      remoteText = String(got.text || "").trim();
      remote = parseRemoteData(got.text);
    } catch (err) {
      throw fsWrapError(err, "读取远端失败，已跳过自动同步：" + err.message);
    }
    if (remote && !Array.isArray(remote.categories)) remote = null;
    if (!remote && remoteText) {
      throw new Error("远端 my-tab-data.json 内容不是有效的 My Tab 数据，已跳过自动同步，避免覆盖远端");
    }

    if (remote) {
      const before = Store.countAll(Store.get());
      Store.mergeRemote(remote, "local");
      const after = Store.countAll(Store.get());
      /* 远端独有内容并入本地后刷新界面 */
      if (before.cats !== after.cats || before.groups !== after.groups ||
        before.links !== after.links || before.inbox !== after.inbox) {
        afterMergeRender();
      }
    }

    /* 远端没有文件（首次写入）时直接用本地数据上传一份 */
    const json = Store.exportJSON();
    if (json === lastPushedJSON) return;
    await Feishu.uploadDataFile(cfg, json);
    markFsSynced();
    lastPushedJSON = json;
    if (found && found.file) {
      try {
        await Feishu.deleteDataFile(cfg, found.file);
      } catch (err) {
        throw fsWrapError(err, "新文件已上传，但删除旧的 my-tab-data.json 失败：" + err.message);
      }
    }
  } catch (err) {
    const now = Date.now();
    if (now - lastAutoErrAt > AUTO_ERR_QUIET) {
      lastAutoErrAt = now;
      toast("飞书自动同步失败");
    }
    setFsStatus("自动同步失败：" + fsErrorText(err), "err", fsErrorLinks(err));
  } finally {
    autoSyncing = false;
    /* 仅当同步期间本地又有新修改时才补一轮；失败则等下次修改或手动同步 */
    const nowJSON = Store.exportJSON();
    if (!manualFsBusy && nowJSON !== pendingJSON && nowJSON !== lastPushedJSON) {
      scheduleAutoSync();
    }
  }
}

Store.subscribe(scheduleAutoSync);

/* ===================== 时钟 / 搜索 ===================== */
const WEEKDAYS = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];
const WEEKDAYS_SHORT = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const dateBtnEl = document.getElementById("dateBtn");
const dateTextEl = document.getElementById("dateText");
const dateWeekEl = document.getElementById("dateWeek");
const calendarPopEl = document.getElementById("calendarPop");
const calYearEl = document.getElementById("calYear");
const calMonthEl = document.getElementById("calMonth");
const calGridEl = document.getElementById("calGrid");
const calInfoEl = document.getElementById("calInfo");
const calHolidayEl = document.getElementById("calHoliday");
const calPrevEl = document.getElementById("calPrev");
const calNextEl = document.getElementById("calNext");
const calTodayEl = document.getElementById("calToday");
let lastDateKey = "";
let calOpen = false;
let calViewY = 0;
let calViewM = 0;
let calSelected = null;

function ymdKey(d) {
  const p = n => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
}

function startOfDay(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function formatDateText(d) {
  return (d.getMonth() + 1) + "月" + d.getDate() + "日";
}

function formatDateFull(d) {
  return d.getFullYear() + "年" + (d.getMonth() + 1) + "月" + d.getDate() + "日 · " + WEEKDAYS[d.getDay()];
}

function renderCalendar() {
  const today = startOfDay(new Date());
  const todayKey = ymdKey(today);
  const selectedKey = calSelected ? ymdKey(calSelected) : todayKey;
  const selectedDate = calSelected || today;
  calYearEl.textContent = calViewY + "年";
  calMonthEl.textContent = (calViewM + 1) + "月";
  calInfoEl.textContent = formatDateFull(selectedDate);

  const selectedHoliday = typeof Holidays !== "undefined"
    ? Holidays.getDay(selectedKey) : null;
  if (selectedHoliday) {
    const hName = selectedHoliday.name || "";
    calHolidayEl.textContent = hName
      ? hName + (selectedHoliday.isOffDay ? " · 休" : " · 调休上班")
      : (selectedHoliday.isOffDay ? "休" : "调休上班");
    calHolidayEl.className = "calholiday" + (selectedHoliday.isOffDay ? "" : " work");
    calHolidayEl.hidden = false;
  } else {
    calHolidayEl.textContent = "";
    calHolidayEl.className = "calholiday";
    calHolidayEl.hidden = true;
  }

  const firstDay = new Date(calViewY, calViewM, 1).getDay();
  const mondayOffset = (firstDay + 6) % 7;
  const gridStart = new Date(calViewY, calViewM, 1 - mondayOffset);
  const frag = document.createDocumentFragment();
  const years = new Set();

  for (let i = 0; i < 42; i++) {
    const cur = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i);
    const key = ymdKey(cur);
    years.add(cur.getFullYear());
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "calday";
    const num = document.createElement("span");
    num.className = "caldaynum";
    num.textContent = String(cur.getDate());
    btn.appendChild(num);
    btn.dataset.date = key;

    if (cur.getMonth() !== calViewM) btn.classList.add("other");
    if (cur.getDay() === 0 || cur.getDay() === 6) btn.classList.add("weekend");

    const holiday = typeof Holidays !== "undefined" ? Holidays.getDay(key) : null;
    let holidayTip = "";
    if (holiday) {
      const hName = holiday.name || "";
      if (holiday.isOffDay) {
        btn.classList.add("offday");
        holidayTip = (hName ? hName + " · " : "") + "休假";
      } else {
        btn.classList.add("workday");
        holidayTip = (hName ? hName + " · " : "") + "调休上班";
      }
      const tag = document.createElement("span");
      tag.className = "caldaytag";
      tag.textContent = holiday.isOffDay ? "休" : "班";
      btn.appendChild(tag);
      btn.title = holidayTip;
    }
    btn.setAttribute("aria-label", formatDateFull(cur) + (holidayTip ? " · " + holidayTip : ""));

    if (key === todayKey) {
      btn.classList.add("today");
      btn.setAttribute("aria-current", "date");
      btn.title = "今天" + (holidayTip ? " · " + holidayTip : "");
    }
    if (key === selectedKey) {
      btn.classList.add("selected");
      btn.setAttribute("aria-pressed", "true");
    } else {
      btn.setAttribute("aria-pressed", "false");
    }
    btn.addEventListener("click", () => {
      calSelected = cur;
      if (cur.getMonth() !== calViewM || cur.getFullYear() !== calViewY) {
        calViewY = cur.getFullYear();
        calViewM = cur.getMonth();
      }
      renderCalendar();
    });
    frag.appendChild(btn);
  }

  calGridEl.replaceChildren(frag);
  if (typeof Holidays !== "undefined") Holidays.ensureYears(Array.from(years));
}

function openCalendar() {
  const now = new Date();
  calSelected = startOfDay(now);
  calViewY = now.getFullYear();
  calViewM = now.getMonth();
  renderCalendar();
  calendarPopEl.hidden = false;
  dateBtnEl.setAttribute("aria-expanded", "true");
  calOpen = true;
}

function closeCalendar(restoreFocus) {
  if (!calOpen) return;
  calendarPopEl.hidden = true;
  dateBtnEl.setAttribute("aria-expanded", "false");
  calOpen = false;
  if (restoreFocus) dateBtnEl.focus();
}

function shiftCalendarMonth(delta) {
  const d = new Date(calViewY, calViewM + delta, 1);
  calViewY = d.getFullYear();
  calViewM = d.getMonth();
  renderCalendar();
}

(function initCalendar() {
  if (!dateBtnEl || !calendarPopEl) return;
  if (typeof Holidays !== "undefined") {
    Holidays.onChange(() => {
      if (calOpen) renderCalendar();
    });
  }
  dateBtnEl.addEventListener("click", () => {
    if (calOpen) closeCalendar(false);
    else openCalendar();
  });
  calPrevEl.addEventListener("click", () => shiftCalendarMonth(-1));
  calNextEl.addEventListener("click", () => shiftCalendarMonth(1));
  calTodayEl.addEventListener("click", () => {
    const now = new Date();
    calSelected = startOfDay(now);
    calViewY = now.getFullYear();
    calViewM = now.getMonth();
    renderCalendar();
  });
  document.addEventListener("pointerdown", (e) => {
    if (!calOpen) return;
    if (calendarPopEl.contains(e.target) || dateBtnEl.contains(e.target)) return;
    closeCalendar(false);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && calOpen) {
      closeCalendar(true);
    }
  });
})();

function tick() {
  const d = new Date(), p = n => String(n).padStart(2, "0");
  document.getElementById("hm").textContent = p(d.getHours()) + ":" + p(d.getMinutes());
  const key = ymdKey(d);
  if (key !== lastDateKey) {
    lastDateKey = key;
    dateTextEl.textContent = formatDateText(d);
    if (dateWeekEl) dateWeekEl.textContent = WEEKDAYS_SHORT[d.getDay()];
    if (calOpen) renderCalendar();
  }
}
tick(); setInterval(tick, 1000);

/* ===================== 搜索框与历史下拉 ===================== */
let searchHistOpen = false;

function isDirectUrlInput(v) {
  return /^(https?:\/\/|\w[\w-]*\.\w{2,})/i.test(v) && !v.includes(" ");
}

/* 收集所有分类下可打开的条目 + 收集箱中的链接 / 文字，供搜索框模糊匹配 */
function collectSearchableEntries() {
  const out = [];
  Store.categories().forEach(cat => {
    (cat.columns || []).forEach(col => {
      (col.groups || []).forEach(g => {
        if (softDeleted(g)) return;
        (g.links || []).forEach(l => {
          if (softDeleted(l) || !isOpenableUrl(l.url)) return;
          out.push({
            kind: "link",
            id: l.id,
            name: l.name || l.url,
            url: Store.normalizeUrl(l.url),
            icon: linkIconOf(l),
            tone: g.tone || "#3b82f6",
            meta: `${cat.name} / ${g.title}`
          });
        });
      });
    });
  });
  Store.inbox().forEach(it => {
    if (softDeleted(it)) return;
    (it.links || []).forEach(l => {
      if (!isOpenableUrl(l.url)) return;
      const url = Store.normalizeUrl(l.url);
      const host = ibxHostOf(url);
      const label = l.title || Store.titleFromUrl(url) || host;
      out.push({
        kind: "inbox-link",
        id: l.url,
        name: label,
        url,
        tone: "#f59e0b",
        meta: `收集箱 · ${host}`,
        inboxId: it.id
      });
    });
    const text = String(it.text || "").trim();
    if (text) {
      const preview = text.replace(/\s+/g, " ").trim();
      out.push({
        kind: "inbox-text",
        id: it.id,
        name: preview.length > 80 ? preview.slice(0, 80) + "…" : preview,
        url: "",
        tone: "#f59e0b",
        meta: "收集箱 · 文本",
        inboxId: it.id,
        searchText: text
      });
    }
  });
  return out;
}

/* 模糊匹配：优先整段子串 / 前缀，其次按顺序的子序列命中，返回分数（0 为不匹配） */
function fuzzyMatchScore(text, rawQ, compactQ) {
  if (!text || !rawQ) return 0;
  const t = String(text).toLowerCase();
  const boundary = ch => /[\s\-_/.:·（）()【】\[\]]/.test(ch || "");
  let best = 0;
  if (t === rawQ) best = 130;
  else if (t.startsWith(rawQ)) {
    best = 105 - Math.min(24, t.length - rawQ.length) * 0.25;
  } else {
    const idx = t.indexOf(rawQ);
    if (idx >= 0) {
      best = 76 + (boundary(t[idx - 1]) ? 12 : 0)
        - Math.min(26, idx * 0.8) - Math.min(20, t.length - rawQ.length) * 0.18;
    }
  }
  if (!compactQ) return Math.max(0, best);

  let ti = 0, score = 0, streak = 0;
  for (let qi = 0; qi < compactQ.length; qi++) {
    const ch = compactQ[qi];
    let found = -1;
    while (ti < t.length) {
      if (t[ti] === ch) { found = ti; ti++; break; }
      ti++;
    }
    if (found < 0) return Math.max(0, best);
    if (streak > 0) score += 11 + streak * 3;
    else if (found === 0 || boundary(t[found - 1])) score += 8;
    else score += 3.5;
    streak++;
  }
  score -= Math.min(18, Math.max(0, t.length - compactQ.length)) * 0.14;
  return Math.max(0, best, score);
}

function findMatchedEntries(query, limit) {
  const rawQ = String(query || "").trim().toLowerCase();
  if (!rawQ) return [];
  const compactQ = rawQ.replace(/\s+/g, "");
  const max = limit || 8;
  const hits = [];
  collectSearchableEntries().forEach(entry => {
    const nameScore = fuzzyMatchScore(entry.searchText || entry.name, rawQ, compactQ);
    const urlScore = entry.url
      ? fuzzyMatchScore(entry.url, rawQ, compactQ) * 0.55 : 0;
    const score = Math.max(nameScore, urlScore);
    if (score <= 0) return;
    hits.push({ ...entry, score });
  });
  hits.sort((a, b) => b.score - a.score
    || String(a.name).localeCompare(String(b.name), "zh-CN"));
  return hits.slice(0, max);
}

function renderMatchedEntry(entry) {
  const isText = entry.kind === "inbox-text";
  const tone = entry.tone || "#3b82f6";
  const icon = entry.icon ? Store.normalizeIcon(entry.icon) : "";
  const sqHTML = icon
    ? `<span class="sq has-icon"><img src="${esc(icon)}" alt="" draggable="false" /></span>`
    : `<span class="sq" style="background:${tint(tone, .13)};color:${tone}">${esc(initial(entry.name))}</span>`;
  return `<button type="button" class="shitem matchitem" data-id="${esc(entry.id)}"
      data-kind="${entry.kind}" data-url="${esc(entry.url || "")}"
      data-inbox-id="${esc(entry.inboxId || "")}"
      title="${esc(isText ? "在收集箱中查看" : entry.url)}">
      ${sqHTML}
      <span class="shtext">
        <span class="shname">${esc(entry.name)}</span>
        <span class="shmeta">${esc(entry.meta)}</span>
      </span>
      <span class="shopen" aria-hidden="true">${isText ? "›" : "↗"}</span>
    </button>`;
}

function renderSearchHistory() {
  const panel = document.getElementById("searchHist");
  const list = document.getElementById("searchHistList");
  const histSec = document.getElementById("searchHistSec");
  const matchSec = document.getElementById("searchMatchSec");
  const matchList = document.getElementById("searchMatchList");
  const matchCount = document.getElementById("searchMatchCount");
  const input = document.getElementById("q");
  if (!panel || !list) return;

  const kw = String((input && input.value) || "").trim();
  const kwLower = kw.toLowerCase();
  const items = prefs.searchHistoryEnabled
    ? (kwLower
      ? searchHistory.filter(item => item.toLowerCase().includes(kwLower))
      : searchHistory)
    : [];
  const showHistory = !!prefs.searchHistoryEnabled && items.length > 0;
  const matched = (prefs.searchMatchEnabled && kw) ? findMatchedEntries(kw, 8) : [];
  const showMatch = !!prefs.searchMatchEnabled && !!kw && matched.length > 0;
  const show = searchHistOpen && (showHistory || showMatch);
  panel.hidden = !show;
  if (!show) {
    list.innerHTML = "";
    if (matchList) matchList.innerHTML = "";
    if (matchSec) matchSec.hidden = true;
    if (histSec) histSec.hidden = true;
    return;
  }

  if (matchSec) matchSec.hidden = !showMatch;
  if (histSec) histSec.hidden = !showHistory;
  if (matchCount) matchCount.textContent = showMatch ? `${matched.length} 项` : "";
  if (matchList) matchList.innerHTML = showMatch ? matched.map(renderMatchedEntry).join("") : "";
  list.innerHTML = showHistory ? items.map(item => `
      <button type="button" class="shitem" data-q="${esc(item)}">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
          stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="8.5" />
          <path d="M12 7.5V12l3 1.8" />
        </svg>
        <span class="shtext">${esc(item)}</span>
      </button>`).join("") : "";
}

function closeSearchHistory() {
  searchHistOpen = false;
  renderSearchHistory();
}

/* 点击某条匹配条目：直接在新标签页打开链接 */
function openSearchMatch(btn) {
  if (!btn) return;
  const kind = btn.dataset.kind || "link";
  if (kind === "inbox-text") {
    const inboxId = btn.dataset.inboxId || "";
    closeSearchHistory();
    openInboxAtItem(inboxId);
    return;
  }
  const url = btn.dataset.url || "";
  if (!isOpenableUrl(url)) return;
  closeSearchHistory();
  openUrlInNewTab(url, true);
}

/* 从搜索匹配打开收集箱里的文字条目：展开收集箱并滚动到对应卡片 */
function openInboxAtItem(id) {
  openInbox();
  if (inboxSearchOpen || inboxQuery) {
    setInboxSearchOpen(false, true);
    renderInbox();
  }
  if (!id) return;
  setTimeout(() => {
    const card = ibxList?.querySelector(`.ibxcard[data-id="${CSS.escape(id)}"]`);
    if (card) card.scrollIntoView({ block: "center", behavior: "smooth" });
  }, 320);
}

function go(e) {
  if (e) e.preventDefault();
  const input = document.getElementById("q");
  const v = String(input && input.value || "").trim();
  if (!v) return false;
  if (prefs.searchHistoryEnabled && !isDirectUrlInput(v)) addSearchHistory(v);
  closeSearchHistory();
  navigate(v, prefs.engine);
  return false;
}

/* 绑定搜索表单提交（MV3 不允许内联 onsubmit） */
(function bindSearch() {
  const form = document.getElementById("searchForm");
  const wrap = document.querySelector(".searchwrap");
  const input = document.getElementById("q");
  const clearBtn = document.getElementById("searchHistClear");
  const list = document.getElementById("searchHistList");
  const matchList = document.getElementById("searchMatchList");
  if (form) form.addEventListener("submit", go);
  if (!input) return;

  input.addEventListener("focus", () => {
    searchHistOpen = true;
    renderSearchHistory();
  });
  input.addEventListener("input", () => {
    searchHistOpen = true;
    renderSearchHistory();
  });
  input.addEventListener("keydown", e => {
    if (e.key === "Escape" && searchHistOpen) closeSearchHistory();
  });
  clearBtn?.addEventListener("click", () => {
    clearSearchHistory();
    input.focus();
  });
  list?.addEventListener("click", e => {
    const btn = e.target.closest(".shitem");
    if (!btn) return;
    const text = btn.dataset.q || "";
    if (!text) return;
    input.value = text;
    addSearchHistory(text);
    closeSearchHistory();
    navigate(text, prefs.engine);
  });
  matchList?.addEventListener("click", e => {
    const btn = e.target.closest(".matchitem");
    if (!btn) return;
    openSearchMatch(btn);
  });
  document.addEventListener("pointerdown", e => {
    if (!searchHistOpen || !wrap) return;
    if (wrap.contains(e.target)) return;
    closeSearchHistory();
  });
})();

/* ===================== 外部写入同步（快捷收藏弹窗） ===================== */
function readQuickState() {
  try {
    if (typeof Bridge === "undefined") return null;
    const raw = Bridge.get(QUICK_KEY);
    if (!raw) return null;
    const obj = JSON.parse(raw);
    return obj && typeof obj === "object" ? obj : null;
  } catch (e) {
    return null;
  }
}

function clearQuickPendingSync(scheduleSync) {
  const q = readQuickState();
  const hadPending = !!(q && q.pendingSync);
  if (hadPending) {
    q.pendingSync = false;
    try { Bridge.set(QUICK_KEY, JSON.stringify(q)); } catch (e) { }
  }
  if (scheduleSync && hadPending) scheduleAutoSync();
}

function handleExternalDataUpdate() {
  if (typeof Store === "undefined" || typeof Store.reload !== "function") return;
  Store.reload();
  if (typeof afterMergeRender === "function") afterMergeRender();
  clearQuickPendingSync(true);
}

function bindExternalChangeSync() {
  if (typeof Bridge === "undefined" || typeof Bridge.onChanged !== "function") return;
  Bridge.onChanged(keys => {
    if (!Array.isArray(keys)) return;
    if (keys.includes("mytab.data.v2")) {
      handleExternalDataUpdate();
      return;
    }
    if (keys.includes(QUICK_KEY)) {
      const q = readQuickState();
      if (q && q.pendingSync) handleExternalDataUpdate();
    }
  });
}

/* ===================== 启动 ===================== */
async function boot() {
  try {
    /* 先在桥接层把 storage 读进内存缓存，之后同步读取才有效 */
    if (typeof Bridge !== "undefined") {
      await Bridge.loadAll([PREF_KEY, QUICK_KEY, "mytab.data.v2", Feishu.KEY, BG_THUMB_KEY, "mytab.holidays.v1", HISTORY_KEY]);
      bgThumb = Bridge.get(BG_THUMB_KEY) || "";
    }

    /* 先读设置里的列数上限，再初始化数据：加载/归一化时就按该上限归并超出的列 */
    loadPrefs();
    loadSearchHistory();
    Store.setMaxColumns(prefs.maxCols);
    Store.init();

    /* 查询一次「读取网页标题」的可选授权，不阻塞首屏 */
    if (typeof LinkMeta !== "undefined") LinkMeta.init();

    /* 后台刷新中国法定节假日数据（有本地缓存时离线也能显示） */
    if (typeof Holidays !== "undefined") Holidays.init();

    /* 初始化当前分类（Store 就绪后才能取到） */
    const initialCats = Store.categories();
    if (!current && initialCats.length) current = resolveDefaultCategoryId(initialCats);

    initSections();
    initUpdateUI();
    applyLayout();
    applyBg();
    restoreCustomBg();   // 不 await：先用缩略图完成首屏渲染，高清图就绪后无缝替换
    renderEngines();
    syncHistorySettings();
    syncMatchSettings();
    renderSearchHistory();
    renderNav();
    renderFlow();
    renderInbox();
    updateFsConnection();
    refreshSoftUI();
    refreshBatchIconsUI();
    maybePromptDirSetup();

    /* 首次渲染完成后开启自动同步，避免启动阶段的 commit 触发写回 */
    lastPushedJSON = Store.exportJSON();
    autoEnabled = true;

    /* 监听快捷收藏弹窗等其他页面写入的数据 */
    bindExternalChangeSync();
    const quickState = readQuickState();
    if (quickState && quickState.pendingSync) {
      quickState.pendingSync = false;
      try { Bridge.set(QUICK_KEY, JSON.stringify(quickState)); } catch (e) { }
      if (autoSyncCfg()) {
        /* 快捷收藏时已写入的数据尚未同步过，启动后补一次自动同步 */
        lastPushedJSON = null;
        scheduleAutoSync();
      }
    }
  } finally {
    /* 布局与背景已设定：解除启动态，恢复交互动画（全程不隐藏页面） */
    requestAnimationFrame(() => requestAnimationFrame(() => {
      document.body.classList.remove("booting");
    }));
  }
}

/* 兜底：任何异常都不能让页面停留在不可见状态 */
setTimeout(() => document.body.classList.remove("booting"), 1200);

boot();
