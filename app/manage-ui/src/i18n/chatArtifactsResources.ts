import i18n from "./index";

const zh = {
  agentArtifactsProduced: "当前 AI 助理各会话的产出文件",
  agentArtifactsLoading: "正在查找当前 AI 助理的产出…",
  agentArtifactsRefreshFailed: "暂时无法更新文件列表，当前显示上次读取的结果。",
  agentArtifactsEmpty: "该 AI 助理暂无产出文件。",
  agentArtifactMoved: "原位置的文件不可用，点此在下载目录查找匹配的副本",
};

const en: Record<keyof typeof zh, string> = {
  agentArtifactsProduced: "Output files across this agent’s sessions",
  agentArtifactsLoading: "Finding this agent’s output files…",
  agentArtifactsRefreshFailed:
    "The file list couldn’t be refreshed. Showing the last loaded results.",
  agentArtifactsEmpty: "No output files for this agent yet.",
  agentArtifactMoved:
    "Unavailable at its original location. Click to look for a matching copy in Downloads.",
};

i18n.addResourceBundle("zh-CN", "translation", { chat: zh }, true, true);
i18n.addResourceBundle("en", "translation", { chat: en }, true, true);
