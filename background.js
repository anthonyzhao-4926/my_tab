/* ============================================================
   background.js · Service Worker
   - 点击工具栏图标时打开新标签页（带设置入口提示）
   - 首次安装时写入默认数据结构版本，便于后续迁移
   ============================================================ */

const NEWTAB_URL = "newtab.html";

/* 点击扩展图标 -> 开新标签页 */
chrome.action.onClicked.addListener(async () => {
  try {
    await chrome.tabs.create({ url: chrome.runtime.getURL(NEWTAB_URL) });
  } catch (e) {
    console.error("[My Tab] 打开新标签页失败", e);
  }
});

/* 安装 / 升级：仅打日志，实际数据迁移在页面侧完成 */
chrome.runtime.onInstalled.addListener(details => {
  console.log("[My Tab] installed:", details.reason);
});
