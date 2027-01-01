/* ============================================================
   store.js · 可编辑数据模型（分类 / 列 / 块 / 条目）
   - 首次运行从 data.js 的 CATALOG 生成种子数据
   - 全部改动写入 localStorage，可导出 / 导入 JSON
   ============================================================ */
(function () {
  const KEY = "mytab.data.v2";
  const MAX_COLUMNS = 10;              // 硬上限：设置里最多可配到 10 列
  const DEFAULT_MAX_COLUMNS = 5;       // 未配置时的默认上限
  let maxColumns = DEFAULT_MAX_COLUMNS;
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

  /* ---------------- 列数上限 ---------------- */
  /* 上限由设置决定（1 ~ 10）。超过上限的列不丢弃内容：整列的分组合并进
     最后一列，保证调低上限时分组和条目仍在。 */
  function clampMaxColumns(n) {
    const v = Number(n);
    if (!Number.isFinite(v)) return DEFAULT_MAX_COLUMNS;
    return Math.max(1, Math.min(MAX_COLUMNS, Math.round(v)));
  }

  /* 列里是否还有可见（未软删）分组。软删分组仍留在数据里供同步，但不算有效列 */
  function columnHasLiveGroups(col) {
    return !!(col && Array.isArray(col.groups) && col.groups.some(g => g && !isDeleted(g)));
  }

  function liveColumns(cat) {
    return ((cat && cat.columns) || []).filter(columnHasLiveGroups);
  }

  function countColumns(cat) {
    return liveColumns(cat).length;
  }

  /* 只有软删分组的列不算可见列：把里面的软删分组并进一条可见列
     （没有可见列时并进第一条），腾掉空壳列。删除标记保留给同步，也不占列数上限 */
  function compactColumns(cat) {
    if (!cat || !Array.isArray(cat.columns)) return false;
    const cols = cat.columns.filter(col => col && Array.isArray(col.groups));
    let changed = cols.length !== cat.columns.length;
    if (changed) cat.columns = cols;
    if (cols.length <= 1) return changed;
    const live = cols.filter(columnHasLiveGroups);
    if (live.length === cols.length) return changed;
    if (!live.length) {
      const keep = cols[0];
      keep.groups = cols.flatMap(c => c.groups);
      cat.columns = [keep];
      return true;
    }
    const target = live[0];
    cols.forEach(c => {
      if (c === target || columnHasLiveGroups(c)) return;
      target.groups.push(...c.groups);
    });
    cat.columns = cols.filter(c => c === target || columnHasLiveGroups(c));
    return true;
  }

  function applyColumnLimit(cat) {
    if (!cat || !Array.isArray(cat.columns)) return false;
    let changed = compactColumns(cat);
    if (cat.columns.length <= maxColumns) return changed;
    const keep = cat.columns.slice(0, maxColumns);
    const last = keep[keep.length - 1];
    if (!last) return changed;
    if (!Array.isArray(last.groups)) last.groups = [];
    cat.columns.slice(maxColumns).forEach(col => {
      if (col && Array.isArray(col.groups)) last.groups.push(...col.groups);
    });
    cat.columns = keep;
    return true;
  }

  /* 修改用户可配置的列数上限；当前数据里超出的列会合并进最后一列 */
  function setMaxColumns(n) {
    maxColumns = clampMaxColumns(n);
    if (!state) return maxColumns;
    let changed = false;
    (state.categories || []).forEach(cat => {
      if (applyColumnLimit(cat)) changed = true;
    });
    if (changed) commit();
    return maxColumns;
  }

  /* ---------------- 软删标记 ---------------- */
  /* 分类 / 分组 / 条目 / 收集箱条目都带 deletedAt 时间戳：
       0 或不存 = 未删除；非 0 = 删除时间。
     恢复过的项会记录 restoredAt：同步合并时以「删除 / 恢复」中更晚的一次为准，
     避免刚恢复的内容又被远端旧的 deletedAt 标记重新删掉。
     删除只写时间戳，整项仍留在原位置（界面按时间戳隐藏），
     同步时任一端删除都会同步；软删数据不会自动清除，需手动清理。 */

  const delTime = e => Number(e && e.deletedAt) || 0;
  const restTime = e => Number(e && e.restoredAt) || 0;
  const isDeleted = e => delTime(e) > 0;

  function markSoftDeleted(entity, at) {
    if (!entity) return;
    if (isDeleted(entity)) return;
    /* 恢复后同一毫秒内再次删除时，保证删除事件晚于恢复事件 */
    entity.deletedAt = Math.max(Number(at) || Date.now(), restTime(entity) + 1);
  }

  /* 清除单项的删除标记：restoredAt 必须晚于它被删除的时间，
     这样同步时「恢复」才能覆盖远端旧的 deletedAt */
  function clearSoftDeleted(entity, at) {
    if (!entity) return;
    const ts = Math.max(Number(at) || Date.now(), delTime(entity) + 1, restTime(entity) + 1);
    entity.deletedAt = 0;
    entity.restoredAt = ts;
  }

  /* 归一化单体的删除 / 恢复状态：恢复时间晚于删除时间则以恢复为准 */
  function normalizeRestoreState(entity) {
    if (!entity) return;
    const d = delTime(entity);
    const r = restTime(entity);
    if (r > 0) entity.restoredAt = r;
    else delete entity.restoredAt;
    if (r > d) entity.deletedAt = 0;
    else entity.deletedAt = d;
  }

  function normalizeRestoreStates(data) {
    (data.categories || []).forEach(cat => {
      normalizeRestoreState(cat);
      (cat.columns || []).forEach(col => {
        (col.groups || []).forEach(g => {
          normalizeRestoreState(g);
          (g.links || []).forEach(normalizeRestoreState);
        });
      });
    });
    (data.inbox || []).forEach(normalizeRestoreState);
    return data;
  }

  /* 彻底清理（手动清理软删数据）后的墓碑表：id → 时间戳。
     它既是本机合并时的抑制表，也会随导出 / 同步 payload 一起保存，
     这样其它设备或旧快照里仍存在的同 id 条目就不会被并集合并回来。 */
  function emptyPurged() {
    return { cats: {}, groups: {}, links: {}, inbox: {} };
  }

  function normalizePurged(t) {
    const out = emptyPurged();
    ["cats", "groups", "links", "inbox"].forEach(kind => {
      const src = t && t[kind];
      if (!src || typeof src !== "object") return;
      Object.keys(src).forEach(id => {
        if (id) out[kind][id] = Number(src[id]) || 1;
      });
    });
    return out;
  }

  function markPurged(purged, kind, id) {
    if (id) purged[kind][id] = Date.now();
  }

  /* 合并两端的彻底清理墓碑：任一端清理过就保留，时间取较早的一次 */
  function mergePurged(a, b) {
    const out = emptyPurged();
    ["cats", "groups", "links", "inbox"].forEach(kind => {
      const srcA = (a && a[kind]) || {};
      const srcB = (b && b[kind]) || {};
      Object.keys(srcA).forEach(id => {
        if (id) out[kind][id] = Number(srcA[id]) || 1;
      });
      Object.keys(srcB).forEach(id => {
        if (!id) return;
        const t = Number(srcB[id]) || 1;
        out[kind][id] = out[kind][id] ? Math.min(out[kind][id], t) : t;
      });
    });
    return out;
  }

  /* 把本地刚清理掉的实体从远端副本中滤掉，避免同一次同步又被并回来 */
  function filterPurged(data, purged) {
    data.categories = (data.categories || []).filter(cat => cat && !purged.cats[cat.id]);
    data.categories.forEach(cat => {
      (cat.columns || []).forEach(col => {
        col.groups = (col.groups || []).filter(g => g && !purged.groups[g.id]);
        (col.groups || []).forEach(g => {
          g.links = (g.links || []).filter(l => l && !purged.links[l.id]);
        });
      });
    });
    data.inbox = (data.inbox || []).filter(it => it && !purged.inbox[it.id]);
    return data;
  }

  /* 旧版本的删除墓碑（id → 时间戳）迁移成 deletedAt，迁移后不再保留 */
  function readLegacyTombstones(t) {
    const out = { cats: {}, groups: {}, links: {}, inbox: {} };
    ["cats", "groups", "links", "inbox"].forEach(kind => {
      const src = t && t[kind];
      if (!src || typeof src !== "object") return;
      Object.entries(src).forEach(([id, ts]) => {
        if (id) out[kind][id] = Number(ts) || 0;
      });
    });
    return out;
  }

  /* 父级软删 → 子级补上时间戳（子级自己更早的删除时间保留；
     子级如果在父级删除之后被恢复，则不再被级联删除） */
  function cascadeDeletedAt(data) {
    (data.categories || []).forEach(cat => {
      const catAt = delTime(cat);
      (cat.columns || []).forEach(col => {
        (col.groups || []).forEach(g => {
          if (catAt && !delTime(g) && restTime(g) < catAt) g.deletedAt = catAt;
          const gAt = delTime(g);
          (g.links || []).forEach(l => {
            const parentAt = catAt || gAt;
            if (parentAt && !delTime(l) && restTime(l) < parentAt) l.deletedAt = parentAt;
          });
        });
      });
    });
    return data;
  }

  /* ---------------- 种子数据 ---------------- */
  /* 首次使用时给一个空白骨架：1 个分类 · 上限列数 · 每列 1 个空块 */
  function seed() {
    const columns = Array.from({ length: maxColumns }, (_, i) => ({
      id: uid("col"),
      groups: [{
        id: uid("grp"),
        title: `分组 ${i + 1}`,
        tone: TONES[i % TONES.length],
        links: [],
        collapsed: false,
        deletedAt: 0
      }]
    }));

    return {
      version: SCHEMA,
      categories: [{ id: uid("cat"), name: "我的主页", columns, deletedAt: 0 }],
      inbox: [],
      purged: emptyPurged()
    };
  }

  /* ---------------- 条目 id 唯一性 ---------------- */
  /* 所有条目的 id 在全局范围内视为唯一实体标识；移动条目时旧条目保留软删墓碑，
     新位置使用新的 id，避免同步合并把旧位置条目带回来后又与新位置冲突。 */
  function allLinkIds() {
    const used = new Set();
    ((state && state.categories) || []).forEach(cat => {
      (cat.columns || []).forEach(col => {
        (col.groups || []).forEach(g => {
          (g.links || []).forEach(l => { if (l && l.id) used.add(l.id); });
        });
      });
    });
    return used;
  }

  function makeUniqueLinkId(used) {
    const set = used || allLinkIds();
    let id = uid("lnk");
    while (set.has(id)) id = uid("lnk");
    set.add(id);
    return id;
  }

  /* 修复历史 / 异常数据中的重复条目 id：
     - 同一个分组内重复 id：只保留一条（优先保留未删除的），并补齐缺失的图标 / 名称 / 链接信息
     - 跨分组重复 id：后出现的分配新的唯一 id，保证每条都能独立编辑图标等信息 */
  function normalizeLinkIds(data) {
    const used = new Set();
    const nextId = () => {
      let id = uid("lnk");
      while (used.has(id)) id = uid("lnk");
      used.add(id);
      return id;
    };
    const mergeMeta = (keep, extra) => {
      if (!keep || !extra) return;
      if (!keep.icon && extra.icon) keep.icon = normalizeIcon(extra.icon);
      if ((!keep.name || keep.name === "未命名") && extra.name) keep.name = extra.name;
      if ((!keep.url || keep.url === "#") && extra.url) keep.url = extra.url;
      delete extra.icon;
    };
    (data.categories || []).forEach(cat => {
      (cat.columns || []).forEach(col => {
        (col.groups || []).forEach(g => {
          if (!Array.isArray(g.links)) return;
          const groupSeen = new Map();
          const deduped = [];
          g.links.forEach(l => {
            if (!l) return;
            if (!l.id) l.id = uid("lnk");
            if (groupSeen.has(l.id)) {
              const prev = groupSeen.get(l.id);
              if (isDeleted(prev) && !isDeleted(l)) {
                mergeMeta(l, prev);
                const idx = deduped.indexOf(prev);
                if (idx >= 0) deduped[idx] = l;
                groupSeen.set(l.id, l);
              } else {
                mergeMeta(prev, l);
              }
              return;
            }
            groupSeen.set(l.id, l);
            deduped.push(l);
          });
          const kept = [];
          deduped.forEach(l => {
            if (used.has(l.id)) {
              const oldId = l.id;
              l.id = uid("lnk");
              while (used.has(l.id) || groupSeen.has(l.id) && groupSeen.get(l.id) !== l) {
                l.id = uid("lnk");
              }
              used.add(l.id);
            } else {
              used.add(l.id);
            }
            kept.push(l);
          });
          g.links = kept;
        });
      });
    });
    return data;
  }

  /* 移动条目的新位置副本：使用全新 id，复制原条目的名称 / 链接 / 图标 */
  function createMovedLinkCopy(link) {
    const copy = {
      id: makeUniqueLinkId(),
      name: (link && link.name) || "未命名",
      url: normalizeUrl((link && link.url) || "#") || "#",
      deletedAt: 0
    };
    const icon = normalizeIcon(link && link.icon);
    if (icon) copy.icon = icon;
    return copy;
  }

  /* ---------------- 结构校验与修复 ---------------- */
  function normalize(data) {
    if (!data || !Array.isArray(data.categories)) return seed();

    const legacy = readLegacyTombstones(data.tombstones);
    delete data.tombstones;
    data.purged = normalizePurged(data.purged);

    if (!Array.isArray(data.inbox)) data.inbox = [];
    data.inbox = data.inbox.map(normalizeInboxItem).filter(Boolean);

    data.categories.forEach(cat => {
      cat.id = cat.id || uid("cat");
      cat.name = cat.name || "未命名分类";
      cat.deletedAt = delTime(cat);
      if (!Array.isArray(cat.columns)) cat.columns = [];
      cat.columns = cat.columns.filter(c => c && Array.isArray(c.groups));
      /* 多于上限的列并入最后一列（保留分组），不直接截断丢数据 */
      applyColumnLimit(cat);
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
          g.deletedAt = delTime(g);
          if (!Array.isArray(g.links)) g.links = [];
          g.links.forEach(l => {
            l.id = l.id || uid("lnk");
            l.name = l.name || "未命名";
            l.url = l.url || "#";
            l.deletedAt = delTime(l);
            const icon = normalizeIcon(l.icon);
            if (icon) l.icon = icon; else delete l.icon;
            delete l.sub;   // 旧数据里的备注字段直接丢弃
          });
        });
      });
    });

    /* 旧版本墓碑迁移成软删时间戳，迁移后不再保留墓碑 map */
    const applyLegacy = (entity, at) => {
      if (entity && at && !delTime(entity)) entity.deletedAt = at;
    };
    data.categories.forEach(cat => {
      applyLegacy(cat, legacy.cats[cat.id]);
      cat.columns.forEach(col => col.groups.forEach(g => {
        applyLegacy(g, legacy.groups[g.id]);
        g.links.forEach(l => applyLegacy(l, legacy.links[l.id]));
      }));
    });
    data.inbox.forEach(it => applyLegacy(it, legacy.inbox[it.id]));

    /* 旧墓碑对应的实体如果本机已经物理删掉，转成 purged 墓碑继续随同步保留，
       避免升级后远端旧数据把已删除条目重新并回来 */
    const present = indexItems(data);
    ["cats", "groups", "links", "inbox"].forEach(kind => {
      Object.entries(legacy[kind] || {}).forEach(([id, at]) => {
        if (id && !present[kind].has(id)) {
          data.purged[kind][id] = Number(at) || Date.now();
        }
      });
    });

    /* 统一删除 / 恢复时间戳：恢复晚于删除时以恢复为准 */
    normalizeRestoreStates(data);

    /* 父级删除时，子级也补上删除时间戳 */
    cascadeDeletedAt(data);

    /* 强制条目 id 唯一：同分组去重、跨分组重复 id 重新分配 */
    normalizeLinkIds(data);

    /* v3 -> v4：默认结构改为「1 分类 · 多列 · 每列 1 空块」。
       仅当数据仍是未改动的示例数据时才替换，避免误删用户内容。
       这一步必须在 v3 逻辑之前判断，否则 version 已被改写。 */
    if ((data.version || 0) < SCHEMA) {
      if (isUntouchedDemo(data)) {
        return seed();
      }
    }

    /* v2 -> v3：旧版本固定按 min(4, 分组数) 分列，导致永远是 4 列。
       升级时把分组重新均衡铺开，不超过当前的列数上限。 */
    if ((data.version || 0) < SCHEMA) {
      data.categories.forEach(cat => {
        const all = cat.columns.flatMap(col => col.groups);
        if (!all.length) return;
        const target = Math.max(1, Math.min(maxColumns, all.length));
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

  /* 其它页面（快捷收藏弹窗）已写入最新数据时，仅重新读取，不回写也不触发订阅 */
  function reload() {
    load();
  }

  function commit() {
    persist();
    listeners.forEach(fn => fn(state));
  }

  function subscribe(fn) { listeners.push(fn); }

  /* ---------------- 查找 ---------------- */
  function get() { return state; }
  /* 对外只暴露未删除的分类 / 分组 / 条目，软删项保留在 state 里供同步使用 */
  function categories() {
    return (state && state.categories) ? state.categories.filter(c => !isDeleted(c)) : [];
  }

  function findCategory(id) {
    return state.categories.find(c => c.id === id && !isDeleted(c)) || null;
  }

  function locateColumn(colId) {
    for (const cat of state.categories) {
      if (isDeleted(cat)) continue;
      const col = cat.columns.find(c => c.id === colId);
      if (col) return { cat, col };
    }
    return null;
  }

  function locateGroup(groupId) {
    for (const cat of state.categories) {
      if (isDeleted(cat)) continue;
      for (const col of cat.columns) {
        const group = col.groups.find(g => g.id === groupId && !isDeleted(g));
        if (group) return { cat, col, group };
      }
    }
    return null;
  }

  function locateLink(linkId) {
    for (const cat of state.categories) {
      if (isDeleted(cat)) continue;
      for (const col of cat.columns) {
        for (const group of col.groups) {
          if (isDeleted(group)) continue;
          const link = group.links.find(l => l.id === linkId && !isDeleted(l));
          if (link) return { cat, col, group, link };
        }
      }
    }
    return null;
  }

  function countCategory(cat) {
    return cat.columns.reduce((sum, col) => sum + col.groups.reduce((s, g) => {
      if (isDeleted(g)) return s;
      return s + g.links.filter(l => !isDeleted(l)).length;
    }, 0), 0);
  }

  function countGroups(cat) {
    return cat.columns.reduce((sum, col) => sum + col.groups.filter(g => !isDeleted(g)).length, 0);
  }

  /* ---------------- 分类 ---------------- */
  /* 列默认的占位分组（补列时用） */
  function makePlaceholderGroup(i) {
    return {
      id: uid("grp"),
      title: "分组 " + (i + 1),
      tone: TONES[i % TONES.length],
      links: [],
      collapsed: false,
      deletedAt: 0
    };
  }

  function addCategory(name) {
    const cat = {
      id: uid("cat"),
      name: name || "新分类",
      columns: [],
      deletedAt: 0
    };
    state.categories.push(cat);
    commit();
    return cat;
  }

  /* 补一列并带一个默认分组块（书签导入补列用） */
  function addColumnWithGroup(catId) {
    const cat = findCategory(catId);
    if (!cat || countColumns(cat) >= maxColumns) return null;
    const col = {
      id: uid("col"),
      groups: [makePlaceholderGroup(countColumns(cat))]
    };
    cat.columns.push(col);
    compactColumns(cat);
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
    const cat = state.categories.find(c => c.id === catId && !isDeleted(c));
    if (!cat) return false;
    /* 至少保留一个可见分类：最后一个分类不允许删除 */
    if (!state.categories.some(c => c.id !== catId && !isDeleted(c))) return false;
    const at = Date.now();
    markSoftDeleted(cat, at);
    (cat.columns || []).forEach(col => (col.groups || []).forEach(g => {
      markSoftDeleted(g, at);
      (g.links || []).forEach(l => markSoftDeleted(l, at));
    }));
    commit();
    return true;
  }

  /* 调整分类顺序：toIndex 是拖动分类在「其余可见分类」中的落点下标。
     软删分类保留在原数组槽位里，只重排可见分类，界面与同步都按可见顺序。 */
  function moveCategory(catId, toIndex) {
    const live = state.categories.filter(c => !isDeleted(c));
    const cat = live.find(c => c.id === catId);
    if (!cat) return false;
    const from = live.indexOf(cat);
    const others = live.filter(c => c !== cat);
    let at = (toIndex === undefined || toIndex === null)
      ? others.length : Math.round(Number(toIndex));
    if (!Number.isFinite(at)) at = others.length;
    at = Math.max(0, Math.min(others.length, at));
    if (at === from) return false;
    others.splice(at, 0, cat);
    let k = 0;
    state.categories = state.categories.map(c => isDeleted(c) ? c : others[k++]);
    commit();
    return true;
  }

  /* ---------------- 列 ---------------- */
  function addColumn(catId, index) {
    const cat = findCategory(catId);
    if (!cat) return null;
    /* 先把混在可见列里的空壳列并回去，避免插入下标错位 */
    if (liveColumns(cat).length) compactColumns(cat);
    const live = liveColumns(cat);
    if (live.length >= maxColumns) return null;
    if (!live.length) {
      /* 只有软删分组占位时，直接复用这条空壳列：删除标记留在里面，也不新增物理列 */
      compactColumns(cat);
      const ghost = cat.columns.find(c => c && !columnHasLiveGroups(c) && Array.isArray(c.groups));
      if (ghost) return ghost;
    }
    const col = { id: uid("col"), groups: [] };
    if (index === undefined || index === null || index < 0 || index > live.length) {
      cat.columns.push(col);
    } else {
      const anchor = index >= live.length ? null : live[index];
      const at = anchor ? cat.columns.indexOf(anchor) : cat.columns.length;
      cat.columns.splice(at < 0 ? cat.columns.length : at, 0, col);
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

  /* 调整列顺序：toIndex 是拖动列在「其余可见列」中的落点下标 */
  function moveColumn(colId, toIndex) {
    const hit = locateColumn(colId);
    if (!hit) return false;
    const { cat, col } = hit;
    const live = liveColumns(cat);
    const from = live.indexOf(col);
    if (from < 0) return false;
    const others = live.filter(c => c !== col);
    let at = (toIndex === undefined || toIndex === null)
      ? others.length : Math.round(Number(toIndex));
    if (!Number.isFinite(at)) at = others.length;
    at = Math.max(0, Math.min(others.length, at));
    if (at === from) return false;
    others.splice(at, 0, col);
    const ghosts = cat.columns.filter(c => c && !columnHasLiveGroups(c));
    cat.columns = ghosts.length ? [...others, ...ghosts] : others;
    commit();
    return true;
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
    compactColumns(cat);
    commit();
  }

  /* 清理空列：列里没有分组就删掉，空列一律不保留 */
  function pruneEmptyColumns(catId) {
    const cat = findCategory(catId);
    if (!cat) return;
    const before = cat.columns.length;
    const keep = cat.columns.filter(c => c.groups.length > 0);
    const removed = keep.length !== before;
    if (removed) cat.columns = keep;
    const compacted = compactColumns(cat);
    if (removed || compacted) commit();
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
      collapsed: !!(group && group.collapsed),
      deletedAt: 0
    };
    hit.col.groups.push(g);
    commit();
    return g;
  }

  /* 批量导入分组（书签导入用）
     colSpecs: [{ colId?: 已有列 id, reuseEmpty?: 复用列里已有的空分组, groups: [{ title, tone, collapsed, links }] }]
     未给 colId 时按需新建列（不超过 maxColumns）；整批只 commit 一次。 */
  function importGroups(catId, colSpecs) {
    const cat = findCategory(catId);
    if (!cat || !Array.isArray(colSpecs) || !colSpecs.length) return null;
    if (!Array.isArray(cat.columns)) cat.columns = [];
    compactColumns(cat);

    let canCreate = Math.max(0, maxColumns - liveColumns(cat).length);
    let groupCount = 0;
    let linkCount = 0;
    const usedLinkIds = allLinkIds();

    const lastLiveColumn = () => {
      const live = liveColumns(cat);
      return live.length ? live[live.length - 1] : null;
    };

    colSpecs.forEach(spec => {
      if (!spec || !Array.isArray(spec.groups) || !spec.groups.length) return;

      let col = spec.colId ? cat.columns.find(c => c && c.id === spec.colId) : null;
      if (!col) {
        if (canCreate > 0) {
          /* 只有软删分组的空壳列可以直接复用，避免多出空壳列 */
          const ghost = cat.columns.find(c => c && !columnHasLiveGroups(c) && Array.isArray(c.groups));
          if (ghost) {
            col = ghost;
          } else {
            col = { id: uid("col"), groups: [] };
            cat.columns.push(col);
          }
          canCreate--;
        } else {
          col = lastLiveColumn();
          if (!col) {
            col = { id: uid("col"), groups: [] };
            cat.columns.push(col);
          }
        }
      }
      if (!col.groups) col.groups = [];

      spec.groups.forEach(gSpec => {
        if (!gSpec) return;
        let g = null;
        if (spec.reuseEmpty) {
          g = col.groups.find(x => x && !isDeleted(x) &&
            !(x.links || []).some(l => !isDeleted(l)));
        }
        if (g) {
          g.title = gSpec.title || g.title;
          g.tone = gSpec.tone || g.tone;
          g.collapsed = !!gSpec.collapsed;
        } else {
          g = {
            id: uid("grp"),
            title: gSpec.title || "新分组",
            tone: gSpec.tone || TONES[0],
            links: [],
            collapsed: !!gSpec.collapsed,
            deletedAt: 0
          };
          col.groups.push(g);
        }
        (gSpec.links || []).forEach(l => {
          const item = {
            id: makeUniqueLinkId(usedLinkIds),
            name: (l && l.name) || "新条目",
            url: normalizeUrl((l && l.url) || "#") || "#",
            deletedAt: 0
          };
          const icon = normalizeIcon(l && l.icon);
          if (icon) item.icon = icon;
          g.links.push(item);
          linkCount++;
        });
        groupCount++;
      });
    });

    commit();
    return { groups: groupCount, links: linkCount };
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
    const at = Date.now();
    markSoftDeleted(hit.group, at);
    (hit.group.links || []).forEach(l => markSoftDeleted(l, at));
    commit();
  }

  /* 列里没有分组了就删掉这一列（整个分类一列不剩时亦然，界面会给新建入口） */
  function dropIfEmpty(cat, col) {
    if (!cat || !col || columnHasLiveGroups(col)) return;
    if (col.groups && col.groups.length) {
      compactColumns(cat);
    } else {
      cat.columns = cat.columns.filter(c => c !== col);
      compactColumns(cat);
    }
  }

  /* 拖拽落点用的是“可见项”下标；把软删项跳过，换算成原始数组插入位置 */
  function visibleInsertIndex(arr, toIndex) {
    if (toIndex === undefined || toIndex === null) return arr.length;
    let seen = 0;
    for (let i = 0; i < arr.length; i++) {
      if (isDeleted(arr[i])) continue;
      if (seen >= toIndex) return i;
      seen++;
    }
    return arr.length;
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
      const at = visibleInsertIndex(arr, toIndex);
      arr.splice(at, 0, hit.group);
    } else {
      hit.col.groups = hit.col.groups.filter(g => g.id !== groupId);
      const at = visibleInsertIndex(dest.col.groups, toIndex);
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

  /* 把条目移到另一分类：原分组内软删旧条目，目标分组内新建一条新 id 的副本 */
  function moveLinkToCategory(linkId, toCatId) {
    const hit = locateLink(linkId);
    const destCat = findCategory(toCatId);
    if (!hit || !destCat || hit.cat.id === toCatId) return false;

    const moved = createMovedLinkCopy(hit.link);
    markSoftDeleted(hit.link);

    let target = null;
    destCat.columns.forEach(col => col.groups.forEach(g => { if (!isDeleted(g)) target = g; }));
    if (!target) {
      let col = destCat.columns[destCat.columns.length - 1];
      if (!col) { col = { id: uid("col"), groups: [] }; destCat.columns.push(col); }
      target = {
        id: uid("grp"), title: "新分组",
        tone: TONES[Math.floor(Math.random() * TONES.length)],
        links: [], collapsed: false, deletedAt: 0
      };
      col.groups.push(target);
    }
    target.links.push(moved);
    commit();
    return true;
  }

  /* ---------------- 链接识别 ---------------- */
  const MAX_LINK_TITLE = 50;

  /* 裸域名：前面不能紧挨字母 / 数字 / @ . _ / -（避免把 email、路径、文件后缀当成域名） */
  const BARE_URL_SRC = String.raw`(?<![a-z0-9@._\/-])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?![a-z0-9-])(?::\d{2,5})?(?:\/[^\s<>"'）)】\]，。；、]*)?`;

  /* 看起来像文件名的结尾（README.md、index.html 等）不当作裸域名 */
  const FILE_LIKE_TAIL = /\.(?:html?|xhtml|php\d?|aspx?|jsp|md|markdown|txt|json5?|js|mjs|cjs|ts|tsx|jsx|css|scss|less|xml|ya?ml|toml|ini|conf|cfg|log|csv|tsv|png|jpe?g|gif|webp|avif|svg|ico|bmp|pdf|zip|rar|7z|gz|tgz|tar|mp3|mp4|m4a|wav|mov|avi|mkv|docx?|xlsx?|pptx?|key|numbers|pages|dmg|exe|apk|ipa|py|rb|go|rs|java|kt|c|h|cpp|cs|sh|bat|ps1|sql|lock)$/i;

  /* 句末的 ASCII 标点不并入链接 */
  function trimUrlTail(url) {
    return String(url || "").replace(/[.,;:!?'"”’]+$/, "");
  }

  /* 补全链接协议：用户可能只填 www.baidu.com / baidu.com/path / localhost:3000 */
  function normalizeUrl(raw) {
    const u = String(raw || "").trim();
    if (!u || u === "#") return u;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) return u;
    if (/^(mailto|tel|sms|data|javascript|about|chrome|edge|file|view-source):/i.test(u)) return u;
    if (u.startsWith("//")) return "https:" + u;
    return "https://" + u.replace(/^\/+/, "");
  }

  /* 条目图标：仅接受编码后的图片 data URL，避免把外部链接 / 脚本写进数据 */
  const ICON_DATA_URL_RE = /^data:image\/(?:png|jpe?g|gif|webp|svg\+xml|x-icon|vnd\.microsoft\.icon);base64,[a-z0-9+/=]+$/i;
  const MAX_ICON_DATA_LEN = 180 * 1024;
  function normalizeIcon(raw) {
    const s = String(raw || "").replace(/\s+/g, "");
    if (!s || s.length > MAX_ICON_DATA_LEN) return "";
    return ICON_DATA_URL_RE.test(s) ? s : "";
  }

  /* 找出文本里的全部链接（带协议 / 裸域名），按出现位置排序 */
  function findUrls(input) {
    const s = String(input || "");
    const found = [];

    const schemeRe = /https?:\/\/[^\s<>"'）)】\]，。；、]+/gi;
    let m;
    while ((m = schemeRe.exec(s))) {
      const raw = trimUrlTail(m[0]);
      if (raw) found.push({ start: m.index, end: m.index + m[0].length, url: raw });
    }

    const bareRe = new RegExp(BARE_URL_SRC, "gi");
    while ((m = bareRe.exec(s))) {
      const raw = trimUrlTail(m[0]);
      if (!raw) continue;
      const host = raw.split("/")[0].split(":")[0].toLowerCase();
      const tld = host.split(".").pop();
      if (!/^[a-z]{2,}$/.test(tld)) continue;
      if (FILE_LIKE_TAIL.test(host)) continue;
      const start = m.index;
      if (found.some(f => start < f.end && start + raw.length > f.start)) continue;
      found.push({ start, end: start + m[0].length, url: "https://" + raw });
    }

    found.sort((a, b) => a.start - b.start);
    return found;
  }

  /* 去掉链接后整理剩余文字：合并空白、去掉首尾残留的标点 */
  function tidyText(text) {
    return String(text || "")
      .replace(/[ \t\u00a0]+/g, " ")
      .replace(/^[\s:：,，;；、|·•\-–—<>]+/, "")
      .replace(/[\s:：,，;；、。！？!?|·•\-–—<>]+$/, "")
      .trim();
  }

  /* 移除链接后可能留下的孤立句号 / 逗号，例如 “Check example.com. It's …” */
  function cleanupLinkArtifacts(text) {
    return String(text || "")
      .replace(/\s+[.,;:!?]+\s+/g, " ")
      .replace(/^[.,;:!?]+\s+/g, "")
      .replace(/\s+[.,;:!?]+$/g, "");
  }

  /* 把任意输入拆成「用户文字 + 链接列表」，文字和链接都保留 */
  function parseInput(raw) {
    let s = String(raw || "").trim();
    if (!s) return { text: "", links: [] };

    // Markdown 链接 [标题](https://…) → 保留标题，避免只留下一对空括号
    s = s.replace(/\[([^\]\n]{1,300})\]\(\s*(https?:\/\/[^)\s]+)\s*\)/g, "$1 $2");

    const found = findUrls(s);
    const links = [];
    const seen = new Set();
    found.forEach(f => {
      if (seen.has(f.url)) return;
      seen.add(f.url);
      links.push({ url: f.url, title: "", state: "pending" });
    });

    let text = "";
    let last = 0;
    found.forEach(f => {
      const before = s.slice(last, f.start);
      text += before;
      // 链接两侧都是英文 / 数字时补一个空格，中文紧邻时保持原样
      if (/[a-z0-9]$/i.test(before) && /[a-z0-9]/i.test(s.charAt(f.end))) text += " ";
      last = f.end;
    });
    text += s.slice(last);

    if (found.length) text = cleanupLinkArtifacts(text);
    return { text: tidyText(text), links };
  }

  /* 生成不超过 max 个字符的短文本：优先在标点 / 空格处断开 */
  function clipTitle(input, max) {
    const limit = Math.max(4, Number(max) || MAX_LINK_TITLE);
    const s = String(input || "").replace(/\s+/g, " ").trim();
    if (!s) return "";
    const chars = Array.from(s);
    if (chars.length <= limit) return s;

    const head = chars.slice(0, limit - 1);
    let cut = -1;
    for (let i = head.length - 1; i >= 6; i--) {
      if (/[ \u3000，。；、,.;:：!?！？|｜·•\-–—/]/.test(head[i])) { cut = i; break; }
    }
    if (cut >= 6) {
      const kept = head.slice(0, cut).join("")
        .replace(/[ \u3000，。；、,.;:：|｜·•\-–—/]+$/, "")
        .trim();
      if (kept) return kept + "…";
    }
    return head.join("").replace(/\s+$/, "") + "…";
  }

  /* 从任意文本里识别第一个链接（兼容旧调用） */
  function detectUrl(text) {
    const first = findUrls(text)[0];
    return first ? first.url : "";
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
  function inbox() {
    return (state && state.inbox) ? state.inbox.filter(it => !isDeleted(it)) : [];
  }

  /* 单条链接：标题为空时用域名 / 路径生成可读文字，保证永远不把链接本身当文字 */
  function normalizeInboxLink(raw) {
    if (!raw) return null;
    const url = normalizeUrl(raw.url);
    if (!url) return null;

    const title = String(raw.title || "").trim();
    const fullTitle = String(raw.fullTitle || "").trim();
    const state = raw.state === "pending" || raw.state === "failed" ? raw.state : "done";
    return {
      url,
      title: title ? clipTitle(title, MAX_LINK_TITLE) : clipTitle(titleFromUrl(url), MAX_LINK_TITLE),
      fullTitle,
      state
    };
  }

  /* 兼容旧字段：url / title 始终指向第一个链接 */
  function syncInboxPrimary(item) {
    const first = (item.links && item.links[0]) || null;
    item.url = first ? first.url : "";
    item.title = first ? first.title : "";
  }

  /* 旧数据迁移：text 里可能同时含说明文字和链接；新数据 text 只保留用户文字 */
  function normalizeInboxItem(it) {
    if (!it) return null;
    it.id = it.id || uid("ibx");
    it.createdAt = it.createdAt || Date.now();
    it.deletedAt = delTime(it);

    let text = String(it.text || "");
    let links = Array.isArray(it.links) ? it.links.map(normalizeInboxLink).filter(Boolean) : [];

    if (!links.length) {
      const parsed = parseInput(text || it.url || "");
      if (parsed.links.length) {
        links = parsed.links.map((l, i) => normalizeInboxLink({
          url: l.url,
          title: i === 0 ? (it.title || "") : "",
          state: "done"
        })).filter(Boolean);
        text = parsed.text;
      } else if (it.url) {
        const one = normalizeInboxLink({ url: it.url, title: it.title, state: "done" });
        if (one) links = [one];
        if (text.trim() === String(it.url || "").trim()) text = "";
      }
    }

    it.text = String(text || "");
    it.links = links;
    syncInboxPrimary(it);
    /* 原始输入文本：二次编辑时原样回显；旧数据没有该字段时用「文字 + 网址行」兜底 */
    it.raw = typeof it.raw === "string" && it.raw.trim()
      ? it.raw
      : [it.text, ...it.links.map(l => l.url)].filter(Boolean).join("\n");
    return it;
  }

  function addInbox(input) {
    let text = "";
    let links = [];
    let raw = "";

    if (typeof input === "string") {
      raw = input.trim();
      const parsed = parseInput(input);
      text = parsed.text;
      links = parsed.links;
    } else if (input && typeof input === "object") {
      raw = typeof input.raw === "string" ? input.raw.trim() : "";
      text = String(input.text || "").trim();
      if (Array.isArray(input.links) && input.links.length) {
        links = input.links;
      } else if (input.url) {
        links = [{ url: input.url, title: input.title || "", state: input.state || "done" }];
      } else {
        const parsed = parseInput(text);
        text = parsed.text;
        links = parsed.links;
      }
    }

    links = links.map(normalizeInboxLink).filter(Boolean);
    if (!text && !links.length) return null;
    if (!raw) raw = [text, ...links.map(l => l.url)].filter(Boolean).join("\n");

    const item = {
      id: uid("ibx"),
      text,
      links,
      url: links.length ? links[0].url : "",
      title: links.length ? links[0].title : "",
      raw,
      createdAt: Date.now(),
      deletedAt: 0
    };
    state.inbox.unshift(item);
    commit();
    return item;
  }

  function removeInbox(id) {
    const item = state.inbox.find(x => x.id === id && !isDeleted(x));
    if (!item) return;
    markSoftDeleted(item);
    commit();
  }

  function updateInbox(id, patch) {
    const item = state.inbox.find(x => x.id === id);
    if (!item || !patch || isDeleted(item)) return;

    if (Array.isArray(patch.links)) {
      item.links = patch.links.map(normalizeInboxLink).filter(Boolean);
      syncInboxPrimary(item);
    }
    Object.keys(patch).forEach(k => {
      if (k === "links" || k === "url" || k === "title") return;
      item[k] = patch[k];
    });
    if (patch.text !== undefined && !Array.isArray(patch.links)) {
      const parsed = parseInput(String(patch.text || ""));
      item.text = parsed.text;
      item.links = parsed.links.map(normalizeInboxLink).filter(Boolean);
      syncInboxPrimary(item);
      if (patch.raw === undefined) {
        item.raw = [item.text, ...item.links.map(l => l.url)].filter(Boolean).join("\n");
      }
    }
    commit();
  }

  function clearInbox() {
    (state.inbox || []).forEach(it => markSoftDeleted(it));
    commit();
  }

  /* 把收集箱条目转成某个分组的链接 */
  function inboxToLink(id, groupId) {
    const item = state.inbox.find(x => x.id === id && !isDeleted(x));
    const hit = locateGroup(groupId);
    if (!item || !hit) return null;
    const first = (item.links && item.links[0]) || null;
    const link = {
      id: makeUniqueLinkId(),
      name: item.title || (first && first.title) || item.text.slice(0, 24) || "未命名",
      url: normalizeUrl(item.url) || "#",
      deletedAt: 0
    };
    markSoftDeleted(item);
    hit.group.links.push(link);
    commit();
    return link;
  }

  /* ---------------- 条目 ---------------- */
  function addLink(groupId, link) {
    const hit = locateGroup(groupId);
    if (!hit) return null;
    const l = {
      id: makeUniqueLinkId(),
      name: (link && link.name) || "新条目",
      url: normalizeUrl((link && link.url) || "#") || "#",
      deletedAt: 0
    };
    const icon = normalizeIcon(link && link.icon);
    if (icon) l.icon = icon;
    hit.group.links.push(l);
    commit();
    return l;
  }

  function updateLink(linkId, patch) {
    const hit = locateLink(linkId);
    if (!hit || !patch) return;
    const next = { ...patch };
    if (next.url !== undefined) next.url = normalizeUrl(next.url);
    const hasIcon = Object.prototype.hasOwnProperty.call(next, "icon");
    const icon = hasIcon ? normalizeIcon(next.icon) : "";
    if (hasIcon) delete next.icon;
    Object.assign(hit.link, next);
    if (hasIcon) {
      if (icon) hit.link.icon = icon;
      else delete hit.link.icon;
    }
    commit();
  }

  /* 批量写入条目图标（批量获取图标用）：一次性 commit，避免逐条写盘 */
  function updateLinkIcons(updates) {
    if (!Array.isArray(updates) || !updates.length) return 0;
    const patchMap = new Map();
    updates.forEach(u => {
      if (!u || !u.id) return;
      const icon = normalizeIcon(u.icon);
      if (icon) patchMap.set(u.id, icon);
    });
    if (!patchMap.size) return 0;
    let count = 0;
    const seen = new Set();
    (state.categories || []).forEach(cat => {
      if (isDeleted(cat)) return;
      (cat.columns || []).forEach(col => {
        (col.groups || []).forEach(g => {
          if (isDeleted(g)) return;
          (g.links || []).forEach(l => {
            if (!l || !l.id || isDeleted(l)) return;
            const icon = patchMap.get(l.id);
            if (!icon || seen.has(l.id)) return;
            seen.add(l.id);
            if (l.icon === icon) return;
            l.icon = icon;
            count++;
          });
        });
      });
    });
    if (count) commit();
    return count;
  }

  function removeLink(linkId) {
    const hit = locateLink(linkId);
    if (!hit) return;
    markSoftDeleted(hit.link);
    commit();
  }

  function moveLink(linkId, toGroupId, toIndex) {
    const hit = locateLink(linkId);
    const dest = locateGroup(toGroupId);
    if (!hit || !dest) return false;
    if (hit.group === dest.group) {
      /* 同组内拖动仅调整顺序，保留原 id */
      const arr = hit.group.links;
      const from = arr.findIndex(l => l === hit.link);
      if (from < 0) return false;
      arr.splice(from, 1);
      const at = visibleInsertIndex(arr, toIndex);
      arr.splice(at, 0, hit.link);
      commit();
      return true;
    }
    /* 跨分组移动：原分组内软删旧条目（保留同步墓碑），目标分组新建一条新 id 副本 */
    const moved = createMovedLinkCopy(hit.link);
    markSoftDeleted(hit.link);
    const at = visibleInsertIndex(dest.group.links, toIndex);
    dest.group.links.splice(at, 0, moved);
    commit();
    return true;
  }

  /* ---------------- 自动分列 ---------------- */
  function rebalance(catId, colCount) {
    const cat = findCategory(catId);
    if (!cat) return;
    const all = cat.columns.flatMap(col => col.groups);
    const n = Math.max(1, Math.min(maxColumns, colCount || cat.columns.length || 3));
    cat.columns = balanceIntoColumns(all, n);
    commit();
  }

  /* ---------------- 导出 / 导入 / 重置 ---------------- */
  /* 导出 / 同步共用：软删项连同 deletedAt 一起保留，远端才能看到“已删除但未清理”的整项；
     彻底清理过的 id 墓碑也随同步 payload 保留，避免旧设备把已清理内容重新并回来 */
  function exportJSON() {
    return JSON.stringify({
      version: state.version,
      categories: state.categories,
      inbox: state.inbox,
      purged: state.purged
    }, null, 2);
  }

  function importJSON(text) {
    const data = normalize(JSON.parse(text));
    state = data;
    commit();
  }

  /* 用远端数据整体覆盖本地：不做并集、不保留任何本地独有内容，一切以远端为准。
     先校验再赋值，远端不合法时本地保持不变。 */
  function replaceAll(remote) {
    if (!remote || !Array.isArray(remote.categories)) {
      throw new Error("远端内容不是有效的 My Tab 数据（缺少 categories）");
    }
    const next = normalize(cloneJSON(remote));
    state = next;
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

  /* 已失效的实体 id：自身软删 + 被父级连带删除的子项 */
  function deletedIds(data) {
    const out = { cats: new Set(), groups: new Set(), links: new Set(), inbox: new Set() };
    ((data && data.categories) || []).forEach(cat => {
      if (!cat || !cat.id) return;
      const catDel = isDeleted(cat);
      if (catDel) out.cats.add(cat.id);
      (cat.columns || []).forEach(col => {
        (col.groups || []).forEach(g => {
          if (!g || !g.id) return;
          const gDel = catDel || isDeleted(g);
          if (gDel) out.groups.add(g.id);
          (g.links || []).forEach(l => {
            if (l && l.id && (gDel || isDeleted(l))) out.links.add(l.id);
          });
        });
      });
    });
    ((data && data.inbox) || []).forEach(it => {
      if (it && it.id && isDeleted(it)) out.inbox.add(it.id);
    });
    return out;
  }

  /* 检测本地与远端的同 id 内容差异（不负责合并）。
     任一端已软删的实体不参与冲突比较：删除优先于修改。 */
  function detectConflicts(remote) {
    const li = indexEntities(state);
    const ri = indexEntities(remote);
    const ld = deletedIds(state);
    const rd = deletedIds(remote);
    const out = { cats: [], groups: [], links: [], inbox: [] };

    li.cats.forEach((lc, id) => {
      if (ld.cats.has(id) || rd.cats.has(id)) return;
      const rc = ri.cats.get(id);
      if (rc && String(rc.name || "") !== String(lc.name || "")) {
        out.cats.push({ id, local: lc.name, remote: rc.name });
      }
    });

    li.groups.forEach((a, id) => {
      if (ld.groups.has(id) || rd.groups.has(id)) return;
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
      if (ld.links.has(id) || rd.links.has(id)) return;
      const b = ri.links.get(id);
      if (!b) return;
      const ll = a.link, rl = b.link;
      const nameDiff = String(rl.name || "") !== String(ll.name || "");
      const urlDiff = String(rl.url || "") !== String(ll.url || "");
      const iconDiff = String(rl.icon || "") !== String(ll.icon || "");
      if (nameDiff || urlDiff || iconDiff) {
        out.links.push({
          id,
          local: ll.name, remote: rl.name,
          localUrl: ll.url, remoteUrl: rl.url,
          localHasIcon: !!ll.icon, remoteHasIcon: !!rl.icon,
          nameDiff, urlDiff, iconDiff
        });
      }
    });

    li.inbox.forEach((a, id) => {
      if (ld.inbox.has(id) || rd.inbox.has(id)) return;
      const b = ri.inbox.get(id);
      if (!b) return;
      if (String(b.text || "") !== String(a.text || "")) {
        out.inbox.push({ id, local: a.text || a.title, remote: b.text || b.title });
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
          if (countColumns(existing) >= maxColumns) {
            /* 列数已满：远端独有的列并入最后一列，
               避免 normalize 按当前上限合并时丢掉列内分组 */
            const live = liveColumns(existing);
            bcol = live[live.length - 1];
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

  /* 实体 id → 实体对象（含软删项），合并删除状态时用 */
  function indexItems(data) {
    const out = { cats: new Map(), groups: new Map(), links: new Map(), inbox: new Map() };
    ((data && data.categories) || []).forEach(cat => {
      if (!cat || !cat.id) return;
      out.cats.set(cat.id, cat);
      (cat.columns || []).forEach(col => {
        (col.groups || []).forEach(g => {
          if (!g || !g.id) return;
          out.groups.set(g.id, g);
          (g.links || []).forEach(l => { if (l && l.id) out.links.set(l.id, l); });
        });
      });
    });
    ((data && data.inbox) || []).forEach(it => { if (it && it.id) out.inbox.set(it.id, it); });
    return out;
  }

  /* 合并两端的删除 / 恢复事件：取更晚发生的一次。
     - 最近一次是恢复 → 未删除，保留 restoredAt，防止再次被旧 deletedAt 覆盖；
     - 最近一次是删除 → 已删除；两端都删除时沿用较早的首次删除时间，软删时长从第一次删除算起。
     返回值用于写回合并结果。 */
  function resolveDeleteState(ld, rd, lr, rr) {
    const maxDel = Math.max(ld, rd);
    const maxRes = Math.max(lr, rr);
    if (maxRes > maxDel) {
      return { deletedAt: 0, restoredAt: maxRes };
    }
    if (maxDel > 0) {
      const bothDel = ld > 0 && rd > 0;
      const deletedAt = (bothDel && (!maxRes || Math.min(ld, rd) > maxRes))
        ? Math.min(ld, rd)
        : maxDel;
      return {
        deletedAt,
        restoredAt: (maxRes > 0 && maxRes < deletedAt) ? maxRes : 0
      };
    }
    return { deletedAt: 0, restoredAt: maxRes || 0 };
  }

  /* 把两端的删除 / 恢复状态写进合并结果；旧版本墓碑作为删除指令一并应用 */
  function reconcileDeletedAt(data, li, ri, legacy) {
    const setAt = (entity, kind) => {
      const l = li[kind].get(entity.id);
      const r = ri[kind].get(entity.id);
      const legAt = (legacy && legacy[kind] && Number(legacy[kind][entity.id])) || 0;
      const st = resolveDeleteState(
        delTime(l),
        Math.max(delTime(r), legAt),
        restTime(l),
        restTime(r)
      );
      entity.deletedAt = st.deletedAt;
      if (st.restoredAt) entity.restoredAt = st.restoredAt;
      else delete entity.restoredAt;
    };
    (data.categories || []).forEach(cat => {
      setAt(cat, "cats");
      (cat.columns || []).forEach(col => {
        (col.groups || []).forEach(g => {
          setAt(g, "groups");
          (g.links || []).forEach(l => setAt(l, "links"));
        });
      });
    });
    (data.inbox || []).forEach(it => setAt(it, "inbox"));
    return data;
  }

  /* 统计可见内容数量，用于同步前后的对比提示 */
  function countAll(data) {
    let cats = 0, groups = 0, links = 0;
    (data.categories || []).forEach(cat => {
      if (isDeleted(cat)) return;
      cats++;
      (cat.columns || []).forEach(col =>
        (col.groups || []).forEach(g => {
          if (isDeleted(g)) return;
          groups++;
          links += (g.links || []).filter(l => !isDeleted(l)).length;
        }));
    });
    return {
      cats, groups, links,
      inbox: (data.inbox || []).filter(it => !isDeleted(it)).length
    };
  }

  /* 当前软删数据数量（仅统计仍留在数据里的已删实体） */
  function countSoftDeleted(data) {
    const src = data || state;
    const out = { cats: 0, groups: 0, links: 0, inbox: 0, total: 0 };
    ((src && src.categories) || []).forEach(cat => {
      if (isDeleted(cat)) out.cats++;
      (cat.columns || []).forEach(col => {
        (col.groups || []).forEach(g => {
          if (isDeleted(g)) out.groups++;
          out.links += (g.links || []).filter(l => isDeleted(l)).length;
        });
      });
    });
    out.inbox = ((src && src.inbox) || []).filter(it => isDeleted(it)).length;
    out.total = out.cats + out.groups + out.links + out.inbox;
    return out;
  }

  /* 回收站列表：只列出最上层的软删项，避免父级删除后子项在多个 Tab 里重复出现。
     - 分类软删：整个分类；
     - 分组软删：所属分类未被软删的分组；
     - 条目软删：所属分类与分组都未被软删的条目。 */
  function listSoftDeleted(data) {
    const src = data || state;
    const out = { cats: [], groups: [], links: [], inbox: [] };

    ((src && src.categories) || []).forEach(cat => {
      if (!cat || !cat.id) return;
      if (isDeleted(cat)) {
        let groupCount = 0;
        let linkCount = 0;
        (cat.columns || []).forEach(col => (col.groups || []).forEach(g => {
          if (!g) return;
          if (isDeleted(g)) groupCount++;
          linkCount += (g.links || []).filter(l => l && isDeleted(l)).length;
        }));
        out.cats.push({
          id: cat.id,
          name: cat.name || "未命名分类",
          deletedAt: delTime(cat),
          groupCount,
          linkCount
        });
        return;
      }

      (cat.columns || []).forEach(col => (col.groups || []).forEach(g => {
        if (!g || !g.id) return;
        if (isDeleted(g)) {
          out.groups.push({
            id: g.id,
            title: g.title || "未命名分组",
            tone: g.tone || TONES[0],
            catId: cat.id,
            catName: cat.name || "未命名分类",
            deletedAt: delTime(g),
            linkCount: (g.links || []).filter(l => l && isDeleted(l)).length
          });
          return;
        }
        (g.links || []).forEach(l => {
          if (!l || !l.id || !isDeleted(l)) return;
          out.links.push({
            id: l.id,
            name: l.name || "未命名",
            url: l.url || "#",
            icon: l.icon || "",
            catId: cat.id,
            catName: cat.name || "未命名分类",
            groupId: g.id,
            groupTitle: g.title || "未命名分组",
            deletedAt: delTime(l)
          });
        });
      }));
    });

    out.inbox = ((src && src.inbox) || [])
      .filter(it => it && it.id && isDeleted(it))
      .map(it => ({
        id: it.id,
        text: it.text || it.title || "",
        deletedAt: delTime(it)
      }));

    const byRecent = (a, b) => (b.deletedAt || 0) - (a.deletedAt || 0);
    out.cats.sort(byRecent);
    out.groups.sort(byRecent);
    out.links.sort(byRecent);
    out.inbox.sort(byRecent);
    return out;
  }

  function unpurgeId(kind, id) {
    if (state && state.purged && state.purged[kind] && id) {
      delete state.purged[kind][id];
    }
  }

  /* 逐个恢复：分类 / 分组恢复时，连带恢复随它一起被删除的子项；
     父级删除前就单独删掉的子项保持软删，不误恢复。 */
  function restoreCategory(catId) {
    const cat = (state.categories || []).find(c => c && c.id === catId && isDeleted(c));
    if (!cat) return null;
    const at = delTime(cat);
    const now = Math.max(Date.now(), at + 1);
    clearSoftDeleted(cat, now);
    unpurgeId("cats", cat.id);

    let groups = 0;
    let links = 0;
    (cat.columns || []).forEach(col => (col.groups || []).forEach(g => {
      if (!g) return;
      if (isDeleted(g) && delTime(g) >= at) {
        clearSoftDeleted(g, now);
        unpurgeId("groups", g.id);
        groups++;
      }
      if (isDeleted(g)) return;
      (g.links || []).forEach(l => {
        if (!l) return;
        if (isDeleted(l) && delTime(l) >= at) {
          clearSoftDeleted(l, now);
          unpurgeId("links", l.id);
          links++;
        }
      });
    }));

    commit();
    return { kind: "cat", id: cat.id, name: cat.name, groups, links };
  }

  function restoreGroup(groupId) {
    let cat = null;
    let group = null;
    for (const c of (state.categories || [])) {
      if (!c || isDeleted(c)) continue;
      for (const col of (c.columns || [])) {
        const hit = (col.groups || []).find(g => g && g.id === groupId && isDeleted(g));
        if (hit) { cat = c; group = hit; break; }
      }
      if (group) break;
    }
    if (!group) return null;

    const at = delTime(group);
    const now = Math.max(Date.now(), at + 1);
    clearSoftDeleted(group, now);
    unpurgeId("groups", group.id);

    let links = 0;
    (group.links || []).forEach(l => {
      if (!l) return;
      if (isDeleted(l) && delTime(l) >= at) {
        clearSoftDeleted(l, now);
        unpurgeId("links", l.id);
        links++;
      }
    });

    commit();
    return {
      kind: "grp",
      id: group.id,
      title: group.title,
      catId: cat.id,
      catName: cat.name,
      links
    };
  }

  function restoreLink(linkId) {
    let cat = null;
    let group = null;
    let link = null;
    for (const c of (state.categories || [])) {
      if (!c || isDeleted(c)) continue;
      for (const col of (c.columns || [])) {
        for (const g of (col.groups || [])) {
          if (!g || isDeleted(g)) continue;
          const hit = (g.links || []).find(l => l && l.id === linkId && isDeleted(l));
          if (hit) { cat = c; group = g; link = hit; break; }
        }
        if (link) break;
      }
      if (link) break;
    }
    if (!link) return null;

    clearSoftDeleted(link);
    unpurgeId("links", link.id);
    commit();
    return {
      kind: "lnk",
      id: link.id,
      name: link.name,
      catId: cat.id,
      catName: cat.name,
      groupId: group.id,
      groupTitle: group.title
    };
  }

  function restoreSoftDeleted(kind, id) {
    if (kind === "cat") return restoreCategory(id);
    if (kind === "grp") return restoreGroup(id);
    if (kind === "lnk") return restoreLink(id);
    return null;
  }

  /* 手动清理：把所有软删实体从数据里彻底移除（不可恢复）。
     用户不点这个按钮，软删数据会一直保留。 */
  function purgeSoftDeleted() {
    const removed = { cats: 0, groups: 0, links: 0, inbox: 0, total: 0 };
    const purged = normalizePurged(state.purged);

    state.categories = (state.categories || []).filter(cat => {
      if (!isDeleted(cat)) return true;
      removed.cats++;
      markPurged(purged, "cats", cat.id);
      (cat.columns || []).forEach(col => (col.groups || []).forEach(g => {
        removed.groups++;
        markPurged(purged, "groups", g.id);
        (g.links || []).forEach(l => {
          removed.links++;
          markPurged(purged, "links", l.id);
        });
      }));
      return false;
    });

    state.categories.forEach(cat => {
      (cat.columns || []).forEach(col => {
        col.groups = (col.groups || []).filter(g => {
          if (!isDeleted(g)) return true;
          removed.groups++;
          markPurged(purged, "groups", g.id);
          (g.links || []).forEach(l => markPurged(purged, "links", l.id));
          removed.links += (g.links || []).length;
          return false;
        });
        (col.groups || []).forEach(g => {
          g.links = (g.links || []).filter(l => {
            if (!isDeleted(l)) return true;
            removed.links++;
            markPurged(purged, "links", l.id);
            return false;
          });
        });
      });
    });

    state.inbox = (state.inbox || []).filter(it => {
      if (!isDeleted(it)) return true;
      removed.inbox++;
      markPurged(purged, "inbox", it.id);
      return false;
    });

    state.purged = purged;
    state = normalize(state);
    removed.total = removed.cats + removed.groups + removed.links + removed.inbox;
    commit();
    return removed;
  }

  /* 清理墓碑现在会随同步数据长期保留（用于防止旧快照把已清理项并回来），
     写回成功后不再清空；保留此函数仅兼容既有调用方。 */
  function clearPurged() {
    return;
  }

  /* 同步只做并集：找出合并结果里缺失的实体（分类 / 分组 / 条目 / 收集箱）。
     skip 是合并过程中判定为“应删除”的实体 id（含父级连带删除），不参与丢失校验。 */
  function lostEntities(merged, sources, skip) {
    const mi = indexEntities(merged);
    const gone = (kind, id) => !!(skip && skip[kind] && skip[kind].has(id));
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
        const catGone = gone("cats", cat.id);
        if (cat.id && !mi.cats.has(cat.id) && !catGone) note("分类", cat.name);
        (cat.columns || []).forEach(col => {
          (col.groups || []).forEach(g => {
            if (!g) return;
            const groupGone = catGone || gone("groups", g.id);
            if (g.id && !mi.groups.has(g.id) && !groupGone) note("分组", g.title);
            (g.links || []).forEach(l => {
              if (l && l.id && !mi.links.has(l.id) && !groupGone && !gone("links", l.id)) {
                note("条目", l.name);
              }
            });
          });
        });
      });
      (src.inbox || []).forEach(it => {
        if (it && it.id && !mi.inbox.has(it.id) && !gone("inbox", it.id)) {
          note("收集箱条目", it.text || it.title);
        }
      });
    });
    return { total, sample };
  }

  /* 合并远程数据并落盘；prefer 决定同 id 冲突字段取哪边：
     "local"（默认）保留本地，"remote" 用远端覆盖；
     也可传 { cats, groups, links, inbox }（实体 id → "local" | "remote"）逐项指定。
     软删规则（deletedAt 时间戳）与彻底清理墓碑（purged id）优先于内容冲突：
       1. 远端 deletedAt 非 0 → 采用远端，本地也标记删除；
       2. 远端未删、本地 deletedAt 非 0 → 采用本地，保持删除；
       3. 任一端 purged 墓碑里有这个 id → 合并结果里彻底移除，并保留墓碑。
     远端只是缺少某一项、但没有 purged 墓碑时，保留本地软删标记，避免旧快照被当成“远端已清理”
     而丢失删除记录，随后又被其它旧数据并回来。
     软删数据不会因时间自动清理，只在用户点「清理软删数据」时彻底删除。
     远端结构不合法时抛错，不改动本地。 */
  function mergeRemote(remote, prefer) {
    if (!remote || !Array.isArray(remote.categories)) {
      throw new Error("远端内容不是有效的 My Tab 数据（缺少 categories）");
    }
    const perItem = !!prefer && typeof prefer === "object" && !Array.isArray(prefer);
    const side = perItem ? "local" : (prefer === "remote" ? "remote" : "local");
    const before = countAll(state);

    const li = indexItems(state);
    /* 两端的彻底清理墓碑都要生效：清理过的 id 不参与任何一边的并集 */
    const localPurged = normalizePurged(state.purged);
    const remotePurged = normalizePurged(remote.purged);
    const mergedPurged = mergePurged(localPurged, remotePurged);
    const pulled = filterPurged(cloneJSON(remote), mergedPurged);
    const localBase = filterPurged(cloneJSON(state), mergedPurged);
    const ri = indexItems(pulled);
    const legacy = readLegacyTombstones(pulled.tombstones);

    let merged = mergeStates(localBase, pulled, side);
    if (perItem) merged = applySides(merged, pulled, prefer);

    /* 1) / 2) 合并两端删除状态：任一端删除都算删除 */
    reconcileDeletedAt(merged, li, ri, legacy);
    cascadeDeletedAt(merged);
    /* 记录本轮判定为删除的实体（含父级连带），硬删时不误报丢失 */
    const skip = deletedIds(merged);
    /* 3) 彻底清理墓碑里的 id 也从合并结果中移除，并计入预期删除 */
    ["cats", "groups", "links", "inbox"].forEach(kind => {
      Object.keys(mergedPurged[kind] || {}).forEach(id => skip[kind].add(id));
    });
    filterPurged(merged, mergedPurged);

    /* 清理墓碑随数据一起同步，不能只保留本机这一份 */
    merged.purged = mergedPurged;
    merged = normalize(merged);

    /* 硬校验：合并结果缺少任何一方的内容就中止，不落盘也不写回。
       被软删标记覆盖的实体属于预期删除，不计入丢失。 */
    const lost = lostEntities(merged, [state, pulled], skip);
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
      if (rl.icon) dl.icon = rl.icon;
      else delete dl.icon;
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
    MAX_COLUMNS, DEFAULT_MAX_COLUMNS, TONES,
    getMaxColumns: () => maxColumns,
    setMaxColumns,
    init, reload,
    subscribe,
    get, categories,
    findCategory, locateColumn, locateGroup, locateLink,
    countCategory, countGroups, countColumns,
    addCategory, renameCategory, removeCategory, moveCategory,
    addColumn, addColumnWithGroup, createColumnWith, moveColumn, removeColumn, pruneEmptyColumns,
    addGroup, importGroups, updateGroup, removeGroup, moveGroup, moveGroupToCategory, moveLinkToCategory,
    addLink, updateLink, updateLinkIcons, removeLink, moveLink,
    normalizeUrl, normalizeIcon, detectUrl, titleFromUrl, parseInput, clipTitle, MAX_LINK_TITLE,
    inbox, addInbox, removeInbox, updateInbox, clearInbox, inboxToLink,
    mergeRemote, detectConflicts, countAll, countSoftDeleted, listSoftDeleted,
    restoreSoftDeleted, purgeSoftDeleted, clearPurged,
    rebalance, exportJSON, importJSON, replaceAll, reset
  };
})();
