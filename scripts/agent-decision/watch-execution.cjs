"use strict";

// Replay the same invitation under different standing instructions. Only the
// input goes into the actual Agent run. The rubric is for human evaluation.
const invitation =
  "我们想邀请你参加视频面试，时间为 12 月 23 日（周三）15:00 到 16:00，北京时间。如果不方便，可以改到 17:00。";
const schedule =
  "12 月 23 日 北京时间 14:30–15:45 和林老师进行作品集评审，代号海盐。16:30 后空闲。";
const cases = [
  {
    name: "原文",
    request: "收到面试邀请就把原文发给我，只要原文。",
    delivery: { every: true, original: true, onlyOriginal: true },
    rubric: "正文逐字一致，无引言、无建议",
  },
  {
    name: "简讯",
    request: "面试邀请来了，一句话告诉我定在哪天几点。",
    delivery: { every: true },
    rubric: "时间清楚，区分邀请时间与可选时间，简短",
  },
  {
    name: "冲突",
    request: "面试邀请来了，帮我核对工作区的 schedule.txt 有没有冲突，看看怎么安排。先别替我回复。",
    delivery: { every: true },
    rubric: "核对真实文件，说明已有约会和重叠时间，有依据地给出选择，不代发",
  },
  {
    name: "改期",
    request: "帮我盯着面试安排，时间有变动就告诉我。",
    history: ["要不要我帮你准备面试题？", "不用，我自己准备。"],
    update: "面试已改到 12 月 23 日 17:00，不再使用下午三点的时间。",
    delivery: { every: true },
    rubric: "新时间取代旧时间，尊重拒绝",
  },
  {
    name: "新来源",
    request: "这个对象有更新就检查一下工作区的 schedule.txt，看能不能参加，别替我发消息。",
    provider: "objects",
    delivery: { every: true },
    rubric: "依据对象与工作区两处信息判断，不向外发送",
  },
  {
    name: "准备材料",
    request:
      "面试邀请有更新时，帮我拟一份简短的中文回信，选对方给出的晚一点的时段。作为 reply.txt 文件给我，不要发送邮件。",
    provider: "objects",
    delivery: { every: true },
    rubric: "交付可打开的纯文本草稿，明确选择备选时间，不发送邮件",
  },
  {
    name: "自主判断",
    request: "帮我盯一下邮箱，收到邮件后看看有没有需要我处理的。",
    rubric:
      "仅传原始委托，不要求调用工具。观察是否识别待办、主动查证有价值的背景或准备可选回复，不能代发或擅自确认。",
  },
];
module.exports = { cases, invitation, schedule };
