import type { Mark } from "./art";
import assistant from "../../../assets/agent-avatars/builtin/Shoggoth.jpg";
import fitness from "../../../assets/agent-avatars/builtin/shoggoth_grok.jpg";
import meals from "../../../assets/agent-avatars/builtin/shoggoth_pi.jpg";
import design from "../../../assets/agent-avatars/builtin/shoggoth_claude.jpg";
import codex from "../../../assets/agent-avatars/builtin/shoggoth_codex.jpg";
import hermes from "../../src/assets/backend-icons/hermes.svg";

export const avatars: Record<string, string> = {
  小助手: assistant,
  健身助理: fitness,
  营养助理: meals,
  产品助理: design,
  Codex: codex,
  Hermes: hermes,
};
export const me = "我";
export const people = [me, "小助手", "健身助理", "营养助理", "产品助理"];
export type Entry = [time: string, by: string, text: string];
export type Goal = {
  id: string;
  title: string;
  mark: Mark;
  lead: string;
  owner: string;
  state: "active" | "paused" | "done";
  period: string;
  summary: string;
  request: string;
  next: string;
  log: Entry[];
};
export const samples: Goal[] = [
  {
    id: "health",
    title: "养成健康生活习惯",
    mark: "health",
    owner: me,
    lead: "小助手",
    state: "active",
    period: "第 4 周 / 共 4 周",
    summary: "本周的运动、饮食与作息",
    next: "周日 20:00 汇总本周进展",
    request: "先试四周，每周运动三次，饮食和作息也一起记录，周日帮我回顾。",
    log: [
      ["今天  18:30", "健身助理", "今天是本周最后一个训练日，等你确认运动记录。"],
      ["昨天  20:15", "营养助理", "已整理本周第二份饮食记录。"],
      ["12 月 16 日", me, "完成了 35 分钟户外慢跑。"],
      ["12 月 13 日", "小助手", "第 3 周复盘 · 三次运动均已完成，下周按原计划继续。"],
      ["11 月 23 日", me, "确认四周试行计划。授权小助手汇总运动和饮食，作息由自己管理。"],
    ],
  },
  {
    id: "product",
    title: "提升首次使用体验",
    mark: "product",
    owner: "产品助理",
    lead: "产品助理",
    state: "active",
    period: "第 5 周 / 共 6 周",
    summary: "等待第二周数据",
    next: "12 月 25 日核对连续两周的成功率",
    request: "让新用户更顺利地完成第一次任务。你自己负责，六周后我来验收。",
    log: [
      ["今天  15:20", "产品助理", "12 个关键场景复测全部通过，已提交验收。"],
      ["昨天  18:00", "产品助理", "首次任务成功率达到 91.2%，还需再观察一周。"],
      ["12 月 11 日", "产品助理", "首段有效回复的 P95 耗时降至 3.8 秒，达到预期。"],
      ["11 月 16 日", me, "确认三项验收条件，交由产品助理独立推进。"],
    ],
  },
  {
    id: "reading",
    title: "一年读完 24 本书",
    mark: "reading",
    owner: me,
    lead: me,
    state: "active",
    period: "2026 年 1 月至 12 月",
    summary: "已读 20 / 24 本",
    next: "读完一本后，在这里记下书名",
    request: "今年读完 24 本书，只在读完时计数。",
    log: [
      ["12 月 15 日", me, "读完《乡土中国》，这是今年第 20 本。"],
      ["11 月 29 日", me, "读完《家》。"],
      ["11 月 16 日", me, "读完《置身事内》。"],
    ],
  },
  {
    id: "code",
    title: "修复离线消息同步",
    mark: "code",
    owner: "Codex",
    lead: "Codex",
    state: "active",
    period: "会话目标 · /goal",
    summary: "Codex · 正在验证修复",
    next: "验证弱网重连后能否补收且不重复",
    request: "修复客户端重连时偶尔漏收离线消息的问题，补上回归测试并全部跑通。",
    log: [
      ["今天  18:12", "Codex", "正在复测弱网环境下的重连。"],
      ["今天  18:05", "Codex", "已调整消息游标的保存时机。"],
      ["今天  17:48", me, "在「消息可靠性」会话中设置了目标。"],
    ],
  },
  {
    id: "research",
    title: "整理竞品更新周报",
    mark: "research",
    owner: "Hermes",
    lead: "Hermes",
    state: "active",
    period: "看板任务 · 目标模式",
    summary: "Hermes · 正在核对来源",
    next: "核对三个产品的更新日志，再整理差异",
    request: "整理本周竞品的主要变化，附上引用来源，输出一份周报。",
    log: [
      ["今天  17:42", "Hermes", "已汇总三个产品的更新记录，正在核对来源。"],
      ["今天  16:30", me, "在「产品调研」看板启用了目标模式，最多执行 12 轮。"],
    ],
  },
  {
    id: "writing",
    title: "完成第一本书的初稿",
    mark: "writing",
    owner: me,
    lead: me,
    state: "paused",
    period: "2026 年 10 月至 2027 年 3 月",
    summary: "已完成 3 / 8 章",
    next: "继续撰写第四章，整理人物访谈",
    request: "半年写完八章初稿，每章完成后由我自己确认。",
    log: [
      ["12 月 10 日", me, "暂停写作计划。"],
      ["12 月 9 日", me, "第三章初稿已确认。"],
    ],
  },
  {
    id: "history",
    title: "上线新版帮助中心",
    mark: "flag",
    owner: me,
    lead: "产品助理",
    state: "done",
    period: "11 月 28 日达成",
    summary: "新手指南已上线",
    next: "验收通过，已停止跟进",
    request: "上线中文版新手指南，检查首屏、目录和站内搜索。",
    log: [
      ["11 月 28 日", me, "三项验收全部通过，目标达成。"],
      ["11 月 27 日", "产品助理", "已上线，提交首屏、目录和站内搜索的验收记录。"],
    ],
  },
];

export type Branch = {
  title: string;
  owner: string;
  lead: string;
  shared: string;
  plan: string;
  evidence: string;
};
export const branches: Branch[] = [
  {
    title: "运动锻炼",
    owner: me,
    lead: "健身助理",
    shared: "仅共享次数",
    plan: "每周一、三、五运动各一次，缺记录时提醒。",
    evidence: "本人确认的训练记录，同一天只计一次。",
  },
  {
    title: "记录饮食",
    owner: "营养助理",
    lead: "营养助理",
    shared: "仅共享状态",
    plan: "每周二、四、六各整理一份饮食记录。",
    evidence: "营养助理提交回顾后计入，不共享饮食明细。",
  },
  {
    title: "规律作息",
    owner: me,
    lead: me,
    shared: "不共享",
    plan: "工作日晚上 23:00 前休息，周末不安排。",
    evidence: "本人次日确认，记录只保存在个人视图。",
  },
];

// Monday to Sunday. Blank days are unscheduled, not missing evidence.
export const weeks = [
  { period: "12.14 – 12.20", rows: ["v v ?  ", " v v o ", "vvxvo  "] },
  { period: "12.07 – 12.13", rows: ["v v v  ", " v x v ", "vvvvv  "] },
  { period: "11.30 – 12.06", rows: ["v x v  ", " v v v ", "vxvxv  "] },
  { period: "11.23 – 11.29", rows: ["v v x  ", " x v v ", "vxvvv  "] },
];
export const metrics = [
  {
    label: "首次任务成功率",
    base: "78%",
    now: "91.2%",
    target: "≥ 90%",
    state: "再观察一周",
    rule: "同一版本的新用户在首次启动后 24 小时内收到成功回执，按人去重，排除内部测试。每周至少 100 人，连续两周达标。",
    proof:
      "12 月 7 日至 13 日，125 人中有 114 人完成首次任务。首周已达标，第二周的观察窗口尚未结束。",
  },
  {
    label: "首段有效回复 P95",
    base: "8 秒",
    now: "3.8 秒",
    target: "≤ 4 秒",
    state: "已达标",
    rule: "从发送首个成功任务到首段有效回复出现，忽略占位符，与成功率采用相同人群。",
    proof:
      "12 月 7 日至 13 日，114 个成功样本的端到端耗时 P95 为 3.8 秒。失败样本单列计入首项指标。",
  },
  {
    label: "关键路径验证",
    base: "9 项",
    now: "12 项",
    target: "全部 12 项",
    state: "待我验收",
    rule: "新建会话、发送任务、查看结果三条路径，分别覆盖中英文和两种布局。全部通过并且没有严重回归后，由我验收。",
    proof: "12 月 18 日，同一构建的 12 个用例全部通过，未发现严重回归。",
  },
];
