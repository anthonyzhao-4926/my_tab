/* ============================================================
   store.js · 可编辑数据模型（分类 / 列 / 块 / 条目）
   - 首次运行从 data.js 的 CATALOG 生成种子数据
   - 全部改动写入 localStorage，可导出 / 导入 JSON
   ============================================================ */
(function () {
  const KEY = "mytab.data.v2";
  const MAX_COLUMNS = 5;
  const SCHEMA = 4;   // 数据结构版本，用于迁移

  const TONES = [
    "#3b6cf6", "#8b5cf6", "#0ea5a5", "#e0a13f",
    "#e0563f", "#e07a3f", "#2f9e44", "#64748b"
  ];

  const rand = () => Math.random().toString(36).slice(2, 9);
  const uid = prefix => prefix + "_" + rand();

  /* 估算一个块的高度，用于自动分列时均衡 */
  const estimate = g => 44 + (g.links ? g.links.length : 0) * 31;

  function balanceIntoColumns(groups, n) {
    const buckets = Array.from({ length: n }, () => ({ h: 0, groups: [] }));
    groups.forEach(g => {
      let target = buckets[0];
      buckets.forEach(b => { if (b.h < target.h) target = b; });
      target.groups.push(g);
      target.h += estimate(g);
    });
    return buckets.map(b => ({ id: uid("col"), groups: b.groups }));
  }

  /* ---------------- 删除墓碑 ---------------- */
  /* 删除分类 / 分组 / 条目 / 收集箱时记录实体 id，拉取合并时跳过这些 id，
     避免被远端旧数据“并集”回来；墓碑仅存本地（不写入导出 JSON），30 天后清理。 */
  const TOMBSTONE_TTL = 30 * 24 * 60 * 60 * 1000;

  function emptyTombstones() {
    return { cats: {}, groups: {}, links: {}, inbox: {} };
  }

  function normalizeTombstones(t) {
    const out = emptyTombstones();
    const now = Date.now();
    ["cats", "groups", "links", "inbox"].forEach(kind => {
      const src = t && t[kind];
      if (!src || typeof src !== "object") return;
      Object.entries(src).forEach(([id, ts]) => {
        if (!id) return;
        const at = Number(ts) || now;
        if (now - at < TOMBSTONE_TTL) out[kind][id] = at;
      });
    });
    return out;
  }

  function markDeleted(kind, id) {
    if (!id) return;
    if (!state.tombstones) state.tombstones = emptyTombstones();
    if (!state.tombstones[kind]) state.tombstones[kind] = {};
    state.tombstones[kind][id] = Date.now();
  }

  /* ---------------- 种子数据 ---------------- */
  /* 首次使用时给一个空白骨架：1 个分类 · 5 列 · 每列 1 个空块 */
  function seed() {
    const columns = Array.from({ length: MAX_COLUMNS }, (_, i) => ({
      id: uid("col"),
      groups: [{
        id: uid("grp"),
        title: `分组 ${i + 1}`,
        tone: TONES[i % TONES.length],
        links: [],
        collapsed: false
      }]
    }));

    return {
      version: SCHEMA,
      categories: [{ id: uid("cat"), name: "我的主页", columns }],
      inbox: [],
      tombstones: emptyTombstones()
    };
  }

  /* ---------------- 结构校验与修复 ---------------- */
  function normalize(data) {
    if (!data || !Array.isArray(data.categories)) return seed();

    data.tombstones = normalizeTombstones(data.tombstones);

    if (!Array.isArray(data.inbox)) data.inbox = [];
    data.inbox.forEach(it => {
      it.id = it.id || uid("ibx");
      it.text = String(it.text || "");
      it.createdAt = it.createdAt || Date.now();
      it.url = it.url || detectUrl(it.text) || "";
    });

    data.categories.forEach(cat => {
      cat.id = cat.id || uid("cat");
      cat.name = cat.name || "未命名分类";
      if (!Array.isArray(cat.columns)) cat.columns = [];
      cat.columns = cat.columns.slice(0, MAX_COLUMNS);
      /* 没有分组的列直接丢弃：空列不留在数据里（允许整个分类一列不剩） */
      cat.columns = cat.columns.filter(c => c && Array.isArray(c.groups) && c.groups.length);
      cat.columns.forEach(col => {
        col.id = col.id || uid("col");
        if (!Array.isArray(col.groups)) col.groups = [];
        col.groups.forEach(g => {
          g.id = g.id || uid("grp");
          g.title = g.title || "未命名块";
          g.tone = g.tone || TONES[0];
          g.collapsed = !!g.collapsed;   // 折叠态属于数据，随本地/远端一起保存
          if (!Array.isArray(g.links)) g.links = [];
          g.links.forEach(l => {
            l.id = l.id || uid("lnk");
            l.name = l.name || "未命名";
            l.url = l.url || "#";
            delete l.sub;   // 旧数据里的备注字段直接丢弃
          });
        });
      });
    });

    /* v3 -> v4：默认结构改为「1 分类 · 5 列 · 每列 1 空块」。
       仅当数据仍是未改动的示例数据时才替换，避免误删用户内容。
       这一步必须在 v3 逻辑之前判断，否则 version 已被改写。 */
    if ((data.version || 0) < SCHEMA) {
      if (isUntouchedDemo(data)) {
        return seed();
      }
    }

    /* v2 -> v3：旧版本固定按 min(4, 分组数) 分列，导致永远是 4 列。
       升级时把分组重新均衡铺开，最多 5 列。 */
    if ((data.version || 0) < SCHEMA) {
      data.categories.forEach(cat => {
        const all = cat.columns.flatMap(col => col.groups);
        if (!all.length) return;
        const target = Math.max(1, Math.min(MAX_COLUMNS, all.length));
        if (cat.columns.length !== target) {
          cat.columns = balanceIntoColumns(all, target);
        }
      });
      data.version = SCHEMA;
    }

    return data;
  }

  /* 判断是否为原封不动的示例数据（用户没有改过）
     精确匹配：5 个固定分类名 + 共 118 条链接。
     用户只要增删过任何一条，就不算 demo，绝不会被覆盖。 */
  const DEMO_NAMES = ["日常", "工作", "数据", "广告", "工具"];
  const DEMO_LINKS = 118;

  function isUntouchedDemo(data) {
    const cats = data.categories || [];
    if (cats.length !== DEMO_NAMES.length) return false;
    if (!cats.every((c, i) => c.name === DEMO_NAMES[i])) return false;

    const total = cats.reduce(
      (s, c) => s + c.columns.reduce(
        (a, col) => a + col.groups.reduce((b, g) => b + (g.links || []).length, 0), 0), 0);
    return total === DEMO_LINKS;
  }

  /* ---------------- 状态 ---------------- */
  let state = null;
  const listeners = [];

  function load() {
    let raw = null;
    try {
      raw = (typeof Bridge !== "undefined") ? Bridge.get(KEY) : localStorage.getItem(KEY);
    } catch (e) { /* 忽略 */ }

    if (raw) {
      try {
        state = normalize(JSON.parse(raw));
        return;
      } catch (e) { /* 损坏则重建 */ }
    }
    state = seed();
    persist();
  }

  function persist() {
    const json = JSON.stringify(state);
    try {
      if (typeof Bridge !== "undefined") Bridge.set(KEY, json);
      else localStorage.setItem(KEY, json);
    } catch (e) { }
  }

  function commit() {
    persist();
    listeners.forEach(fn => fn(state));
  }

  function subscribe(fn) { listeners.push(fn); }

  /* ---------------- 查找 ---------------- */
  function get() { return state; }
  function categories() { return (state && state.categories) ? state.categories : []; }

  function findCategory(id) {
    return state.categories.find(c => c.id === id) || null;
  }

  function locateColumn(colId) {
    for (const cat of state.categories) {
      const col = cat.columns.find(c => c.id === colId);
      if (col) return { cat, col };
    }
    return null;
  }

  function locateGroup(groupId) {
    for (const cat of state.categories) {
      for (const col of cat.columns) {
        const group = col.groups.find(g => g.id === groupId);
        if (group) return { cat, col, group };
      }
    }
    return null;
  }

  function locateLink(linkId) {
    for (const cat of state.categories) {
      for (const col of cat.columns) {
        for (const group of col.groups) {
          const link = group.links.find(l => l.id === linkId);
          if (link) return { cat, col, group, link };
        }
      }
    }
    return null;
  }

  function countCategory(cat) {
    return cat.columns.reduce(
      (sum, col) => sum + col.groups.reduce((s, g) => s + g.links.length, 0), 0
    );
  }

  function countGroups(cat) {
    return cat.columns.reduce((sum, col) => sum + col.groups.length, 0);
  }

  /* ---------------- 分类 ---------------- */
  /* 列默认的占位分组（新建分类 / 补列时用） */
  function makePlaceholderGroup(i) {
    return {
      id: uid("grp"),
      title: "分组 " + (i + 1),
      tone: TONES[i % TONES.length],
      links: [],
      collapsed: false
    };
  }

  function addCategory(name) {
    const cat = {
      id: uid("cat"),
      name: name || "新分类",
      columns: Array.from({ length: MAX_COLUMNS }, (_, i) => ({
        id: uid("col"),
        groups: [makePlaceholderGroup(i)]
      }))
    };
    state.categories.push(cat);
    commit();
    return cat;
  }

  /* 补一列并带一个默认分组块（书签导入补列用） */
  function addColumnWithGroup(catId) {
    const cat = findCategory(catId);
    if (!cat || cat.columns.length >= MAX_COLUMNS) return null;
    const col = {
      id: uid("col"),
      groups: [makePlaceholderGroup(cat.columns.length)]
    };
    cat.columns.push(col);
    commit();
    return col;
  }

  function renameCategory(catId, name) {
    const cat = findCategory(catId);
    if (!cat) return;
    cat.name = name || cat.name;
    commit();
  }

  function removeCategory(catId) {
    const i = state.categories.findIndex(c => c.id === catId);
    if (i < 0) return;
    const cat = state.categories[i];
    markDeleted("cats", cat.id);
    (cat.columns || []).forEach(col => (col.groups || []).forEach(g => {
      markDeleted("groups", g.id);
      (g.links || []).forEach(l => markDeleted("links", l.id));
    }));
    state.categories.splice(i, 1);
    if (!state.categories.length) state.categories.push(seed().categories[0]);
    commit();
  }

  function moveCategory(catId, delta) {
    const i = state.categories.findIndex(c => c.id === catId);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= state.categories.length) return;
    const [cat] = state.categories.splice(i, 1);
    state.categories.splice(j, 0, cat);
    commit();
  }

  /* ---------------- 列 ---------------- */
  function addColumn(catId, index) {
    const cat = findCategory(catId);
    if (!cat) return null;
    if (cat.columns.length >= MAX_COLUMNS) return null;
    const col = { id: uid("col"), groups: [] };
    if (index === undefined || index === null || index < 0 || index > cat.columns.length) {
      cat.columns.push(col);
    } else {
      cat.columns.splice(index, 0, col);
    }
    commit();
    return col;
  }

  /* 拖出新列：把某个块直接放进新建的列里 */
  function createColumnWith(groupId, index) {
    const hit = locateGroup(groupId);
    if (!hit) return null;
    const col = addColumn(hit.cat.id, index);
    if (!col) return null;
    moveGroup(groupId, col.id, 0);
    return col;
  }

  function removeColumn(colId) {
    const hit = locateColumn(colId);
    if (!hit) return;
    const { cat, col } = hit;
    // 列内若还有块，合并到相邻列，避免误删数据
    const idx = cat.columns.indexOf(col);
    const rest = cat.columns.filter(c => c !== col);
    if (col.groups.length && rest.length) {
      const target = rest[Math.min(idx, rest.length - 1)];
      target.groups.push(...col.groups);
    }
    cat.columns = rest;
    commit();
  }

  /* 清理空列：列里没有分组就删掉，空列一律不保留 */
  function pruneEmptyColumns(catId) {
    const cat = findCategory(catId);
    if (!cat) return;
    const keep = cat.columns.filter(c => c.groups.length > 0);
    if (keep.length === cat.columns.length) return;
    cat.columns = keep;
    commit();
  }

  /* ---------------- 块 ---------------- */
  function addGroup(colId, group) {
    const hit = locateColumn(colId);
    if (!hit) return null;
    const g = {
      id: uid("grp"),
      title: (group && group.title) || "新分组",
      tone: (group && group.tone) || TONES[Math.floor(Math.random() * TONES.length)],
      links: (group && group.links) || [],
      collapsed: false
    };
    hit.col.groups.push(g);
    commit();
    return g;
  }

  function updateGroup(groupId, patch) {
    const hit = locateGroup(groupId);
    if (!hit) return;
    Object.assign(hit.group, patch);
    commit();
  }

  function removeGroup(groupId) {
    const hit = locateGroup(groupId);
    if (!hit) return;
    markDeleted("groups", groupId);
    (hit.group.links || []).forEach(l => markDeleted("links", l.id));
    hit.col.groups = hit.col.groups.filter(g => g.id !== groupId);
    dropIfEmpty(hit.cat, hit.col);
    commit();
  }

  /* 列里没有分组了就删掉这一列（整个分类一列不剩时亦然，界面会给新建入口） */
  function dropIfEmpty(cat, col) {
    if (col.groups.length) return;
    cat.columns = cat.columns.filter(c => c !== col);
  }

  /* 跨列移动块；toIndex 为落点位置（可空） */
  function moveGroup(groupId, toColId, toIndex) {
    const hit = locateGroup(groupId);
    const dest = locateColumn(toColId);
    if (!hit || !dest) return;
    if (hit.col === dest.col) {
      const arr = hit.col.groups;
      const from = arr.findIndex(g => g.id === groupId);
      if (from < 0) return;
      arr.splice(from, 1);
      const at = (toIndex === undefined || toIndex === null || toIndex > arr.length)
        ? arr.length : toIndex;
      arr.splice(at, 0, hit.group);
    } else {
      hit.col.groups = hit.col.groups.filter(g => g.id !== groupId);
      const at = (toIndex === undefined || toIndex === null || toIndex > dest.col.groups.length)
        ? dest.col.groups.length : toIndex;
      dest.col.groups.splice(at, 0, hit.group);
      dropIfEmpty(hit.cat, hit.col);
    }
    commit();
  }

  /* 跨分类移动块：把块从原分类搬到目标分类的指定列末尾 */
  function moveGroupToCategory(groupId, toCatId, toColId) {
    const hit = locateGroup(groupId);
    const destCat = findCategory(toCatId);
    if (!hit || !destCat) return false;
    if (hit.cat.id === toCatId) {
      // 同一分类内：退化为跨列移动
      const colId = toColId || (destCat.columns[0] && destCat.columns[0].id);
      if (colId) moveGroup(groupId, colId);
      return true;
    }

    // 从原列摘除
    hit.col.groups = hit.col.groups.filter(g => g.id !== groupId);

    // 放入目标分类的列（指定列不存在时用第一列）
    let target = toColId
      ? destCat.columns.find(c => c.id === toColId)
      : null;
    if (!target) target = destCat.columns[0];
    if (!target) {
      target = { id: uid("col"), groups: [] };
      destCat.columns.push(target);
    }
    target.groups.push(hit.group);

    // 原列被搬空就删掉这一列；整个分类搬空时保留一列
    dropIfEmpty(hit.cat, hit.col);
    commit();
    return true;
  }

  /* 把条目移到另一分类（追加到最后一列最后一个块） */
  function moveLinkToCategory(linkId, toCatId) {
    const hit = locateLink(linkId);
    const destCat = findCategory(toCatId);
    if (!hit || !destCat || hit.cat.id === toCatId) return false;

    hit.group.links = hit.group.links.filter(l => l.id !== linkId);

    let target = null;
    destCat.columns.forEach(col => col.groups.forEach(g => { target = g; }));
    if (!target) {
      let col = destCat.columns[0];
      if (!col) { col = { id: uid("col"), groups: [] }; destCat.columns.push(col); }
      target = { id: uid("grp"), title: "新分组", tone: TONES[Math.floor(Math.random() * TONES.length)], links: [], collapsed: false };
      col.groups.push(target);
    }
    target.links.push(hit.link);

    // 原列被搬空就删掉这一列
    hit.cat.columns = hit.cat.columns.filter(c => c.groups.length);
    commit();
    return true;
  }

  /* ---------------- 链接识别 ---------------- */
  /* 从任意文本中识别链接：支持带协议、裸域名、以及夹在文字里的链接 */
  function detectUrl(text) {
    const s = String(text || "").trim();
    if (!s) return "";

    // 1) 显式协议
    const withScheme = s.match(/https?:\/\/[^\s<>"'）)】\]]+/i);
    if (withScheme) return withScheme[0];

    // 2) 裸域名（含端口/路径/查询），且不能是纯数字或含空格
    const bare = s.match(/(?:^|[\s（(【\[])([a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)+(?::\d{2,5})?(?:\/[^\s<>"'）)】\]]*)?)/i);
    if (bare) {
      const host = bare[1].split("/")[0].split(":")[0].toLowerCase();
      const tld = host.split(".").pop();
      // 需要像域名后缀：至少 2 位字母，排除 1.2.3.4 这类
      if (/^[a-z]{2,}$/.test(tld) && !/^\d+$/.test(host.replace(/\./g, ""))) {
        return "https://" + bare[1];
      }
    }
    return "";
  }

  /* 把链接整理成可读标题：域名 + 路径尾段 */
  function titleFromUrl(url) {
    try {
      const u = new URL(/^https?:\/\//i.test(url) ? url : "https://" + url);
      const host = u.hostname.replace(/^www\./, "");
      const segs = u.pathname.split("/").filter(Boolean);
      const tail = segs.length ? decodeURIComponent(segs[segs.length - 1]) : "";
      const clean = tail.replace(/\.(html?|php|aspx?)$/i, "").replace(/[-_]+/g, " ");
      return clean ? `${host} · ${clean}` : host;
    } catch (e) {
      return url;
    }
  }

  /* ---------------- 收集箱 ---------------- */
  function inbox() { return (state && state.inbox) ? state.inbox : []; }

  function addInbox(text) {
    const raw = String(text || "").trim();
    if (!raw) return null;
    const url = detectUrl(raw);
    const item = {
      id: uid("ibx"),
      text: raw,
      url,
      title: url ? titleFromUrl(url) : "",
      createdAt: Date.now()
    };
    state.inbox.unshift(item);
    commit();
    return item;
  }

  function removeInbox(id) {
    const i = state.inbox.findIndex(x => x.id === id);
    if (i < 0) return;
    markDeleted("inbox", id);
    state.inbox.splice(i, 1);
    commit();
  }

  function updateInbox(id, patch) {
    const item = state.inbox.find(x => x.id === id);
    if (!item) return;
    Object.assign(item, patch);
    if (patch.text !== undefined) {
      item.url = detectUrl(item.text);
      item.title = item.url ? titleFromUrl(item.url) : "";
    }
    commit();
  }

  function clearInbox() {
    (state.inbox || []).forEach(it => markDeleted("inbox", it.id));
    state.inbox = [];
    commit();
  }

  /* 把收集箱条目转成某个分组的链接 */
  function inboxToLink(id, groupId) {
    const item = state.inbox.find(x => x.id === id);
    const hit = locateGroup(groupId);
    if (!item || !hit) return null;
    const link = {
      id: uid("lnk"),
      name: item.title || item.url || item.text.slice(0, 24),
      url: item.url || "#"
    };
    markDeleted("inbox", id);
    hit.group.links.push(link);
    state.inbox = state.inbox.filter(x => x.id !== id);
    commit();
    return link;
  }

  /* ---------------- 条目 ---------------- */
  function addLink(groupId, link) {
    const hit = locateGroup(groupId);
    if (!hit) return null;
    const l = {
      id: uid("lnk"),
      name: (link && link.name) || "新条目",
      url: (link && link.url) || "#"
    };
    hit.group.links.push(l);
    commit();
    return l;
  }

  function updateLink(linkId, patch) {
    const hit = locateLink(linkId);
    if (!hit) return;
    Object.assign(hit.link, patch);
    commit();
  }

  function removeLink(linkId) {
    const hit = locateLink(linkId);
    if (!hit) return;
    markDeleted("links", linkId);
    hit.group.links = hit.group.links.filter(l => l.id !== linkId);
    commit();
  }

  function moveLink(linkId, toGroupId, toIndex) {
    const hit = locateLink(linkId);
    const dest = locateGroup(toGroupId);
    if (!hit || !dest) return;
    if (hit.group === dest.group) {
      const arr = hit.group.links;
      const from = arr.findIndex(l => l.id === linkId);
      if (from < 0) return;
      arr.splice(from, 1);
      const at = (toIndex === undefined || toIndex === null || toIndex > arr.length)
        ? arr.length : toIndex;
      arr.splice(at, 0, hit.link);
    } else {
      hit.group.links = hit.group.links.filter(l => l.id !== linkId);
      const at = (toIndex === undefined || toIndex === null || toIndex > dest.group.links.length)
        ? dest.group.links.length : toIndex;
      dest.group.links.splice(at, 0, hit.link);
    }
    commit();
  }

  /* ---------------- 自动分列 ---------------- */
  function rebalance(catId, colCount) {
    const cat = findCategory(catId);
    if (!cat) return;
    const all = cat.columns.flatMap(col => col.groups);
    const n = Math.max(1, Math.min(MAX_COLUMNS, colCount || cat.columns.length || 3));
    cat.columns = balanceIntoColumns(all, n);
    commit();
  }

  /* ---------------- 导出 / 导入 / 重置 ---------------- */
  function exportJSON() {
    /* 删除墓碑只在本机生效，不写入导出的 JSON / 远端块 */
    return JSON.stringify({
      version: state.version,
      categories: state.categories,
      inbox: state.inbox
    }, null, 2);
  }

  function importJSON(text) {
    const data = normalize(JSON.parse(text));
    /* 导入视为恢复数据，清空删除记录 */
    data.tombstones = emptyTombstones();
    state = data;
    commit();
  }

  function reset() {
    state = seed();
    commit();
  }

  /* ---------------- 远端合并 ---------------- */
  const cloneJSON = obj => JSON.parse(JSON.stringify(obj));

  /* 把数据源的实体按 id 建立全局索引：
     分组 / 条目即使跨列移动也能用 id 命中 */
  function indexEntities(data) {
    const idx = { cats: new Map(), groups: new Map(), links: new Map(), inbox: new Map() };
    ((data && data.categories) || []).forEach(cat => {
      if (!cat || !cat.id) return;
      idx.cats.set(cat.id, cat);
      (cat.columns || []).forEach(col => {
        (col.groups || []).forEach(g => {
          if (g && g.id) idx.groups.set(g.id, { group: g, col });
          ((g && g.links) || []).forEach(l => {
            if (l && l.id) idx.links.set(l.id, { link: l, group: g });
          });
        });
      });
    });
    ((data && data.inbox) || []).forEach(it => {
      if (it && it.id) idx.inbox.set(it.id, it);
    });
    return idx;
  }

  /* 检测本地与远端的同 id 内容差异（不负责合并） */
  function detectConflicts(remote) {
    const li = indexEntities(state);
    const ri = indexEntities(remote);
    const out = { cats: [], groups: [], links: [], inbox: [] };

    li.cats.forEach((lc, id) => {
      const rc = ri.cats.get(id);
      if (rc && String(rc.name || "") !== String(lc.name || "")) {
        out.cats.push({ id, local: lc.name, remote: rc.name });
      }
    });

    li.groups.forEach((a, id) => {
      const b = ri.groups.get(id);
      if (!b) return;
      const lg = a.group, rg = b.group;
      const titleDiff = String(rg.title || "") !== String(lg.title || "");
      const toneDiff = String(rg.tone || "") !== String(lg.tone || "");
      const collapsedDiff = !!rg.collapsed !== !!lg.collapsed;
      if (titleDiff || toneDiff || collapsedDiff) {
        out.groups.push({
          id,
          local: lg.title, remote: rg.title,
          localTone: lg.tone, remoteTone: rg.tone,
          localCollapsed: !!lg.collapsed, remoteCollapsed: !!rg.collapsed,
          titleDiff, toneDiff, collapsedDiff
        });
      }
    });

    li.links.forEach((a, id) => {
      const b = ri.links.get(id);
      if (!b) return;
      const ll = a.link, rl = b.link;
      const nameDiff = String(rl.name || "") !== String(ll.name || "");
      const urlDiff = String(rl.url || "") !== String(ll.url || "");
      if (nameDiff || urlDiff) {
        out.links.push({
          id,
          local: ll.name, remote: rl.name,
          localUrl: ll.url, remoteUrl: rl.url,
          nameDiff, urlDiff
        });
      }
    });

    li.inbox.forEach((a, id) => {
      const b = ri.inbox.get(id);
      if (!b) return;
      if (String(b.text || "") !== String(a.text || "")) {
        out.inbox.push({ id, local: a.text, remote: b.text });
      }
    });

    out.total = out.cats.length + out.groups.length + out.links.length + out.inbox.length;
    return out;
  }

  /* 合并两个数据源：以 base 为准（字段与结构位置），
     extra 独有的分类 / 列 / 分组 / 条目 / 收集箱条目补齐进来。
     同 id 的实体只出现一次，避免跨列移动后产生重复。 */
  function mergeWithBase(baseData, extraData) {
    const out = cloneJSON(baseData);
    if (!Array.isArray(out.categories)) out.categories = [];
    if (!Array.isArray(out.inbox)) out.inbox = [];
    out.version = SCHEMA;

    const idx = indexEntities(out);

    (extraData.categories || []).forEach(ec => {
      if (!ec || !ec.id) return;

      const existing = idx.cats.get(ec.id);
      if (!existing) {
        const nc = cloneJSON(ec);
        nc.columns = Array.isArray(nc.columns) ? nc.columns : [];
        /* 远端空列不落地，避免本地凭空多出一列空白 */
        nc.columns = nc.columns.filter(col => col && Array.isArray(col.groups) && col.groups.length);
        out.categories.push(nc);
        idx.cats.set(nc.id, nc);
        nc.columns.forEach(col => {
          col.groups = Array.isArray(col.groups) ? col.groups : [];
          col.groups.forEach(g => {
            if (g && g.id) {
              idx.groups.set(g.id, { group: g, col });
              g.links = Array.isArray(g.links) ? g.links : [];
              g.links.forEach(l => { if (l && l.id) idx.links.set(l.id, { link: l, group: g }); });
            }
          });
        });
        return;
      }

      if (!Array.isArray(existing.columns)) existing.columns = [];
      (ec.columns || []).forEach(ecol => {
        if (!ecol || !ecol.id) return;
        let bcol = existing.columns.find(c => c.id === ecol.id);
        if (!bcol) {
          /* 远端这一列没有分组：不在本地建空列 */
          if (!Array.isArray(ecol.groups) || !ecol.groups.length) return;
          if (existing.columns.length >= MAX_COLUMNS) {
            /* 列数已满：远端独有的列并入最后一列，
               避免 normalize 按 MAX_COLUMNS 裁剪时丢掉列内分组 */
            bcol = existing.columns[existing.columns.length - 1];
          } else {
            bcol = { id: ecol.id, groups: [] };
            existing.columns.push(bcol);
          }
        }
        (ecol.groups || []).forEach(eg => {
          if (!eg || !eg.id || idx.groups.has(eg.id)) return;
          const ng = cloneJSON(eg);
          ng.links = Array.isArray(ng.links) ? ng.links : [];
          bcol.groups.push(ng);
          idx.groups.set(ng.id, { group: ng, col: bcol });
          ng.links.forEach(l => { if (l && l.id) idx.links.set(l.id, { link: l, group: ng }); });
        });
      });

      /* 已存在于 base 的分组：只把 extra 中新增的条目并入 */
      (ec.columns || []).forEach(ecol => {
        (ecol.groups || []).forEach(eg => {
          if (!eg || !eg.id) return;
          const hit = idx.groups.get(eg.id);
          if (!hit) return;
          (eg.links || []).forEach(el => {
            if (!el || !el.id || idx.links.has(el.id)) return;
            const nl = cloneJSON(el);
            hit.group.links = Array.isArray(hit.group.links) ? hit.group.links : [];
            hit.group.links.push(nl);
            idx.links.set(nl.id, { link: nl, group: hit.group });
          });
        });
      });
    });

    (extraData.inbox || []).forEach(ei => {
      if (!ei || !ei.id || idx.inbox.has(ei.id)) return;
      out.inbox.push(cloneJSON(ei));
      idx.inbox.set(ei.id, ei);
    });
    out.inbox.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));

    return out;
  }

  function mergeStates(localState, remote, prefer) {
    return prefer === "remote"
      ? mergeWithBase(remote, localState)
      : mergeWithBase(localState, remote);
  }

  /* 剔除远端中已被本地删除（墓碑）的实体：删除不会被并集合并复活 */
  function stripTombstoned(remote, tomb) {
    const data = cloneJSON(remote);
    data.categories = (data.categories || []).filter(cat => cat && cat.id && !tomb.cats[cat.id]);
    data.categories.forEach(cat => {
      (cat.columns || []).forEach(col => {
        col.groups = (col.groups || []).filter(g => g && g.id && !tomb.groups[g.id]);
        col.groups.forEach(g => {
          g.links = (g.links || []).filter(l => l && l.id && !tomb.links[l.id]);
        });
      });
    });
    data.inbox = (data.inbox || []).filter(it => it && it.id && !tomb.inbox[it.id]);
    return data;
  }

  /* 统计结构数量，用于同步前后的对比提示 */
  function countAll(data) {
    const cats = (data.categories || []).length;
    let groups = 0, links = 0;
    (data.categories || []).forEach(cat =>
      (cat.columns || []).forEach(col =>
        (col.groups || []).forEach(g => {
          groups++;
          links += (g.links || []).length;
        })));
    return { cats, groups, links, inbox: (data.inbox || []).length };
  }

  /* 同步只合并不删除：找出合并结果里缺失的实体（任一方独有的分类 / 分组 / 条目 / 收集箱） */
  function lostEntities(merged, sources) {
    const mi = indexEntities(merged);
    let total = 0;
    const sample = [];
    const note = (label, name) => {
      total++;
      if (sample.length < 3) sample.push(label + (name ? "「" + name + "」" : ""));
    };
    sources.forEach(src => {
      if (!src) return;
      (src.categories || []).forEach(cat => {
        if (!cat) return;
        if (cat.id && !mi.cats.has(cat.id)) note("分类", cat.name);
        (cat.columns || []).forEach(col => {
          (col.groups || []).forEach(g => {
            if (!g) return;
            if (g.id && !mi.groups.has(g.id)) note("分组", g.title);
            (g.links || []).forEach(l => {
              if (l && l.id && !mi.links.has(l.id)) note("条目", l.name);
            });
          });
        });
      });
      (src.inbox || []).forEach(it => {
        if (it && it.id && !mi.inbox.has(it.id)) note("收集箱条目", it.text);
      });
    });
    return { total, sample };
  }

  /* 合并远程数据并落盘；prefer 决定同 id 冲突字段取哪边：
     "local"（默认）保留本地，"remote" 用远端覆盖；
     也可传 { cats, groups, links, inbox }（实体 id → "local" | "remote"）逐项指定。
     远端结构不合法时抛错，不改动本地。 */
  function mergeRemote(remote, prefer) {
    if (!remote || !Array.isArray(remote.categories)) {
      throw new Error("远端内容不是有效的 My Tab 数据（缺少 categories）");
    }
    const perItem = !!prefer && typeof prefer === "object" && !Array.isArray(prefer);
    const side = perItem ? "local" : (prefer === "remote" ? "remote" : "local");
    const before = countAll(state);
    /* 本地删除过的实体不参与合并，删除操作才能真正生效 */
    const pulled = stripTombstoned(remote, normalizeTombstones(state.tombstones));
    let merged = mergeStates(state, pulled, side);
    if (perItem) merged = applySides(merged, pulled, prefer);
    merged = normalize(merged);

    /* 硬校验：同步只做并集，合并结果缺少任何一方的内容就中止，不落盘也不写回 */
    const lost = lostEntities(merged, [state, pulled]);
    if (lost.total > 0) {
      throw new Error(
        `合并结果会丢失 ${lost.total} 项内容（${lost.sample.join("、")}…），已中止同步，本地与远端均未修改`
      );
    }

    state = merged;
    commit();
    return { before, after: countAll(state), prefer: side, mixed: perItem };
  }

  /* 在“本地为底”的合并结果上，把选择远端的冲突项字段换成远端值 */
  function applySides(data, remote, sides) {
    const ri = indexEntities(remote);
    const di = indexEntities(data);

    Object.entries((sides && sides.cats) || {}).forEach(([id, side]) => {
      if (side !== "remote") return;
      const rc = ri.cats.get(id), dc = di.cats.get(id);
      if (rc && dc) dc.name = rc.name;
    });

    Object.entries((sides && sides.groups) || {}).forEach(([id, side]) => {
      if (side !== "remote") return;
      const rg = (ri.groups.get(id) || {}).group;
      const dg = (di.groups.get(id) || {}).group;
      if (!rg || !dg) return;
      dg.title = rg.title;
      dg.tone = rg.tone;
      dg.collapsed = !!rg.collapsed;
    });

    Object.entries((sides && sides.links) || {}).forEach(([id, side]) => {
      if (side !== "remote") return;
      const rl = (ri.links.get(id) || {}).link;
      const dl = (di.links.get(id) || {}).link;
      if (!rl || !dl) return;
      dl.name = rl.name;
      dl.url = rl.url;
    });

    Object.entries((sides && sides.inbox) || {}).forEach(([id, side]) => {
      if (side !== "remote") return;
      const rIt = ri.inbox.get(id), dIt = di.inbox.get(id);
      if (rIt && dIt) dIt.text = rIt.text;
    });

    return data;
  }

  /* ---------------- 初始化 ---------------- */
  let inited = false;
  function init() {
    if (inited) return;
    inited = true;
    load();
  }

  window.Store = {
    MAX_COLUMNS, TONES,
    init,
    subscribe,
    get, categories,
    findCategory, locateColumn, locateGroup, locateLink,
    countCategory, countGroups,
    addCategory, renameCategory, removeCategory, moveCategory,
    addColumn, addColumnWithGroup, createColumnWith, removeColumn, pruneEmptyColumns,
    addGroup, updateGroup, removeGroup, moveGroup, moveGroupToCategory, moveLinkToCategory,
    addLink, updateLink, removeLink, moveLink,
    detectUrl, titleFromUrl,
    inbox, addInbox, removeInbox, updateInbox, clearInbox, inboxToLink,
    mergeRemote, detectConflicts, countAll,
    rebalance, exportJSON, importJSON, reset
  };
})();
