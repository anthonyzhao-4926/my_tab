/* ============================================================
   updater.js · 版本检查与一键升级
   - 从 GitHub Releases 读取最新版本
   - 一键升级：通过 GitHub Git Tree + raw 下载新版本文件，
     写入用户授权过的扩展文件夹，再由页面重载扩展
   - 扩展本身没有修改安装目录的权限，所以首次升级需要用户在
     文件选择器里选择一次 My Tab 扩展所在文件夹（浏览器安全限制）
   ============================================================ */
(function (global) {
  "use strict";

  const REPO = "anthonyzhao-4926/my_tab";
  const API_BASE = "https://api.github.com/repos/" + REPO;
  const RAW_BASE = "https://raw.githubusercontent.com/" + REPO;
  const RELEASES_PAGE = "https://github.com/" + REPO + "/releases";

  const CHECK_TIMEOUT_MS = 10000;
  const DOWNLOAD_TIMEOUT_MS = 30000;
  const FETCH_CONCURRENCY = 4;

  const DIR_DB = "mytab-updater";
  const DIR_STORE = "handles";
  const DIR_KEY = "extension-dir";

  /* 不写入扩展目录的文件：文档、开发与示例文件 */
  const SKIP_PREFIXES = ["docs/", ".git/", ".github/", ".openidea/"];
  const SKIP_EXACT = new Set(["README.md", ".gitignore", "cdp-test.mjs", "示例数据.json"]);

  function skipPath(path) {
    if (!path || path.startsWith("/") || path.includes("..")) return true;
    if (SKIP_EXACT.has(path)) return true;
    return SKIP_PREFIXES.some(p => path.startsWith(p));
  }

  /* ---------------- 版本比较 ---------------- */
  function parseVersion(v) {
    const s = String(v || "").trim().replace(/^v/i, "");
    const m = s.match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?(.*)$/);
    if (!m) return null;
    return {
      nums: [Number(m[1]) || 0, Number(m[2]) || 0, Number(m[3]) || 0],
      pre: (m[4] || "").replace(/^[-.]/, "")
    };
  }

  function compareVersions(a, b) {
    const pa = parseVersion(a), pb = parseVersion(b);
    if (!pa && !pb) return 0;
    if (!pa) return -1;
    if (!pb) return 1;
    for (let i = 0; i < 3; i++) {
      if (pa.nums[i] !== pb.nums[i]) return pa.nums[i] > pb.nums[i] ? 1 : -1;
    }
    if (pa.pre === pb.pre) return 0;
    if (!pa.pre) return 1;
    if (!pb.pre) return -1;
    return pa.pre > pb.pre ? 1 : -1;
  }

  function currentVersion() {
    try {
      if (typeof chrome !== "undefined" && chrome.runtime &&
        typeof chrome.runtime.getManifest === "function") {
        const manifest = chrome.runtime.getManifest();
        return (manifest && manifest.version) || "";
      }
    } catch (e) { /* 非扩展环境忽略 */ }
    return "";
  }

  /* ---------------- 网络请求 ---------------- */
  async function fetchWithTimeout(url, opts, timeoutMs) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      return await fetch(url, Object.assign({ cache: "no-store" }, opts, { signal: ctrl.signal }));
    } catch (err) {
      if (err && err.name === "AbortError") throw new Error("请求超时，请检查网络");
      throw new Error("网络请求失败，请检查网络后重试");
    } finally {
      clearTimeout(timer);
    }
  }

  async function requestJSON(url) {
    const res = await fetchWithTimeout(url, {
      headers: { Accept: "application/vnd.github+json" }
    }, CHECK_TIMEOUT_MS);
    if (res.status === 403 || res.status === 429) {
      if (res.headers.get("x-ratelimit-remaining") === "0") {
        throw new Error("GitHub 接口请求过于频繁，请稍后再试");
      }
    }
    if (res.status === 404) {
      const err = new Error("未找到版本信息");
      err.status = 404;
      throw err;
    }
    if (!res.ok) throw new Error("版本服务返回 " + res.status);
    return res.json();
  }

  async function latestFromTags() {
    const tags = await requestJSON(API_BASE + "/tags?per_page=50");
    if (!Array.isArray(tags) || !tags.length) throw new Error("还没有可用的发布版本");
    const list = tags
      .map(t => ({
        tag: String(t.name || ""),
        version: String(t.name || "").replace(/^v/i, "")
      }))
      .filter(t => parseVersion(t.version))
      .sort((a, b) => compareVersions(b.version, a.version));
    if (!list.length) throw new Error("还没有可用的发布版本");
    const best = list[0];
    return {
      version: best.version,
      tag: best.tag,
      url: RELEASES_PAGE + "/tag/" + encodeURIComponent(best.tag),
      publishedAt: "",
      notes: ""
    };
  }

  async function checkLatest() {
    try {
      const data = await requestJSON(API_BASE + "/releases/latest");
      const rawTag = String(data && data.tag_name || "").trim();
      const version = rawTag.replace(/^v/i, "");
      if (!rawTag || !parseVersion(version)) throw new Error("最新版本信息不完整");
      return {
        version,
        tag: rawTag,
        url: data.html_url || (RELEASES_PAGE + "/tag/" + encodeURIComponent(rawTag)),
        publishedAt: data.published_at || "",
        notes: data.body || ""
      };
    } catch (err) {
      if (err && err.status === 404) return latestFromTags();
      throw err;
    }
  }

  /* ---------------- 下载版本文件 ---------------- */
  async function listFiles(tag) {
    const url = API_BASE + "/git/trees/" + encodeURIComponent(tag) + "?recursive=1";
    const data = await requestJSON(url);
    if (!data || !Array.isArray(data.tree)) throw new Error("无法读取新版本文件列表");
    if (data.truncated) throw new Error("新版本文件过多，请前往 GitHub 手动更新");
    return data.tree
      .filter(item => item.type === "blob" && !skipPath(item.path))
      .map(item => ({ path: item.path, size: Number(item.size) || 0 }));
  }

  async function downloadFile(tag, path) {
    const encodedPath = path.split("/").map(encodeURIComponent).join("/");
    const url = RAW_BASE + "/" + encodeURIComponent(tag) + "/" + encodedPath;
    const res = await fetchWithTimeout(url, {}, DOWNLOAD_TIMEOUT_MS);
    if (!res.ok) throw new Error("下载 " + path + " 失败（" + res.status + "）");
    return new Uint8Array(await res.arrayBuffer());
  }

  async function fetchReleaseFiles(tag, onProgress) {
    const list = await listFiles(tag);
    if (!list.length) throw new Error("新版本中没有可更新的文件");
    const files = new Array(list.length);
    let done = 0, next = 0;
    const worker = async () => {
      while (next < list.length) {
        const i = next++;
        const item = list[i];
        files[i] = { path: item.path, data: await downloadFile(tag, item.path) };
        done++;
        if (onProgress) onProgress(done, list.length);
      }
    };
    const workers = Math.min(FETCH_CONCURRENCY, list.length);
    await Promise.all(Array.from({ length: workers }, worker));
    return files;
  }

  function findManifest(files) {
    const f = files.find(x => x.path === "manifest.json");
    if (!f) throw new Error("新版本缺少 manifest.json，已停止升级");
    let json;
    try {
      json = JSON.parse(new TextDecoder().decode(f.data));
    } catch (e) {
      throw new Error("新版本 manifest.json 无法解析，已停止升级");
    }
    if (!json || typeof json.name !== "string" || !json.name.includes("My Tab")) {
      throw new Error("新版本 manifest.json 不是 My Tab，已停止升级");
    }
    return json;
  }

  /* ---------------- 目录授权（IndexedDB 保存 FileSystemHandle） ---------------- */
  function openDirDB() {
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === "undefined") {
        reject(new Error("当前环境无法保存目录授权"));
        return;
      }
      const req = indexedDB.open(DIR_DB, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(DIR_STORE)) db.createObjectStore(DIR_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error("无法打开本地存储"));
    });
  }

  async function idbGet(key) {
    const db = await openDirDB();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(DIR_STORE, "readonly");
        const req = tx.objectStore(DIR_STORE).get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error || new Error("读取目录授权失败"));
      });
    } finally {
      db.close();
    }
  }

  async function idbSet(key, value) {
    const db = await openDirDB();
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(DIR_STORE, "readwrite");
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error("保存目录授权失败"));
        tx.objectStore(DIR_STORE).put(value, key);
      });
    } finally {
      db.close();
    }
  }

  async function idbDelete(key) {
    const db = await openDirDB();
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(DIR_STORE, "readwrite");
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error("清除目录授权失败"));
        tx.objectStore(DIR_STORE).delete(key);
      });
    } finally {
      db.close();
    }
  }

  async function isMyTabDir(handle) {
    try {
      const fh = await handle.getFileHandle("manifest.json");
      const file = await fh.getFile();
      const json = JSON.parse(await file.text());
      return !!(json && typeof json.name === "string" && json.name.includes("My Tab"));
    } catch (e) {
      return false;
    }
  }

  async function pickDirHandle() {
    if (typeof global.showDirectoryPicker !== "function") {
      const err = new Error("当前浏览器不支持一键升级，请前往 GitHub 手动更新");
      err.code = "NO_FSA";
      throw err;
    }
    let handle;
    try {
      handle = await global.showDirectoryPicker({
        id: "mytab-extension-dir",
        mode: "readwrite"
      });
    } catch (err) {
      if (err && err.name === "AbortError") {
        const cancelled = new Error("已取消选择扩展文件夹");
        cancelled.code = "CANCELLED";
        throw cancelled;
      }
      throw err;
    }
    if (!(await isMyTabDir(handle))) {
      const err = new Error("所选文件夹不是 My Tab 扩展目录，请选择包含 manifest.json 的扩展文件夹");
      err.code = "WRONG_DIR";
      throw err;
    }
    try { await idbSet(DIR_KEY, handle); } catch (e) { /* 授权只在本轮有效也能继续 */ }
    return handle;
  }

  async function ensureDirHandle(onDirectoryPrompt) {
    let handle = await idbGet(DIR_KEY).catch(() => null);
    if (handle) {
      try {
        let perm = await handle.queryPermission({ mode: "readwrite" });
        if (perm !== "granted" && typeof handle.requestPermission === "function") {
          perm = await handle.requestPermission({ mode: "readwrite" });
        }
        if (perm === "granted" && await isMyTabDir(handle)) return handle;
      } catch (e) {
        /* 目录被移动或删除：清除旧授权，重新选择 */
      }
      await idbDelete(DIR_KEY).catch(() => {});
    }
    if (onDirectoryPrompt) onDirectoryPrompt();
    return pickDirHandle();
  }

  /* ---------------- 写入文件 ---------------- */
  async function writeFiles(handle, files, onProgress) {
    /* manifest.json 最后写入，尽量保证扩展文件一致 */
    const ordered = files.filter(f => f.path !== "manifest.json")
      .concat(files.filter(f => f.path === "manifest.json"));
    let done = 0;
    for (const file of ordered) {
      const parts = file.path.split("/");
      const name = parts.pop();
      let dir = handle;
      for (const part of parts) {
        dir = await dir.getDirectoryHandle(part, { create: true });
      }
      const fh = await dir.getFileHandle(name, { create: true });
      const stream = await fh.createWritable();
      try {
        await stream.write(file.data);
        await stream.close();
      } catch (err) {
        try { await stream.abort(); } catch (e) { }
        throw err;
      }
      done++;
      if (onProgress) onProgress(done, ordered.length, file.path);
    }
  }

  function normalizeUpgradeError(err) {
    if (!err) return new Error("升级失败");
    if (err.code === "CANCELLED" || err.code === "WRONG_DIR" || err.code === "NO_FSA") return err;
    if (err.name === "SecurityError") {
      if (typeof global.showDirectoryPicker !== "function") {
        return new Error("当前浏览器不支持一键升级，请前往 GitHub 手动更新");
      }
      return new Error("未能获得扩展目录的写入授权，请点击「一键升级」重新选择扩展文件夹");
    }
    if (err.name === "NotAllowedError") {
      return new Error("未获得扩展目录写入权限，请点击「一键升级」重新选择扩展文件夹");
    }
    if (err.name === "NotFoundError") {
      return new Error("找不到上次选择的扩展文件夹（可能已移动或删除），请重新选择");
    }
    return err;
  }

  /* 用户点击「一键升级」后调用。
     注意：目录授权必须尽早调用，避免用户手势失效。 */
  async function upgrade({ tag, version, onStatus } = {}) {
    const say = (text, kind) => { if (onStatus) onStatus(text, kind || "busy"); };
    let handle;
    try {
      say("正在确认扩展目录…", "busy");
      handle = await ensureDirHandle(() => {
        say("请选择 My Tab 扩展所在文件夹（仅首次需要）", "busy");
      });
    } catch (err) {
      throw normalizeUpgradeError(err);
    }

    try {
      if (!tag) {
        say("正在获取版本信息…", "busy");
        const rel = await checkLatest();
        tag = rel.tag;
        version = version || rel.version;
      }
      say("正在读取新版本文件…", "busy");
      const files = await fetchReleaseFiles(tag, (done, total) => {
        say("正在下载新版本文件 " + done + "/" + total + "…", "busy");
      });
      const manifest = findManifest(files);
      if (version && compareVersions(manifest.version, version) !== 0) {
        throw new Error("下载的版本（v" + manifest.version + "）与目标版本（v" + version + "）不一致，已停止升级");
      }
      say("正在写入扩展文件…", "busy");
      await writeFiles(handle, files, (done, total) => {
        say("正在写入扩展文件 " + done + "/" + total + "…", "busy");
      });
      return { version: manifest.version, files: files.length };
    } catch (err) {
      throw normalizeUpgradeError(err);
    }
  }

  function reloadExtension() {
    try {
      if (typeof chrome !== "undefined" && chrome.runtime &&
        typeof chrome.runtime.reload === "function") {
        chrome.runtime.reload();
        return true;
      }
    } catch (e) { /* 忽略，由调用方提示手动刷新 */ }
    return false;
  }

  global.Updater = {
    REPO,
    RELEASES_PAGE,
    parseVersion,
    compareVersions,
    currentVersion,
    checkLatest,
    upgrade,
    reloadExtension
  };
})(typeof window !== "undefined" ? window : globalThis);
