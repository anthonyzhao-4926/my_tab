/* ============================================================
   My Tab · 中国法定节假日订阅
   数据来源：https://github.com/NateScarlet/holiday-cn
   - 按年读取 GitHub raw 上的 JSON（国务院节假日安排）
   - 本地缓存，每 24 小时最多刷新一次
   - 离线或请求失败时静默回退到已有缓存
   ============================================================ */
(function () {
  const KEY = "mytab.holidays.v1";
  const BASE = "https://raw.githubusercontent.com/NateScarlet/holiday-cn/master/";
  const TTL = 24 * 60 * 60 * 1000;
  const RETRY = 5 * 60 * 1000;

  let cache = { years: {} };
  let loaded = false;
  const loading = new Set();
  const failedAt = new Map();
  const listeners = [];

  function readRaw() {
    if (typeof Bridge !== "undefined") return Bridge.get(KEY);
    try { return localStorage.getItem(KEY); } catch (e) { return null; }
  }

  function writeRaw(json) {
    if (typeof Bridge !== "undefined") Bridge.set(KEY, json);
    else {
      try { localStorage.setItem(KEY, json); } catch (e) {}
    }
  }

  function load(force) {
    if (loaded && !force) return;
    loaded = true;
    const raw = readRaw();
    if (!raw) return;
    try {
      const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
      if (parsed && typeof parsed === "object" && parsed.years && typeof parsed.years === "object") {
        cache = { years: parsed.years };
      }
    } catch (e) {
      cache = { years: {} };
    }
  }

  function save() {
    writeRaw(JSON.stringify(cache));
  }

  function emit() {
    listeners.forEach((fn) => {
      try { fn(); } catch (e) {}
    });
  }

  function onChange(fn) {
    if (typeof fn === "function") listeners.push(fn);
  }

  function pad(n) {
    return String(n).padStart(2, "0");
  }

  function normalizeDays(data) {
    const days = {};
    if (!data || !Array.isArray(data.days)) return days;
    data.days.forEach((item) => {
      if (!item || typeof item.date !== "string") return;
      days[item.date] = {
        name: String(item.name || ""),
        isOffDay: !!item.isOffDay
      };
    });
    return days;
  }

  async function fetchYear(year) {
    const res = await fetch(BASE + year + ".json", { cache: "no-store" });
    if (res.status === 404) return {};
    if (!res.ok) throw new Error("HTTP " + res.status);
    const data = await res.json();
    return normalizeDays(data);
  }

  async function ensureYear(year, force) {
    load();
    const key = String(year);
    const entry = cache.years[key];
    const fresh = entry && typeof entry.fetchedAt === "number" && Date.now() - entry.fetchedAt < TTL;
    if (!force && fresh) return;
    if (loading.has(key)) return;
    const lastFail = failedAt.get(key) || 0;
    if (!force && Date.now() - lastFail < RETRY) return;
    loading.add(key);
    try {
      const days = await fetchYear(year);
      cache.years[key] = { fetchedAt: Date.now(), days };
      failedAt.delete(key);
      save();
      emit();
    } catch (e) {
      failedAt.set(key, Date.now());
    } finally {
      loading.delete(key);
    }
  }

  function ensureYears(years, force) {
    years.forEach((y) => { ensureYear(y, force); });
  }

  function getDay(dateKey) {
    load();
    if (!dateKey || typeof dateKey !== "string") return null;
    const year = dateKey.slice(0, 4);
    const entry = cache.years[year];
    if (!entry || !entry.days) return null;
    return entry.days[dateKey] || null;
  }

  function yearKey(date) {
    const d = date instanceof Date ? date : new Date(date);
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  }

  function init() {
    load(true);
    const now = new Date();
    const y = now.getFullYear();
    ensureYears([y, y + 1]);
  }

  window.Holidays = {
    init,
    getDay,
    ensureYear,
    ensureYears,
    onChange,
    yearKey
  };
})();
