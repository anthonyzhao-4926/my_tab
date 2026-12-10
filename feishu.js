/* ============================================================
   feishu.js · 飞书文档同步
   - 认证：用 app_id + app_secret 换 tenant_access_token（机器人）
   - 配置保存在 chrome.storage（key: mytab.feishu.v1）
   - 文档块读写：
       GET   /open-apis/docx/v1/documents/:document_id/blocks/:block_id
       PATCH /open-apis/docx/v1/documents/:document_id/blocks/:block_id
     写入统一使用 update_text_elements
     仅支持代码块（block_type 14）：读取与写入前都会校验块类型，
     其他类型一律拒绝
   ============================================================ */
(function () {
  const KEY = "mytab.feishu.v1";
  const BASE = "https://open.feishu.cn/open-apis";
  const DOCX = BASE + "/docx/v1";

  /* 本项目只支持代码块（docx block_type 14）作为数据块 */
  const SUPPORTED_BLOCK_TYPE = 14;

  const BLOCK_TYPES = {
    1: "页面", 2: "文本", 3: "一级标题", 4: "二级标题", 5: "三级标题",
    6: "四级标题", 7: "五级标题", 8: "六级标题", 9: "七级标题",
    10: "八级标题", 11: "九级标题", 12: "无序列表", 13: "有序列表",
    14: "代码块", 15: "引用", 17: "待办", 19: "高亮块", 22: "分割线",
    27: "图片", 31: "表格"
  };

  /* 各类型块存放 elements 的字段名（代码块为 code） */
  const ELEMENT_FIELDS = [
    "text", "heading1", "heading2", "heading3", "heading4", "heading5",
    "heading6", "heading7", "heading8", "heading9",
    "bullet", "ordered", "code", "quote", "todo"
  ];

  function normalizeConfig(cfg) {
    cfg = cfg || {};
    return {
      appId: String(cfg.appId || "").trim(),
      appSecret: String(cfg.appSecret || "").trim(),
      documentId: String(cfg.documentId || "").trim(),
      blockId: String(cfg.blockId || "").trim()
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
  /* 统一请求：返回 data 字段，失败抛出带 code / status / logId 的错误 */
  async function request(path, opts) {
    opts = opts || {};
    let res;
    try {
      res = await fetch(DOCX + path, {
        method: opts.method || "GET",
        headers: {
          Authorization: "Bearer " + opts.token,
          "Content-Type": "application/json; charset=utf-8"
        },
        body: opts.body ? JSON.stringify(opts.body) : undefined
      });
    } catch (e) {
      throw new Error("网络请求失败，请检查网络后重试");
    }

    let data = null;
    try { data = await res.json(); } catch (e) { /* 非 JSON 响应 */ }

    if (!res.ok || !data || data.code !== 0) {
      const desc = data && data.error && data.error.helps &&
        data.error.helps[0] && data.error.helps[0].description;
      const err = new Error((data && data.msg) || desc || ("HTTP " + res.status));
      err.code = data ? data.code : undefined;
      err.status = res.status;
      err.logId = data && data.error ? data.error.log_id : "";
      throw err;
    }
    return data.data || {};
  }

  function assertReady(cfg, needBlock) {
    if (!cfg.documentId) throw new Error("请先填写 document_id");
    if (needBlock && !cfg.blockId) throw new Error("请先填写 block_id");
  }

  function docPath(cfg) {
    return "/documents/" + encodeURIComponent(cfg.documentId);
  }

  function blockPath(cfg) {
    return docPath(cfg) + "/blocks/" + encodeURIComponent(cfg.blockId);
  }

  function blockTypeName(type) {
    return BLOCK_TYPES[type] || ("未知类型 " + type);
  }

  /* 只允许操作代码块，其他块类型直接报错 */
  function assertCodeBlock(block) {
    if (!block) throw new Error("未找到飞书块，请检查 block_id");
    if (block.block_type !== SUPPORTED_BLOCK_TYPE) {
      throw new Error(`飞书块仅支持代码块，当前块类型为「${blockTypeName(block.block_type)}」，请改用代码块`);
    }
  }

  /* 从块数据中提取纯文本（代码块取 code 字段） */
  function blockText(block) {
    if (!block) return "";
    for (const key of ELEMENT_FIELDS) {
      const v = block[key];
      if (v && Array.isArray(v.elements)) {
        return v.elements.map(e => (e.text_run && e.text_run.content) || "").join("");
      }
    }
    return "";
  }

  /* ---------------- 读写 ---------------- */
  async function getDocument(cfg) {
    cfg = normalizeConfig(cfg);
    assertReady(cfg, false);
    const token = await authToken(cfg);
    const data = await request(docPath(cfg), { token });
    return data.document || null;
  }

  async function getBlock(cfg) {
    cfg = normalizeConfig(cfg);
    assertReady(cfg, true);
    const token = await authToken(cfg);
    const data = await request(blockPath(cfg), { token });
    const block = data.block || null;
    assertCodeBlock(block);
    return block;
  }

  /* 读取块并返回纯文本内容 */
  async function readBlockText(cfg) {
    const block = await getBlock(cfg);
    return { block, text: blockText(block) };
  }

  /* 用纯文本整体替换块内容（update_text_elements） */
  async function writeText(cfg, content) {
    cfg = normalizeConfig(cfg);
    assertReady(cfg, true);

    const text = String(content == null ? "" : content);
    if (!text.trim()) throw new Error("写入内容不能为空");

    const token = await authToken(cfg);

    /* getBlock 内部会校验目标块必须是代码块 */
    await getBlock(cfg);

    const data = await request(blockPath(cfg) + "?document_revision_id=-1", {
      method: "PATCH",
      token,
      body: {
        update_text_elements: {
          elements: [{ text_run: { content: text } }]
        }
      }
    });

    return {
      block: data.block || null,
      revisionId: data.document_revision_id
    };
  }

  /* ---------------- 文档链接 / 代码块管理 ---------------- */
  /* 接受任意飞书域名下的 /docx/<document_id> 链接（可带查询串 / 锚点） */
  const DOC_LINK_RE = /^https:\/\/[^\/\s]+\/docx\/([A-Za-z0-9_-]+)\/?(?:[?#].*)?$/i;

  function parseDocLink(link) {
    const m = String(link || "").trim().match(DOC_LINK_RE);
    return m ? m[1] : "";
  }

  /* 获取文档所有块（自动翻页） */
  async function listBlocks(cfg) {
    cfg = normalizeConfig(cfg);
    assertReady(cfg, false);
    const token = await authToken(cfg);
    const items = [];
    let pageToken = "";

    for (let page = 0; page < 20; page++) {
      const qs = new URLSearchParams({
        page_size: "500",
        document_revision_id: "-1"
      });
      if (pageToken) qs.set("page_token", pageToken);
      const data = await request(docPath(cfg) + "/blocks?" + qs.toString(), { token });
      (data.items || []).forEach(b => { if (b) items.push(b); });
      if (!data.has_more || !data.page_token) break;
      pageToken = data.page_token;
    }
    return items;
  }

  /* 文档里的所有代码块 + 内容预览；isData 表示块里已经是 My Tab JSON */
  async function listCodeBlocks(cfg) {
    const blocks = await listBlocks(cfg);
    return blocks
      .filter(b => b && b.block_type === SUPPORTED_BLOCK_TYPE)
      .map(b => {
        const text = blockText(b);
        let isData = false;
        try {
          const parsed = JSON.parse(text);
          isData = !!(parsed && Array.isArray(parsed.categories));
        } catch (e) { /* 不是 JSON，按普通代码块处理 */ }
        return { id: b.block_id, text, isData, block: b };
      });
  }

  /* 在文档末尾新建一个空的代码块作为数据块 */
  async function createCodeBlock(cfg) {
    cfg = normalizeConfig(cfg);
    assertReady(cfg, false);
    const token = await authToken(cfg);

    /* 对文档根节点创建子块时，父块 id 用 document_id */
    const data = await request(
      docPath(cfg) + "/blocks/" + encodeURIComponent(cfg.documentId) + "/children?document_revision_id=-1",
      {
        method: "POST",
        token,
        body: {
          children: [{
            block_type: SUPPORTED_BLOCK_TYPE,
            code: {
              style: { language: 1 },
              elements: [{ text_run: { content: " " } }]
            }
          }]
        }
      }
    );

    const created = (data.children || []).find(b => b && b.block_type === SUPPORTED_BLOCK_TYPE)
      || (data.children || [])[0];
    if (!created || !created.block_id) {
      throw new Error("创建代码块失败：接口没有返回 block_id");
    }
    return created;
  }

  window.Feishu = {
    KEY, load, save,
    getDocument, getBlock, readBlockText, writeText,
    parseDocLink, listBlocks, listCodeBlocks, createCodeBlock,
    blockText, blockTypeName
  };
})();
