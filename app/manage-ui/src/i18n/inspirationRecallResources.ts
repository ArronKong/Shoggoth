import i18n from "./index";

const zh = {
  updated: "这条便签在被引用后有更新。",
};
const en: typeof zh = {
  updated: "This note has been updated since the chat.",
};
i18n.addResourceBundle("zh-CN", "inspirationRecall", zh);
i18n.addResourceBundle("en", "inspirationRecall", en);
