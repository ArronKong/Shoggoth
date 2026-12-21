import type zh from "../../../agent-service/chat-error-messages.json";
import { gwErrors } from "./gatewayErrors.en";

// The backend's original public copy is also the exact-match catalog for
// history and live errors that carry text without a structured code.
export default {
  runtime: {
    FRAME_TIMEOUT:
      "The background service timed out while receiving the request. The result is unconfirmed. Try again later.",
    FRAME_TOO_LARGE:
      "The request exceeds the background service’s size limit. Send less content and try again.",
    INCOMPLETE_FRAME:
      "The background service did not receive the full request. The result is unconfirmed.",
    MALFORMED_JSON:
      "The background service could not read the request. Check that the app and service versions match.",
    MULTIPLE_REQUESTS:
      "The background service rejected duplicate request frames that did not follow the protocol.",
    CODEX_DESKTOP_BUSY:
      "This conversation is running in the Codex client. Wait for the current turn to finish before sending.",
    CODEX_DESKTOP_CONTEXT_CHANGED:
      "The conversation’s Shoggoth memory or withdrawal state changed. Start a new session to continue.",
    RUNTIME_PROTOCOL_ERROR:
      "The CLI returned data that did not follow the protocol, so the task stopped. Check CLI and app compatibility and review the native session.",
    RUNTIME_OUTPUT_LIMIT_EXCEEDED:
      "The task stopped because a CLI message or retained content exceeded the safe size limit. Files already created may still exist. Check the native session.",
    RUNTIME_INCOMPATIBLE:
      "This CLI does not support the required protocol. Update the CLI or the app, then check again.",
    RUNTIME_EXECUTABLE_CHANGED:
      "The CLI installation changed. Wait for the current task to finish, then check again.",
    RUNTIME_IDENTITY_UNAVAILABLE: "Could not verify the CLI installation. Check again later.",
    RUNTIME_CAPABILITY_UNSUPPORTED: "This agent’s runtime does not support the operation.",
    RUNTIME_CONNECTION_LOST:
      "The CLI process or connection was interrupted. The task was not retried automatically. Check the native session before retrying.",
    RUNTIME_HOST_RESTARTED:
      "The native runtime restarted and interrupted the task. Check the saved session before retrying. The task will not be resent automatically.",
    CODEX_HOST_TERMINATED:
      "The Codex process stopped. The task was not retried automatically. Check the native session before retrying.",
    RUNTIME_AUTH_REQUIRED: gwErrors.runtimeAuthRequired,
    RUNTIME_AUTH_STATUS_UNAVAILABLE: "Could not check the agent’s sign-in status. Try again later.",
    CODEX_NATIVE_AUTH_READ_FAILED:
      "Could not check the local Codex sign-in status. Try again later.",
    CODEX_RUNTIME_CLEANUP_INCOMPLETE:
      "Shoggoth could not confirm that the previous Codex process exited. Restart the background service, then send your message again.",
    RUNTIME_COMPACTION_FAILED:
      "Conversation context compaction failed. Type and send /compact in this chat, wait for it to succeed, then resend your previous message.",
    RUNTIME_COMPACTION_TIMEOUT:
      "Conversation context compaction timed out. Type and send /compact in this chat, wait for it to succeed, then resend your previous message.",
    RUNTIME_COMPACTION_ACCEPTANCE_UNKNOWN:
      "Context compaction has not been confirmed. First check that the compaction task has ended, then send /compact in this chat. Once it succeeds, resend your previous message.",
    RUNTIME_COMPACTION_UNSUPPORTED:
      "This runtime does not support conversation context compaction. Start a new chat or switch to a runtime that supports compaction.",
    CONTEXT_COMPACTION_REQUIRED:
      "The conversation context is full and automatic compaction did not finish. Click Compact context, or send /compact in this chat, then resend your previous message. If it still fails, start a new session.",
    CONTEXT_INPUT_TOO_LARGE:
      "This message plus the required instructions exceeds the model's context limit. Shorten it or split it into several messages.",
    CONTEXT_INPUT_TRANSPORT_TOO_LARGE:
      "This input exceeds the runtime's per-request size limit. Shorten it, split it up, or remove large attachments.",
    RUNTIME_PERMISSION_REQUIRED:
      "The agent needs additional permission for this action. Check the session’s workspace and permission settings, then try again.",
    RUNTIME_WORKSPACE_UNAVAILABLE:
      "This session’s working directory is missing or inaccessible. Restore it or start a new session with the default workspace. The message was not sent.",
    CRON_AUTHORIZATION_DENIED:
      "The scheduled task needed an action outside its approved scope and could not finish. This run has ended and freed its execution slot. Check the task history.",
    RUNTIME_APPROVAL_UNAVAILABLE:
      "The action was denied because Antigravity’s non-interactive mode cannot prompt for tool approval. Check the permission settings before resending in this session.",
    ANTIGRAVITY_NETWORK_UNAVAILABLE: gwErrors.providerNetworkUnavailable,
    ANTIGRAVITY_REGION_UNSUPPORTED: gwErrors.regionUnsupported,
    ANTIGRAVITY_CONTEXT_CHECKPOINT_FAILED:
      "An Antigravity context checkpoint failed. The next run will try a new native session.",
    ANTIGRAVITY_ACP_NOT_INSTALLED:
      "The official Antigravity runtime is missing. Sign in to Antigravity under Models to install it automatically.",
    ANTIGRAVITY_ACP_INTEGRITY_FAILED:
      "Antigravity did not start because its runtime files failed verification. Sign in again under Models to reinstall the runtime automatically.",
    ANTIGRAVITY_ACP_PLATFORM_UNSUPPORTED:
      "The official Antigravity runtime is unavailable on this device platform.",
    ANTIGRAVITY_MCP_UNAVAILABLE: gwErrors.runtimeToolsUnavailable,
    ANTIGRAVITY_TURN_FAILED: gwErrors.runtimeFailureNoDetails,
    ANTIGRAVITY_ACP_REMOTE_ERROR:
      "Antigravity returned an error and the operation did not finish. Try again later.",
    ANTIGRAVITY_ACP_OUTBOUND_FRAME_TOO_LARGE:
      "The message or attachments exceeded Antigravity’s transfer limit. The message was not sent. Use smaller attachments or send less content.",
    ANTIGRAVITY_ACP_REQUEST_TIMEOUT:
      "Antigravity took too long to respond. The task was not retried automatically. Check the session before retrying.",
    ANTIGRAVITY_ACP_WRITE_FAILED:
      "The connection dropped while sending to Antigravity, so the full result could not be confirmed. Check the session history.",
    ANTIGRAVITY_ACP_STDIN_CLOSED:
      "The Antigravity connection closed. The task was not retried automatically. Check the session for results.",
    RUNTIME_QUOTA_EXHAUSTED: gwErrors.runtimeQuotaExceeded,
    RUNTIME_RATE_LIMITED: gwErrors.runtimeRateLimited,
    RUNTIME_SPENDING_LIMIT_REACHED: gwErrors.runtimeSpendingLimit,
    RUNTIME_ACCOUNT_BLOCKED: gwErrors.runtimeAccountBlocked,
    RUNTIME_UPSTREAM_UNAVAILABLE: gwErrors.runtimeUpstreamUnavailable,
    RUNTIME_ATTACHMENT_UNSUPPORTED:
      "The current model does not accept this attachment type. Use a file path or select a model that supports the attachment.",
    RUNTIME_ATTACHMENT_RECOVERY_REQUIRED:
      "Attachments from the older session could not be processed safely. The original records are saved. Try again later or start a new session.",
    RUNTIME_SESSION_BUSY:
      "A task is still running in this native session. Wait for it to finish or cancel it before sending.",
    RUNTIME_SESSION_WRITER_BUSY:
      "Codex Desktop or another Codex client is using this session. Archive and restore it in that client, then try again here.",
    RUNTIME_SESSION_ACCEPTANCE_UNKNOWN:
      "Session creation could not be confirmed. Automatic retry is paused to avoid creating a duplicate session. Check the CLI session history first.",
    RUNTIME_MAX_TOKENS: gwErrors.runtimeMaxTokens,
    RUNTIME_MAX_TURN_REQUESTS: gwErrors.runtimeMaxTurnRequests,
    RUNTIME_REFUSED: gwErrors.runtimeRefused,
    RUNTIME_TURN_ACCEPTANCE_UNKNOWN:
      "The CLI has not confirmed whether it accepted this task. Automatic retry is paused to avoid running it twice. Check the native session for results.",
    RUNTIME_SESSION_RECOVERY_HISTORY_REQUIRED:
      "Recovery is paused to avoid running the task twice. The native session history is insufficient to confirm its status.",
    RUNTIME_PERMISSION_POLICY_CONFLICT:
      "The agent’s runtime permissions differ from this session’s settings. Check the session permissions and try again.",
    RUNTIME_ACCOUNT_BINDING_CONFLICT:
      "The agent’s runtime account changed. Select the account again and retry.",
    RUNTIME_HOOK_SCOPE_CONFLICT: "The agent’s runtime rules changed. Try again.",
    RUNTIME_MODEL_CATALOG_UNAVAILABLE:
      "Could not load models for this account. Check the CLI sign-in and network connection, then try again.",
    RUNTIME_MODEL_CATALOG_INVALID:
      "The CLI returned an unrecognized model list. Check that the CLI and app versions are compatible.",
    RUNTIME_MODEL_CATALOG_TOO_LARGE:
      "The OpenCode provider catalog was too large to read the available models.",
    RUNTIME_MODEL_UNAVAILABLE: gwErrors.runtimeModelUnavailable,
    RUNTIME_MODEL_SETTINGS_INVALID: gwErrors.runtimeSettingsInvalid,
    GROK_ACP_OUTBOUND_FRAME_TOO_LARGE:
      "The message or attachments exceeded Grok CLI’s transfer limit. The message was not sent. Use smaller attachments or send less content.",
    GROK_ACP_REQUEST_TIMEOUT:
      "Grok CLI took too long to respond. The task was not retried automatically. Check the native session before retrying.",
    GROK_ACP_WRITE_FAILED:
      "The connection dropped while sending to Grok CLI, so the full result could not be confirmed. Check the native session history.",
    GROK_ACP_STDIN_CLOSED:
      "The Grok CLI connection closed. The task was not retried automatically. Check the CLI and the native session for results.",
    RUNTIME_REQUEST_NOT_SENT:
      "The request stopped before it was sent. You can submit it again in this session.",
    PI_TURN_TIMEOUT:
      "The Pi task timed out. It was not retried automatically. Check the native session before retrying.",
    PI_PROCESS_CLOSED:
      "Pi exited before the task finished. The task was not retried automatically. Check the CLI and the native session for results.",
    PI_TOOL_DESCRIPTION_TOO_LARGE:
      "Pi could not load the Shoggoth tools because a tool description exceeded the size limit. The message was not sent. Update Shoggoth and try again.",
    PI_TOOL_CATALOG_TOO_LARGE:
      "Pi could not load the Shoggoth tools because the tool list exceeded the transfer limit. The message was not sent.",
    PI_RPC_STARTUP_TIMEOUT:
      "Pi took too long to start communicating. Check the CLI installation and sign-in status, then try again.",
    DEEPSEEK_HARNESS_REQUEST_TIMEOUT:
      "The DeepSeek connection timed out. The task was not retried automatically. Check the native session before retrying.",
    DEEPSEEK_HARNESS_STARTUP_TIMEOUT:
      "DeepSeek took too long to initialize. Check the CLI installation and sign-in status, then try again.",
    DEEPSEEK_HARNESS_PROCESS_CLOSED:
      "DeepSeek exited before the task finished. The task was not retried automatically. Check the native session for results.",
    OPENCODE_POLL_TIMEOUT:
      "OpenCode status checks repeatedly timed out. This turn has stopped. Check the session for completed actions before retrying.",
    OPENCODE_TURN_TIMEOUT:
      "The OpenCode task timed out and the CLI was asked to stop it. The task was not retried automatically. Check the session before retrying.",
    CODEX_TERMINAL_RECONCILIATION_FAILED:
      "The CLI’s final result could not be read and Shoggoth stopped waiting. The task was not retried automatically. Check the native session history to avoid running it twice.",
    RUNTIME_TURN_INTERRUPTED:
      "The agent’s task was interrupted and its full result is unconfirmed. Check the session history before retrying.",
    FOLLOW_UP_CREATED_REPLY_INTERRUPTED:
      "Follow-up created. No need to confirm again. The reply was interrupted. Check progress under “Following up”.",
    SCHEDULE_SAVED_REPLY_INTERRUPTED:
      "A scheduled task was saved. The reply was interrupted. Check the other steps before retrying.",
    TASKS_SAVED_REPLY_INTERRUPTED:
      "A schedule and a follow-up were saved. The reply was interrupted. Check any remaining steps before retrying.",
    EXECUTION_BINDING_UNAVAILABLE:
      "The task’s recovery record could not be saved safely. The task was not sent. Check local storage and try again.",
    EXECUTION_CONTRACT_LOST:
      "The original task record is incomplete, so the task cannot be recovered safely. Check the native session before retrying.",
    RUNTIME_RECOVERY_UNAVAILABLE:
      "Automatic recovery stopped after the service restarted because the original result or execution binding could not be verified. Check the native session before retrying.",
    CODEX_SYSTEM_BINARY_NOT_FOUND:
      "The local Codex executable could not be found. Install Codex and check your PATH.",
    CODEX_RUNTIME_VERSION_MISMATCH:
      "This Codex version is incompatible with the app. Check the Codex and app versions.",
    CODEX_RUNTIME_VERSION_PROBE_FAILED:
      "Could not read the Codex version. Check the local installation and its execute permissions.",
    CODEX_SCHEMA_ERROR:
      "Codex protocol validation failed. Check that the CLI and app versions are compatible.",
    RUNTIME_TURN_FAILED:
      "The agent could not complete the task. Check the error in the native session before retrying.",
    RUNTIME_TURN_OUTCOME_UNKNOWN:
      "The native CLI has not confirmed the final result and Shoggoth stopped waiting. Check the native session history to avoid running the task twice.",
    RUNTIME_START_FAILED:
      "Could not start the agent’s runtime. Try again. If it keeps failing, check the CLI installation and sign-in status.",
    RUNTIME_START_RUNTIME_ACQUIRE_FAILED: "Could not get the agent’s runtime. Try again.",
    RUNTIME_START_RUNTIME_AUTHENTICATION_FAILED:
      "Could not check the agent’s sign-in status. The task was not sent. Try again later. If it still fails, check the account under Models or sign in again.",
    RUNTIME_START_PROCESS_SPAWN_FAILED:
      "Could not start the agent’s runtime process. Try again or check the CLI installation.",
    RUNTIME_START_BOOTSTRAP_ROLE_FAILED:
      "Could not start Shoggoth Helper. Try again, or restart the background service in Settings (or quit the backend from the menu bar and reopen).",
    RUNTIME_START_RPC_INITIALIZE_FAILED:
      "Could not initialize the agent runtime connection. Try again.",
    RUNTIME_START_MCP_INITIALIZE_FAILED:
      "Could not initialize the Shoggoth tools. Try again, or restart the background service in Settings (or quit the backend from the menu bar and reopen).",
    RUNTIME_START_SESSION_START_OR_RESUME_FAILED:
      "Could not start or resume the agent’s session. Try again.",
    RUNTIME_START_TURN_START_FAILED:
      "Could not send the task. It was not retried automatically to avoid running it twice.",
    CODEX_START_FAILED: "Could not start the Codex runtime. Try again.",
    CODEX_TURN_FAILED:
      "Codex could not complete the task. Check the error in the native session before retrying.",
    CODEX_START_RUNTIME_ACQUIRE_FAILED: "Could not get the agent’s runtime. Try again.",
    CODEX_START_RUNTIME_AUTHENTICATION_FAILED:
      "Could not check the agent’s sign-in status. The task was not sent. Try again later. If it still fails, check the account under Models or sign in again.",
    CODEX_START_PROCESS_SPAWN_FAILED:
      "Could not start the Codex process. Try again or verify the installation.",
    CODEX_START_BOOTSTRAP_ROLE_FAILED:
      "Could not start Shoggoth Helper. Try again, or restart the background service in Settings (or quit the backend from the menu bar and reopen).",
    CODEX_START_RPC_INITIALIZE_FAILED: "Could not initialize the Codex connection. Try again.",
    CODEX_START_MCP_INITIALIZE_FAILED:
      "Could not initialize the Shoggoth tools. Try again, or restart the background service in Settings (or quit the backend from the menu bar and reopen).",
    CODEX_START_SESSION_START_OR_RESUME_FAILED:
      "Could not start or resume the agent’s session. Try again.",
    CODEX_START_TURN_START_FAILED:
      "Could not send the task. It was not retried automatically to avoid running it twice.",
    ANTIGRAVITY_ONBOARDING_REQUIRED:
      "Complete first-time sign-in in the Antigravity CLI, then try again in this session.",
    ANTIGRAVITY_ELIGIBILITY_FAILED:
      "The Antigravity account check failed. The message was not sent. Check the account in the native CLI and try again.",
    ANTIGRAVITY_STARTUP_TIMEOUT:
      "Antigravity startup or sign-in checks timed out. The message was not sent. Check the network and CLI sign-in status, then try again.",
    ANTIGRAVITY_APPROVAL_FORMAT_UNSUPPORTED:
      "The Antigravity approval prompt could not be read, so the operation stopped. Check CLI and Shoggoth compatibility.",
    ANTIGRAVITY_APPROVAL_CHANGED:
      "The Antigravity approval request changed and your previous choice was not applied. Resend the request in this session.",
    ANTIGRAVITY_APPROVAL_TIMEOUT:
      "The task stopped while waiting for approval in Antigravity. Late responses will be ignored.",
    ANTIGRAVITY_APPROVAL_RESPONSE_UNCONFIRMED:
      "Antigravity did not confirm the approval response, so the task stopped. The tool may have run. Check the native session before retrying.",
    ANTIGRAVITY_TURN_TIMEOUT:
      "The Antigravity task timed out. It was not retried automatically. Check the native session before retrying.",
    ANTIGRAVITY_PROCESS_EXIT_INVALID:
      "Antigravity exited unexpectedly. The task was not retried automatically. Check the CLI and the native session for results.",
  },
  hermesCron: {
    FREE_DAILY_QUOTA:
      "OpenRouter’s daily quota for free models is exhausted (HTTP 429). This scheduled task could not finish. Run it again from Scheduled Tasks after the quota resets.",
    QUOTA: "The model account is out of quota or credits. This scheduled task could not finish.",
    RATE_LIMIT:
      "The model service temporarily rate-limited the request. This scheduled task could not finish.",
    AUTH: "The model service could not authenticate the request. This scheduled task could not finish.",
    CONNECTION: "A connection failed or timed out while running this scheduled task.",
    MODEL: "The selected model is unavailable. This scheduled task could not finish.",
    SETTINGS:
      "The model service rejected the request settings. This scheduled task could not finish.",
    UNKNOWN: "This scheduled task did not finish. Check its run history in Scheduled Tasks.",
    PARTIAL: "Some actions may have already run. Check the results before running the task again.",
  },
  productContext: {
    CONTEXT_CONTINUATION_DETAILS_REQUIRED:
      "This session recovered only part of its history and could not carry out this request. For an independent task, start a new session and send the full request there. To continue earlier work, restore the full history or send /continue-task on its own line followed by JSON with your goal, limits, decisions, and evidence references. To check an original message, enter ‘Show [eventId=EVENT_ID]’.",
    CONTEXT_CONTINUATION_SOURCE_UNAVAILABLE:
      "Could not verify the referenced message, attachment, or result. Provide the needed material in this turn.",
    CONTEXT_CONTINUATION_SOURCE_TOO_LARGE:
      "The referenced source is too large for this turn. Narrow the reference or provide the relevant excerpt.",
    CONTEXT_CONTINUATION_REVIEW_INTERRUPTED:
      "The read-only continuation could not be confirmed. Review the history before resubmitting the question.",
    CONTEXT_SOURCE_STALE:
      "The conversation, memory, or referenced attachment changed before execution. Review the current material and submit again.",
    CONTEXT_MEMORY_READ_UNAVAILABLE:
      "Could not verify the memory files needed for this turn. Try again in a moment.",
    CONTEXT_MEMORY_VERIFICATION_TIMEOUT:
      "The local service was busy. Borrowed memory verification timed out again, so this turn stopped.",
    CONTEXT_BORROWED_MEMORY_REVOKED:
      "The borrowed memory source or access to it was withdrawn. This turn stopped.",
    PRODUCT_CONTEXT_INVALID: "The context request or response was invalid.",
    PRODUCT_CONTEXT_UNAVAILABLE: "Choose a runtime that can generate summaries in Agent settings.",
    PRODUCT_CONTEXT_DISABLED: "Shoggoth context management is turned off.",
    SESSION_BUSY:
      "A task is still running in this session. Wait for it to finish before compacting.",
    CHAT_SESSION_NOT_FOUND: "This session could not be found.",
    PRODUCT_CONTEXT_FAILED: "Context compaction did not finish. Check the task status.",
    PRODUCT_CONTEXT_RECOVERY_UNAVAILABLE:
      "This message cannot currently continue through native compaction. Choose a model or edit the original message.",
    PRODUCT_CONTEXT_BREAKDOWN_UNAVAILABLE: "Could not load the context breakdown for this reply.",
    RUNTIME_FACTS_UNKNOWN:
      "Could not confirm that the selected runtime is available. Check its connection in Models and try again.",
    PROFILE_MODEL_CATALOG_UNAVAILABLE:
      "Could not read the model list for this account. Check the connection and try again.",
    PRODUCT_COMPACTION_FAILED:
      "The summary did not finish. Your transcript is saved. The runtime gave no further details.",
    PRODUCT_COMPACTION_AUTH_REQUIRED:
      "The summary model needs valid sign-in credentials. Your transcript is saved.",
    PRODUCT_COMPACTION_MODEL_UNAVAILABLE:
      "The current account cannot use the summary model or its settings. Your transcript is saved.",
    PRODUCT_COMPACTION_MODEL_CATALOG_TOO_LARGE:
      "The OpenCode provider catalog was too large to read the summary model. Your transcript is saved.",
    PRODUCT_COMPACTION_QUOTA_EXHAUSTED:
      "The summary model has used up its quota. Your transcript is saved.",
    PRODUCT_COMPACTION_RATE_LIMITED: "The summary model is rate limited. Your transcript is saved.",
    PRODUCT_COMPACTION_UPSTREAM_UNAVAILABLE:
      "The summary provider is temporarily unavailable. Your transcript is saved.",
    PRODUCT_COMPACTION_CONNECTION_LOST:
      "The summary runtime connection was lost. Your transcript is saved.",
    CONTEXT_HANDOFF_INTERRUPTED: "The model switch was interrupted. Your transcript is saved.",
    PRODUCT_COMPACTION_TIMEOUT: "The summary model timed out. Your transcript is saved.",
    PRODUCT_COMPACTION_OUTPUT_INVALID:
      "The model returned an invalid summary. Your transcript is saved.",
    PRODUCT_COMPACTION_OUTCOME_UNKNOWN:
      "The runtime could not confirm the outcome of the previous summary request. Your transcript is saved.",
    PRODUCT_COMPACTION_MODEL_FAILED:
      "The summary model failed to generate a conversation summary. Your transcript is saved.",
    PRODUCT_COMPACTION_UNSUPPORTED:
      "The current runtime does not support tool-free conversation summaries. Your transcript is saved.",
    PRODUCT_COMPACTION_SOURCE_STALE:
      "The conversation or memory changed while generating the summary. Your transcript is saved; try again.",
    PRODUCT_COMPACTION_BUDGET_TOO_SMALL:
      "The summary model's context window is too small to fit the conversation history for compaction. Your transcript is saved; switch to a model with a larger context window and try again.",
  },
  chatUi: {
    CODEX_DESKTOP_BUSY:
      "The Codex client is still running. You can use this card after it finishes.",
    UI_ARTIFACT_NOT_FOUND: "This card is no longer available.",
    UI_SCOPE_MISMATCH: "This card belongs to another conversation.",
    UI_REVISION_CONFLICT: "A newer version of this card is available. Open it again.",
    UI_STATE_CONFLICT:
      "Another window changed the settings. Review the current selection before continuing.",
    UI_STATE_INVALID: "The settings do not meet the card’s requirements.",
    UI_SCHEMA_INVALID: "This card’s input format is unsupported.",
    UI_ACTION_INVALID: "This action is unavailable.",
    UI_OPERATION_CONFLICT: "This request was already used for a different action.",
    UI_SOURCE_EXPIRED: "The card’s source changed. Generate the card again.",
    UI_CONTENT_TOO_LARGE: "The card’s content exceeds the size limit.",
    UI_STORAGE_CAPACITY: "Card storage is full. Existing content is still available to view.",
    UI_STORAGE_FAILED: "Could not save the card. Try again later.",
    UI_STORAGE_CORRUPT: "Could not verify the card’s data.",
    UI_COMMIT_UNCERTAIN: "The save result is unconfirmed. Open the card again later.",
    UI_RATE_LIMITED: "Too many actions in a short time. Try again later.",
    UI_RESOURCE_UNAVAILABLE: "A built-in resource required by the card is unavailable.",
    UI_RENDERER_UNRESPONSIVE: "The card is not responding. You can reload it.",
    UI_OPERATION_EXPIRED: "This action expired. Select it again.",
    UI_HOST_REQUIRED: "Open this card in the Shoggoth desktop app to use it.",
    UI_FEATURE_DISABLED: "Interactive cards are turned off. You can still view existing content.",
    UI_REQUEST_INVALID: "The card request was invalid.",
    UI_PLUGIN_PLATFORM_RETIRED:
      "The original action used a retired plugin. Check its result and choose a connector for the new action.",
    UI_OPEN_CONNECTOR_RETIRED:
      "The original action used a retired connector. Check its result, then start a new action with an MCP connector.",
    UI_DIRECT_CHAT_REQUIRED: "Interactive cards are available in direct chats only.",
    UI_SENSITIVE_CONTENT: "The card contains sensitive information that cannot be saved.",
  },
  learning: {
    LEARNING_INVALID: "The automatic learning request was invalid.",
    LEARNING_UNAVAILABLE: "The automatic learning service is unavailable.",
    LEARNING_CONFLICT: "The automatic learning record changed. Refresh and try again.",
    LEARNING_SOURCE_UNAVAILABLE: "The original task source is no longer available.",
    LEARNING_SOURCE_REVOKED: "The original task source was withdrawn or changed.",
    LEARNING_PROFILE_UNAVAILABLE: "This agent is unavailable.",
    LEARNING_UNSUPPORTED: "This runtime does not support reviews without tools.",
    LEARNING_BUDGET: "This review reached its iteration limit.",
    LEARNING_INPUT_BUDGET: "This review reached its input budget.",
    LEARNING_PROTECTED: "This skill is protected from automatic changes.",
    LEARNING_OUTPUT_INVALID: "The review’s format or content did not pass validation.",
    LEARNING_STORE_CORRUPT: "Automatic learning data failed verification.",
    LEARNING_VERSION_UNAVAILABLE: "This skill version was withdrawn or is unavailable.",
    LEARNING_BUSY: "This agent is busy.",
  },
  projection: {
    disconnected: "The connection to the local privacy service was interrupted.",
    unreachable: "Could not connect to the local privacy service.",
    timeout: "The local privacy check timed out.",
    busy: "The local privacy service is busy.",
    changed: "Credentials changed during the check, so the result could not be verified.",
    canceled: "The local privacy check was canceled.",
    route: "The privacy channel for this session is no longer available.",
    identity: "The session for this request could not be verified.",
    invalid: "The outgoing model request could not be validated.",
    tooLarge: "The data exceeded the size limit for the local privacy check.",
    response: "The local privacy check returned an incomplete or invalid result.",
    history: "Could not verify the protection records for earlier messages.",
    storage: "Could not read or write the local privacy data.",
    full: "There is not enough local storage to save the privacy data.",
    internal: "The local privacy check encountered an internal error.",
  },
  chatSecrets: {
    SECRET_INPUT_INVALID: "Could not send this message. Check its contents and try again.",
    SECRET_INPUT_REVIEW_REQUIRED:
      "The message may contain a password or key. Select the entire secret before sending.",
    SECRET_PROCESSING_UNAVAILABLE:
      "Could not send this message safely. Your content is saved. Try again later.",
    SECRET_REFERENCE_INVALID:
      "The password or key you provided earlier cannot be used. Enter it again.",
    SECRET_REFERENCE_EXPIRED:
      "The password or key you provided earlier has expired. Enter it again.",
    SECRET_REFERENCE_FORBIDDEN:
      "This password or key belongs to a different session. Enter it again in this session.",
    SECRET_OPERATION_CONFLICT:
      "The original message ID was used for different content. Check the original message.",
    SECRET_STORE_UNCERTAIN:
      "Could not confirm whether the password or key was saved. The message was not sent. Check again later.",
    SECRET_TOOL_OUTCOME_UNKNOWN:
      "The operation may have run. Check its result. It will not run again automatically.",
    SECRET_TOOL_NOT_SUPPORTED:
      "This tool cannot enter the password or key for you. Complete this step manually.",
    SECRET_MODEL_PROJECTION_UNAVAILABLE:
      "The local check for private information did not finish. This request was paused. Completed actions will not be repeated automatically.",
    SECRET_MODEL_RUNTIME_UNSUPPORTED:
      "This agent version cannot protect private information in the message. Update or switch agents and try again. Your content is saved.",
    SECRET_MODEL_IDENTITY_UNAVAILABLE:
      "Sending is paused because the conversation for this content could not be verified. Try again later. Completed actions will not be repeated.",
    SECRET_MODEL_SCOPE_INVALID:
      "Sending is paused because this conversation cannot continue safely. Your content is saved.",
    SECRET_DISCLOSURE_EXPIRED:
      "The send request ended or its confirmation expired. Check the latest status in the conversation.",
    SECRET_DISCLOSURE_CANCELED: "Sending was canceled. Completed actions are unaffected.",
    SECRET_MEDIA_UNAVAILABLE:
      "Private information in this attachment could not be hidden. The attachment was not sent.",
    SECRET_MEDIA_SPEECH_UNAVAILABLE:
      "Speech recognition is unavailable on this device. The attachment was not sent.",
    SECRET_MEDIA_INVALID:
      "Could not read this attachment. Check the file and attach it again. The attachment was not sent.",
    SECRET_MEDIA_CAPACITY:
      "This attachment could not be processed on this device. Use a smaller file or send text. The attachment was not sent.",
    SECRET_MEDIA_TIMEOUT:
      "Processing the attachment took too long. Try again later. The attachment was not sent.",
    SECRET_MEDIA_CANCELED: "Attachment processing was canceled. The attachment was not sent.",
  },
  chatRequests: {
    SERVICE_UNAVAILABLE: "Shoggoth Service is temporarily unavailable.",
    BACKEND_NOT_READY: "The Shoggoth agent is temporarily unavailable.",
    RUNTIME_AUTH_REQUIRED:
      "The agent is signed out or its sign-in has expired. Sign in under Models and try again.",
    CHAT_SESSION_INVALID: "The Shoggoth session ID is invalid.",
    CHAT_ATTACHMENT_INVALID:
      "The attachments are invalid or exceed the limits. Attach them again. You can add up to 8 attachments, 50 MB total, and 25 MB per image or audio file.",
    CHAT_LOCAL_FILE_UNREADABLE: "The local attachment could not be opened. Select the file again.",
    CHAT_ATTACHMENT_DELIVERY_FAILED:
      "The attachment could not be saved to the Agent’s inbound folder. Check that the folder is writable and try again.",
    CHAT_PAGE_QUOTE_UNAVAILABLE:
      "The quoted Page could not be read. Select the Page quote again and retry. Your message was not sent.",
    INSPIRATION_ATTACHMENT_UNSUPPORTED: "Spark Notes sessions do not support attachments yet.",
    ATTACHMENT_UPLOAD_CANCELED: "The attachment upload was canceled.",
    PLUGIN_PLATFORM_RETIRED:
      "The old plugin selection is no longer available. Select the connector account again.",
    OPEN_CONNECTOR_RETIRED:
      "OpenConnector was retired. The request could not be sent with the old account selection.",
    WORK_RUN_SEND_REJECTED: "This message was not accepted. Send it again.",
  },
  chatOperational: {
    RUN_FAILED:
      "The task could not be completed. Try again later, or check the model and sign-in status if this continues.",
    RUN_CANCELED: "The task was canceled.",
    SERVICE_DISCONNECTED: "Lost connection to the background service. Try again later.",
    REQUEST_TIMEOUT: "The request timed out. Try again later.",
    WORKSPACE_RESOLUTION_FAILED:
      "Could not resolve this session’s working directory. Check the workspace settings and try again.",
    CODEX_DESKTOP_NOT_FOUND:
      "The original Codex client conversation could not be found. Start a new session to continue.",
    CODEX_DESKTOP_HISTORY_UNAVAILABLE:
      "Could not read the Codex client conversation history. Try again later.",
    CODEX_DESKTOP_OWNER_UNAVAILABLE:
      "Could not connect to the Codex client conversation. Try again later.",
    CODEX_PROMPT_SETUP_FAILED:
      "Could not prepare the input confirmation prompt. Send the message again.",
    MEMORY_FLUSH_FAILED: "Could not organize conversation memory for this turn. Try again.",
    MEMORY_FLUSH_RECOVERY_REQUIRED:
      "Conversation memory needs a recovery check before continuing. Try again later.",
    MEMORY_FLUSH_TOO_LARGE:
      "Pending memory updates exceed the single-pass limit. Start a new session or shorten your message.",
    MEMORY_SECRET_REJECTED:
      "Possible credentials were detected in pending memory updates. This turn paused; review the content and try again.",
    MEMORY_SOURCE_REVOKED:
      "A referenced memory source was withdrawn. This turn paused; revise your question and try again.",
    MEMORY_SCOPE_REVOKED: "Memory access scope changed. This turn paused; send your message again.",
    MEMORY_SESSION_REVOKED:
      "Memory access for this session was withdrawn. Start a new session to continue.",
    MEMORY_SESSION_CHANGED: "Session memory state changed. Refresh and try again.",
    MEMORY_IMPORT_BINDING_STALE: "The binding for imported memory changed. Refresh and try again.",
    MEMORY_IMPORT_SOURCE_UNAVAILABLE: "Could not read the memory import source. Try again later.",
    MEMORY_IMPORT_PROFILE_UNAVAILABLE:
      "The agent owning this memory is currently unavailable. Check its settings and try again.",
    MEMORY_MODEL_SELECTION_INVALID:
      "The selected memory model is invalid. Choose another model in Memory settings.",
    MODEL_ONLY_ACCEPTANCE_UNKNOWN:
      "Could not confirm whether background model processing finished. Check again shortly.",
    MEMORY_TRANSACTION_UNSETTLED:
      "A previous memory write is still waiting for confirmation. Try again shortly.",
    MEMORY_WRITE_UNCERTAIN:
      "Could not confirm whether memory changes were saved. Refresh and try again.",
    MEMORY_REVISION_CONFLICT: "Memory was updated concurrently. Try again.",
    RECALL_POLICY_UNAVAILABLE: "Could not load the memory recall policy. Try again later.",
    POLICY_REJECTED:
      "This model or runtime selection is not allowed by the agent’s policy. Check settings and try again.",
    CHAT_SESSION_REVISION_CONFLICT: "The conversation was updated. Refresh and try again.",
    CHAT_SEND_TOO_LARGE:
      "This message or its attachments exceed the size limit. Shorten the text or remove large files.",
    THREAD_ACTIVE_TURN_CONFLICT:
      "Another task is still running in this conversation. Wait for it to finish before sending.",
    RUNTIME_SELECTION_UNAVAILABLE:
      "The selected runtime is currently unavailable. Choose another runtime and try again.",
    RUNTIME_SELECTION_POLICY_STALE:
      "Runtime configuration changed. Select a runtime again and retry.",
    RUNTIME_NOT_INSTALLED:
      "This local CLI is not installed or cannot be executed. Install it first before connecting.",
    NATIVE_RUNTIME_DISABLED:
      "This runtime is disabled. Re-enable it in Settings before running tasks.",
    RUNTIME_RELEASE_DISABLED: "This runtime is not enabled in the current release.",
    BINDING_DISABLED: "This runtime binding is disabled. Enable it under Models and try again.",
    ACCOUNT_NOT_AUTHENTICATED:
      "This account is signed out or its sign-in expired. Sign in again under Models and retry.",
    ACCOUNT_AUTH_UNKNOWN: "Could not verify the account’s sign-in status. Try again later.",
    MODEL_ROUTE_UNSUPPORTED:
      "This account or runtime does not support the selected model route. Choose another model.",
    ATTACHMENT_UNSUPPORTED:
      "This model or runtime does not support this attachment type. Remove it or choose another model.",
    PERMISSION_ENFORCEMENT_UNPROVEN:
      "Could not verify permission boundaries for this runtime. This turn paused.",
    WORKSPACE_REQUIRED:
      "Configure a valid working directory for this session first, then try again.",
    CONTEXT_TRANSPORT_EXCEEDED:
      "The conversation exceeds the runtime’s transfer capacity. Compact context or start a new session.",
    CONTEXT_RECORD_TOO_LARGE:
      "A single history item exceeds the summarization limit. Start a new session to continue.",
    CONTEXT_CONTENT_UNAVAILABLE: "Some original history items could not be read. Try again later.",
    CONTEXT_CONTENT_CORRUPT:
      "Some history items failed integrity verification and could not be summarized.",
    SESSION_MODEL_PROVIDER_UNAVAILABLE:
      "This session’s model source is no longer available. Choose a model again from the model menu.",
    SESSION_MODEL_PROVIDER_INVALID:
      "The selected model source is invalid. Choose a model again from the model menu.",
    CHAT_RUNTIME_HISTORY_CAPACITY:
      "This session reached its native history limit. Start a new session to continue.",
    CHAT_RUNTIME_SWITCH_PENDING:
      "A previous runtime switch is still completing. Try again shortly.",
    PROACTIVE_RUNTIME_UNVERIFIED: "This runtime has not passed verification for proactive tasks.",
    PROACTIVE_SCOPE_INVALID: "The task scope is invalid or has expired. Refresh and try again.",
    CHAT_SESSION_NOT_READY: "This conversation is not ready yet. Try again shortly.",
    CHAT_SESSION_DELETED: "This conversation has been deleted.",
    CHAT_SESSION_MODEL_NOT_AVAILABLE:
      "The selected model is currently unavailable. Choose another model.",
    CHAT_SESSION_MODEL_SETTINGS_INVALID:
      "The selected model does not support this reasoning level or fast mode. Adjust settings and retry.",
    INVALID_PARAMS: "Invalid request parameters. Refresh and try again.",
    INTERNAL_ERROR:
      "The background service encountered an error while handling the request. Try again later.",
  },
  renderer: {
    CHAT_CONTENT_RECOVERY_FAILED: "Could not recover the chat content. Reload the session.",
    CHAT_HISTORY_INCOMPLETE: "Could not load the full chat history. Try again.",
    CODEX_INPUT_TIMEOUT: gwErrors.inputTimeout,
    SERVICE_RESTARTED: "Agent Service restarted and interrupted the task. Try again.",
    UI_CARD_UNAVAILABLE: "The card is temporarily unavailable.",
    UI_FEATURE_UNAVAILABLE: "Interactive cards are currently unavailable.",
    UI_SOURCE_INVALIDATED: "The card’s source is no longer available.",
    UI_SCRIPT_RELOAD: "The card’s script encountered an error. You can reload the card.",
    UI_UNRESPONSIVE_RELOAD: "The card is not responding. You can reload it.",
    UI_UNAVAILABLE_RELOAD: "The card is temporarily unavailable. You can reload it.",
    UI_EXPORT_UNVERIFIED: "Could not verify the card’s source.",
    UI_EXPORT_UNAVAILABLE: "The source is temporarily unavailable.",
    UI_ACTION_NOT_RECORDED: "Could not record this action. Restore local storage first.",
    UI_ACTION_UNCERTAIN: "The action’s result is unconfirmed.",
    UI_CANCEL_UNAVAILABLE: "Could not cancel the action.",
    UI_LEGACY_UNAVAILABLE: "The older card is temporarily unavailable.",
    LEARNING_FAILED: "The automatic learning operation did not finish.",
  },
} satisfies typeof zh;
