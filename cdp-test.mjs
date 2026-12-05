#!/usr/bin/env node
/* ============================================================
   CDP 测试：用真实 Chrome 验证背景持久化 + 书签导入
   用法: node cdp-test.mjs
   ============================================================ */
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PORT = 9444;
const URL = "http://127.0.0.1:8947/_newtest.html";

const pass = [], fail = [];
const log = (ok, msg, extra) => {
  (ok ? pass : fail).push(msg + (extra ? `  →  ${extra}` : ""));
  console.log((ok ? "PASS " : "FAIL ") + msg + (extra ? `  →  ${extra}` : ""));
};

/* ---------- 启动 Chrome ---------- */
const chrome = spawn(CHROME, [
  "--headless=new",
  `--remote-debugging-port=${PORT}`,
  "--user-data-dir=/tmp/cdp-mytab",
  "--no-sandbox",
  "--disable-gpu",
  "--window-size=1440,1400",
  "about:blank"
], { stdio: "ignore" });

async function waitDevtools() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      if (r.ok) return await r.json();
    } catch (e) {}
    await sleep(250);
  }
  throw new Error("devtools 未就绪");
}

/* ---------- 极简 CDP 客户端 ---------- */
class Cdp {
  constructor(wsUrl) {
    this.id = 0;
    this.pending = new Map();
    this.ws = new WebSocket(wsUrl);
    this.ready = new Promise((res, rej) => {
      this.ws.onopen = res;
      this.ws.onerror = rej;
    });
    this.ws.onmessage = ev => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
      }
    };
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expr, awaitPromise = true) {
    const r = await this.send("Runtime.evaluate", {
      expression: expr,
      awaitPromise,
      returnByValue: true
    });
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description || "eval error");
    }
    return r.result.value;
  }
  close() { try { this.ws.close(); } catch (e) {} }
}

/* ---------- 主流程 ---------- */
(async () => {
  try {
    await waitDevtools();

    // 新开标签页
    const tab = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, {
      method: "PUT"
    })).json();

    const cdp = new Cdp(tab.webSocketDebuggerUrl);
    await cdp.ready;
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");

    await cdp.send("Page.navigate", { url: URL });

    /* 等待测试页面自身输出结果 */
    let result = null;
    for (let i = 0; i < 120; i++) {
      await sleep(250);
      try {
        const r = await cdp.eval(`(() => {
          const el = document.getElementById("log");
          if (!el) return null;
          const lines = [...el.querySelectorAll(".l")].map(n => ({
            cls: n.className.replace("l ","").trim(),
            txt: n.textContent
          }));
          const sum = [...el.querySelectorAll("div")]
            .map(n => n.textContent)
            .find(t => t && t.startsWith("RESULT:"));
          return lines.length ? { lines, sum } : null;
        })()`);
        if (r && r.sum) { result = r; break; }
        if (r && r.lines && r.lines.length > 30) { result = r; break; }
      } catch (e) { /* 页面还没好 */ }
    }

    if (!result) {
      log(false, "测试页面未产出结果（超时）");
    } else {
      result.lines.forEach(l => {
        const ok = l.cls === "p";
        (ok ? pass : fail).push(l.txt);
        console.log((ok ? "PASS " : "FAIL ") + l.txt);
      });
    }

    cdp.close();

    console.log("");
    console.log(`RESULT: ${pass.length} passed, ${fail.length} failed`);
    if (fail.length) {
      process.exitCode = 1;
    }
  } catch (e) {
    console.error("ERR:", e.message);
    process.exitCode = 1;
  } finally {
    chrome.kill();
  }
})();
