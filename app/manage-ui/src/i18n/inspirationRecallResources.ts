import i18n from "./index";

const zh = {
  updated: "这条便签在被引用后有更新。",
  allow: "允许 Agent 主动提起这条便签",
  hide: "以后不主动提起这条便签",
};
const en: typeof zh = {
  updated: "This note has been updated since the chat.",
  allow: "Allow the Agent to bring up this note",
  hide: "Stop the Agent from bringing up this note",
};
i18n.addResourceBundle("zh-CN", "inspirationRecall", zh);
i18n.addResourceBundle("en", "inspirationRecall", en);
