/* ============================================================
   background.js · Service Worker
   - 工具栏图标默认打开快捷收藏弹窗（popup.html）
   - 未配置弹窗时的回退：点击扩展图标打开新标签页
   - 首次安装时写入默认数据结构版本，便于后续迁移
   ============================================================ */

const NEWTAB_URL = "newtab.html";

/* 仅在未配置 default_popup 时触发；当前由 popup.html 接管工具栏点击 */
chrome.action.onClicked.addListener(async () => {
  try {
    await chrome.tabs.create({ url: chrome.runtime.getURL(NEWTAB_URL) });
  } catch (e) {
    console.error("[My Tab] 打开新标签页失败", e);
  }
});

/* 快捷收藏成功后：在工具栏图标上短暂显示绿色 ✓ 角标 */
let savedBadgeTimer = null;

function showSavedBadge() {
  try {
    chrome.action.setBadgeBackgroundColor({ color: "#1f8a5b" });
    if (typeof chrome.action.setBadgeTextColor === "function") {
      chrome.action.setBadgeTextColor({ color: "#ffffff" });
    }
    chrome.action.setBadgeText({ text: "✓" });
  } catch (e) {
    console.error("[My Tab] 显示收藏角标失败", e);
  }
  clearTimeout(savedBadgeTimer);
  savedBadgeTimer = setTimeout(() => {
    savedBadgeTimer = null;
    try { chrome.action.setBadgeText({ text: "" }); } catch (e) { }
  }, 1500);
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === "mytab:quick-saved") {
    showSavedBadge();
    if (typeof sendResponse === "function") sendResponse({ ok: true });
    return false;
  }
});

/* 安装 / 升级：仅打日志，实际数据迁移在页面侧完成 */
chrome.runtime.onInstalled.addListener(details => {
  console.log("[My Tab] installed:", details.reason);
});
