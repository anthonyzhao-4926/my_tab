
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

/* ===================== 设置持久化 ===================== */
const PREF_KEY = "mytab.prefs.v1";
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
  blkAlpha: 100,
  railCollapsed: false,
  bgIndex: 4, bgValue: "", bgCustom: false,
  scrim: 0,
  engine: "google"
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
}
function savePrefs() {
  const json = JSON.stringify(prefs);
  try {
    if (typeof Bridge !== "undefined") Bridge.set(PREF_KEY, json);
    else localStorage.setItem(PREF_KEY, json);
  } catch (e) { }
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

  document.body.classList.toggle("collapsed", !!prefs.railCollapsed);
  document.getElementById("swRail").classList.toggle("on", !!prefs.railCollapsed);

  syncStageWidth();
}

/* 内容总宽度 = 列数 × 列宽 + 间隔；搜索栏与列共用这个宽度并居中 */
function syncStageWidth() {
  const cat = Store.findCategory(current);
  const n = cat ? cat.columns.length : 1;
  /* 一列都没有时按整行宽度排，否则搜索栏会跟着缩成一条细带 */
  if (!n) {
    root.style.setProperty("--stagew", "100%");
    return;
  }
  const w = n * prefs.colw + (n - 1) * prefs.gap;
  root.style.setProperty("--stagew", w + "px");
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
document.getElementById("sBlkAlpha").oninput = e => {
  prefs.blkAlpha = Number(e.target.value); savePrefs(); applyLayout();
};
document.getElementById("sScrim").oninput = e => {
  prefs.scrim = Number(e.target.value); savePrefs(); applyBg();
};
document.getElementById("swRail").onclick = () => {
  prefs.railCollapsed = !prefs.railCollapsed;
  savePrefs(); applyLayout();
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

function openDrawer() { closeInbox(); drawer.classList.add("open"); dmask.classList.add("open"); }
function closeDrawer() { drawer.classList.remove("open"); dmask.classList.remove("open"); }

document.getElementById("fab").onclick = openDrawer;
document.getElementById("closeDrawer").onclick = closeDrawer;
dmask.onclick = () => { closeDrawer(); closeInbox(); };

/* ===================== 收集箱 ===================== */
const inboxEl = document.getElementById("inbox");
const ibxText = document.getElementById("ibxText");
const ibxDetect = document.getElementById("ibxDetect");
const ibxAdd = document.getElementById("ibxAdd");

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

const hasLinkMeta = () => typeof LinkMeta !== "undefined";

/* 正在读取标题的条目 id：只影响当次页面的“读取中”淡显，刷新后不再残留 */
const fetchingInbox = new Set();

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
  const v = ibxText.value.trim();

  if (!v) {
    ibxDetect.className = "ibxhint";
    ibxDetect.innerHTML =
      `<kbd>⌘</kbd><kbd>↵</kbd><span>收集 · 单独回车可换行</span>`;
    ibxAdd.classList.remove("on");
    return;
  }

  const parsed = Store.parseInput(v);

  if (parsed.links.length) {
    const first = parsed.links[0].url;
    const meta = hasLinkMeta() ? LinkMeta.peek(first) : null;
    const title = (meta && meta.title) || Store.titleFromUrl(first);
    const rest = parsed.links.length > 1 ? ` +${parsed.links.length - 1}` : "";
    ibxDetect.className = "ibxhint hit";
    ibxDetect.innerHTML =
      `${ICON_LINK}<span>${parsed.text ? "文字 + 链接" : "将存为链接"}${rest} ·</span><b>${esc(Store.clipTitle(title, 50))}</b>`;
    schedulePreview(first);
  } else {
    ibxDetect.className = "ibxhint";
    ibxDetect.innerHTML =
      `${ICON_TEXT}<span>将存为文本 ·</span><b>${esc(v.length > 26 ? v.slice(0, 26) + "…" : v)}</b>`;
  }
  ibxAdd.classList.add("on");
}

ibxText?.addEventListener("input", () => {
  // 单行时保持 19px 基线，多行按内容撑开（scrollHeight 含 padding，需扣掉）
  ibxText.style.height = "19px";
  const h = ibxText.scrollHeight;
  if (h > 25) ibxText.style.height = Math.min(h - 6, 114) + "px";
  updateDetect();
});

ibxText?.addEventListener("keydown", e => {
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    submitInbox();
  }
});

ibxText?.addEventListener("paste", () => setTimeout(updateDetect, 0));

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

  const item = Store.addInbox(parsed);
  if (!item) return;
  if (parsed.links.length) fetchingInbox.add(item.id);

  ibxText.value = "";
  ibxText.style.height = "19px";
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

document.getElementById("ibxClear").onclick = () => {
  if (!Store.inbox().length) return;
  confirmDialog("清空收集箱", `共 ${Store.inbox().length} 条内容会被删除，确定吗？`, () => {
    Store.clearInbox();
    renderInbox();
    toast("已清空");
  });
};

function dayLabel(ts) {
  const d = new Date(ts);
  const p = n => String(n).padStart(2, "0");
  const today = new Date();
  const isToday = d.toDateString() === today.toDateString();
  const W = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
  const base = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${W[d.getDay()]}`;
  return isToday ? `今天 · ${p(d.getMonth() + 1)}-${p(d.getDate())}` : base;
}

function renderInbox() {
  const list = document.getElementById("ibxList");
  const items = Store.inbox();

  document.getElementById("ibxCount").textContent = items.length + " 条";

  if (!items.length) {
    list.innerHTML = `
        <div class="ibxempty">
          <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor"
               stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">
            <path d="M3.5 12.5 5.2 5.6A1.6 1.6 0 0 1 6.8 4.3h10.4a1.6 1.6 0 0 1 1.6 1.3l1.7 6.9"/>
            <path d="M3.5 12.5h4.2l1 2.1h6.6l1-2.1h4.2v5.3a1.7 1.7 0 0 1-1.7 1.7H5.2a1.7 1.7 0 0 1-1.7-1.7z"/>
          </svg>
          <div>还没有收集任何内容</div>
          <div style="font-size:10.5px;opacity:.8;margin-top:2px">
            粘贴文字或链接，按 ⌘/Ctrl + Enter 收集
          </div>
        </div>`;
    return;
  }

  // 按天分组（items 已按时间倒序）
  const groups = [];
  items.forEach(it => {
    const key = dayLabel(it.createdAt);
    let g = groups[groups.length - 1];
    if (!g || g.key !== key) { g = { key, items: [] }; groups.push(g); }
    g.items.push(it);
  });

  const p = n => String(n).padStart(2, "0");

  list.innerHTML = groups.map(g => `
      <div class="ibxday">${esc(g.key)}</div>
      ${g.items.map(it => {
    const t = new Date(it.createdAt);
    const time = `${p(t.getHours())}:${p(t.getMinutes())}`;
    const links = (Array.isArray(it.links) && it.links.length)
      ? it.links
      : (it.url ? [{ url: it.url, title: it.title || "" }] : []);

    if (links.length) {
      const pending = fetchingInbox.has(it.id);
      const body = [
        it.text ? `<span class="txt">${esc(it.text)}</span>` : "",
        ...links.map(l => {
          const label = l.title || Store.titleFromUrl(l.url);
          let host = l.url;
          try { host = new URL(l.url).hostname.replace(/^www\./, ""); } catch (e) { }
          return `<span class="lk"><a href="${esc(l.url)}" target="_blank" rel="noopener"
                title="${esc(l.fullTitle || l.url)}">${esc(label)}</a>
                <span class="host">${esc(host)}</span></span>`;
        })
      ].join("");
      return `<div class="ibxitem islink${pending ? " pending" : ""}" data-id="${it.id}">
            <span class="dot"></span>
            <span class="bd">${body}</span>
            <span class="tm">${time}</span>
            <button class="del" data-del="${it.id}" title="删除">✕</button>
          </div>`;
    }
    return `<div class="ibxitem" data-id="${it.id}">
          <span class="dot"></span>
          <span class="bd"><span class="txt">${esc(it.text)}</span></span>
          <span class="tm">${time}</span>
          <button class="del" data-del="${it.id}" title="删除">✕</button>
        </div>`;
  }).join("")}
    `).join("");

  list.querySelectorAll("[data-del]").forEach(b => {
    b.onclick = () => {
      Store.removeInbox(b.dataset.del);
      renderInbox();
    };
  });
}

/* 初始徽标由 boot() 在 Store.init() 之后调用 */

/* ===================== 状态 ===================== */
/* current 在 boot() 里 Store.init() 之后才会赋值 */
let current = null;
let dragCtx = null;

/* ===================== 弹窗 ===================== */
const mask = document.getElementById("mask");
const dlg = document.getElementById("dlg");

function closeDialog() { mask.classList.remove("open"); dlg.innerHTML = ""; }
mask?.addEventListener("mousedown", e => { if (e.target === mask) closeDialog(); });

document.addEventListener("keydown", e => {
  if (e.key !== "Escape") return;
  if (mask.classList.contains("open")) { closeDialog(); return; }
  if (drawer.classList.contains("open")) { closeDrawer(); return; }
  if (inboxEl.classList.contains("open")) closeInbox();
});

function openDialog({ title, fields, tones, tone, onSave, onDelete, saveText, customHTML }) {
  const toneList = tones ? `
      <div class="fld">
        <label>配色</label>
        <div class="tones" id="toneRow">
          ${Store.TONES.map(t => `<button type="button" data-tone="${t}"
              class="${t === tone ? "on" : ""}" style="background:${t}"></button>`).join("")}
        </div>
      </div>` : "";

  dlg.innerHTML = `
      <h3>${esc(title)}</h3>
      <div class="body">
        ${fields.map(f => `
          <div class="fld">
            <label>${esc(f.label)}</label>
            <input id="f_${f.key}" value="${esc(f.value || "")}"
                   placeholder="${esc(f.placeholder || "")}" />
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

function confirmDialog(title, text, onOk) {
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
  if (!list.some(c => c.id === current)) current = list[0].id;

  document.getElementById("navlist").innerHTML = list.map(c => `
      <li>
        <button class="cat ${c.id === current ? "on" : ""}" data-id="${c.id}"
                title="${esc(c.name)}">
          <span class="ic">${esc(c.name.slice(0, 1))}</span>
          <span class="nm">${esc(c.name)}</span>
        </button>
        <span class="catops">
          <button data-act="renamecat" data-id="${c.id}" title="重命名">✎</button>
          <button data-act="delcat" data-id="${c.id}" title="删除分类">✕</button>
        </span>
      </li>`).join("");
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
      confirmDialog("删除分类", `「${cat.name}」及其下所有分组与条目都会被删除，确定吗？`, () => {
        Store.removeCategory(id);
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

/* 折叠箭头（展开时朝下，折叠后旋转 -90° 朝右） */
const CHEV_SVG = `<svg viewBox="0 0 10 10" fill="none" stroke="currentColor"
    stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
    <path d="M2.4 3.9 5 6.5l2.6-2.6"/>
  </svg>`;

function renderLink(l, g) {
  /* 空链接（或旧数据占位 "#"）不生成 href，点击不跳转 */
  const url = (l.url || "").trim();
  const has = url && url !== "#";
  return `<a class="li${has ? "" : " nolink"}"${has
    ? ` href="${esc(url)}" target="_blank" rel="noopener"`
    : ` title="未设置链接，点 ✎ 补充"`} data-id="${l.id}" data-group="${g.id}"
               draggable="false">
      <span class="lead">
        <span class="sq" style="background:${tint(g.tone, .13)};color:${g.tone}">${esc(initial(l.name))}</span>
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
  return `<section class="blk${collapsed ? " collapsed" : ""}" data-id="${g.id}" data-col="${colId}" style="--tone:${g.tone}">
      <div class="bh">
        <i></i>
        <b>${esc(g.title)}</b>
        <span class="ops">
          <button data-act="addlink" data-id="${g.id}" title="添加条目">＋</button>
          <button data-act="editgroup" data-id="${g.id}" title="编辑分组">✎</button>
          <button data-act="delgroup" data-id="${g.id}" title="删除分组">✕</button>
        </span>
        <button class="chev" data-act="togglegroup" data-id="${g.id}"
                title="${collapsed ? "展开分组" : "折叠分组"}"
                aria-expanded="${collapsed ? "false" : "true"}">${CHEV_SVG}</button>
      </div>
      <div class="items" data-group="${g.id}">${g.links.map(l => renderLink(l, g)).join("")}</div>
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
  const chev = blk.querySelector(".chev");
  if (chev) {
    chev.title = next ? "展开分组" : "折叠分组";
    chev.setAttribute("aria-expanded", String(!next));
  }
}

function renderFlow() {
  const cat = Store.findCategory(current);
  if (!cat) return;

  const flow = document.getElementById("flow");
  /* 0 列时 grid 的 repeat(0, …) 不合法，先按 1 列排 */
  flow.style.setProperty("--cols", Math.max(1, cat.columns.length));

  syncStageWidth();

  /* 分类里一列都没有：空列不留在数据里，界面给一个新建入口 */
  if (!cat.columns.length) {
    flow.innerHTML = `
      <div class="flow-empty">
        <div class="fe-t">这个分类还没有分组</div>
        <button class="fe-add" data-act="addcolgroup" data-id="${cat.id}">＋ 新建分组</button>
      </div>`;
    measureNarrow();
    return;
  }

  flow.innerHTML = cat.columns.map(col => `
      <div class="col" data-col="${col.id}">
        ${col.groups.map(g => renderGroup(g, col.id)).join("")}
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
    if (bh && flow.contains(bh)) {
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
      onDelete: () => { Store.removeGroup(id); Store.pruneEmptyColumns(current); renderFlow(); toast("已删除分组"); }
    });
    return;
  }

  if (act === "delgroup") {
    const hit = Store.locateGroup(id);
    if (!hit) return;
    confirmDialog("删除分组", `「${hit.group.title}」及其 ${hit.group.links.length} 个条目会被删除。`, () => {
      Store.removeGroup(id);
      Store.pruneEmptyColumns(current);
      renderFlow(); toast("已删除分组");
    });
    return;
  }

  if (act === "togglegroup") {
    toggleGroupCollapse(id);
    return;
  }

  if (act === "addlink") {
    openDialog({
      title: "添加条目",
      fields: [
        { key: "name", label: "名称", value: "", placeholder: "例如：GitHub" },
        { key: "url", label: "链接", value: "", placeholder: "https://…", tip: "可留空，之后补上" }
      ],
      saveText: "添加",
      onSave: v => {
        Store.addLink(id, { name: v.name || "新条目", url: (v.url || "").trim() });
        /* 向折叠的分组添加后自动展开，否则看不到新条目 */
        const hit = Store.locateGroup(id);
        if (hit && hit.group.collapsed) Store.updateGroup(id, { collapsed: false });
        renderFlow(); toast("已添加条目");
      }
    });
    return;
  }

  if (act === "editlink") {
    const hit = Store.locateLink(id);
    if (!hit) return;
    openDialog({
      title: "编辑条目",
      fields: [
        { key: "name", label: "名称", value: hit.link.name },
        { key: "url", label: "链接", value: hit.link.url }
      ],
      onSave: v => {
        Store.updateLink(id, { name: v.name || hit.link.name, url: (v.url || "").trim() });
        renderFlow();
      },
      onDelete: () => { Store.removeLink(id); renderFlow(); toast("已删除条目"); }
    });
    return;
  }

  if (act === "dellink") {
    Store.removeLink(id); renderFlow(); toast("已删除条目");
  }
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
  if (e.target.closest(".ops button, .lops button, .chev")) return;
  const li = e.target.closest(".li");
  const lead = e.target.closest(".li .lead");
  const blk = e.target.closest(".blk");
  const bh = e.target.closest(".bh");

  if (lead && li) {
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

/* 高亮放置目标；悬停在左侧分类上时启动自动切页 */
function paintTarget(e) {
  const under = document.elementFromPoint(e.clientX, e.clientY);
  const catBtn = under && under.closest(".nav button.cat");
  if (catBtn) {
    setDrop(null);
    markCategory(catBtn);
    return;
  }
  clearCategoryMark();

  if (dragCtx.type === "group") {
    /* 列间缝隙 / 最外侧：自动识别为「在这一位置新建一列」 */
    const cat = Store.findCategory(current);
    const slot = columnSlotAt(e.clientX, e.clientY, slotHot ? SLOT_KEEP : 0);
    slotHot = !!slot;
    setDrop(null);
    hideInsertHint();
    if (slot) {
      showColumnHint(slot, !cat || cat.columns.length >= Store.MAX_COLUMNS, e);
      return;
    }
    hideColumnHint();
    /* 列内空白或列下方空白：按水平位置归到对应列 */
    const col = (under && flow.contains(under) && under.closest(".col"))
      || colAtPoint(e.clientX, e.clientY);
    if (col) showInsertHint(col, indexAt(col, ".blk", e.clientY));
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
    slotHot = false;
    hideInsertHint();
    hideColumnHint();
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
  for (const col of cols) {
    const r = col.getBoundingClientRect();
    if (x >= r.left - 10 && x <= r.right + 10) return col;
  }
  return null;
}

/* ---- 拖分组时识别「插入新列」的位置：两列之间的缝隙（含最左/最右外侧） ---- */
/* 热区比视觉缝隙宽一截（缝隙两侧各含一段列边缘），并带“粘性”：进入后多留
   SLOT_KEEP 的余量，手抖一下也不会退出；纵向不限制，缝隙往下延伸同样有效。 */
const SLOT_PAD = 22;    // 缝隙热区：两侧各含的列边缘容差
const SLOT_KEEP = 14;   // 已在热区内时的额外余量（吸附，防抖）
let slotHot = false;    // 上一次判断是否落在新建列热区
function columnSlotAt(x, y, extra) {
  const pad = SLOT_PAD + (extra || 0);
  const fr = flow.getBoundingClientRect();
  if (y < fr.top - 16) return null;
  if (y > window.innerHeight - 4) return null;
  const cols = [...flow.querySelectorAll(".col")];
  if (!cols.length) {
    /* 分类里一列都没有：整块空白区域都是「新建第一列」的落点 */
    const box = flow.querySelector(".flow-empty") || flow;
    const r = box.getBoundingClientRect();
    return { index: 0, left: r.left, width: r.width, top: fr.top };
  }
  const rects = cols.map(c => c.getBoundingClientRect());
  const w = rects[0].width;
  for (let i = 0; i < rects.length - 1; i++) {
    const mid = (rects[i].right + rects[i + 1].left) / 2;
    if (x >= rects[i].right - pad && x <= rects[i + 1].left + pad) {
      return { index: i + 1, left: mid - w / 2, width: w, top: fr.top };
    }
  }
  const first = rects[0];
  if (x <= first.left - pad) {
    return { index: 0, left: Math.max(8, first.left - w - 12), width: w, top: fr.top };
  }
  const last = rects[rects.length - 1];
  if (x >= last.right + pad) {
    return {
      index: rects.length,
      left: Math.min(window.innerWidth - w - 8, last.right + 4),
      width: w, top: fr.top
    };
  }
  return null;
}

/* 新列占位提示：虚线框跟随落点；列数已满时占位框转琥珀色，指针旁另给「已满 N 列」告示 */
let columnHint = null;
let columnCap = null;
function showColumnHint(slot, capped, pointer) {
  if (!columnHint) {
    columnHint = document.createElement("div");
    columnHint.className = "column-hint";
    columnHint.innerHTML = "<span>松开新建一列</span>";
    document.body.appendChild(columnHint);
  }
  const cap = !!capped;
  columnHint.classList.toggle("cap", cap);

  if (cap) {
    if (!columnCap) {
      columnCap = document.createElement("div");
      columnCap.className = "column-cap";
      columnCap.innerHTML = `
        <span class="ch-chip">
          <svg class="ch-warn" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 4.2 21 20H3z" />
            <path d="M12 9.5v5" />
            <path d="M12 17.1h.01" />
          </svg>
          <span class="ch-txt"><b></b><i>无法再新建一列</i></span>
        </span>`;
      document.body.appendChild(columnCap);
    }
    const label = "已满 " + Store.MAX_COLUMNS + " 列";
    const title = columnCap.querySelector(".ch-txt b");
    if (title.textContent !== label) title.textContent = label;
    columnCap.classList.add("on");
  } else if (columnCap) {
    columnCap.classList.remove("on");
  }

  const cols = [...flow.querySelectorAll(".col")];
  /* 一列都没有时，拖拽占位框会盖在空状态卡片上，说明文字叠在一起，先收起卡片 */
  flow.classList.toggle("slotting", !cols.length);
  const fr = flow.getBoundingClientRect();
  const maxBottom = cols.length
    ? Math.max(...cols.map(c => c.getBoundingClientRect().bottom)) : fr.top + 150;
  columnHint.style.left = slot.left + "px";
  columnHint.style.top = fr.top + "px";
  columnHint.style.width = slot.width + "px";
  columnHint.style.height = Math.max(150, maxBottom - fr.top) + "px";
  columnHint.classList.add("on");

  /* 已满告示贴着指针走：拖动中的分组跟着指针走，告示留在模板里会被盖住，
     长页面里还可能落在视口外；贴着指针并单独压在拖拽分组之上，任何位置都看得见。
     先显示再量尺寸，否则首次出现时量到的是 display:none 的 0 */
  if (cap && pointer && columnCap) {
    const cw = columnCap.offsetWidth;
    const ch = columnCap.offsetHeight;
    let x = pointer.clientX + 16;
    let y = pointer.clientY + 16;
    if (x + cw > window.innerWidth - 10) x = pointer.clientX - 16 - cw;
    if (y + ch > window.innerHeight - 10) y = pointer.clientY - 16 - ch;
    columnCap.style.left = Math.max(8, x) + "px";
    columnCap.style.top = Math.max(8, y) + "px";
  }
}

function hideColumnHint() {
  if (columnHint) columnHint.classList.remove("on");
  if (columnCap) columnCap.classList.remove("on");
  flow.classList.remove("slotting");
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
  slotHot = false;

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

  if (ctx.type === "group") {
    /* 列间缝隙 / 最外侧：自动识别为新建列（不依赖 under 命中，窗口边缘落点同样生效） */
    const cat = Store.findCategory(current);
    const slot = columnSlotAt(e.clientX, e.clientY, SLOT_KEEP);
    if (slot) {
      /* 已满上限：缝隙里松手不做事，与「已满 N 列」的提示保持一致 */
      if (!cat || cat.columns.length >= Store.MAX_COLUMNS) return false;
      /* 拖到另一个分类再新建列：先把块挪进当前分类，列才会建在看得见的这一页 */
      if (fromCat && fromCat !== current) Store.moveGroupToCategory(ctx.id, current);
      const col = Store.createColumnWith(ctx.id, slot.index);
      if (col) {
        renderFlow();
        toast("已新建一列");
        return true;
      }
    }
  }

  if (!under) return false;

  if (ctx.type === "group") {
    const col = (flow.contains(under) && under.closest(".col")) || colAtPoint(e.clientX, e.clientY);
    if (col) {
      const idx = indexAt(col, ".blk", e.clientY);
      Store.moveGroup(ctx.id, col.dataset.col, idx);
      Store.pruneEmptyColumns(fromCat);
      renderFlow();
      return true;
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
        current = Store.categories()[0].id;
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
    "将清空所有分类、分组与条目，恢复成「1 个分类 · 5 列 · 每列 1 个空块」。确定吗？", () => {
      Store.reset();
      current = Store.categories()[0].id;
      renderNav(); renderFlow(); renderInbox();
      toast("已重置为空结构");
    });
};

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
  let targetCat = current;
  const picked = new Set(folders.map(f => f.id));   // 默认全选
  let asNewCategory = true;

  const folderRows = folders.map(f => `
      <label class="bmrow" data-fid="${f.id}">
        <input type="checkbox" checked data-fid="${f.id}" />
        <span class="bmnm">${esc(f.name)}</span>
        <span class="bmct">${f.links.length}</span>
      </label>`).join("");

  const catOptions = cats.map(c => `
      <button type="button" class="moveopt" data-cat="${c.id}">
        <span class="mo-ic">${esc(c.name.slice(0, 1))}</span>
        <span class="mo-nm">${esc(c.name)}</span>
        <span class="mo-n">${Store.countGroups(c)} 块</span>
      </button>`).join("");

  openDialog({
    title: "导入浏览器书签",
    fields: [],
    customHTML: `
        <div class="fld">
          <label>选择文件夹（每个文件夹转成一个分组块）</label>
          <div class="bmlist" id="bmList">${folderRows}</div>
          <span class="tip" id="bmSummary"></span>
        </div>

        <div class="fld">
          <label>导入到</label>
          <div class="seg" id="bmMode">
            <button type="button" data-mode="new" class="on">新建分类</button>
            <button type="button" data-mode="exist">现有分类</button>
          </div>
        </div>

        <div class="fld" id="bmExistWrap" style="display:none">
          <label>目标分类</label>
          <div class="movelist" id="bmCatList">${catOptions}</div>
        </div>
      `,
    saveText: "导入",
    onSave: () => {
      const chosen = folders.filter(f => picked.has(f.id));
      if (!chosen.length) { toast("请至少选择一个文件夹"); return false; }

      let catId = targetCat;
      if (asNewCategory) {
        const cat = Store.addCategory("浏览器书签");
        catId = cat.id;
      }

      const cat = Store.findCategory(catId);
      if (!cat) return;

      /* 不足 5 列先补全，每列带一个块占位 */
      for (let i = cat.columns.length; i < Store.MAX_COLUMNS; i++) {
        if (!Store.addColumnWithGroup(catId)) break;
      }

      let added = 0;
      const usedCols = new Set();
      chosen.forEach(f => {
        /* 每个文件夹优先占用全空的列；都不空则追加到最后一列 */
        let col = cat.columns.find(c => !usedCols.has(c.id) &&
          c.groups.every(g => !g.links.length));
        if (!col) col = cat.columns[cat.columns.length - 1];
        usedCols.add(col.id);

        /* 空列里的占位块直接改造成文件夹分组 */
        const slot = col.groups.find(g => !g.links.length);
        const tone = Store.TONES[added % Store.TONES.length];
        let g;
        if (slot) {
          Store.updateGroup(slot.id, { title: f.name, tone });
          g = slot;
        } else {
          g = Store.addGroup(col.id, { title: f.name, tone });
        }
        if (!g) return;
        f.links.forEach(l => Store.addLink(g.id, l));
        added += f.links.length;
      });

      current = catId;
      renderNav(); renderFlow();
      toast(`已导入 ${chosen.length} 个文件夹，共 ${added} 个书签`);
    }
  });

  /* ---- 弹窗内交互 ---- */
  const listEl = dlg.querySelector("#bmList");
  const sumEl = dlg.querySelector("#bmSummary");
  const modeEl = dlg.querySelector("#bmMode");
  const existWrap = dlg.querySelector("#bmExistWrap");
  const catListEl = dlg.querySelector("#bmCatList");

  function refreshSummary() {
    const n = picked.size;
    const total = folders.filter(f => picked.has(f.id))
      .reduce((s, f) => s + f.links.length, 0);
    sumEl.textContent = `已选 ${n} 个文件夹，共 ${total} 个书签`;
  }
  refreshSummary();

  listEl.addEventListener("change", e => {
    const cb = e.target.closest('input[type="checkbox"]');
    if (!cb) return;
    const fid = cb.dataset.fid;
    if (cb.checked) picked.add(fid); else picked.delete(fid);
    refreshSummary();
  });

  modeEl.addEventListener("click", e => {
    const b = e.target.closest("[data-mode]");
    if (!b) return;
    asNewCategory = b.dataset.mode === "new";
    modeEl.querySelectorAll("button").forEach(x => x.classList.toggle("on", x === b));
    existWrap.style.display = asNewCategory ? "none" : "";
  });

  if (catListEl) {
    const first = catListEl.querySelector(".moveopt");
    if (first) first.classList.add("on");
    catListEl.addEventListener("click", e => {
      const b = e.target.closest("[data-cat]");
      if (!b) return;
      targetCat = b.dataset.cat;
      catListEl.querySelectorAll(".moveopt").forEach(x => x.classList.toggle("on", x === b));
    });
  }
};

/* ===================== 飞书同步 ===================== */
const fsAppIdEl = document.getElementById("fsAppId");
const fsAppSecretEl = document.getElementById("fsAppSecret");
const fsDocEl = document.getElementById("fsDoc");
const fsBlockEl = document.getElementById("fsBlock");
const fsStatusEl = document.getElementById("fsStatus");
const fsBtns = ["btnFeishuSave", "btnFeishuVerify", "btnFeishuSync"]
  .map(id => document.getElementById(id));

function loadFeishuForm() {
  const cfg = Feishu.load();
  fsAppIdEl.value = cfg.appId;
  fsAppSecretEl.value = cfg.appSecret;
  fsDocEl.value = cfg.documentId;
  fsBlockEl.value = cfg.blockId;
}

function readFeishuForm() {
  return {
    appId: fsAppIdEl.value.trim(),
    appSecret: fsAppSecretEl.value.trim(),
    documentId: fsDocEl.value.trim(),
    blockId: fsBlockEl.value.trim()
  };
}

function setFsStatus(msg, kind) {
  fsStatusEl.textContent = msg || "";
  fsStatusEl.className = "fshint" + (kind ? " " + kind : "");
}

function fsErrorText(err) {
  const parts = [err.message || "请求失败"];
  if (err.code !== undefined) parts.push("code " + err.code);
  if (err.logId) parts.push("log_id " + err.logId);
  return parts.join(" · ");
}

/* 合并后刷新界面：保持当前分类；分类被删空时回退到第一个 */
function afterMergeRender() {
  if (!Store.findCategory(current)) {
    const cats = Store.categories();
    if (cats.length) current = cats[0].id;
  }
  renderNav(); renderFlow(); renderInbox();
}

/* 手动请求（同步 / 上传 / 校验）与自动同步互斥，
   避免两边同时读写同一个块，导致自动同步用旧数据覆盖远端 */
let manualFsBusy = false;

async function withFsBusy(fn) {
  fsBtns.forEach(b => { b.disabled = true; });
  manualFsBusy = true;
  if (autoSyncTimer) { clearTimeout(autoSyncTimer); autoSyncTimer = null; }
  setFsStatus("请求中…", "busy");
  try {
    /* 等待进行中的自动同步结束，避免两个写回请求并发 */
    if (autoSyncPromise) { try { await autoSyncPromise; } catch (e) { /* 已内部处理 */ } }
    await fn();
  } catch (err) {
    setFsStatus(fsErrorText(err), "err");
    toast("飞书请求失败");
  } finally {
    fsBtns.forEach(b => { b.disabled = false; });
    manualFsBusy = false;
    /* 手动同步期间本地又有修改：补一轮自动同步 */
    if (Store.exportJSON() !== lastPushedJSON) scheduleAutoSync();
  }
}

/* 宽松解析块内 JSON：容忍前后带注释或说明文字 */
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

/* 用本地数据整体写入块（首次初始化用），并记录已推送内容 */
async function pushLocalData(cfg) {
  const json = Store.exportJSON();
  const out = await Feishu.writeText(cfg, json);
  await Feishu.save(cfg);
  lastPushedJSON = json;
  return out;
}

fsBtns[0].onclick = async () => {
  await Feishu.save(readFeishuForm());
  setFsStatus("配置已保存到本机", "ok");
  toast("飞书配置已保存");
};

fsBtns[1].onclick = () => withFsBusy(async () => {
  const cfg = readFeishuForm();
  const doc = await Feishu.getDocument(cfg);
  let line = `连接成功 · 《${doc.title || "未命名文档"}》· revision ${doc.revision_id}`;
  if (cfg.blockId) {
    const block = await Feishu.getBlock(cfg);
    line += `\n目标块：${Feishu.blockTypeName(block.block_type)}`;
  }
  await Feishu.save(cfg);
  setFsStatus(line, "ok");
  toast("飞书连接正常");
});

/* 拉取：读回块内 JSON 并集合并，同 id 冲突弹窗逐项裁决（决定合并进本地用哪边的值）。
   推送：用合并后的本地全量直接覆盖写回块；远端块为空时用本地数据完成首次写入。 */
fsBtns[2].onclick = () => withFsBusy(async () => {
  const cfg = readFeishuForm();
  const { text } = await Feishu.readBlockText(cfg);

  const remote = parseRemoteData(text);
  if (!remote || !Array.isArray(remote.categories)) {
    /* 块里有内容却解析不出 My Tab 数据：不覆盖远端，提示先清空，避免误删内容 */
    if (String(text || "").trim()) {
      throw new Error("远端块内容不是有效的 My Tab 数据（不是 JSON 或缺少 categories），请清空该代码块后重试");
    }
    /* 首次同步：空块直接用本地数据写入 */
    const out = await pushLocalData(cfg);
    const n = Store.countAll(Store.get());
    setFsStatus(
      `已初始化飞书数据（分类 ${n.cats} · 分组 ${n.groups} · 条目 ${n.links}）\n写回 revision ${out.revisionId}`,
      "ok"
    );
    toast("首次同步：本地数据已写入飞书");
    return;
  }

  /* 冲突裁决只影响拉取合并的结果，推送阶段一律用合并后的本地数据覆盖远端 */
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

  /* 推送：用合并后的本地全量覆盖远端块 */
  const mergedJSON = Store.exportJSON();
  let out;
  try {
    out = await Feishu.writeText(cfg, mergedJSON);
  } catch (err) {
    const e2 = new Error(`本地已合并（${fsStatsText(stats)}），但写回失败：${err.message}`);
    e2.code = err.code;
    e2.logId = err.logId;
    throw e2;
  }
  await Feishu.save(cfg);
  lastPushedJSON = mergedJSON;

  const mode = !choice ? ""
    : choice.mode === "remote" ? "（冲突以远端为准）"
      : choice.mode === "local" ? "（冲突以本地为准）"
        : "（冲突按各项选择）";
  setFsStatus(`同步完成${mode} · ${fsStatsText(stats)}\n已覆盖写回 revision ${out.revisionId}`, "ok");
  toast("已合并远端并覆盖写回飞书");
});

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
  return (c.appId && c.appSecret && c.documentId && c.blockId) ? c : null;
}

function scheduleAutoSync() {
  if (!autoEnabled) return;
  if (manualFsBusy || autoSyncing) return; // 手动同步进行中：结束后会补排
  if (!autoSyncCfg()) return;
  if (autoSyncTimer) return; // 等待期间的修改合并成一次
  autoSyncTimer = setTimeout(runAutoSync, AUTO_SYNC_DELAY);
}

/* 自动同步与手动同步同语义：先读远端 → 并集合并（同 id 冲突保留本地）→ 写回。
   绝不拿本地数据直接覆盖远端；远端读取失败或内容不合法时跳过本轮。 */
function runAutoSync() {
  if (autoSyncPromise) return autoSyncPromise;
  autoSyncPromise = doAutoSync().finally(() => { autoSyncPromise = null; });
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
    try {
      const got = await Feishu.readBlockText(cfg);
      remoteText = String(got.text || "").trim();
      remote = parseRemoteData(got.text);
    } catch (err) {
      const e2 = new Error("读取远端失败，已跳过自动同步：" + err.message);
      e2.code = err.code;
      e2.logId = err.logId;
      throw e2;
    }
    if (remote && !Array.isArray(remote.categories)) remote = null;
    if (!remote && remoteText) {
      throw new Error("远端块内容不是有效的 My Tab 数据，已跳过自动同步，避免覆盖远端");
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

    /* 远端为空（首次写入）时直接用本地数据初始化块 */
    const json = Store.exportJSON();
    if (json === lastPushedJSON) return;
    await Feishu.writeText(cfg, json);
    lastPushedJSON = json;
  } catch (err) {
    const now = Date.now();
    if (now - lastAutoErrAt > AUTO_ERR_QUIET) {
      lastAutoErrAt = now;
      toast("飞书自动同步失败");
    }
    setFsStatus("自动同步失败：" + fsErrorText(err), "err");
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
function tick() {
  const d = new Date(), p = n => String(n).padStart(2, "0");
  document.getElementById("hm").textContent = p(d.getHours()) + ":" + p(d.getMinutes());
}
tick(); setInterval(tick, 1000);

function go(e) {
  e.preventDefault();
  navigate(document.getElementById("q").value, prefs.engine);
  return false;
}

/* 绑定搜索表单提交（MV3 不允许内联 onsubmit） */
(function bindSearch() {
  const form = document.getElementById("searchForm");
  if (form) form.addEventListener("submit", go);
})();

/* ===================== 启动 ===================== */
async function boot() {
  try {
    /* 先在桥接层把 storage 读进内存缓存，之后同步读取才有效 */
    if (typeof Bridge !== "undefined") {
      await Bridge.loadAll([PREF_KEY, "mytab.data.v2", Feishu.KEY, BG_THUMB_KEY]);
      bgThumb = Bridge.get(BG_THUMB_KEY) || "";
    }

    Store.init();

    /* 查询一次「读取网页标题」的可选授权，不阻塞首屏 */
    if (typeof LinkMeta !== "undefined") LinkMeta.init();

    /* 初始化当前分类（Store 就绪后才能取到） */
    const initialCats = Store.categories();
    if (!current && initialCats.length) current = initialCats[0].id;

    loadPrefs();
    applyLayout();
    applyBg();
    restoreCustomBg();   // 不 await：先用缩略图完成首屏渲染，高清图就绪后无缝替换
    renderEngines();
    renderNav();
    renderFlow();
    renderInbox();
    loadFeishuForm();

    /* 首次渲染完成后开启自动同步，避免启动阶段的 commit 触发写回 */
    lastPushedJSON = Store.exportJSON();
    autoEnabled = true;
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
