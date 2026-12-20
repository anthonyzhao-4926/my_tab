/* ============================================================
   feishu.js · 飞书文档同步（JSON 文件）
   - 认证：用 app_id + app_secret 换 tenant_access_token（机器人）
   - 配置保存在 chrome.storage（key: mytab.feishu.v1）
   - 数据放在文档里的文件块中，文件名固定为 my-tab-data.json；
     文档内有多个同名文件时，取文档顺序里的最后一个
   - 文件块不能原地修改，所以同步时需要：
       下载远端 JSON → 合并 → 上传新的 JSON 文件 → 删除旧的 JSON 文件块
   - 上传一个文件块分三步：
       POST  .../blocks/:parent/children   创建空文件块（接口返回 View 块 + File 块）
       POST  /drive/v1/medias/upload_all    上传素材（parent_node 用 File 块 ID）
       PATCH .../blocks/:file_block_id      用 replace_file 绑定素材
   ============================================================ */
(function () {
  const KEY = "mytab.feishu.v1";
  const BASE = "https://open.feishu.cn/open-apis";
  const DOCX = BASE + "/docx/v1";
  const DRIVE = BASE + "/drive/v1";
  const DATA_FILE_NAME = "my-tab-data.json";
  /* 同步数据只需要这三个飞书应用权限 */
  const AUTH_SCOPES = ["docx:document:write_only", "docs:doc", "docx:document:readonly"];

  /* 文件块（23）不能独立存在，外面会包一层视图块（33） */
  const FILE_BLOCK_TYPE = 23;
  const VIEW_BLOCK_TYPE = 33;

  const BLOCK_TYPES = {
    1: "页面", 2: "文本", 3: "一级标题", 4: "二级标题", 5: "三级标题",
    6: "四级标题", 7: "五级标题", 8: "六级标题", 9: "七级标题",
    10: "八级标题", 11: "九级标题", 12: "无序列表", 13: "有序列表",
    14: "代码块", 15: "引用", 17: "待办", 19: "高亮块", 22: "分割线",
    23: "文件", 27: "图片", 31: "表格", 33: "视图"
  };

  function normalizeConfig(cfg) {
    cfg = cfg || {};
    return {
      appId: String(cfg.appId || "").trim(),
      appSecret: String(cfg.appSecret || "").trim(),
      documentId: String(cfg.documentId || "").trim()
    };
  }

  function load() {
    try {
      const raw = (typeof Bridge !== "undefined")
        ? Bridge.get(KEY)
        : localStorage.getItem(KEY);
      return normalizeConfig(raw ? JSON.parse(raw) : null);
    } catch (e) {
      return normalizeConfig(null);
    }
  }

  function save(cfg) {
    const json = JSON.stringify(normalizeConfig(cfg));
    try {
      if (typeof Bridge !== "undefined") Bridge.set(KEY, json);
      else localStorage.setItem(KEY, json);
    } catch (e) { /* 忽略 */ }
    return Promise.resolve();
  }

  /* ---------------- 认证 ---------------- */
  /* tenant_access_token 有效期 7200s，提前 5 分钟刷新；只缓存在内存里 */
  let tenantCache = null;

  async function fetchTenantToken(appId, appSecret) {
    let res, data;
    try {
      res = await fetch(BASE + "/auth/v3/tenant_access_token/internal", {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify({ app_id: appId, app_secret: appSecret })
      });
      data = await res.json();
    } catch (e) {
      throw new Error("获取 tenant_access_token 失败，请检查网络");
    }
    if (!res.ok || !data || data.code !== 0 || !data.tenant_access_token) {
      const err = new Error((data && data.msg) || ("HTTP " + res.status));
      err.code = data ? data.code : undefined;
      err.helpLinks = extractHelpLinks(data);
      throw err;
    }
    return { token: data.tenant_access_token, expire: data.expire || 7200 };
  }

  async function authToken(cfg) {
    if (!cfg.appId || !cfg.appSecret) throw new Error("请先填写 App ID 与 App Secret");
    if (tenantCache && tenantCache.appId === cfg.appId &&
        Date.now() < tenantCache.expireAt - 5 * 60 * 1000) {
      return tenantCache.token;
    }
    const got = await fetchTenantToken(cfg.appId, cfg.appSecret);
    tenantCache = {
      appId: cfg.appId,
      token: got.token,
      expireAt: Date.now() + got.expire * 1000
    };
    return tenantCache.token;
  }

  /* ---------------- 请求 ---------------- */
  /* 飞书错误里的 error.helps / 错误文本可能带权限申请或帮助链接。
     统一提取成 { url, description }，交给界面渲染成可点击按钮。 */
  function extractHelpLinks(data) {
    const links = [];
    const seen = new Set();
    const add = (rawUrl, description) => {
      const url = String(rawUrl || "").trim();
      if (!url || seen.has(url)) return;
      try {
        const parsed = new URL(url);
        if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return;
      } catch (e) { return; }
      seen.add(url);
      links.push({ url, description: String(description || "").trim() });
    };

    const helps = data && data.error && data.error.helps;
    if (Array.isArray(helps)) {
      helps.forEach(h => {
        if (typeof h === "string") add(h, "");
        else if (h) add(h.url, h.description);
      });
    }

    const text = [data && data.msg, data && data.error && data.error.message]
      .filter(Boolean).join("\n");
    const re = /https?:\/\/[^\s"'<>]+/g;
    let m;
    while ((m = re.exec(text))) {
      add(m[0].replace(/[.,;!?，。；！？)）]+$/, ""), "");
    }
    return links;
  }

  function apiError(res, data) {
    const desc = data && data.error && data.error.helps &&
      data.error.helps[0] && data.error.helps[0].description;
    const err = new Error((data && data.msg) || desc || ("HTTP " + res.status));
    err.code = data ? data.code : undefined;
    err.status = res.status;
    err.logId = data && data.error ? data.error.log_id : "";
    err.helpLinks = extractHelpLinks(data);
    return err;
  }

  /* 统一请求：返回 data 字段，失败抛出带 code / status / logId 的错误。
     opts.form 存在时按 multipart/form-data 发送（浏览器自动带 boundary）。 */
  async function requestBase(base, path, opts) {
    opts = opts || {};
    const headers = { Authorization: "Bearer " + opts.token };
    let body;
    if (opts.form) {
      body = opts.form;
    } else if (opts.body !== undefined) {
      headers["Content-Type"] = "application/json; charset=utf-8";
      body = JSON.stringify(opts.body);
    }

    let res;
    try {
      res = await fetch(base + path, { method: opts.method || "GET", headers, body });
    } catch (e) {
      throw new Error("网络请求失败，请检查网络后重试");
    }

    let data = null;
    try { data = await res.json(); } catch (e) { /* 非 JSON 响应 */ }

    if (!res.ok || !data || data.code !== 0) {
      throw apiError(res, data);
    }
    return data.data || {};
  }

  function request(path, opts) { return requestBase(DOCX, path, opts); }
  function driveRequest(path, opts) { return requestBase(DRIVE, path, opts); }

  function assertReady(cfg, needDocument) {
    if (needDocument !== false && !cfg.documentId) throw new Error("请先填写 document_id");
  }

  function docPath(cfg) {
    return "/documents/" + encodeURIComponent(cfg.documentId);
  }

  function blockPath(cfg, blockId) {
    return docPath(cfg) + "/blocks/" + encodeURIComponent(blockId);
  }

  function blockTypeName(type) {
    return BLOCK_TYPES[type] || ("未知类型 " + type);
  }

  /* ---------------- 文档链接 / 文件块 ---------------- */
  /* 接受任意飞书域名下的 /docx/<document_id> 链接（可带查询串 / 锚点） */
  const DOC_LINK_RE = /^https:\/\/[^\/\s]+\/docx\/([A-Za-z0-9_-]+)\/?(?:[?#].*)?$/i;

  function parseDocLink(link) {
    const m = String(link || "").trim().match(DOC_LINK_RE);
    return m ? m[1] : "";
  }

  /* 拼飞书应用的权限申请页链接（tenant_access_token 对应 token_type=tenant） */
  function buildAuthUrl(appId) {
    const id = String(appId || "").trim();
    if (!id) return "";
    return "https://open.feishu.cn/app/" + encodeURIComponent(id) + "/auth?q=" +
      AUTH_SCOPES.join(",") + "&op_from=openapi&token_type=tenant";
  }

  /* 获取文档所有块（自动翻页）；返回顺序就是文档的先序顺序 */
  async function listBlocks(cfg) {
    cfg = normalizeConfig(cfg);
    assertReady(cfg, true);
    const token = await authToken(cfg);
    const items = [];
    let pageToken = "";

    for (let page = 0; page < 200; page++) {
      const qs = new URLSearchParams({
        page_size: "500",
        document_revision_id: "-1"
      });
      if (pageToken) qs.set("page_token", pageToken);
      const data = await request(docPath(cfg) + "/blocks?" + qs.toString(), { token });
      (data.items || []).forEach(b => { if (b) items.push(b); });
      if (!data.has_more || !data.page_token) return items;
      pageToken = data.page_token;
    }
    throw new Error("文档块数量过多，无法遍历全部 my-tab-data.json 文件");
  }

  function isDataFileBlock(block) {
    return !!block && block.block_type === FILE_BLOCK_TYPE &&
      !!block.file && block.file.name === DATA_FILE_NAME;
  }

  function dataFileEntry(block, blocksById) {
    const parent = blocksById.get(block.parent_id);
    return {
      id: block.block_id,
      name: DATA_FILE_NAME,
      token: String((block.file && block.file.token) || ""),
      block,
      viewBlock: parent && parent.block_type === VIEW_BLOCK_TYPE ? parent : null
    };
  }

  /* 找文档里所有名为 my-tab-data.json 的文件块 */
  async function listDataFiles(cfg) {
    const blocks = await listBlocks(cfg);
    const byId = new Map(blocks.map(b => [b.block_id, b]));
    return blocks.filter(isDataFileBlock).map(b => dataFileEntry(b, byId));
  }

  /* 同名文件可能有多个：取文档顺序中的最后一个 */
  async function findDataFile(cfg) {
    const files = await listDataFiles(cfg);
    return {
      count: files.length,
      file: files.length ? files[files.length - 1] : null
    };
  }

  /* ---------------- 读写 ---------------- */
  /* 下载文件块的素材内容，返回原始文本 */
  async function readDataFile(cfg, file) {
    cfg = normalizeConfig(cfg);
    assertReady(cfg, true);
    const token = typeof file === "string"
      ? file
      : (file && (file.token || (file.block && file.block.file && file.block.file.token)));
    if (!token) throw new Error("my-tab-data.json 还没有上传内容");

    const tenantToken = await authToken(cfg);
    let res;
    try {
      res = await fetch(DRIVE + "/medias/" + encodeURIComponent(token) + "/download", {
        method: "GET",
        headers: { Authorization: "Bearer " + tenantToken }
      });
    } catch (e) {
      throw new Error("下载 my-tab-data.json 失败，请检查网络");
    }

    if (!res.ok) {
      let data = null, text = "";
      try {
        text = await res.text();
        data = text ? JSON.parse(text) : null;
      } catch (e) { /* 非 JSON 错误响应 */ }
      if (data) throw apiError(res, data);
      throw new Error("下载 my-tab-data.json 失败：" + (text ? text.slice(0, 200) : ("HTTP " + res.status)));
    }
    return res.text();
  }

  /* 在一个块下面删除一个子块（按它当前的索引） */
  async function deleteBlockInSnapshot(cfg, token, blocks, blockId) {
    const block = blocks.find(b => b.block_id === blockId);
    if (!block) return { alreadyGone: true };

    const parent = blocks.find(b => b.block_id === block.parent_id) ||
      blocks.find(b => b.block_id === cfg.documentId);
    if (!parent) throw new Error("找不到要删除文件块的父块，请重试");

    let index = Array.isArray(parent.children) ? parent.children.indexOf(blockId) : -1;
    if (index < 0) {
      /* 兜底：有些响应里父块的 children 可能不完整，用同一父块下的块顺序推算 */
      const siblings = blocks.filter(b => b.parent_id === parent.block_id).map(b => b.block_id);
      index = siblings.indexOf(blockId);
    }
    if (index < 0) throw new Error("找不到要删除文件块在文档中的位置，请重试");

    const data = await request(
      blockPath(cfg, parent.block_id) + "/children/batch_delete?document_revision_id=-1",
      {
        method: "DELETE",
        token,
        body: { start_index: index, end_index: index + 1 }
      }
    );
    return { alreadyGone: false, revisionId: data.document_revision_id, blockId };
  }

  async function deleteBlock(cfg, blockId) {
    cfg = normalizeConfig(cfg);
    assertReady(cfg, true);
    const token = await authToken(cfg);
    const blocks = await listBlocks(cfg);
    return deleteBlockInSnapshot(cfg, token, blocks, blockId);
  }

  /* 删掉一个 my-tab-data.json 文件块（连同它外面的 View 块一起删） */
  async function deleteDataFile(cfg, file) {
    cfg = normalizeConfig(cfg);
    assertReady(cfg, true);
    const blockId = typeof file === "string"
      ? file
      : (file && (file.id || (file.block && file.block.block_id)));
    if (!blockId) throw new Error("缺少要删除的文件块 ID");

    const token = await authToken(cfg);
    const blocks = await listBlocks(cfg);
    const fileBlock = blocks.find(b => b.block_id === blockId);
    if (!fileBlock) return { alreadyGone: true };

    /* 文件块外面还有一层 View 块；要删 View 块，文档里才不留空壳 */
    let topId = fileBlock.block_id;
    if (fileBlock.block_type === FILE_BLOCK_TYPE) {
      const parent = blocks.find(b => b.block_id === fileBlock.parent_id);
      if (parent && parent.block_type === VIEW_BLOCK_TYPE) topId = parent.block_id;
    }
    return deleteBlockInSnapshot(cfg, token, blocks, topId);
  }

  /* 上传一份新的 my-tab-data.json 到文档末尾。
     返回新文件块信息；失败时会尽量删掉刚创建的空文件块。 */
  async function uploadDataFile(cfg, content) {
    cfg = normalizeConfig(cfg);
    assertReady(cfg, true);

    const text = String(content == null ? "" : content);
    if (!text.trim()) throw new Error("写入内容不能为空");

    const token = await authToken(cfg);
    let createdViewId = "";

    try {
      /* 1) 在文档末尾创建空的文件块。接口返回的是包在外面的 View 块，
            真正的 File 块 ID 在 View 块的 children 里。 */
      const createdData = await request(
        blockPath(cfg, cfg.documentId) + "/children?document_revision_id=-1",
        {
          method: "POST",
          token,
          body: {
            children: [{
              block_type: FILE_BLOCK_TYPE,
              file: {}
            }]
          }
        }
      );
      const created = (createdData.children || [])[0];
      if (!created || !created.block_id) {
        throw new Error("创建文件块失败：接口没有返回 block_id");
      }
      createdViewId = created.block_id;
      const nested = (created.children || [])[0];
      const fileBlockId = (typeof nested === "string" && nested) ? nested : created.block_id;

      /* 2) 上传 JSON 素材，parent_node 要是 File 块 ID */
      const blob = new Blob([text], { type: "application/json" });
      const form = new FormData();
      form.append("file_name", DATA_FILE_NAME);
      form.append("parent_type", "docx_file");
      form.append("parent_node", fileBlockId);
      form.append("size", String(blob.size));
      /* 上传到文档素材（docx_file）必须带云文档路由 token */
      form.append("extra", JSON.stringify({ drive_route_token: cfg.documentId }));
      form.append("file", blob, DATA_FILE_NAME);
      const uploaded = await driveRequest("/medias/upload_all", {
        method: "POST",
        token,
        form
      });
      const fileToken = uploaded.file_token;
      if (!fileToken) throw new Error("上传 my-tab-data.json 失败：接口没有返回 file_token");

      /* 3) 把上传好的素材绑定到 File 块 */
      const bound = await request(
        blockPath(cfg, fileBlockId) + "?document_revision_id=-1",
        {
          method: "PATCH",
          token,
          body: { replace_file: { token: fileToken } }
        }
      );

      return {
        blockId: createdViewId,
        fileBlockId,
        fileToken,
        revisionId: bound.document_revision_id
      };
    } catch (err) {
      if (createdViewId) {
        try { await deleteBlock(cfg, createdViewId); } catch (e) { /* 清理失败不盖过原错误 */ }
      }
      throw err;
    }
  }

  window.Feishu = {
    KEY, DATA_FILE_NAME, AUTH_SCOPES,
    load, save,
    parseDocLink, buildAuthUrl, listBlocks, listDataFiles, findDataFile,
    readDataFile, uploadDataFile, deleteDataFile, deleteBlock,
    blockTypeName
  };
})();
