// Display-layer rewrites of known gateway/model error strings (lib/gatewayErrors.ts;
// fixed messages and reasons, with provider diagnostic details preserved)
export const gwErrors = {
  regionUnsupported:
    "Google's model API does not support the region of this request. The task did not complete; check the service's supported regions and your current network egress.",
  checkpointFailed: "Context checkpoint failed.",
  runtimeFailureNoDetails:
    "Antigravity failed to complete this task. The provider did not supply displayable error details. The task was not replayed automatically; check the native session before deciding whether to retry.",
  runtimeFailureSummary:
    "The task failed and was not replayed automatically. See the provider details below.",
  providerReason: "Provider error: {{detail}}",
  localReason: "Local error: {{detail}}",
  localRetry: "{{reason}} Retries: {{count}}",
  insufficientBalance: "Insufficient Balance",
  startupDetail: "Startup details: {{detail}}",
  taskFailedCode: "The task could not be completed. Please try again later.",
  requestFailedCode: "The request could not be completed. Please try again later.",
  errorCode: "Error code: {{code}}",
  networkFailed:
    "Network connection failed. Check the local service or your network and try again.",
  socketClosed: "Lost connection to the background service. Please try again shortly.",
  requestTimeout: "The request timed out. Please try again later.",
  httpUnauthorized: "Authentication failed (HTTP 401). Check your sign-in status or API key.",
  httpPaymentRequired: "Insufficient account balance (HTTP 402). Check your quota or billing.",
  httpForbidden: "Access was denied (HTTP 403). Check your account status or permissions.",
  httpNotFound:
    "The requested resource or model endpoint was not found (HTTP 404). Check your settings and try again.",
  httpRateLimited: "Too many requests (HTTP 429). Please wait a moment and try again.",
  httpServerError:
    "The service encountered a temporary error (HTTP {{status}}). Please try again later.",
  redacted: "[REDACTED]",
  redactedUrl: "[URL REDACTED]",
  redactedEmail: "[EMAIL REDACTED]",
  redactedPath: "[PATH REDACTED]",
  providerNetworkUnavailable:
    "Antigravity could not connect to Google services. Check your proxy and network before retrying.",
  runtimeToolsUnavailable:
    "Antigravity could not load the Shoggoth tools. Retry, or restart the background service in Settings (or quit the backend from the menu bar and reopen).",
  runtimeAuthRequired:
    "Agent authentication failed. Check the account under Models or sign in again before retrying.",
  runtimeQuotaExceeded:
    "The account's quota is exhausted and the request has stopped. Wait for the quota to reset, add quota, or switch accounts before retrying.",
  runtimeFreeUsageLimit:
    "The free usage limit has been reached. Switch models or wait for the limit to reset before retrying.",
  runtimeRateLimited:
    "The model provider rate-limited this request. Try again later or choose another model.",
  runtimeSpendingLimit:
    "The account has reached its spending limit and the request has stopped. Check the provider's spending limit settings before retrying.",
  runtimeAccountBlocked:
    "The model provider reports that the account is blocked. Check the account with the provider; resolve the restriction or switch to an available account before retrying.",
  runtimeUpstreamUnavailable:
    "The model provider is unavailable. Try again later or choose another available model.",
  runtimeModelUnavailable:
    "The selected model is unavailable for this account or sign-in method. Choose another available model.",
  providerModelUnavailable:
    "The selected model is currently unavailable. Choose another model, or check the model ID and whether the provider supports it.",
  providerModelUnavailableHttp:
    "The selected model is currently unavailable (HTTP {{status}}). Choose another model, or check the model ID and whether the provider supports it.",
  runtimeSettingsInvalid:
    "The selected model does not support the current reasoning or service tier. Adjust the session's model settings before retrying.",
  runtimeSettingsChanged:
    "The session or model provider settings changed before execution. Check the current settings and retry.",
  runtimeMaxTokens:
    "The Agent reached this turn's output length limit. This turn did not finish; reduce the task scope before continuing.",
  runtimeMaxTurnRequests:
    "The Agent reached this turn's request limit and stopped. Reduce the task scope before continuing.",
  runtimeRefused:
    "The Agent refused this request. The native session will not retain this turn; revise the request before resending.",
  inputTimeout:
    "Additional input timed out after 30 minutes. The task was interrupted; resend it and complete the input promptly.",
  runFailedNoReply:
    "The agent run failed before producing a reply (usually a model auth/availability issue).",
  oauthExpired:
    "Model OAuth session expired and could not be refreshed — sign in to the provider again.",
  invalidApiKey: "Invalid or expired API key (401).",
  allModelsRateLimited: "All models are temporarily rate-limited — try again in a few minutes.",
  quotaExceeded: "Model quota exceeded — check your plan and billing with the provider.",
  idleTimeout: "Model idle timeout — no response, the turn was aborted.",
  initConflicted:
    "Session initialization conflicted (gateway just restarted) — the message was stored; resend shortly.",
  overloaded: "Model service overloaded — try again later.",
  aborted: "The request was aborted.",
};
