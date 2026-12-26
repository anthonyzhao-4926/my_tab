/* ============================================================
   updater.js · 版本检查与一键升级
   - 从 GitHub Releases 读取最新版本
   - 一键升级：优先从 Release 附件下载 zip 压缩包并解压，
     写入用户授权过的扩展文件夹，再由页面重载扩展
   - 旧版本未上传 zip 附件时，回退到 Git Tree + raw 文件下载
   - 扩展本身没有修改安装目录的权限，所以首次升级需要用户在
     文件选择器里选择一次 My Tab 扩展所在文件夹（浏览器安全限制）
   ============================================================ */
(function (global) {
  "use strict";

  const REPO = "anthonyzhao-4926/my_tab";
  const API_BASE = "https://api.github.com/repos/" + REPO;
  const RAW_BASE = "https://raw.githubusercontent.com/" + REPO;
  const RELEASES_PAGE = "https://github.com/" + REPO + "/releases";
  const RELEASES_FEED = "https://github.com/" + REPO + "/releases.atom";
  const DOWNLOAD_BASE = "https://github.com/" + REPO + "/releases/download/";

  const CHECK_TIMEOUT_MS = 10000;
  const DOWNLOAD_TIMEOUT_MS = 30000;
  const ASSET_TIMEOUT_MS = 60000;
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
      const retryAfter = Number(res.headers.get("retry-after"));
      if (res.headers.get("x-ratelimit-remaining") === "0" ||
        (Number.isFinite(retryAfter) && retryAfter > 0)) {
        throw new Error(rateLimitMessage(res));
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

  function rateLimitMessage(res) {
    const p = n => String(n).padStart(2, "0");
    const retryAfter = Number(res.headers.get("retry-after"));
    let waitSec = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 0;
    if (!waitSec) {
      const reset = Number(res.headers.get("x-ratelimit-reset"));
      if (Number.isFinite(reset) && reset > 0) {
        waitSec = Math.max(0, Math.ceil(reset - Date.now() / 1000));
      }
    }
    if (!waitSec) return "GitHub 接口请求过于频繁，请稍后再试";
    const at = new Date(Date.now() + waitSec * 1000);
    const now = new Date();
    const sameDay = at.getFullYear() === now.getFullYear() &&
      at.getMonth() === now.getMonth() && at.getDate() === now.getDate();
    const clock = p(at.getHours()) + ":" + p(at.getMinutes());
    const when = sameDay ? clock : (at.getMonth() + 1) + "月" + at.getDate() + "日 " + clock;
    const span = waitSec < 60 ? `约 ${waitSec} 秒后` : `约 ${Math.ceil(waitSec / 60)} 分钟后`;
    return `GitHub 接口请求过于频繁，预计 ${when} 恢复（${span}）`;
  }

  /* GitHub Releases Atom 流不占用 REST API 配额，优先用它检查版本 */
  function parseReleasesFeed(xmlText) {
    if (typeof DOMParser !== "function") throw new Error("当前环境无法解析版本信息");
    const doc = new DOMParser().parseFromString(xmlText, "application/xml");
    if (doc.getElementsByTagName("parsererror").length) {
      throw new Error("版本信息解析失败");
    }
    const entries = Array.from(doc.getElementsByTagName("entry"));
    const releases = [];
    entries.forEach(entry => {
      const titleEl = entry.getElementsByTagName("title")[0];
      const tag = String(titleEl && titleEl.textContent || "").trim();
      const version = tag.replace(/^v/i, "");
      if (!tag || !parseVersion(version)) return;

      let url = "";
      const links = entry.getElementsByTagName("link");
      for (let i = 0; i < links.length; i++) {
        const link = links[i];
        if (link.getAttribute("rel") === "alternate" && link.getAttribute("href")) {
          url = link.getAttribute("href");
          break;
        }
      }
      if (!url && links.length) url = links[0].getAttribute("href") || "";

      const updatedEl = entry.getElementsByTagName("updated")[0];
      const contentEl = entry.getElementsByTagName("content")[0];
      releases.push({
        version,
        tag,
        url: url || (RELEASES_PAGE + "/tag/" + encodeURIComponent(tag)),
        publishedAt: String(updatedEl && updatedEl.textContent || "").trim(),
        notes: contentEl ? String(contentEl.textContent || "") : "",
        assetName: ""
      });
    });
    if (!releases.length) throw new Error("还没有可用的发布版本");
    releases.sort((a, b) => compareVersions(b.version, a.version));
    return releases[0];
  }

  async function latestFromFeed() {
    const res = await fetchWithTimeout(RELEASES_FEED, {
      headers: { Accept: "application/atom+xml, application/xml;q=0.9, */*;q=0.5" }
    }, CHECK_TIMEOUT_MS);
    if (res.status === 403 || res.status === 429) {
      const retryAfter = Number(res.headers.get("retry-after"));
      if (res.headers.get("x-ratelimit-remaining") === "0" ||
        (Number.isFinite(retryAfter) && retryAfter > 0)) {
        throw new Error(rateLimitMessage(res));
      }
    }
    if (!res.ok) throw new Error("版本服务返回 " + res.status);
    return parseReleasesFeed(await res.text());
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

  async function checkLatestViaApi() {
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
        notes: data.body || "",
        assetName: (findZipAsset(data, rawTag, version) || {}).name || ""
      };
    } catch (err) {
      if (err && err.status === 404) return latestFromTags();
      throw err;
    }
  }

  async function checkLatest() {
    try {
      return await latestFromFeed();
    } catch (feedErr) {
      /* Atom 流异常时再回退到 GitHub REST API（会占用匿名 API 配额） */
      try {
        return await checkLatestViaApi();
      } catch (apiErr) {
        throw apiErr || feedErr;
      }
    }
  }

  /* ---------------- Release 压缩包 ---------------- */
  async function getReleaseByTag(tag) {
    return requestJSON(API_BASE + "/releases/tags/" + encodeURIComponent(tag));
  }

  function directZipNames(tag, version) {
    const names = [];
    const add = name => {
      if (name && !names.includes(name)) names.push(name);
    };
    if (tag) add("my_tab-" + tag + ".zip");
    if (version) {
      add("my_tab-v" + version + ".zip");
      add("my_tab-" + version + ".zip");
    }
    return names;
  }

  /* 按 Release 附件命名约定直接尝试下载地址，避免额外消耗 API 配额 */
  async function findDirectZipAsset(tag, version) {
    if (!tag) return null;
    for (const name of directZipNames(tag, version)) {
      const url = DOWNLOAD_BASE + encodeURIComponent(tag) + "/" + encodeURIComponent(name);
      try {
        const res = await fetchWithTimeout(url, { method: "HEAD" }, CHECK_TIMEOUT_MS);
        if (res.ok) {
          return {
            name,
            browser_download_url: url,
            size: Number(res.headers.get("content-length")) || 0
          };
        }
      } catch (e) { /* 尝试下一个候选文件名 */ }
    }
    return null;
  }

  function findZipAsset(release, tag, version) {
    const assets = release && Array.isArray(release.assets) ? release.assets : [];
    const zips = assets.filter(a => a && a.name && /\.zip$/i.test(a.name) && a.browser_download_url);
    if (!zips.length) return null;
    const lowered = zips.map(asset => ({ asset, name: asset.name.toLowerCase() }));
    const candidates = [];
    if (tag) candidates.push(("my_tab-" + tag + ".zip").toLowerCase());
    if (version) {
      candidates.push(("my_tab-v" + version + ".zip").toLowerCase());
      candidates.push(("my_tab-" + version + ".zip").toLowerCase());
    }
    for (const candidate of candidates) {
      const hit = lowered.find(item => item.name === candidate);
      if (hit) return hit.asset;
    }
    return zips.find(a =>
      (tag && a.name.includes(tag)) || (version && a.name.includes(version))
    ) || zips[0];
  }

  function concatChunks(chunks, total) {
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  }

  async function downloadAsset(asset, onProgress) {
    const res = await fetchWithTimeout(asset.browser_download_url, {
      headers: { Accept: "application/octet-stream" }
    }, ASSET_TIMEOUT_MS);
    if (!res.ok) throw new Error("下载更新包失败（" + res.status + "）");
    const expected = Number(asset.size) || Number(res.headers.get("content-length")) || 0;
    let data;
    if (res.body && typeof res.body.getReader === "function") {
      const reader = res.body.getReader();
      const chunks = [];
      let received = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.length) {
          chunks.push(value);
          received += value.length;
          if (onProgress) onProgress(received, expected);
        }
      }
      data = concatChunks(chunks, received);
    } else {
      data = new Uint8Array(await res.arrayBuffer());
      if (onProgress) onProgress(data.length, expected || data.length);
    }
    if (expected && data.length !== expected) {
      throw new Error("更新包大小不一致，下载可能不完整，请重试");
    }
    return data;
  }

  function findZipEocd(bytes) {
    const min = Math.max(0, bytes.length - 65557);
    for (let i = bytes.length - 22; i >= min; i--) {
      if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b &&
        bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) return i;
    }
    throw new Error("更新包不是有效的 zip 文件，已停止升级");
  }

  function readZipEntries(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const eocd = findZipEocd(bytes);
    const disk = view.getUint16(eocd + 4, true);
    const cdDisk = view.getUint16(eocd + 6, true);
    const count = view.getUint16(eocd + 10, true);
    const cdSize = view.getUint32(eocd + 12, true);
    const cdOffset = view.getUint32(eocd + 16, true);
    if (disk !== 0 || cdDisk !== 0) throw new Error("不支持分卷 zip 更新包");
    if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      throw new Error("暂不支持 ZIP64 格式的更新包");
    }
    if (cdOffset + cdSize > bytes.length) throw new Error("更新包已损坏，已停止升级");
    const decoder = new TextDecoder("utf-8");
    const entries = [];
    let pos = cdOffset;
    for (let i = 0; i < count; i++) {
      if (pos + 46 > bytes.length || view.getUint32(pos, true) !== 0x02014b50) {
        throw new Error("更新包目录损坏，已停止升级");
      }
      const flags = view.getUint16(pos + 8, true);
      const method = view.getUint16(pos + 10, true);
      const compSize = view.getUint32(pos + 20, true);
      const uncompSize = view.getUint32(pos + 24, true);
      const nameLen = view.getUint16(pos + 28, true);
      const extraLen = view.getUint16(pos + 30, true);
      const commentLen = view.getUint16(pos + 32, true);
      const offset = view.getUint32(pos + 42, true);
      if (pos + 46 + nameLen > bytes.length) throw new Error("更新包目录损坏，已停止升级");
      const name = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
      entries.push({ name, flags, method, compSize, uncompSize, offset });
      pos += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  }

  function readZipEntryData(bytes, entry) {
    if (entry.flags & 0x1) throw new Error("更新包包含加密文件，已停止升级");
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (entry.offset + 30 > bytes.length || view.getUint32(entry.offset, true) !== 0x04034b50) {
      throw new Error("更新包文件头损坏，已停止升级");
    }
    const nameLen = view.getUint16(entry.offset + 26, true);
    const extraLen = view.getUint16(entry.offset + 28, true);
    const start = entry.offset + 30 + nameLen + extraLen;
    const end = start + entry.compSize;
    if (end > bytes.length) throw new Error("更新包内容不完整，已停止升级");
    return bytes.subarray(start, end);
  }

  async function inflateRaw(data) {
    if (typeof DecompressionStream !== "function") {
      throw new Error("当前浏览器不支持解压更新包，请升级到 Chrome 103+ 或前往 GitHub 手动更新");
    }
    let stream;
    try {
      stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    } catch (e) {
      throw new Error("当前浏览器不支持解压更新包，请升级到 Chrome 103+ 或前往 GitHub 手动更新");
    }
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function extractZipFiles(zipBytes, onProgress) {
    const entries = readZipEntries(zipBytes);
    const selected = [];
    let totalUncomp = 0;
    for (const entry of entries) {
      const name = String(entry.name || "").replace(/\\/g, "/").replace(/^\.\//, "");
      if (!name || name.endsWith("/")) continue;
      if (skipPath(name)) continue;
      totalUncomp += entry.uncompSize || 0;
      if (totalUncomp > 50 * 1024 * 1024) throw new Error("更新包解压后体积过大，已停止升级");
      selected.push(Object.assign({}, entry, { path: name }));
    }
    if (!selected.length) throw new Error("更新包中没有可更新的文件");
    const files = [];
    for (let i = 0; i < selected.length; i++) {
      const entry = selected[i];
      const raw = readZipEntryData(zipBytes, entry);
      let data;
      if (entry.method === 0) data = raw;
      else if (entry.method === 8) data = await inflateRaw(raw);
      else throw new Error("更新包使用了不支持的压缩方式（" + entry.method + "）");
      if (entry.uncompSize && data.length !== entry.uncompSize) {
        throw new Error("解压 " + entry.path + " 失败，更新包可能已损坏");
      }
      files.push({ path: entry.path, data });
      if (onProgress) onProgress(i + 1, selected.length, entry.path);
    }
    return files;
  }

  /* ---------------- 旧版回退：下载版本文件 ---------------- */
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

  /* 是否已经记住扩展目录：只检查本地句柄与目录有效性，不触发系统选择器 */
  async function hasSavedDir() {
    const handle = await idbGet(DIR_KEY).catch(() => null);
    if (!handle) return false;
    try {
      if (!(await isMyTabDir(handle))) return false;
      if (typeof handle.queryPermission === "function") {
        const perm = await handle.queryPermission({ mode: "readwrite" });
        /* prompt 仍可在升级点击时申请授权，不需要重新选择路径 */
        return perm === "granted" || perm === "prompt";
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  async function chooseDir() {
    try {
      return await pickDirHandle();
    } catch (err) {
      if (err && err.name === "SecurityError") {
        const e = new Error("未能获得扩展文件夹的访问授权，请重试");
        e.code = "SECURITY";
        throw e;
      }
      throw normalizeUpgradeError(err);
    }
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
      say("正在读取新版本信息…", "busy");
      let zipAsset = await findDirectZipAsset(tag, version);
      if (!zipAsset) {
        let release = null;
        try {
          release = await getReleaseByTag(tag);
        } catch (err) {
          if (!err || err.status !== 404) throw err;
        }
        zipAsset = findZipAsset(release, tag, version);
      }
      let files;
      if (zipAsset) {
        say("正在从 Release 下载压缩包…", "busy");
        let lastPct = -1;
        const zipBytes = await downloadAsset(zipAsset, (received, total) => {
          if (!total) return;
          const pct = Math.min(100, Math.round(received / total * 100));
          if (pct !== lastPct) {
            lastPct = pct;
            say("正在从 Release 下载压缩包 " + pct + "%…", "busy");
          }
        });
        say("正在解压更新包…", "busy");
        files = await extractZipFiles(zipBytes);
      } else {
        say("该版本未提供 zip 附件，正在读取版本文件…", "busy");
        files = await fetchReleaseFiles(tag, (done, total) => {
          say("正在下载新版本文件 " + done + "/" + total + "…", "busy");
        });
      }
      const manifest = findManifest(files);
      if (version && compareVersions(manifest.version, version) !== 0) {
        throw new Error("下载的版本（v" + manifest.version + "）与目标版本（v" + version + "）不一致，已停止升级");
      }
      say("正在写入扩展文件…", "busy");
      await writeFiles(handle, files, (done, total) => {
        say("正在写入扩展文件 " + done + "/" + total + "…", "busy");
      });
      return {
        version: manifest.version,
        files: files.length,
        source: zipAsset ? "release" : "raw"
      };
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
    hasSavedDir,
    chooseDir,
    upgrade,
    reloadExtension
  };
})(typeof window !== "undefined" ? window : globalThis);
