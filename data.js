/* ============================================================
   Nest · 共享数据层（示例数据，实际使用时从 storage 读取）
   ============================================================ */
const CATALOG = [
  {
    id: "daily", name: "日常",
    groups: [
      { title: "常用入口", tone: "#3b82f6", links: [
        ["富途牛牛", "行情 · 交易", "#"], ["飞书", "IM · 文档", "#"],
        ["Gmail", "邮件", "#"], ["GitHub", "代码托管", "#"],
        ["Notion", "笔记 · 知识库", "#"], ["Figma", "设计稿", "#"]
      ]},
      { title: "阅读与资讯", tone: "#0891b2", links: [
        ["少数派", "效率文章", "#"], ["Hacker News", "技术社区", "#"],
        ["V2EX", "开发者论坛", "#"], ["Medium", "长文阅读", "#"]
      ]},
      { title: "我的面板", tone: "#2563eb", links: [
        ["今日待办", "3 项未完成", "#"], ["日程安排", "2 个会议", "#"],
        ["书签同步", "上次 10 分钟前", "#"]
      ]},
      { title: "社交", tone: "#8b5cf6", links: [
        ["X / Twitter", "关注信息流", "#"], ["小红书", "生活记录", "#"],
        ["微博", "热点", "#"], ["即刻", "兴趣社区", "#"]
      ]},
      { title: "影音", tone: "#6366f1", links: [
        ["YouTube", "视频", "#"], ["Bilibili", "番剧 · 学习", "#"],
        ["网易云音乐", "歌单", "#"], ["Spotify", "音乐", "#"]
      ]},
      { title: "学习", tone: "#0ea5e9", links: [
        ["Coursera", "在线课程", "#"], ["LeetCode", "算法练习", "#"],
        ["MDN", "前端文档", "#"]
      ]},
      { title: "生活服务", tone: "#3b82f6", links: [
        ["高德地图", "路线规划", "#"], ["大众点评", "找店", "#"],
        ["豆瓣", "书影音", "#"]
      ]}
    ]
  },
  {
    id: "work", name: "工作",
    groups: [
      { title: "富途系统", tone: "#3b82f6", links: [
        ["内部 OA", "审批 · 流程", "#"], ["发布系统", "灰度 · 上线", "#"],
        ["工单中心", "运维请求", "#"], ["权限申请", "系统授权", "#"],
        ["账号管理", "统一登录", "#"]
      ]},
      { title: "测试环境", tone: "#8b5cf6", links: [
        ["测试站", "dev.futunn", "#"], ["灰度环境", "gray.futunn", "#"],
        ["预发布", "staging", "#"], ["Mock 服务", "接口模拟", "#"],
        ["日志检索", "全链路日志", "#"]
      ]},
      { title: "代码与仓库", tone: "#2563eb", links: [
        ["GitLab", "仓库 · MR", "#"], ["Jenkins", "流水线", "#"],
        ["Sentry", "异常监控", "#"], ["Sonar", "代码质量", "#"]
      ]},
      { title: "文档协作", tone: "#0ea5e9", links: [
        ["飞书文档", "团队空间", "#"], ["内部 Wiki", "规范 · 流程", "#"],
        ["API 手册", "接口文档", "#"], ["设计规范", "组件 · 配色", "#"]
      ]},
      { title: "监控告警", tone: "#6366f1", links: [
        ["大盘监控", "核心指标", "#"], ["告警配置", "阈值规则", "#"],
        ["值班表", "on-call", "#"]
      ]},
      { title: "环境配置", tone: "#3b82f6", links: [
        ["配置中心", "开关 · 参数", "#"], ["域名管理", "解析 · 证书", "#"],
        ["VPN 申请", "远程接入", "#"]
      ]},
      { title: "协作沟通", tone: "#2563eb", links: [
        ["飞书群组", "项目群", "#"], ["会议预约", "会议室", "#"],
        ["值班机器人", "通知", "#"]
      ]}
    ]
  },
  {
    id: "data", name: "数据",
    groups: [
      { title: "数据中台", tone: "#2563eb", links: [
        ["数据地图", "资产检索", "#"], ["指标平台", "口径定义", "#"],
        ["血缘查询", "上下游", "#"], ["任务调度", "DAG 编排", "#"],
        ["质量监控", "规则 · 告警", "#"]
      ]},
      { title: "数仓工具", tone: "#3b82f6", links: [
        ["Hive 控制台", "SQL 执行", "#"], ["表元数据", "字段说明", "#"],
        ["分区探查", "数据预览", "#"], ["成本分析", "存储 · 计算", "#"]
      ]},
      { title: "报表订阅", tone: "#0ea5e9", links: [
        ["BI 看板", "核心指标", "#"], ["日报订阅", "每日 09:00", "#"],
        ["异常告警", "阈值规则", "#"]
      ]},
      { title: "实验平台", tone: "#8b5cf6", links: [
        ["AB 实验", "分流配置", "#"], ["实验报告", "显著性", "#"],
        ["流量管理", "层 · 域", "#"]
      ]},
      { title: "用户画像", tone: "#6366f1", links: [
        ["标签管理", "特征定义", "#"], ["人群圈选", "条件组合", "#"],
        ["画像看板", "分布洞察", "#"]
      ]},
      { title: "数据同步", tone: "#3b82f6", links: [
        ["同步任务", "全量 · 增量", "#"], ["数据源", "连接配置", "#"],
        ["同步日志", "失败排查", "#"]
      ]}
    ]
  },
  {
    id: "ads", name: "广告",
    groups: [
      { title: "投放平台", tone: "#6366f1", links: [
        ["TikTok Ads", "广告后台", "#"], ["Facebook Ads", "Meta 广告", "#"],
        ["Google Ads", "搜索 · UAC", "#"], ["ASA", "应用商店广告", "#"]
      ]},
      { title: "素材与监测", tone: "#8b5cf6", links: [
        ["素材库", "图片 · 视频", "#"], ["落地页生成", "模板搭建", "#"],
        ["UTM 构建器", "参数拼接", "#"], ["归因看板", "渠道贡献", "#"]
      ]},
      { title: "效果分析", tone: "#2563eb", links: [
        ["投放日报", "分渠道", "#"], ["ROI 看板", "回收周期", "#"],
        ["受众洞察", "人群画像", "#"]
      ]},
      { title: "素材创意", tone: "#0ea5e9", links: [
        ["图库素材", "版权图", "#"], ["视频剪辑", "在线工具", "#"],
        ["文案库", "历史高转化", "#"]
      ]},
      { title: "渠道对接", tone: "#3b82f6", links: [
        ["回传配置", "Postback", "#"], ["渠道后台", "账户管理", "#"],
        ["预算分配", "分渠道", "#"]
      ]},
      { title: "合规审核", tone: "#6366f1", links: [
        ["素材审核", "规则检查", "#"], ["落地页检查", "合规项", "#"],
        ["资质管理", "证照", "#"]
      ]}
    ]
  },
  {
    id: "tools", name: "工具",
    groups: [
      { title: "开发小工具", tone: "#3b82f6", links: [
        ["JSON 格式化", "校验 · 美化", "#"], ["URL 编解码", "encode / decode", "#"],
        ["正则测试", "在线调试", "#"], ["时间戳转换", "秒 · 毫秒", "#"],
        ["Base64", "编解码", "#"]
      ]},
      { title: "生成器", tone: "#0ea5e9", links: [
        ["UUID", "批量生成", "#"], ["二维码", "文本转码", "#"],
        ["Cron 表达式", "可视化编辑", "#"], ["Hash 计算", "MD5 · SHA", "#"]
      ]},
      { title: "文档", tone: "#8b5cf6", links: [
        ["飞书文档", "团队空间", "#"], ["内部 Wiki", "规范 · 流程", "#"],
        ["API 手册", "接口文档", "#"], ["设计规范", "组件 · 配色", "#"]
      ]},
      { title: "设计工具", tone: "#6366f1", links: [
        ["Figma", "设计稿", "#"], ["图标库", "Iconify", "#"],
        ["配色生成", "色板", "#"], ["字体预览", "字重 · 字号", "#"]
      ]},
      { title: "效率工具", tone: "#2563eb", links: [
        ["剪贴板历史", "Maccy", "#"], ["截图标注", "Snipaste", "#"],
        ["番茄钟", "专注计时", "#"]
      ]},
      { title: "图片处理", tone: "#3b82f6", links: [
        ["图片压缩", "无损", "#"], ["格式转换", "webp · png", "#"],
        ["尺寸裁剪", "批量", "#"]
      ]}
    ]
  }
];

/* 取链接首字作为图标文字 */
function initial(name) {
  const m = name.match(/[\u4e00-\u9fa5]/);
  if (m) return m[0];
  return name.replace(/[^A-Za-z0-9]/g, "").charAt(0).toUpperCase() || "·";
}

/* hex -> rgba */
function tint(hex, alpha) {
  const h = hex.replace("#", "");
  const n = parseInt(h.length === 3 ? h.split("").map(c => c + c).join("") : h, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/* 内置搜索引擎 */
const SEARCH_ENGINES = [
  { id: "google", name: "Google",     url: "https://www.google.com/search?q=" },
  { id: "bing",   name: "Bing",       url: "https://www.bing.com/search?q=" },
  { id: "baidu",  name: "百度",        url: "https://www.baidu.com/s?wd=" },
  { id: "ddg",    name: "DuckDuckGo", url: "https://duckduckgo.com/?q=" },
  { id: "sogou",  name: "搜狗",        url: "https://www.sogou.com/web?query=" },
  { id: "so360",  name: "360 搜索",    url: "https://www.so.com/s?q=" },
  { id: "wiki",   name: "维基百科",     url: "https://zh.wikipedia.org/w/index.php?search=" },
  { id: "github", name: "GitHub",     url: "https://github.com/search?q=" }
];

/* 判断输入是网址还是关键词 */
function navigate(query, engineId) {
  const v = String(query || "").trim();
  if (!v) return;

  if (/^(https?:\/\/|\w[\w-]*\.\w{2,})/i.test(v) && !v.includes(" ")) {
    location.href = /^https?:\/\//i.test(v) ? v : "https://" + v;
    return;
  }

  const engines = (typeof SEARCH_ENGINES !== "undefined") ? SEARCH_ENGINES : [];
  const eng = engines.find(e => e.id === engineId) || engines[0];
  const base = eng ? eng.url : "https://www.google.com/search?q=";
  location.href = base + encodeURIComponent(v);
}
