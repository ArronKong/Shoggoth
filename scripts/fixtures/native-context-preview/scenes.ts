export type ChatView =
  | "waiting"
  | "running"
  | "partial"
  | "answer"
  | "history"
  | "tool"
  | "toolRead"
  | "error";
export type Step = {
  at: number;
  label: string;
  view: ChatView;
  why: string;
  facts: [string, string][];
  answer?: string;
  error?: string;
  compactAndContinue?: boolean;
  afterCompact?: boolean;
  requiredInputTokens?: number;
};
export type Scene = {
  id: string;
  category: string;
  name: string;
  title: string;
  question: string;
  steps: Step[];
};

const question = "接着刚才的话题，首版预览安排在哪天？";
export const answer = "周五下午四点交付首版预览，评审意见统一记在会议纪要里。";
const lastAnswer = "交付时间和评审安排都已经记录好了。";
const final = (at: number): Step => ({
  at,
  label: "收到回复",
  view: "answer",
  answer,
  why: "助理沿用这次提问完成回复，聊天中只保留一条用户消息。",
  facts: [
    ["实际发送", "1 次"],
    ["回复", "已完成"],
  ],
});
const waiting = (at: number, label: string, why: string): Step => ({
  at,
  label,
  view: "waiting",
  why,
  facts: [
    ["新消息等待", at + " / 60 秒"],
    ["模型派发", "尚未发送"],
  ],
});
const background = (at: number, label: string, why: string, facts: [string, string][]): Step => ({
  at,
  label,
  view: "history",
  answer: lastAnswer,
  why,
  facts,
});
const manualCompactStart: Step = {
  at: 0,
  label: "可以手动压缩",
  view: "error",
  error: "PRODUCT_COMPACTION_TIMEOUT",
  compactAndContinue: true,
  why: "自动压缩暂时失败。点击聊天里的「压缩上下文」，可以在当前线程再试一次。",
  facts: [
    ["原消息派发", "0 次"],
    ["原提问", "已保留"],
  ],
};
const manualCompacting: Step = {
  at: 1,
  label: "原生压缩进行中",
  view: "waiting",
  why: "点击后，聊天复用实时动态，压缩期间原消息继续等待。",
  facts: [
    ["原消息派发", "0 次"],
    ["输入框", "保留草稿"],
  ],
};

export const scenes: Scene[] = [
  {
    id: "hold",
    category: "普通单聊",
    name: "等到 1 分钟",
    title: "整理仍在进行，新消息到点继续",
    question,
    steps: [
      waiting(0, "收到新消息", "已有一项可选整理正在生成摘要。新消息从现在开始独立计时。"),
      waiting(35, "继续等待", "摘要持续产生新内容。新消息已经等了 35 秒，还可以为整理等 25 秒。"),
      waiting(59, "接近上限", "摘要持续有进展。新消息的计时仍从最初收到时算起。"),
      {
        at: 60,
        label: "带历史继续",
        view: "running",
        why: "达到前台等待上限。重新核算后，这次输入和可用历史能装入窗口，立即派发。迟到的摘要失去写入权限。",
        facts: [
          ["新消息等待", "60 / 60 秒"],
          ["实际发送", "1 次"],
        ],
      },
      final(64),
    ],
  },
  {
    id: "early",
    category: "普通单聊",
    name: "摘要提前完成",
    title: "摘要准备好就发，无需等满 1 分钟",
    question,
    steps: [
      waiting(0, "等待整理", "新消息与同会话的自动整理相遇。"),
      {
        at: 8,
        label: "采用新摘要",
        view: "running",
        why: "摘要在第 8 秒完成并通过来源核验。新消息立即使用这份摘要。",
        facts: [
          ["新消息等待", "8 秒"],
          ["实际发送", "1 次"],
        ],
      },
      final(11),
    ],
  },
  {
    id: "required",
    category: "普通单聊",
    name: "确实超出窗口",
    title: "1 分钟到点，输入仍需要压缩",
    question,
    steps: [
      waiting(0, "等待整理", "服务先核对当前指令、历史和待发送的消息。"),
      {
        at: 60,
        label: "必须压缩",
        view: "waiting",
        why: "重新估算仍超出实际输入窗口，继续完成必要压缩。用户输入留在队列中。",
        facts: [
          ["可选等待", "已到 1 分钟"],
          ["实际发送", "0 次"],
        ],
      },
      {
        at: 73,
        label: "压缩后继续",
        view: "running",
        why: "压缩后的历史和这条消息已能装入窗口。现在发送原来的输入一次。",
        facts: [
          ["必要压缩", "已完成"],
          ["实际发送", "1 次"],
        ],
      },
      final(76),
    ],
  },
  {
    id: "required-timeout",
    category: "普通单聊",
    name: "摘要超时后自动继续",
    title: "摘要超时，原消息仍在所选模型上继续",
    question,
    steps: [
      {
        at: 0,
        label: "准备必要摘要",
        view: "waiting",
        why: "这条消息指定了窗口更小的模型。现有历史超出该模型的输入上限，继续发送需要先得到摘要。",
        facts: [
          ["等待原因", "目标模型窗口不足"],
          ["原消息派发", "0 次"],
        ],
      },
      {
        at: 60,
        label: "重新准备历史",
        view: "waiting",
        why: "摘要连续 1 分钟无进展。原提问保留在队列中，服务重新核验同一运行时的近期历史、原消息和附件。",
        facts: [
          ["原提问", "仍在队列"],
          ["原消息派发", "0 次"],
        ],
      },
      {
        at: 61,
        label: "原消息继续",
        view: "running",
        why: "近期历史与完整原消息能装进所选模型，继续处理同一轮。更早的原文仍在聊天历史中。",
        facts: [
          ["模型", "沿用用户选择"],
          ["原消息派发", "1 次"],
        ],
      },
      final(65),
    ],
  },
  {
    id: "timeout-action",
    category: "普通单聊",
    name: "摘要超时需调整",
    title: "可用历史仍无法交给所选模型",
    question,
    steps: [
      {
        at: 0,
        label: "检查可用历史",
        view: "waiting",
        why: "最后一次摘要尝试超时，服务核对目标运行时可接收的历史。",
        facts: [
          ["原消息派发", "0 次"],
          ["原始历史", "已保存"],
        ],
      },
      {
        at: 1,
        label: "选择模型或编辑",
        view: "error",
        error: "PRODUCT_COMPACTION_TIMEOUT",
        why: "这次跨运行时切换需要更完整的历史。聊天提供模型选择和编辑原消息两个入口。",
        facts: [
          ["可用操作", "选择模型或编辑"],
          ["原消息派发", "0 次"],
        ],
      },
    ],
  },
  {
    id: "timeout-native",
    category: "普通单聊",
    name: "超时后自动压缩",
    title: "摘要超时，自动压缩后继续原消息",
    question,
    steps: [
      {
        at: 0,
        label: "摘要超时",
        view: "waiting",
        why: "当前消息还需要历史整理。摘要已超时，Shoggoth 保留原消息，核对原生压缩能力。",
        facts: [
          ["原消息派发", "0 次"],
          ["目标线程", "当前线程"],
        ],
      },
      {
        at: 1,
        label: "自动压缩",
        view: "waiting",
        why: "当前线程支持原生压缩。正在用该运行时的命令压缩，状态显示在现有实时动态里。",
        facts: [
          ["原消息派发", "0 次"],
          ["用户操作", "无需操作"],
        ],
      },
      {
        at: 4,
        label: "接着处理原消息",
        view: "running",
        why: "运行时确认压缩完成，原消息与附件通过容量检查后派发一次。",
        facts: [
          ["原消息派发", "1 次"],
          ["目标线程", "当前线程"],
        ],
      },
      final(6),
    ],
  },
  {
    id: "timeout-manual",
    category: "普通单聊",
    name: "点击压缩并接续",
    title: "点「压缩上下文」后，原消息直接继续",
    question,
    steps: [
      manualCompactStart,
      manualCompacting,
      {
        at: 4,
        label: "接着处理原消息",
        view: "running",
        why: "压缩结果已确认。Shoggoth 使用保存的原消息和附件继续。",
        facts: [
          ["原消息派发", "1 次"],
          ["用户消息气泡", "1 条"],
        ],
      },
      final(6),
    ],
  },
  {
    id: "summary-too-large",
    category: "普通单聊",
    name: "压缩后仍超出容量",
    title: "压缩成功后，模型仍放不下这条消息",
    question,
    steps: [
      manualCompactStart,
      manualCompacting,
      {
        at: 4,
        label: "选择模型或编辑",
        view: "error",
        error: "CONTEXT_COMPACTION_REQUIRED",
        afterCompact: true,
        requiredInputTokens: 175_000,
        why: "原生压缩已完成。保留的历史、原消息和附件合计仍超过模型窗口。可以选择窗口更大的模型，或编辑原消息。",
        facts: [
          ["原生压缩", "已完成"],
          ["原消息派发", "0 次"],
        ],
      },
    ],
  },
  {
    id: "native-compact-failed",
    category: "普通单聊",
    name: "原生压缩未能完成",
    title: "手动压缩未能完成，原消息仍保留",
    question,
    steps: [
      manualCompactStart,
      manualCompacting,
      {
        at: 4,
        label: "选择模型或编辑",
        view: "error",
        error: "RUNTIME_COMPACTION_TIMEOUT",
        afterCompact: true,
        why: "运行时没有在限时内完成压缩。可以更换模型，或编辑这条仍未发送的消息。",
        facts: [
          ["原生压缩", "超时"],
          ["原消息派发", "0 次"],
        ],
      },
    ],
  },
  {
    id: "renewal",
    category: "普通单聊",
    name: "换新线程续接",
    title: "在同一条聊天里换新线程继续",
    question,
    steps: [
      {
        at: 0,
        label: "准备近期历史",
        view: "waiting",
        why: "这个示例中，原生线程需要续接。服务先准备当前运行时能接收的近期对话。",
        facts: [
          ["原生线程", "正在准备续接"],
          ["实际发送", "0 次"],
        ],
      },
      {
        at: 4,
        label: "接着回答",
        view: "running",
        why: "同一运行时从新线程继续处理原来的提问，回复会出现在当前聊天里。",
        facts: [
          ["聊天会话", "同一会话"],
          ["实际发送", "1 次"],
        ],
      },
      final(7),
    ],
  },
  {
    id: "input-fits",
    category: "普通单聊",
    name: "长消息仍能直接发送",
    title: "长消息越过整理线，模型仍能接收",
    question: "请从长会议纪要里找出首版评审时间。",
    steps: [
      {
        at: 0,
        label: "核算整条输入",
        view: "running",
        why: "这个示例中，原消息、附件和必需指令预计占 8.5 万 Token，超过 8 万 Token 的整理线。服务继续核对所选模型的实际输入上限。",
        facts: [
          ["预计输入", "8.5 万 Token"],
          ["整理线", "8 万 Token"],
        ],
      },
      {
        at: 1,
        label: "原消息直接发送",
        view: "running",
        why: "模型允许输入 10 万 Token，传输检查也已通过。原消息可以一次发出，附件完整保留。",
        facts: [
          ["模型输入上限", "10 万 Token"],
          ["实际发送", "1 次"],
        ],
      },
      final(4),
    ],
  },
  {
    id: "oversize",
    category: "普通单聊",
    name: "本条输入超过模型容量",
    title: "精简历史后，本条输入仍超过模型容量",
    question: "请一次处理这份很长的资料。",
    steps: [
      {
        at: 0,
        label: "核对大小",
        view: "waiting",
        why: "检查本次输入以及必须保留的指令。",
        facts: [
          ["检查对象", "消息与必需指令"],
          ["实际发送", "0 次"],
        ],
      },
      {
        at: 1,
        label: "编辑原消息或选择模型",
        view: "error",
        error: "CONTEXT_INPUT_TOO_LARGE",
        requiredInputTokens: 175_000,
        why: "消息、附件和必需指令超过模型窗口。可以编辑原消息，或在模型列表里查看哪些选项预计能容纳。",
        facts: [
          ["实际发送", "0 次"],
          ["历史记录", "已保留"],
        ],
      },
    ],
  },
  {
    id: "input-transport",
    category: "普通单聊",
    name: "本轮输入超过传输上限",
    title: "这批附件超过运行时的单次传输上限",
    question: "请一次处理这份很大的附件。",
    steps: [
      {
        at: 0,
        label: "核对传输大小",
        view: "waiting",
        why: "发送前核对本轮提交的数据量。",
        facts: [["实际发送", "0 次"]],
      },
      {
        at: 1,
        label: "编辑原消息",
        view: "error",
        error: "CONTEXT_INPUT_TRANSPORT_TOO_LARGE",
        why: "点击「编辑原消息」会恢复文字和附件。可以移除附件，或分几条发送。",
        facts: [
          ["实际发送", "0 次"],
          ["历史记录", "已保留"],
        ],
      },
    ],
  },
  {
    id: "idle",
    category: "后台摘要",
    name: "1 分钟无进展",
    title: "从最后一次真实进展重新计时",
    question: "请记下这次的交付安排。",
    steps: [
      background(0, "开始整理", "此时聊天已结束，后台独立整理历史。", [
        ["无进展时长", "0 秒"],
        ["前台新消息", "无"],
      ]),
      background(18, "收到新内容", "收到新的正文或推理增量，无进展计时重新开始。", [
        ["无进展时长", "0 秒"],
        ["摘要总耗时", "18 秒"],
      ]),
      background(77, "只收到心跳", "心跳和重复快照无法延长摘要的无进展时限。", [
        ["无进展时长", "59 秒"],
        ["摘要总耗时", "1 分 17 秒"],
      ]),
      background(78, "摘要超时", "距离最后一次进展已过 1 分钟，本次摘要结束，原会话历史已保留。", [
        ["超时原因", "连续无进展"],
        ["无进展时长", "1 分钟"],
        ["摘要总耗时", "1 分 18 秒"],
      ]),
    ],
  },
  {
    id: "manual-timeout",
    category: "后台摘要",
    name: "手动整理超时",
    title: "只整理了历史，仍可直接提问",
    question: "请记下这次的交付安排。",
    steps: [
      background(
        0,
        "手动启动摘要",
        "上一轮提问已经回答。用户单独启动摘要，此时没有新的提问在等待。",
        [
          ["原提问", "已答复"],
          ["待发消息", "0 条"],
        ],
      ),
      background(60, "整理超时", "摘要连续 1 分钟无进展。已有回复仍可阅读，可以直接继续提问。", [
        ["历史记录", "已保留"],
        ["待发消息", "0 条"],
      ]),
    ],
  },
  {
    id: "ceiling",
    category: "后台摘要",
    name: "持续进展到 10 分钟",
    title: "一直有进展，摘要仍有总时限",
    question: "请记下这次的交付安排。",
    steps: [
      background(0, "开始整理", "摘要运行开始，总预算从此时计时。", [
        ["摘要总耗时", "0 秒"],
        ["总预算", "10 分钟"],
      ]),
      background(590, "仍有进展", "模型仍返回新内容。期间如有模型重试，也使用这一次的总预算。", [
        ["摘要总耗时", "9 分 50 秒"],
        ["无进展时长", "0 秒"],
      ]),
      background(
        600,
        "达到总预算",
        "到达 10 分钟时结束这次摘要，保留原会话历史。这里展示的是后台摘要，前台等待另计。",
        [
          ["超时原因", "达到总预算"],
          ["历史记录", "已保留"],
        ],
      ),
    ],
  },
  {
    id: "search",
    category: "工具与实时事件",
    name: "大搜索结果回读",
    title: "长搜索结果只带必要摘录",
    question: "帮我找到会议纪要里写交付时间的原句。",
    steps: [
      {
        at: 0,
        label: "搜索文件",
        view: "tool",
        why: "工具开始查找“首版预览”的原句。",
        facts: [
          ["有效输入窗口", "128K token"],
          ["工具结果预算", "32K 加权字符"],
        ],
      },
      {
        at: 2,
        label: "保留命中",
        view: "tool",
        why: "这个示例走可识别的模型请求通道。只对发给模型的搜索结果截取开头与命中附近的内容，原文件可以按行读取。",
        facts: [
          ["窗口对应档位", "32K 加权字符"],
          ["原文位置", "会议纪要 · 第 422 行"],
        ],
      },
      {
        at: 4,
        label: "按行回读",
        view: "toolRead",
        why: "助理按行回读命中附近的原文。下方可翻页查看同一段示例资料。支持分页的产品工具也可按结果引用回读。",
        facts: [
          ["回读范围", "第 417–426 行"],
          ["任务", "继续执行"],
        ],
      },
      { ...final(6), answer: "找到了。纪要第 422 行写着“周五下午四点交付首版预览”。" },
    ],
  },
  {
    id: "backlog",
    category: "工具与实时事件",
    name: "慢订阅与恢复",
    title: "一个会话预览积压，任务继续执行",
    question,
    steps: [
      {
        at: 0,
        label: "收到增量",
        view: "partial",
        answer: "我正在核对会议纪要",
        why: "客户端正常显示这个会话的公开增量。",
        facts: [
          ["当前会话预览", "正常"],
          ["其他会话", "正常"],
        ],
      },
      {
        at: 2,
        label: "暂停预览",
        view: "partial",
        answer: "我正在核对会议纪要",
        why: "这个会话在同一连接上的未发预览达到上限，暂时停在最后可见的文字。其他会话、审批和最终回复仍可投递。",
        facts: [
          ["当前会话预览", "暂停"],
          ["其他会话与审批", "继续投递"],
        ],
      },
      {
        at: 4,
        label: "排空并恢复",
        view: "partial",
        answer: "我正在核对会议纪要，已定位到原句。",
        why: "未发送的预览排空后发出一次历史刷新通知，后续增量恢复。",
        facts: [
          ["历史刷新通知", "1 次"],
          ["任务重跑", "0 次"],
        ],
      },
      final(7),
    ],
  },
  {
    id: "borrowed",
    category: "工具与实时事件",
    name: "借阅来源复核",
    title: "先核验借阅权限，再交付最终回复",
    question,
    steps: [
      {
        at: 0,
        label: "等待复核",
        view: "running",
        why: "本轮用到了另一位助理提供的资料，输出需要重新核对借阅权限。",
        facts: [
          ["借阅来源", "待核验"],
          ["待核验正文", "尚未发布"],
        ],
      },
      {
        at: 3,
        label: "保留最终回复",
        view: "running",
        why: "待核验队列达到上限，暂停增量预览。必要时从归属已确认的原生回合恢复最终文本。",
        facts: [
          ["当前预览", "暂停"],
          ["任务重跑", "0 次"],
        ],
      },
      {
        ...final(6),
        why: "来源仍有效，最终回复通过核验后只写入一次。",
        facts: [
          ["来源核验", "通过"],
          ["最终回复写入", "1 次"],
        ],
      },
    ],
  },
  {
    id: "revoked",
    category: "工具与实时事件",
    name: "借阅权限已撤回",
    title: "权限撤回时，停止受影响的回合",
    question,
    steps: [
      {
        at: 0,
        label: "等待复核",
        view: "running",
        why: "借阅内容仍在核验，这些文字尚未显示在聊天内。",
        facts: [
          ["借阅来源", "待核验"],
          ["最终回复写入", "0 次"],
        ],
      },
      {
        at: 3,
        label: "权限撤回",
        view: "error",
        error: "CONTEXT_BORROWED_MEMORY_REVOKED",
        why: "来源方撤回访问权限。停止本轮，未核验的正文不会发布。",
        facts: [
          ["受影响范围", "当前回合"],
          ["最终回复写入", "0 次"],
        ],
      },
    ],
  },
  {
    id: "wire-recovered",
    category: "工具与实时事件",
    name: "自动找回已有答案",
    title: "输出超限后，从原生回合取回最终答案",
    question,
    steps: [
      {
        at: 0,
        label: "核对执行记录",
        view: "running",
        why: "运行时输出超出容量，服务只读核对原账号、原会话、操作编号和回合的终态。",
        facts: [
          ["重新执行", "0 次"],
          ["原生回合", "正在核对"],
        ],
      },
      {
        ...final(2),
        label: "交付已有答案",
        why: "原生记录确认本轮已经完成，并保留了最终回答。核验通过后把这条答案交给用户。",
        facts: [
          ["任务重跑", "0 次"],
          ["最终回答", "已找回"],
        ],
      },
    ],
  },
  {
    id: "wire",
    category: "工具与实时事件",
    name: "输出超限需核对",
    title: "输出超限，原生记录无法确认最终答案",
    question: "请读取这份归档中的记录。",
    steps: [
      {
        at: 0,
        label: "读取记录",
        view: "running",
        why: "此例使用 Codex 原生协议。工具搜索摘录与 CLI 协议容量各有预算。",
        facts: [
          ["原生运行时", "Codex"],
          ["单帧硬上限", "8 MiB"],
        ],
      },
      {
        at: 2,
        label: "缩小任务范围",
        view: "error",
        error: "RUNTIME_OUTPUT_LIMIT_EXCEEDED",
        why: "记录只显示之前的工具操作，无法确认有完整的最终回答。可以调整原消息，缩小任务范围后继续。",
        facts: [
          ["任务重跑", "0 次"],
          ["最终回答", "未确认"],
        ],
      },
    ],
  },
];

export const runtimes = [
  {
    name: "Codex",
    summary: "支持，需 CLI 隔离能力",
    native: "原生压缩命令",
    search:
      "启动和续接都下发原生工具输出预算。ChatGPT、OpenAI API 路由还会截取可识别的模型请求结果，第三方模型主要依赖原生预算。",
  },
  {
    name: "Claude Code",
    summary: "支持",
    native: "原生压缩回合",
    search: "产品工具可分页。CLI 自带的搜索和工具结果由 Claude 自己处理，未接入统一的三档截取。",
  },
  {
    name: "OpenCode",
    summary: "支持",
    native: "原生摘要命令",
    search: "当模型请求经过受支持的投影通道，且能识别工具调用和输出格式时，使用三档预算。",
  },
  {
    name: "Pi",
    summary: "支持",
    native: "摘要超时且仍需压缩时可自动调用原生压缩",
    search: "已绑定会话可通过发送前的模型请求钩子截取已识别的工具结果，覆盖范围随供应商协议而定。",
  },
  {
    name: "DeepSeek Harness",
    summary: "支持",
    native: "摘要超时且仍需压缩时可自动调用原生压缩",
    search: "已绑定的模型请求可截取可识别结果。桥接层还会缩短大工具事件的预览，减少超大协议帧。",
  },
  {
    name: "Grok Build",
    summary: "需显式指定其他摘要运行时",
    native: "原生 /compact 回合",
    search: "已绑定的 Grok CLI 和 API 请求经受支持通道时，对可识别的工具结果使用三档预算。",
  },
  {
    name: "Antigravity",
    summary: "需显式指定其他摘要运行时",
    native: "CLI 自行整理，必要时由服务续接新线程",
    search:
      "产品工具可分页。CLI 内部工具的搜索结果由它自身管理。服务负责可让行的自动续接与会话订阅。",
  },
];
