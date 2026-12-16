export type ShoggothEndpointApi = "openai-responses" | "openai-completions" | "anthropic-messages";

export interface EndpointPreset {
  id: string;
  label: string;
  labelKey?: string;
  name: string;
  baseUrl: string;
  api: ShoggothEndpointApi;
}

export const SHOGGOTH_ENDPOINT_API_OPTIONS: readonly ShoggothEndpointApi[] = [
  "openai-responses",
  "openai-completions",
  "anthropic-messages",
];

export const ENDPOINT_API_LABELS: Record<string, string> = {
  chat_completions: "OpenAI Chat Completions",
  "openai-completions": "OpenAI Chat Completions",
  codex_responses: "OpenAI Responses API",
  "openai-responses": "OpenAI Responses API",
  anthropic_messages: "Anthropic Messages",
  "anthropic-messages": "Anthropic Messages",
  "openai-chatgpt-responses": "ChatGPT Responses",
  "google-generative-ai": "Google Gemini API",
  "google-vertex": "Google Vertex AI",
  "github-copilot": "GitHub Copilot",
  "bedrock-converse-stream": "Amazon Bedrock Converse",
  ollama: "Ollama",
  "azure-openai-responses": "Azure OpenAI Responses",
};

export const ENDPOINT_PRESETS: readonly EndpointPreset[] = [
  {
    id: "anthropic",
    label: "Anthropic",
    name: "Anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    api: "anthropic-messages",
  },
  {
    id: "openai",
    label: "OpenAI",
    name: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    api: "openai-responses",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    name: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    api: "openai-completions",
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    name: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    api: "openai-completions",
  },
  {
    id: "ollama",
    label: "Ollama",
    name: "Ollama",
    baseUrl: "http://localhost:11434/v1",
    api: "openai-completions",
  },
  {
    id: "lmstudio",
    label: "LM Studio",
    name: "LM Studio",
    baseUrl: "http://localhost:1234/v1",
    api: "openai-completions",
  },
  {
    id: "custom",
    label: "Custom",
    labelKey: "setup.presetCustom",
    name: "",
    baseUrl: "",
    api: "openai-responses",
  },
];

export function matchEndpointPreset(baseUrl: string, api: string): string {
  const normalized = baseUrl.trim().replace(/\/+$/u, "").toLowerCase();
  if (!normalized) return "custom";
  const matched = ENDPOINT_PRESETS.find((preset) =>
    preset.id !== "custom"
    && preset.baseUrl.replace(/\/+$/u, "").toLowerCase() === normalized
    && preset.api === api);
  return matched ? matched.id : "custom";
}
