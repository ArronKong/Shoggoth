type TranslationShape<T> = {
  [K in keyof T]: T[K] extends string ? string : TranslationShape<T[K]>;
};

export const GROUP_ERROR_ZH = {
  turn: {
    generic: "{{name}} 这一轮没有完成，请点击重试；若持续失败，请检查该成员的模型或登录状态",
    genericWithReason: "{{name}} 这一轮没有完成：{{reason}}",
    auth: "{{name}} 登录验证失败，请前往「模型」重新登录后重试",
    authUnavailable: "暂时无法确认 {{name}} 的登录状态，请稍后点击重试",
    quota: "{{name}} 所在账号的额度已用尽，请补充额度或更换模型后重试",
    freeQuota: "{{name}} 的免费用量已达上限，请更换模型或等额度恢复后重试",
    spendingLimit: "{{name}} 所在账号已达到消费上限，请检查服务商设置后重试",
    accountBlocked: "{{name}} 所在账号被模型服务商限制访问，请检查账号状态或更换模型后重试",
    rateLimited: "{{name}} 使用的模型服务暂时限流，请稍后重试或更换模型",
    upstreamUnavailable: "{{name}} 使用的模型服务暂时不可用，请稍后重试或更换模型",
    modelUnavailable: "{{name}} 当前所选模型不可用，请在群成员设置中更换模型或跟随默认模型",
    modelCatalogUnavailable: "暂时无法读取 {{name}} 的可用模型列表，请稍后重试",
    modelSettingsInvalid: "{{name}} 所选模型不支持当前的推理档位设置，请调整模型设置后重试",
    connectionLost: "{{name}} 的运行连接意外中断，请点击重试",
    interrupted: "{{name}} 的这次回复被中断了，请点击重试",
    outcomeUnknown: "暂时未能确认 {{name}} 这一轮的执行结果，请稍后重试",
    timeout: "{{name}} 响应超时，请稍后点击重试",
    network: "{{name}} 无法连接模型服务，请检查网络或代理设置后重试",
    regionUnsupported: "{{name}} 当前网络所在地区不受该模型接口支持，请检查网络出口后重试",
    contextFull: "{{name}} 的对话上下文已满且自动整理未完成，请点击重试或精简内容",
    inputTooLarge: "发给 {{name}} 的内容或附件超出单次上限，请精简文字或移除较大附件后重试",
    outputTooLarge: "{{name}} 的单次输出超出安全容量上限，可缩小任务范围后重试",
    maxTokens: "{{name}} 的回复达到单轮长度上限，未能说完，可缩小问题范围后重试",
    maxRequests: "{{name}} 这一轮执行的步骤过多已停止，可拆小任务后重试",
    refused: "{{name}} 拒绝了这次请求，请调整表述后再试",
    permissionRequired: "{{name}} 缺少执行所需权限，请检查该成员的权限或工作区设置",
    workspaceUnavailable: "{{name}} 的工作目录不存在或无法访问，请检查工作区设置后重试",
    busy: "{{name}} 当前正忙，请稍候再点击重试",
    startFailed: "{{name}} 启动运行环境失败，请点击重试；若持续失败，请检查该成员的运行配置",
    toolsUnavailable:
      "{{name}} 未能加载内置工具，请点击重试；若持续失败请在「设置 → 后台服务」重启后台（或从菜单栏「退出后端」后重开）",
    cliNotInstalled:
      "{{name}} 所需的运行组件尚未安装或不可执行，请前往「模型」完成安装与登录后重试",
    cliIncompatible: "{{name}} 使用的 CLI 版本与当前 App 不兼容，请更新后再试",
    protocolError: "{{name}} 与底层运行组件的通信异常，请点击重试或检查组件版本",
    secretBlocked: "{{name}} 这一轮因私密信息保护已暂停，请检查消息或附件中的敏感内容后重试",
    externalUnavailable: "{{name}} 所在的外部运行通道暂时不可用，请稍后重试",
    externalSessionLost: "{{name}} 的原群聊会话已失效，请点击重试以重新建立连接",
    externalUncertain: "{{name}} 这一轮的执行结果暂未确认，请稍后重试",
    hostAuthFailed: "{{name}} 所在设备的身份验证未通过，请检查群宿主配置",
    hostUnavailable: "{{name}} 所在设备暂时无法连接，请检查网络或对方服务状态",
    hostIdentityMismatch: "{{name}} 所在设备的身份核对不一致，请检查设备与成员配置",
    hostLeaseChanged: "{{name}} 所在设备的控制状态已变化，请稍后重试",
    hostCapacity: "{{name}} 所在设备当前较忙，请稍后重试",
    hostAgentMissing: "在对应设备上找不到 {{name}}，请检查成员配置",
    hostFailed: "{{name}} 所在设备未能完成这次执行，请检查连接状态后重试",
    memoryFailed: "{{name}} 整理记忆时出错，请点击重试",
    withDetail: "{{name}}：{{reason}}",
  },
  upstream: {
    insufficientBalance: "账号余额不足，请充值或更换模型后重试",
    unauthorized: "登录或 API Key 验证失败，请检查账号凭据",
    forbidden: "账号没有访问权限，请检查服务商权限或地区限制",
    notFound: "模型或接口地址不可用，请检查模型配置",
    rateLimited: "请求过于频繁，模型服务暂时限流，请稍后重试",
    serverError: "模型服务商暂时故障，请稍后重试",
    networkError: "网络连接异常，请检查网络或代理设置后重试",
    timeout: "等待模型响应超时，请稍后重试",
    badRequest: "请求参数被模型服务拒绝，请检查模型设置后重试",
  },
  journal: {
    GROUP_DRAFT_CONFLICT: "草稿在其他窗口被修改，请先核对当前内容",
    GROUP_JOURNAL_ALREADY_OPEN: "发送日志正在被另一个窗口占用，请稍后重试",
    GROUP_JOURNAL_BLOCKED: "本地发送日志存储暂时被占用，请稍后重试",
    GROUP_JOURNAL_CALLER_REQUIRED: "当前窗口缺少本地存储访问权限，请重新打开应用窗口",
    GROUP_JOURNAL_CALLER_RETIRED: "当前窗口会话已失效，请刷新或重新打开窗口",
    GROUP_JOURNAL_COMMIT_UNKNOWN: "暂时无法确认发送记录是否已写入本地存储，请重新核对",
    GROUP_JOURNAL_CORRUPT: "本地发送日志校验未通过，可点击「查看原输入」只读找回内容",
    GROUP_JOURNAL_FULL: "本地发送日志容量已满，请先处理待核对记录或精简内容",
    GROUP_JOURNAL_INVALID: "发送记录数据格式无效，请重新核对",
    GROUP_JOURNAL_MIGRATED: "发送日志已迁移到新的本地存储，请刷新后重试",
    GROUP_JOURNAL_NATIVE_UNAVAILABLE: "桌面端发送日志通道暂不可用，请稍后重试或重启 App",
    GROUP_JOURNAL_OWNER_CHANGED: "当前群聊的服务实例已变化，请刷新后再核对发送记录",
    GROUP_JOURNAL_RECOVERY_CHANGED: "读取原输入期间记录发生了变化，请点击「从头读取」",
    GROUP_JOURNAL_RECOVERY_UNAVAILABLE: "暂时无法只读打开本地发送记录，请检查存储后重试",
    GROUP_JOURNAL_SCOPE_UNAVAILABLE: "尚未确认当前群聊的服务身份，请等待连接恢复后重试",
    GROUP_JOURNAL_UNAVAILABLE: "本地发送日志存储暂不可用，请稍后重试",
    GROUP_JOURNAL_UNSAFE_PATH: "本地发送日志目录权限或路径校验未通过，已停止写入以保护数据",
    GROUP_JOURNAL_WRITE_FAILED: "写入本地发送日志失败，请确认磁盘空间充足后重试",
    GROUP_SEND_LOOKUP_IDENTITY_MISMATCH: "返回的发送回执与当前群聊不匹配，请重新核对",
    GROUP_SEND_LOOKUP_UNKNOWN: "暂时无法确认这条消息是否已送达，请稍后再点「核对原发送」",
    GROUP_SEND_LOOKUP_UNVERIFIED: "服务端返回的发送记录未通过完整性核验，请稍后重新核对",
    GROUP_SEND_NOT_FOUND: "服务端暂未查到这条消息，你可以点击「按原 ID 重试」重新发送",
    GROUP_SEND_PAYLOAD_CONFLICT: "原发送记录的内容与当前记录不一致，已停止覆盖以防误发",
    unknown: "本地发送记录暂时异常，请稍后重新核对",
  },
  protocol: {
    GROUP_HOST_REMOTE_DISABLED: "远程群宿主暂未启用",
    GROUP_HOST_CONFIG_INVALID: "群宿主连接参数无效",
    GROUP_HOST_IDENTITY_MISMATCH: "群宿主身份不匹配，请核对设备与成员",
    GROUP_HOST_AUTH_FAILED: "群宿主认证失败",
    GROUP_HOST_UNAVAILABLE: "群宿主当前不可用",
    GROUP_HOST_OWNER_CHANGED: "这台设备已失去群宿主的写入租约",
    GROUP_HOST_LEASE_EXPIRED: "群宿主租约已过期，正在核对原运行",
    GROUP_HOST_GROUP_STOPPED: "这个群已停止，不能启动新执行",
    GROUP_HOST_PREPARATION_PENDING: "原会话准备结果待核对，尚未重复启动",
    GROUP_CHAT_INVALID: "群聊参数无效",
    GROUP_CHAT_UNAVAILABLE: "群聊服务暂不可用",
    GROUP_CHAT_NOT_FOUND: "群聊不存在",
    GROUP_CHAT_ARCHIVED: "群聊已归档",
    GROUP_CHAT_DELETED: "群聊已删除或正在停止执行，不能再进行新动作",
    GROUP_CHAT_FORCE_DELETE_CONFLICT: "只有正在删除的群才能强制删除",
    GROUP_CHAT_REVISION_CONFLICT: "群聊已被更新，请刷新后重试",
    GROUP_CHAT_OPERATION_CONFLICT: "同一次操作的内容发生了变化",
    GROUP_CHAT_MESSAGE_CONFLICT: "这条消息的重传内容与原消息不一致",
    GROUP_CHAT_POLICY_CONFLICT: "群设置已变化，请核对原输入后重新发送",
    GROUP_CHAT_POLICY_CHANGED: "群设置已变化或尚未确认，请刷新并核对原输入后重新发送",
    GROUP_CHAT_OWNER_CHANGED: "群聊所属实例已变化，请核对原发送记录",
    GROUP_CHAT_MEMBER_LIMIT: "群成员数量需保持在 2–32 位之间",
    GROUP_CHAT_MEMBER_DUPLICATE: "这个 Agent 已经在群里",
    GROUP_CHAT_MEMBER_NOT_FOUND: "群成员不存在或已移除",
    GROUP_CHAT_MEMBER_UNSUPPORTED: "这个后端的 Agent 暂不支持入群",
    GROUP_CHAT_DISABLED: "多 Agent 群聊已在设置中关闭",
    GROUP_CHAT_PROFILE_UNAVAILABLE: "Agent 不存在或未启用",
    GROUP_CHAT_MODEL_UNAVAILABLE: "所选模型当前不可用，请在成员设置中重新选择或跟随 Agent 默认模型",
    GROUP_CHAT_MODEL_CATALOG_UNAVAILABLE: "暂时无法读取该成员的模型目录，请重试",
    GROUP_CHAT_NOTHING_TO_RETRY: "这位成员现在没有可以重试的回合",
    GROUP_CHAT_QUEUE_LIMIT: "待答请求已达上限，请等待或停止已有请求后再发送",
    GROUP_CHAT_REQUEST_NOT_FOUND: "关联的讨论不存在或不属于这个群",
    GROUP_RESULT_MISMATCH: "完整结果或分页位置不匹配，请重新读取",
    GROUP_RESULT_INVALID: "结果内容无效",
    GROUP_CHAT_RESPONSE_EXPIRED: "群聊快照已过期，请重新读取最新状态",
    GROUP_CHAT_RESPONSE_TOO_LARGE: "群聊内容过多，暂时无法读取完整状态",
    GROUP_CHAT_REPLY_NOT_FOUND: "被引用的消息不存在",
    GROUP_CHAT_ATTACHMENT_INVALID: "附件无效，或者还没有上传完成",
    CHAT_LOCAL_FILE_UNREADABLE: "本地附件无法打开。请重新选择文件。",
    GROUP_CHAT_INTERACTION_EXPIRED: "这个请求已经失效，请查看最新状态",
    GROUP_CHAT_INTERACTION_INVALID: "回应内容不符合这个请求",
    GROUP_TASK_NOT_FOUND: "任务不存在",
    GROUP_CHAT_STORE_CORRUPT: "群聊数据需要恢复核对",
    SERVICE_RECOVERY_REQUIRED:
      "群聊记录需要恢复，请在「设置 → 后台服务」修复或重启后台（或按 ⌘Q 退出并重开 Shoggoth）后核对原消息",
  },
};

export const GROUP_ERROR_EN: TranslationShape<typeof GROUP_ERROR_ZH> = {
  turn: {
    generic:
      "{{name}} could not finish this turn. Click Retry, or check this member’s model and sign-in status if this persists.",
    genericWithReason: "{{name}} could not finish this turn: {{reason}}",
    auth: "{{name}} failed sign-in verification. Sign in again under Models and retry.",
    authUnavailable: "Could not verify {{name}}’s sign-in status. Try again shortly.",
    quota: "The account used by {{name}} is out of quota. Add quota or switch models and retry.",
    freeQuota:
      "{{name}} reached its free usage limit. Switch models or wait for the quota to reset.",
    spendingLimit:
      "The account used by {{name}} reached its spending limit. Check provider billing settings and retry.",
    accountBlocked:
      "The model provider restricted the account used by {{name}}. Check account status or switch models.",
    rateLimited:
      "{{name}}’s model service is temporarily rate-limited. Wait a moment and retry, or switch models.",
    upstreamUnavailable:
      "{{name}}’s model service is temporarily unavailable. Try again later or choose another model.",
    modelUnavailable:
      "{{name}}’s selected model is unavailable. Pick another model in member settings or follow the default.",
    modelCatalogUnavailable: "Could not load available models for {{name}}. Try again shortly.",
    modelSettingsInvalid:
      "{{name}}’s selected model does not support the current reasoning settings. Adjust them and retry.",
    connectionLost: "{{name}}’s runtime connection was interrupted unexpectedly. Click Retry.",
    interrupted: "{{name}}’s reply was interrupted. Click Retry.",
    outcomeUnknown: "Could not confirm the outcome of {{name}}’s turn. Try again shortly.",
    timeout: "{{name}} timed out waiting for a response. Try again shortly.",
    network:
      "{{name}} could not reach the model service. Check your network or proxy settings and retry.",
    regionUnsupported:
      "{{name}}’s model API does not support your current network region. Check your network egress and retry.",
    contextFull:
      "{{name}}’s conversation context is full and automatic compaction did not finish. Click Retry or shorten the message.",
    inputTooLarge:
      "The message or attachments for {{name}} exceed the single-turn limit. Shorten the text or remove large attachments.",
    outputTooLarge: "{{name}}’s output exceeded the safety size limit. Narrow the task and retry.",
    maxTokens: "{{name}} reached this turn’s output length limit. Narrow the request and retry.",
    maxRequests:
      "{{name}} reached the maximum number of steps for one turn. Split the task into smaller parts and retry.",
    refused: "{{name}} refused this request. Rephrase and try again.",
    permissionRequired:
      "{{name}} lacks permission for the required action. Check its permissions or workspace settings.",
    workspaceUnavailable:
      "{{name}}’s workspace directory is missing or inaccessible. Check workspace settings and retry.",
    busy: "{{name}} is currently busy. Wait a moment and click Retry.",
    startFailed:
      "{{name}} failed to start its runtime. Click Retry, or check this member’s runtime setup if this persists.",
    toolsUnavailable:
      "{{name}} could not load built-in tools. Click Retry, or restart the background service in Settings (or quit the backend from the menu bar and reopen).",
    cliNotInstalled:
      "{{name}}’s runtime component is not installed or unavailable. Install and sign in under Models first.",
    cliIncompatible: "{{name}}’s CLI version is incompatible with this app. Update and try again.",
    protocolError:
      "Communication with {{name}}’s runtime failed. Click Retry or check version compatibility.",
    secretBlocked:
      "{{name}}’s turn paused to protect sensitive credentials. Check your message or attachments and retry.",
    externalUnavailable:
      "The external runtime channel for {{name}} is temporarily unavailable. Try again shortly.",
    externalSessionLost: "{{name}}’s previous group session expired. Click Retry to reconnect.",
    externalUncertain:
      "Could not confirm the outcome of {{name}}’s external run. Try again shortly.",
    hostAuthFailed: "Authentication failed for {{name}}’s remote device. Check the host settings.",
    hostUnavailable:
      "Could not reach {{name}}’s remote device. Check the network and host service.",
    hostIdentityMismatch:
      "Identity verification failed for {{name}}’s remote device. Check host and member settings.",
    hostLeaseChanged:
      "Connection ownership changed for {{name}}’s remote device. Try again shortly.",
    hostCapacity: "{{name}}’s remote device is currently busy. Try again shortly.",
    hostAgentMissing:
      "{{name}} could not be found on its remote device. Check member configuration.",
    hostFailed:
      "{{name}}’s remote device could not complete this turn. Check connection status and retry.",
    memoryFailed: "{{name}} encountered a memory error. Click Retry.",
    withDetail: "{{name}}: {{reason}}",
  },
  upstream: {
    insufficientBalance: "insufficient account balance; top up or switch models",
    unauthorized: "authentication or API key failed; check account credentials",
    forbidden: "access was denied by the provider; check account permissions or region",
    notFound: "the model or API endpoint was not found; check model settings",
    rateLimited: "rate-limited by the model provider; try again shortly",
    serverError: "temporary provider outage; try again shortly",
    networkError: "network connection error; check your network or proxy",
    timeout: "timed out waiting for the model; try again shortly",
    badRequest: "the request was rejected by the model service; check settings",
  },
  journal: {
    GROUP_DRAFT_CONFLICT:
      "The draft was modified in another window. Review your text before continuing.",
    GROUP_JOURNAL_ALREADY_OPEN: "The send journal is open in another window. Try again shortly.",
    GROUP_JOURNAL_BLOCKED: "Local send journal storage is temporarily busy. Try again shortly.",
    GROUP_JOURNAL_CALLER_REQUIRED:
      "This window cannot access local journal storage. Reopen the app window.",
    GROUP_JOURNAL_CALLER_RETIRED: "This window session has expired. Reload or reopen the window.",
    GROUP_JOURNAL_COMMIT_UNKNOWN:
      "Could not confirm whether the send record was saved locally. Check storage again.",
    GROUP_JOURNAL_CORRUPT:
      "Local send journal verification failed. Use View original input to read your text safely.",
    GROUP_JOURNAL_FULL:
      "Local send journal storage is full. Clear pending items or shorten your message.",
    GROUP_JOURNAL_INVALID: "The send journal request is invalid. Check again.",
    GROUP_JOURNAL_MIGRATED: "The send journal was migrated to new storage. Refresh and try again.",
    GROUP_JOURNAL_NATIVE_UNAVAILABLE:
      "Desktop send journal storage is temporarily unavailable. Retry or restart the app.",
    GROUP_JOURNAL_OWNER_CHANGED:
      "The group service instance changed. Refresh before verifying send records.",
    GROUP_JOURNAL_RECOVERY_CHANGED: "The journal changed while reading. Click Read from start.",
    GROUP_JOURNAL_RECOVERY_UNAVAILABLE:
      "Could not open local send records for recovery. Check storage and try again.",
    GROUP_JOURNAL_SCOPE_UNAVAILABLE:
      "The group service identity is not confirmed yet. Wait for reconnection and retry.",
    GROUP_JOURNAL_UNAVAILABLE:
      "Local send journal storage is temporarily unavailable. Try again later.",
    GROUP_JOURNAL_UNSAFE_PATH:
      "Local send journal path or permission check failed. Writing paused to protect your data.",
    GROUP_JOURNAL_WRITE_FAILED:
      "Could not write to the local send journal. Check free disk space and try again.",
    GROUP_SEND_LOOKUP_IDENTITY_MISMATCH:
      "The delivery receipt does not match this group. Check again.",
    GROUP_SEND_LOOKUP_UNKNOWN:
      "Could not confirm whether this message was delivered yet. Try checking again shortly.",
    GROUP_SEND_LOOKUP_UNVERIFIED:
      "The server’s delivery receipt could not be verified. Try checking again.",
    GROUP_SEND_NOT_FOUND:
      "This message was not found on the server yet. You can click Retry with original ID.",
    GROUP_SEND_PAYLOAD_CONFLICT:
      "The original send record does not match this content. Overwrite was blocked for safety.",
    unknown: "Local send journal is temporarily unavailable. Check again shortly.",
  },
  protocol: {
    GROUP_HOST_REMOTE_DISABLED: "Remote group hosts are not enabled.",
    GROUP_HOST_CONFIG_INVALID: "Invalid group host connection settings.",
    GROUP_HOST_IDENTITY_MISMATCH:
      "Group host identity does not match. Check the device and member settings.",
    GROUP_HOST_AUTH_FAILED: "Group host authentication failed.",
    GROUP_HOST_UNAVAILABLE: "The group host is currently unavailable.",
    GROUP_HOST_OWNER_CHANGED: "This device lost write ownership for the group host.",
    GROUP_HOST_LEASE_EXPIRED: "The group host lease expired. Checking the original run.",
    GROUP_HOST_GROUP_STOPPED: "This group has stopped and cannot start new runs.",
    GROUP_HOST_PREPARATION_PENDING: "Session preparation is still being confirmed.",
    GROUP_CHAT_INVALID: "Invalid group chat parameters.",
    GROUP_CHAT_UNAVAILABLE: "Group chat service is temporarily unavailable.",
    GROUP_CHAT_NOT_FOUND: "Group chat not found.",
    GROUP_CHAT_ARCHIVED: "This group chat is archived.",
    GROUP_CHAT_DELETED:
      "This group chat is deleted or stopping and can no longer accept new actions.",
    GROUP_CHAT_FORCE_DELETE_CONFLICT:
      "Only a group that is currently deleting can be force-deleted.",
    GROUP_CHAT_REVISION_CONFLICT: "This group chat was updated. Refresh and try again.",
    GROUP_CHAT_OPERATION_CONFLICT: "The contents of this operation changed.",
    GROUP_CHAT_MESSAGE_CONFLICT: "The retried message does not match the original content.",
    GROUP_CHAT_POLICY_CONFLICT: "Group settings changed. Review your message and send again.",
    GROUP_CHAT_POLICY_CHANGED:
      "Group settings changed or are unconfirmed. Refresh, review your message, and send again.",
    GROUP_CHAT_OWNER_CHANGED: "The group chat instance changed. Check your pending send records.",
    GROUP_CHAT_MEMBER_LIMIT: "A group must have between 2 and 32 members.",
    GROUP_CHAT_MEMBER_DUPLICATE: "This agent is already in the group.",
    GROUP_CHAT_MEMBER_NOT_FOUND: "This group member does not exist or was removed.",
    GROUP_CHAT_MEMBER_UNSUPPORTED: "Agents from this backend cannot join group chats yet.",
    GROUP_CHAT_DISABLED: "Multi-agent group chat is turned off in Settings.",
    GROUP_CHAT_PROFILE_UNAVAILABLE: "This agent does not exist or is disabled.",
    GROUP_CHAT_MODEL_UNAVAILABLE:
      "The selected model is unavailable. Pick another model in member settings or follow the agent default.",
    GROUP_CHAT_MODEL_CATALOG_UNAVAILABLE:
      "Could not load this member’s available models. Try again.",
    GROUP_CHAT_NOTHING_TO_RETRY: "This member has no failed turn to retry.",
    GROUP_CHAT_QUEUE_LIMIT:
      "Too many pending requests. Wait for or stop existing requests before sending.",
    GROUP_CHAT_REQUEST_NOT_FOUND: "The referenced discussion does not exist in this group.",
    GROUP_RESULT_MISMATCH:
      "The message content or page offset did not match. Reload and try again.",
    GROUP_RESULT_INVALID: "The result content is invalid.",
    GROUP_CHAT_RESPONSE_EXPIRED: "This group snapshot expired. Reload the latest state.",
    GROUP_CHAT_RESPONSE_TOO_LARGE: "Group chat content is too large to read in one response.",
    GROUP_CHAT_REPLY_NOT_FOUND: "The quoted message no longer exists.",
    GROUP_CHAT_ATTACHMENT_INVALID: "Attachments are invalid or have not finished uploading.",
    CHAT_LOCAL_FILE_UNREADABLE: "The local attachment could not be opened. Select the file again.",
    GROUP_CHAT_INTERACTION_EXPIRED: "This prompt has expired. Check the latest status.",
    GROUP_CHAT_INTERACTION_INVALID: "Your response is not valid for this prompt.",
    GROUP_TASK_NOT_FOUND: "Task not found.",
    GROUP_CHAT_STORE_CORRUPT: "Group chat data needs recovery verification.",
    SERVICE_RECOVERY_REQUIRED:
      "Group chat records need recovery. Repair or restart the background service in Settings (or quit with ⌘Q and reopen Shoggoth), then check your original message.",
  },
};
