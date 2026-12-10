import i18n from "./index";

i18n.addResourceBundle(
  "zh-CN",
  "translation",
  {
    groupChat: {
      delete: "删除群",
      deleteConfirm:
        "删除后将停止本群所有讨论和排队动作，并移除这个群。无法撤销，不影响其他群、单聊或共享账号。",
      forceDelete: "强制删除",
      forceDeleteConfirm:
        "「{{name}}」的旧任务可能仍在运行，并可能继续调用工具或修改文件。确认后会立即删除这个群及其聊天记录，无法撤销。",
      deletingNotice: "正在删除群：已禁止新动作，正在等待本群执行确认停止。",
      archivedPlaceholder: "群聊已归档",
      sidebar: {
        waiting: "等待你的回应",
        reading: "回答待读取",
        stopping: "正在请求停止",
        queued: "排队等待执行",
        deleting: "删除中 · 等待停止确认",
        queueBlocked: "排队中 · 旧执行待核对",
      },
      queueBlocked: "这个工作区有尚未核对完的旧执行，当前回合还未启动。",
    },
  },
  true,
  true,
);
i18n.addResourceBundle(
  "en",
  "translation",
  {
    groupChat: {
      delete: "Delete group",
      deleteConfirm:
        "Stop all discussions and queued actions in this group, then remove it? This cannot be undone. Other groups, direct chats and shared accounts are unaffected.",
      forceDelete: "Force delete",
      forceDeleteConfirm:
        "Earlier tasks in “{{name}}” may still be running and may continue to use tools or modify files. Confirm to delete this group and its chat history immediately. This cannot be undone.",
      deletingNotice:
        "Deleting group: new actions are blocked while its executions confirm they have stopped.",
      archivedPlaceholder: "This group is archived",
      sidebar: {
        waiting: "Waiting for your response",
        reading: "Answer pending retrieval",
        stopping: "Requesting stop",
        queued: "Queued for execution",
        deleting: "Deleting · awaiting stop confirmation",
        queueBlocked: "Queued · earlier execution unconfirmed",
      },
      queueBlocked:
        "An earlier execution in this workspace is still being checked. This turn has not started.",
    },
  },
  true,
  true,
);

i18n.addResourceBundle(
  "zh-CN",
  "translation",
  {
    groupChat: {
      stopState: {
        requesting: "正在请求停止全部运行…",
        confirming: "停止请求已发出，正在确认任务是否已退出。",
      },
      search: { open: "搜索群历史" },
      reference: {
        open: "引用会话摘录",
        tooLarge: "当前草稿加上摘录超过消息大小限制，原草稿已保留。",
      },
    },
  },
  true,
  true,
);
i18n.addResourceBundle(
  "en",
  "translation",
  {
    groupChat: {
      stopState: {
        requesting: "Requesting stop for all runs…",
        confirming: "Stop requested. Checking whether the tasks have exited.",
      },
      search: { open: "Search group history" },
      reference: {
        open: "Quote conversation excerpt",
        tooLarge: "The combined message exceeds the size limit. Your original draft is kept.",
      },
    },
  },
  true,
  true,
);

i18n.addResourceBundle(
  "zh-CN",
  "translation",
  {
    groupChat: { target: { all: "所有人" }, composer: { changeMention: "更换提及成员：{{name}}" } },
  },
  true,
  true,
);
i18n.addResourceBundle(
  "en",
  "translation",
  {
    groupChat: {
      target: { all: "Everyone" },
      composer: { changeMention: "Change mention of {{name}}" },
    },
  },
  true,
  true,
);
