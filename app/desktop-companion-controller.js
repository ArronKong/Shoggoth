"use strict";

const { execFile } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const path = require("node:path");
const { CHAT_MAX_PROMPT_BYTES } = require("./agent-service/chat-attachments");
const { shouldOpenExternalUrl } = require("./board-widget-navigation");
const { MIN_COMPANION_SIZE } = require("./core/config-store");
const {
  createCompanionVoice,
  createCompanionDictation,
  createProgressReader,
  spokenParts,
} = require("./desktop-companion-voice");
const { retryDelay, transportFailure } = require("./desktop-companion-connection");
const { createRealtimeTurn } = require("./desktop-companion-realtime");
const { createGeminiSession, describeScreen } = require("./desktop-companion-gemini");
const { createOpenAISession } = require("./desktop-companion-openai");
const { checkedVoiceText } = require("./desktop-companion-context");
const { similarIdleImage } = require("./desktop-companion-vision");
const { createTaskReply, reportText } = require("./desktop-companion-task");
const { previewRealtime } = require("./desktop-companion-preview");
const { findModel, openAILive, canStreamScreen } = require("./desktop-companion-providers");
const { createActions } = require("./desktop-companion-actions");
const { createCompanionTrace } = require("./desktop-companion-trace");
const { bidiGemini } = require("./core/companion-actions");
const { sameWindow, instantPlan } = require("./core/companion-intent");

const PREFIX = "shoggoth:companion:";
const ROUTE = "#/desktop-companion";
const PANEL_WIDTH = 368,
  ORB_SIZE = 50;
function minimumHeight(chat, pending) {
  if (pending || chat.history.length || chat.hasThread || chat.caption) return 220;
  if (chat.paused || chat.error === "COMPANION_SENSITIVE") return 150;
  // Leave room for a three-line error above the single-row composer.
  if (chat.error) return 158;
  return MIN_COMPANION_SIZE.height;
}
function panelHeight(chat, pending) {
  const min = minimumHeight(chat, pending);
  if (chat.panelSize?.height) return Math.max(min, chat.panelSize.height);
  if (pending || chat.history.length || chat.hasThread || chat.caption)
    return chat.paused ? 388 : 397;
  return min;
}
const fail = (code) => {
  throw Object.assign(new Error("Companion unavailable"), { code });
};
const agentKey = (agent) => JSON.stringify([agent.backendId, agent.profileId]);
const alive = (win) => win && !win.isDestroyed() && !win.webContents.isDestroyed();

function withPanelGlass(app, win, apply) {
  if (process.platform !== "darwin") return false;
  try {
    const resources = app.isPackaged
      ? process.resourcesPath
      : path.join(__dirname, "..", ".vendor");
    const bridge = require(path.join(resources, "companion-glass", "companion-glass.node"));
    return apply(bridge, Number(win.getMediaSourceId().split(":")[1]));
  } catch {
    // The renderer can also run without the optional development binary.
    return false;
  }
}
const setPanelGlass = (app, win, enabled) =>
  withPanelGlass(app, win, (bridge, id) => bridge.setGlass(id, enabled));
const maskPanel = (app, win, { x, y, closing, duration }) =>
  withPanelGlass(app, win, (bridge, id) => bridge.reveal(id, x, y, ORB_SIZE, closing, duration));

function requestFrame(binary, request, signal) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      binary,
      ["--companion"],
      {
        signal,
        timeout: 12_000,
        maxBuffer: 2 * 1024 * 1024,
        env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LANG: "en_US.UTF-8" },
      },
      (err, output) => {
        try {
          if (err) fail("CAPTURE");
          const result = JSON.parse(output);
          if (result.error) fail(result.error === "source" ? "SOURCE" : "CAPTURE");
          resolve(result);
        } catch (error) {
          reject(error);
        }
      },
    );
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify(request) + "\n");
  });
}

function relativePoint({ x, y }, frame, panel) {
  if (x >= panel.x && y >= panel.y && x < panel.x + panel.width && y < panel.y + panel.height)
    return null;
  const [left, top, width, height] = frame;
  const point = [(x - left) / width, (y - top) / height];
  return point.every((v) => v >= 0 && v <= 1)
    ? point.map((v) => Math.round(v * 1000) / 1000)
    : null;
}

function createDesktopCompanionController({
  app,
  BrowserWindow,
  Menu,
  ipcMain,
  screen,
  systemPreferences,
  desktopCapturer,
  shell,
  powerMonitor,
  registry,
  configStore,
  safeStorage,
  getLocale,
  getMainWindow,
  getUiOrigin,
  openSettings,
  mediaBinary = path.join(
    app.isPackaged ? process.resourcesPath : path.join(__dirname, "..", ".vendor"),
    "local-media",
    "shoggoth-secret-media",
  ),
  dictation = createCompanionDictation(mediaBinary),
  socketFactory,
  rtcFactory,
  capture = (input, signal) => requestFrame(mediaBinary, input, signal),
}) {
  let panel = null,
    active = null,
    operation = null,
    disposed = false,
    opening = false,
    epoch = 0;
  let agents = [];
  const voice = createCompanionVoice({ configStore, safeStorage });
  let call = null,
    playback = null,
    voiceEdit = null,
    audition = null;
  const zh = () => getLocale() === "zh-CN";
  const prefs = () => configStore.read().companion;
  let sizeTimer,
    motionTimer,
    motionId = 0;
  function savePanelSize() {
    if (!sizeTimer) return;
    clearTimeout(sizeTimer);
    sizeTimer = null;
    try {
      configStore.write({ companion: { ...prefs(), panelSize: active.panelSize } });
    } catch {
      console.warn("[companion] Could not save the panel size");
    }
  }
  const allowed = () => systemPreferences.getMediaAccessStatus("screen") === "granted";
  const trusted = (event, win, route) => {
    if (
      !alive(win) ||
      event.sender !== win.webContents ||
      event.senderFrame !== win.webContents.mainFrame
    )
      return false;
    try {
      const url = new URL(event.senderFrame.url);
      return (
        url.origin === new URL(getUiOrigin()).origin && (!route || url.hash.split("?")[0] === route)
      );
    } catch {
      return false;
    }
  };
  const currentScreen = (bounds) => {
    const display = screen.getDisplayMatching(bounds);
    return { id: "screen:" + display.id, name: zh() ? "当前屏幕" : "Current screen" };
  };
  const sourceFor = (chat, bounds) => chat.windowSource || currentScreen(bounds);
  const selected = () =>
    agents.find((row) => agentKey(row) === (active ? agentKey(active.target) : prefs().agent)) ||
    agents[0];
  const trace = createCompanionTrace(app.getPath("userData"));
  const actions = createActions({
    BrowserWindow,
    configStore,
    registry,
    zh,
    trace,
    current: (chat, turn) =>
      active === chat &&
      turn === call &&
      voiceVisible() &&
      allowed() &&
      !opening &&
      !chat.previewing &&
      chat.source.id === sourceFor(chat, panel.getBounds()).id,
    notify: () => notify(),
  });
  async function state() {
    const agent = selected();
    // Reading Settings never creates a session, opens a panel or requests screen access.
    const owner = agent && registry.getBackend(agent.backendId);
    const catalog = owner?.getBackendDescriptor().surfaces?.screenCompanion
      ? await owner.getCompanionModels(agent).catch(() => null)
      : null;
    const model = catalog?.model || active?.target.model || agent?.model || agent?.runtime || "";
    const bindingId = catalog?.selection.bindingId || "";
    return {
      enabled: !!active,
      agent: agent ? agentKey(agent) : "",
      voice: voice.saved(),
      realtime: voice.realtime(),
      realtimeModels: voice.realtimeModels(),
      direct: actions.options(agent, voice.realtime()?.model),
      selection: { model, bindingId, modelProviderRef: catalog?.selection.modelProviderRef },
      catalogError: !catalog,
      catalog: { models: catalog?.models || [], runtimes: catalog?.runtimes },
      agents: agents.map((row) => ({
        key: agentKey(row),
        id: row.agentId,
        name: row.name,
        backendId: row.backendId,
        backendName:
          registry.getBackend(row.backendId)?.getBackendDescriptor().name || row.backendId,
      })),
    };
  }
  const panelState = () =>
    active && {
      agentId: active.target.agentId,
      name: active.target.name,
      model: active.target.model || active.target.runtime,
      source: active.source.name,
      windowOnly: !!active.windowSource,
      paused: active.paused,
      saveScreenshots: active.saveScreenshots,
      motion: active.motion,
      hasHistory: !!active.history.length,
      canReadReply: !active.realtime && active.history.at(-1)?.role === "assistant",
      reconnecting: active.reconnecting?.reason,
      retryAttempt: active.reconnecting?.attempt,
      resetInput: !!call?.resetInput,
      realtime: active.realtime,
      inputRate: findModel(active.realtime)?.rate,
      caption: active.caption,
      backgroundTask: active.job?.id,
      executing: call?.executing,
      typedPending: !!call?.typed,
      sharingScreen:
        !!active.listenId &&
        !!active.micReady &&
        !active.previewing &&
        (continuous(active) ||
          (active.realtime === "gemini-live-duplex-1" && !!call?.capturing && !call.completed)),
      compact: active.compact,
      glass: active.glass,
      locale: active.locale,
      error: active.error,
      voiceConfigured: active.voiceConfigured,
      voiceActive: !!call,
      voiceEnabled: active.voiceEnabled,
      listenId: active.listenId,
      speechTurnId: active.realtime ? call?.id : undefined,
      playbackId: active.playbackId,
      previewing: !!active.previewing,
      awaitingReply: !!active.directSend,
      canResumeSpeech: !!active.resumeParts,
      question: operation?.question || "",
      turnId: operation?.id,
      startedAt: operation?.startedAt,
      sessionKey: active.key,
      backendId: active.target.backendId,
      userEventId: operation?.userEventId,
      accepted: !!operation?.accepted,
    };
  const notify = () => {
    if (!alive(panel) || !active) return;
    // Start once per visible listening session. A muted or failed microphone
    // must not be reopened by a history refresh or by the next typed message.
    if (
      active.voiceEnabled &&
      !active.realtime &&
      !active.micMuted &&
      !active.listenId &&
      !operation &&
      !opening &&
      !active.compact &&
      !active.paused &&
      !active.motion &&
      !active.ending &&
      active.error !== "COMPANION_SENSITIVE" &&
      panel.isVisible()
    )
      active.listenId = randomUUID();
    if (!active.compact && !active.motion && active.height !== panelHeight(active, operation))
      fitPanel(false);
    panel.webContents.send(PREFIX + "state", panelState());
    if (
      active.report?.audio &&
      !playback &&
      !active.previewing &&
      !operation &&
      !call?.busy &&
      !call?.capturing &&
      !call?.speechPending &&
      active.listenId &&
      voiceVisible()
    ) {
      const { audio } = active.report;
      active.report = null;
      startPlayback([], null);
      playback.realtime = { next: async () => ({ audio, pcm: false, more: false }) };
      panel.webContents.send(PREFIX + "state", panelState());
    }
  };
  const changed = () => {
    const main = getMainWindow();
    if (alive(main)) main.webContents.send(PREFIX + "changed");
  };
  function closeScreenSession() {
    active?.screenSession?.close();
    if (active) active.screenSession = null;
  }
  function continuous(chat) {
    if (canStreamScreen(chat.realtime)) return chat.continuousScreen === true;
    return bidiGemini(chat.realtime) && actions.options(chat.target, chat.realtime)?.enabled;
  }
  function releaseTurn() {
    clearTimeout(call?.screenTimer);
    clearTimeout(call?.retryTimer);
    if (call?.realtime && active?.caption?.id === call.id && !call.completed)
      active.caption.interrupted = true;
    call?.saveReceipt?.();
    call?.abort.abort();
    call = null;
  }
  // Narrate only the public final answer, through an isolated audio request
  // with no desktop tools, history, screenshots or access to the microphone.
  async function announce(chat, lease, text) {
    if (!lease || chat !== active || lease !== chat.listenId || !voiceVisible() || !text) return;
    chat.report?.abort.abort();
    // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
    // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
    const ticket = (chat.report = { abort: new AbortController() });
    try {
      const profile = await voice.loadRealtime();
      const report = reportText(text, profile.apiKey);
      if (!report || profile.model !== chat.realtime || ticket.abort.signal.aborted) return;
      const audio = await previewRealtime({
        profile,
        socketFactory,
        signal: ticket.abort.signal,
        report,
      });
      if (active !== chat || chat.report !== ticket || chat.listenId !== lease) return;
      ticket.audio = audio;
      notify();
    } catch {
      // A failed spoken update must not interrupt the live conversation.
      if (chat === active && chat.report === ticket) {
        chat.error = "VOICE_REPORT";
        notify();
      }
    } finally {
      if (chat.report === ticket && !ticket.audio) chat.report = null;
    }
  }
  function stopMic() {
    active?.report?.abort.abort();
    if (active) active.report = null;
    releaseTurn();
    closeScreenSession();
    if (active) {
      active.listenId = undefined;
      active.micReady = false;
      active.reconnecting = null;
      active.retries = 0;
    }
  }
  // Keep the same microphone lease. Rotate the utterance ID so late chunks,
  // captions and screen reads cannot cross into the next question.
  function nextSpeechTurn(
    interruptedQuestion,
    { delay = 0, resetInput = false, refresh = false } = {},
  ) {
    if (!call) return;
    const frame = call.frame;
    releaseTurn();
    // The RTC bridge dispatches close synchronously. Detach the old turn
    // before intentionally replacing its transport after a context change.
    // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
    if (refresh) closeScreenSession();
    // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
    const next = (call = {
      id: randomUUID(),
      frame,
      abort: new AbortController(),
      until: 0,
      interruptedQuestion,
      resetInput,
    });
    if (!active?.listenId || !active.micReady || active.previewing || !continuous(active)) return;
    if (!delay) return warmScreenSession(next);
    next.retryTimer = setTimeout(() => {
      if (
        call === next &&
        active?.listenId &&
        voiceVisible() &&
        !active.previewing &&
        continuous(active)
      )
        warmScreenSession(next);
    }, delay);
  }
  function recoverVoice(current, reason) {
    const chat = active;
    // A typed follow-up can share the same transport while the mic is on.
    // Recover only the listening session, never the failed submission.
    if (call !== current || !chat?.listenId || operation || chat.previewing || !voiceVisible())
      return false;
    const warm = continuous(chat);
    const attempts =
      current.readyAt && performance.now() - current.readyAt >= 15000 ? 0 : chat.retries || 0;
    const delay = retryDelay(reason, attempts);
    if (delay === undefined) return false;
    // Never submit a second copy of audio or an action. Rotate the utterance,
    // preserving only the microphone lease and the completed conversation.
    if (playback && playback.realtime !== current.realtime) return false;
    if (playback) stopPlayback();
    const interrupted = !!(
      current.capturing ||
      current.busy ||
      current.speechPending ||
      chat.reconnecting?.interrupted
    );
    if (warm) {
      chat.retries = attempts + 1;
      chat.reconnecting = { reason, attempt: chat.retries, interrupted };
      chat.error = "";
      trace({
        turnId: current.id,
        stage: "reconnect",
        status: "scheduled",
        attempt: chat.retries,
        delayMs: delay,
      });
    } else {
      // Per-utterance providers open the next connection only on fresh speech.
      chat.error = reason;
    }
    nextSpeechTurn(undefined, { delay, resetInput: true });
    return true;
  }
  // This message can only advance the already authorized mic in the same
  // panel. The renderer cannot pick a turn, start a stream or submit text.
  function speechStart(event, id) {
    if (
      !id ||
      id !== active.listenId ||
      !call ||
      call.frame !== event.senderFrame ||
      (call.until == null && !call.typed) ||
      !voiceVisible() ||
      active.previewing ||
      opening
    )
      fail("VOICE_STOPPED");
    // VAD fires before the first PCM chunk. During that gap a task result
    // must neither start playback nor rotate this utterance's connection.
    if (active.reconnecting || (active.realtime && !active.micReady)) fail("VOICE_STOPPED");
    if (active.error === "VOICE_INTERRUPTED") {
      active.error = "";
      notify();
    }
    if (active.realtime) call.speechPending = true;
    if (
      (active.realtime === "gemini-live-duplex-1" || active.realtime === openAILive) &&
      call.realtime &&
      !call.completed
    ) {
      if (call.realtime.resumeSpeech()) return call.id;
      // The old request already entered tool processing. Rotate the scope
      // before accepting a correction; never reuse its pending action.
      stopPlayback();
      nextSpeechTurn();
      call.speechPending = true;
      notify();
      return call.id;
    }
    if (playback || operation || call.busy || call.typed || call.completed || active.directSend) {
      const caption = active.caption?.id === call.id ? active.caption : null;
      const previous = !call.recorded && !call.delegated && caption?.question;
      if (caption) caption.interrupted = true;
      if (playback?.turn) playback.turn.stopped = true;
      active.voiceRevision++;
      active.directSend = null; // Drop narration only for independent Chat sends.
      stopPlayback();
      const old = operation;
      operation = null;
      old?.controller.abort();
      call.realtime?.interrupt?.();
      actions.clearMarker();
      dropContext();
      nextSpeechTurn(previous || undefined);
      if (active.realtime) call.speechPending = true;
      notify();
    }
    return call.id;
  }
  function setPreview(value) {
    if (!active || !!active.previewing === value) return;
    active.previewing = value;
    if (
      call &&
      active.listenId &&
      active.micReady &&
      continuous(active) &&
      !call.capturing &&
      !call.speechPending &&
      !call.busy &&
      !playback
    ) {
      if (value) {
        // Keep the microphone lease while the renderer disables its track.
        nextSpeechTurn();
        closeScreenSession();
      } else if (voiceVisible() && !call.connecting) warmScreenSession(call);
    }
    notify();
  }
  function stopPlayback() {
    playback?.abort.abort();
    void playback?.stream?.return().catch(() => {});
    playback = null;
    if (active) {
      active.playbackId = undefined;
      active.resumeParts = undefined;
    }
  }
  function stopVoice() {
    if (active) delete active.lastControl;
    actions.clearMarker();
    dropContext();
    stopMic();
    stopPlayback();
    if (active) {
      active.voiceRevision++;
      active.directSend = null;
    }
  }
  function cancel() {
    stopVoice();
    active?.job?.controller.abort();
    const current = operation;
    operation = null;
    current?.controller.abort();
  }
  function end() {
    epoch++;
    clearTimeout(motionTimer);
    savePanelSize();
    cancel();
    active = null;
    const old = panel;
    panel = null;
    if (alive(old)) {
      setPanelGlass(app, old, false);
      old.destroy();
    }
    changed();
  }
  function pause() {
    epoch++;
    audition?.abort();
    cancel();
    if (active) {
      active.paused = true;
      notify();
      changed();
    }
  }
  function voiceMode() {
    const saved = voice.saved(),
      profile = voice.realtime();
    const realtime = profile?.enabled ? profile.model : undefined;
    return {
      realtime,
      agentContext: !!(realtime && profile.agentContext),
      continuousScreen: !!(realtime && profile.continuousScreen),
      voiceConfigured: !!(realtime || saved),
      voiceEnabled: !!(realtime || saved?.enabled),
    };
  }
  function updateVoice() {
    if (!active) return;
    const mode = voiceMode();
    const newlyEnabled = !active.voiceEnabled && mode.voiceEnabled;
    stopVoice();
    Object.assign(active, mode, { caption: undefined, voiceHistory: [] });
    if (!active.compact) primeContext();
    // Editing a saved profile must respect a muted or collapsed panel.
    if (newlyEnabled || !active.voiceEnabled) active.micMuted = false;
    if (active.error?.startsWith("VOICE_")) active.error = "";
    if (newlyEnabled && !active.paused && active.compact && !active.ending) resize(false);
    else notify();
  }
  function fitToArea({ x, y, width, height }, area) {
    width = Math.min(width, area.width);
    height = Math.min(height, area.height);
    return {
      x: Math.round(Math.max(area.x, Math.min(area.x + area.width - width, x))),
      y: Math.round(Math.max(area.y, Math.min(area.y + area.height - height, y))),
      width,
      height,
    };
  }
  function orbPosition({ width, height }) {
    return {
      x: Math.round((width - ORB_SIZE) * active.anchor.x),
      y: Math.round((height - ORB_SIZE) * active.anchor.y),
    };
  }
  function fitPanel(compact) {
    const bounds = panel.getBounds(),
      area = screen.getDisplayMatching(bounds).workArea;
    active.height = compact ? ORB_SIZE : panelHeight(active, operation);
    const width = compact ? ORB_SIZE : (active.panelSize?.width ?? PANEL_WIDTH);
    const from = orbPosition(bounds),
      to = orbPosition({ width, height: active.height });
    const next = fitToArea(
      { x: bounds.x + from.x - to.x, y: bounds.y + from.y - to.y, width, height: active.height },
      area,
    );
    if (compact) active.glass = setPanelGlass(app, panel, false);
    panel.setBounds(next);
    if (!compact && active.compact) {
      // If the screen edge shifted the panel, fold back to the actual click.
      // A relative anchor also follows a later drag or manual panel resize.
      active.anchor = {
        x: (bounds.x - next.x) / (next.width - ORB_SIZE),
        y: (bounds.y - next.y) / (next.height - ORB_SIZE),
      };
      active.glass = setPanelGlass(app, panel, true);
    }
    active.compact = compact;
  }
  // Keep the opposite edge fixed. Only a user drag saves the expanded size.
  function resizeFromEdge(value) {
    const { edge, width, height } = value || {};
    if (
      active.compact ||
      active.motion?.closing ||
      typeof edge !== "string" ||
      !/^(n|s|e|w|ne|nw|se|sw)$/.test(edge) ||
      !Number.isSafeInteger(width) ||
      !Number.isSafeInteger(height)
    )
      fail("DENIED");
    if (active.motion) finishMotion();
    const current = panel.getBounds(),
      area = screen.getDisplayMatching(current).workArea;
    const b = fitToArea(current, area);
    const left = edge.includes("w"),
      top = edge.includes("n");
    const maxWidth = left ? b.x + b.width - area.x : area.x + area.width - b.x;
    const maxHeight = top ? b.y + b.height - area.y : area.y + area.height - b.y;
    const w = /[ew]/.test(edge)
      ? Math.min(maxWidth, Math.max(MIN_COMPANION_SIZE.width, width))
      : b.width;
    const h = /[ns]/.test(edge)
      ? Math.min(maxHeight, Math.max(minimumHeight(active, operation), height))
      : b.height;
    if (w === current.width && h === current.height) return;
    panel.setBounds({
      x: left ? b.x + b.width - w : b.x,
      y: top ? b.y + b.height - h : b.y,
      width: w,
      height: h,
    });
    active.panelSize = { ...active.panelSize, width: w };
    if (h !== b.height) active.panelSize.height = h;
    active.height = panelHeight(active, operation);
    clearTimeout(sizeTimer);
    sizeTimer = setTimeout(savePanelSize, 250);
  }
  function finishMotion() {
    clearTimeout(motionTimer);
    if (active.ending) return end();
    const motion = active.motion;
    active.motion = undefined;
    if (motion.closing) fitPanel(true);
    else {
      if (active.glass) maskPanel(app, panel, { ...motion, duration: 0 });
      panel.setHasShadow(true);
    }
    notify();
  }
  function resize(compact, instant = false) {
    if (compact) stopVoice();
    if (active.ending && !compact) return;
    if (compact === (active.motion?.closing ?? active.compact)) return;
    const expanding = active.compact;
    if (expanding) primeContext();
    if (expanding) fitPanel(false);
    panel.setHasShadow(false);
    const bounds = panel.getBounds();
    // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
    const motion = (active.motion = {
      id: ++motionId,
      closing: compact,
      ...orbPosition(bounds),
      width: bounds.width,
      height: bounds.height,
      size: ORB_SIZE,
      duration: compact ? 210 : 270,
    });
    if (instant || systemPreferences.getAnimationSettings?.().prefersReducedMotion)
      return finishMotion();
    // Keep the native material inside the avatar until the renderer is ready.
    if (expanding && active.glass) maskPanel(app, panel, { ...motion, closing: true, duration: 0 });
    clearTimeout(motionTimer);
    // A suspended renderer must never leave a full-sized invisible input region.
    motionTimer = setTimeout(() => {
      if (active?.motion === motion) finishMotion();
    }, 800);
    notify();
  }
  function showSettings() {
    pause();
    resize(true);
    openSettings();
  }
  function allowMic(view) {
    const granted = (wc) =>
      !!call &&
      call.until > Date.now() &&
      view === panel &&
      wc === view.webContents &&
      call.frame === wc.mainFrame &&
      trusted({ sender: wc, senderFrame: call.frame }, view, ROUTE);
    // The ephemeral companion partition is separate from the main app. Grant
    // only an audio stream, only to the frame that just started the call.
    view.webContents.session.setPermissionCheckHandler(
      (wc, kind, _origin, details) =>
        kind === "media" && details?.mediaType === "audio" && granted(wc),
    );
    view.webContents.session.setPermissionRequestHandler((wc, kind, reply, details) =>
      reply(
        kind === "media" &&
          details?.isMainFrame !== false &&
          details?.mediaTypes?.length === 1 &&
          details.mediaTypes[0] === "audio" &&
          granted(wc),
      ),
    );
  }
  function voiceVisible() {
    return (
      !!active &&
      !active.compact &&
      !active.paused &&
      !active.motion?.closing &&
      !active.ending &&
      active.error !== "COMPANION_SENSITIVE" &&
      alive(panel) &&
      panel.isVisible()
    );
  }
  function dropContext() {
    if (!active?.contextJob) return;
    active.contextJob.abort.abort();
    clearTimeout(active.contextJob.timer);
    active.contextJob = null;
  }
  function primeContext() {
    if (!active?.agentContext || active.paused || active.contextJob) return;
    const chat = active;
    // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
    const job = (chat.contextJob = { abort: new AbortController() });
    job.result = registry
      .getCompanionVoiceContext(
        { ...chat.target, sessionKey: chat.sessionKey },
        { signal: job.abort.signal },
      )
      .catch(() => null);
    // One-use warm read. Never keep an idle cache across a different profile,
    // session, model, or any typed/accepted operation.
    job.timer = setTimeout(() => {
      if (active === chat && chat.contextJob === job) dropContext();
    }, 15000);
  }
  async function takeContext(signal) {
    if (!active.agentContext) return undefined;
    primeContext();
    const job = active.contextJob;
    active.contextJob = null;
    clearTimeout(job.timer);
    const abort = () => job.abort.abort();
    signal.addEventListener("abort", abort, { once: true });
    try {
      const snapshot = await job.result;
      if (!snapshot) fail("VOICE_CONTEXT");
      return snapshot;
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }
  async function startVoice(event, id) {
    // Only the host can arm the mic, either from the saved opt-in or a
    // focused panel click. Showing the panel from Settings does not steal focus.
    if (!id || active.listenId !== id || call || !active.voiceConfigured || !voiceVisible())
      fail("VOICE_STOPPED");
    // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
    const current = (call = { id, frame: event.senderFrame, abort: new AbortController() });
    const check = () => {
      if (call !== current || !trusted(event, panel, ROUTE) || !voiceVisible())
        fail("VOICE_STOPPED");
    };
    try {
      const status = systemPreferences.getMediaAccessStatus("microphone");
      if (
        status !== "granted" &&
        (status !== "not-determined" || !(await systemPreferences.askForMediaAccess("microphone")))
      )
        fail("VOICE_MIC");
      check();
      if (active.realtime) primeContext();
      else await dictation.authorize();
      check();
      current.until = Date.now() + 15_000;
      notify();
      return id;
    } catch (error) {
      if (call === current) {
        active.error = error.code || "VOICE_MIC";
        active.micMuted = true;
        stopMic();
        notify();
      }
      throw error;
    }
  }
  // voiceStart grants getUserMedia for a short window. It does not imply
  // the device opened successfully or the input worklet is already running.
  function voiceReady(event, id) {
    if (
      !active.realtime ||
      !id ||
      active.listenId !== id ||
      call?.id !== id ||
      call.frame !== event.senderFrame ||
      active.micReady ||
      !voiceVisible() ||
      active.previewing ||
      !(call.until > Date.now())
    )
      fail("VOICE_STOPPED");
    call.until = 0;
    active.micReady = true;
    if (continuous(active)) warmScreenSession(call);
    notify();
    return id;
  }
  function warmScreenSession(current) {
    // The mic has an active lease. Capture and the handshake overlap. Local
    // VAD still controls audio; ambient sound is never streamed while idle.
    current.connecting = connectRealtime(current);
    void prepareScreen(current);
  }
  async function connectRealtime(current) {
    try {
      if (retryDelay(active.error, 0) !== undefined || active.error === "VOICE_HISTORY") {
        active.error = "";
        notify();
      }
      const [profile, context] = await Promise.all([
        voice.loadRealtime(),
        takeContext(current.abort.signal),
      ]);
      if (call !== current) return;
      if (
        !voiceVisible() ||
        profile.model !== active.realtime ||
        !!profile.agentContext !== !!context ||
        !!profile.continuousScreen !== !!active.continuousScreen
      )
        fail("VOICE_STOPPED");
      startRealtime(current, profile, context);
    } catch (error) {
      if (call !== current) return;
      const reason = /^(?:VOICE_|COMPANION_)/.test(error.code)
        ? error.code
        : transportFailure(error);
      if (!recoverVoice(current, reason)) {
        active.error = reason;
        stopVoice();
      }
      notify();
    }
  }
  function startRealtime(current, profile, agentContext) {
    const chat = active;
    const signal = current.abort.signal;
    const caption = { id: current.id, startedAt: Date.now(), model: findModel(profile.model).name };
    const direct = actions.options(chat.target, profile.model);
    const displayAnswer = (answer) =>
      current.receipt && !current.delegated
        ? [current.receipt, current.incomplete ? "" : answer.trim()].filter(Boolean).join("\n")
        : current.agentReply === answer.trim()
          ? ""
          : answer;
    current.showReceipt = () => {
      if (call !== current || current.delegated) return;
      chat.caption = Object.assign(caption, { answer: current.receipt });
      notify();
    };
    function record(question, answer) {
      if (current.recorded || current.delegated) return;
      current.recorded = true;
      dropContext();
      chat.history = [
        ...chat.history.slice(-14),
        { role: "user", text: question },
        { role: "assistant", text: answer },
      ];
      void registry
        .recordCompanionVoice({
          ...chat.target,
          sessionKey: chat.sessionKey,
          turnId: current.id,
          question,
          answer,
        })
        .catch(() => {
          if (active !== chat) return;
          dropContext();
          if (!chat.error) {
            chat.error = "VOICE_HISTORY";
            notify();
          }
        });
    }
    current.saveReceipt = () => {
      if (!current.receipt || current.recorded || current.delegated) return;
      const question = checkedVoiceText(caption.question, profile.apiKey);
      const receipt = checkedVoiceText(current.receipt, profile.apiKey);
      if (!question || !receipt) return;
      chat.caption = Object.assign(caption, { question, answer: receipt });
      record(question, receipt);
    };
    const local =
      current.typed &&
      direct?.enabled &&
      !chat.job &&
      checkedVoiceText(current.typed, profile.apiKey) &&
      instantPlan(current.typed);
    // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
    const session =
      !local && continuous(chat) && (!chat.continuousScreen || (!current.typed && chat.listenId))
        ? // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
          (chat.screenSession ??= chat.continuousScreen
            ? createOpenAISession(profile.model)
            : createGeminiSession())
        : null;
    if (direct?.enabled) {
      const readTarget = (locate) =>
        capture(
          {
            action: "capture",
            id: chat.source.id,
            resolveTarget: true,
            metadataOnly: true,
            ...(locate && { locate, guide: true }),
            panel: Number(panel.getMediaSourceId().split(":")[1]),
          },
          signal,
        );
      current.verifyFocus = async (expected) => sameWindow(expected, (await readTarget()).focus);
      if (profile.model === openAILive) current.locateLabel = readTarget;
      current.refreshScreen = async (locate, evidence) => {
        // A post-action image must start after the action, never join an old read.
        current.refreshing = true;
        try {
          if (!local) await current.reading;
          signal.throwIfAborted();
          const next = await captureChecked(chat, current, locate, evidence);
          signal.throwIfAborted();
          next.context = describeScreen(next, profile.apiKey);
          if (call !== current) fail("VOICE_STOPPED");
          if (session) {
            const sent = await session.update(next);
            if (sent === null) fail("VOICE_CONGESTED");
            if (!sent) fail("VOICE_NETWORK");
          }
          signal.throwIfAborted();
          current.captured = next;
          current.skippedFrame = false;
          return next;
        } catch (error) {
          if (call === current && !signal.aborted) {
            const reason = error.code || "CAPTURE";
            if (!recoverVoice(current, reason)) {
              chat.error = reason;
              stopVoice();
            }
            notify();
          }
          throw error;
        } finally {
          current.refreshing = false;
        }
      };
    }
    const perform = actions.bind(chat, current, direct);
    if (local) {
      closeScreenSession();
      chat.caption = Object.assign(caption, { question: current.typed, answer: "" });
      current.realtime = {
        async screen(frame) {
          current.captured = frame;
          trace({ turnId: current.id, stage: "shortcut", status: "typed" });
          try {
            await perform("desktop", local, current.typed, signal);
            if (call !== current) return;
            current.saveReceipt();
            current.completed = true;
            if (chat.listenId) nextSpeechTurn();
            else releaseTurn();
            notify();
          } catch (error) {
            if (call === current) {
              chat.error = error.code || "VOICE_ACTION";
              stopVoice();
              notify();
            }
          }
        },
      };
      return;
    }
    current.realtime = createRealtimeTurn({
      session,
      onFrame(frame) {
        if (call !== current) return;
        current.skippedFrame = !frame;
        current.captured = frame;
      },
      reference: chat.lastControl,
      background: !!chat.job,
      onDiagnostic: (stage, status, timing) =>
        trace({ turnId: current.id, stage, status, ...timing }),
      onRotate() {
        if (
          call !== current ||
          !chat.listenId ||
          !voiceVisible() ||
          chat.previewing ||
          current.speechPending ||
          current.capturing ||
          current.executing ||
          current.busy ||
          operation ||
          playback ||
          current.typed
        )
          return;
        nextSpeechTurn();
        notify();
      },
      onReady() {
        if (call !== current) return;
        current.readyAt = performance.now();
        if (!chat.reconnecting) return;
        const { interrupted, attempt } = chat.reconnecting;
        chat.reconnecting = null;
        trace({ turnId: current.id, stage: "reconnect", status: "ready", attempt });
        if (interrupted && !chat.error) chat.error = "VOICE_INTERRUPTED";
        notify();
      },
      direct,
      perform,
      typed: current.typed,
      locateLive: current.locateLabel,
      profile,
      signal,
      socketFactory,
      rtcFactory,
      history: agentContext ? [] : chat.voiceHistory,
      agentContext,
      interruptedQuestion: current.interruptedQuestion,
      microphone: !current.typed,
      onCaption(question, answer) {
        if (call !== current) return;
        chat.caption = Object.assign(caption, { question, answer: displayAnswer(answer) });
        notify();
      },
      onPlayable() {
        if (call !== current) return;
        startPlayback([], null);
        playback.realtime = current.realtime;
        notify();
      },
      async delegate(question) {
        if (call !== current || !current.captured) return;
        if (chat.job) return "There is already a task running. No additional work was started.";
        current.delegated = true;
        clearTimeout(current.screenTimer);
        session?.pauseVideo?.();
        let answer;
        if (current.typed) {
          if (!(await send(question, current)) || call !== current) return;
          answer = chat.history.at(-1)?.text;
          // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
        } else {
          const lease = chat.listenId;
          const reply = createTaskReply({
            // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
            signal: (current.taskAbort = new AbortController()).signal,
            report: (text) => void announce(chat, lease, text),
          });
          current.taskReply = reply;
          void send(question, current).then(
            (ok) => reply.settle(ok ? current.taskText : undefined),
            () => reply.settle(),
          );
          answer = await reply.result;
        }
        if (call !== current) return;
        caption.startedAt = Date.now();
        current.agentReply = answer?.trim();
        return current.agentReply;
      },
      onFinish(error, question, answer) {
        if (call !== current) return;
        current.completed = !error;
        if (!error) chat.retries = 0;
        if (error) {
          if (!recoverVoice(current, error)) {
            if (!chat.error || chat.error === "VOICE_INTERRUPTED") chat.error = error;
            stopVoice();
          }
        } else if (question.trim() && (answer.trim() || current.receipt)) {
          if (current.receipt && !current.delegated) {
            answer = displayAnswer(answer);
            chat.caption = Object.assign(caption, { question, answer });
          }
          question = checkedVoiceText(question, profile.apiKey);
          answer = checkedVoiceText(answer, profile.apiKey);
          if (!question || !answer) {
            if (!current.delegated) chat.error = "VOICE_HISTORY";
          } else {
            // When sharing is off, only the current voice configuration's own
            // recent dialogue may go back to the provider.
            if (!agentContext)
              chat.voiceHistory = [
                ...(chat.voiceHistory || []).slice(-4),
                { role: "user", text: question.slice(0, 1200) },
                { role: "assistant", text: answer.slice(0, 1200) },
              ];
            record(question, answer);
          }
        }
        if (
          call === current &&
          (current.typed || (!error && !playback && chat.listenId && !operation))
        ) {
          if (chat.listenId) nextSpeechTurn();
          else releaseTurn();
        }
        // A finished socket can still have seconds of queued output. Only
        // the renderer knows when the final scheduled sample has played.
        notify();
      },
    });
  }
  async function captureChecked(chat, current, locate, evidence) {
    const { signal } = current.abort;
    const check = () => {
      signal.throwIfAborted();
      if (active !== chat || call !== current || !voiceVisible() || chat.previewing)
        fail("VOICE_STOPPED");
      if (!allowed()) fail("PERMISSION");
    };
    check();
    const bounds = panel.getBounds(),
      point = screen.getCursorScreenPoint();
    const source = sourceFor(chat, bounds);
    const sharing = !current.typed && !!chat.listenId && chat.continuousScreen;
    const readText = chat.realtime === openAILive && !sharing;
    const direct = !!actions.options(chat.target, chat.realtime)?.enabled;
    const assertFresh = () => {
      check();
      if (sourceFor(chat, panel.getBounds()).id !== source.id) fail("SOURCE");
      if (sharing) {
        const saved = voice.realtime();
        if (
          !chat.listenId ||
          !saved?.enabled ||
          !saved.continuousScreen ||
          saved.model !== chat.realtime
        )
          fail("COMPANION_STALE");
      }
      if (direct !== !!actions.options(chat.target, chat.realtime)?.enabled)
        fail("COMPANION_STALE");
    };
    const capturedAt = performance.now();
    const frame = await capture(
      {
        action: "capture",
        id: source.id,
        panel: Number(panel.getMediaSourceId().split(":")[1]),
        resolveTarget: direct,
        compareFrames: direct || sharing,
        readText,
        ...(locate && { locate }),
        ...evidence,
        compactJPEG: findModel(chat.realtime)?.provider === "qwen",
      },
      signal,
    );
    assertFresh();
    if (!frame.data || !Array.isArray(frame.frame) || frame.frame.length !== 4) fail("CAPTURE");
    const pointer = relativePoint(point, frame.frame, bounds);
    const context = direct && bidiGemini(chat.realtime) ? describeScreen(frame) : undefined;
    // An unchanged idle sample has no new bytes to share. Revalidate on
    // speech, on a fresh observation, or when the display or metadata changes.
    const prior = current.captured;
    if (
      (current.refreshScreen || sharing) &&
      !current.typed &&
      !current.capturing &&
      !current.busy &&
      !current.refreshing &&
      chat.source.id === source.id &&
      prior &&
      similarIdleImage(prior, frame) &&
      JSON.stringify(prior.windows) === JSON.stringify(frame.windows) &&
      JSON.stringify(prior.focus) === JSON.stringify(frame.focus) &&
      JSON.stringify(prior.frame) === JSON.stringify(frame.frame)
    )
      return prior;
    const question = current.typed || "Check visual context for this spoken request.";
    if (
      !readText &&
      !(await registry.checkCompanionFrame(
        {
          ...chat.target,
          data: frame.data,
          sessionKey: chat.sessionKey,
          pointer,
          question: context ? question + "\n" + JSON.stringify(context) : question,
        },
        { signal },
      ))
    )
      fail("CAPTURE");
    assertFresh();
    chat.source = source;
    return { ...frame, context, pointer, capturedAt };
  }
  async function prepareScreen(current) {
    if (call !== current || current.abort.signal.aborted || current.delegated || current.completed)
      return;
    if (current.reading) return;
    clearTimeout(current.screenTimer);
    const chat = active;
    const watching = () =>
      call === current &&
      active === chat &&
      !!chat.listenId &&
      !current.typed &&
      !current.delegated &&
      !current.completed &&
      voiceVisible() &&
      !chat.previewing &&
      (continuous(chat) || chat.realtime === "gemini-live-duplex-1");
    const start = performance.now();
    current.reading = (async () => {
      if (!current.executing && !current.refreshing) {
        if (!current.captured && (current.typed || !continuous(chat))) actions.clearMarker();
        const next = await captureChecked(chat, current);
        if (!current.realtime) await current.connecting;
        current.abort.signal.throwIfAborted();
        if (
          call !== current ||
          current.completed ||
          current.delegated ||
          current.executing ||
          current.refreshing
        )
          return;
        if (
          (current.typed && chat.continuousScreen) ||
          (!continuous(chat) && chat.realtime !== "gemini-live-duplex-1")
        )
          current.captured = next;
        else {
          current.moving = !!current.captured && current.captured.data !== next.data;
          if (current.captured === next && chat.realtime !== openAILive) return;
        }
        await current.realtime.screen(next);
      }
    })();
    try {
      await current.reading;
    } catch (error) {
      if (
        call !== current ||
        current.abort.signal.aborted ||
        current.delegated ||
        current.completed
      )
        return;
      chat.error = error.code || "CAPTURE";
      stopVoice();
      if (["SOURCE", "PERMISSION", "COMPANION_STALE"].includes(chat.error)) pause();
      else notify();
    } finally {
      current.reading = null;
      if (watching()) {
        const interval = Math.max(
          chat.screenSession?.interval || 0,
          current.capturing || current.moving ? 1050 : 3000,
        );
        current.screenTimer = setTimeout(
          () => void prepareScreen(current),
          Math.max(100, interval - (performance.now() - start)),
        );
      }
    }
  }
  async function realtimeChunk(event, value, last) {
    const current = call;
    const duplex = [openAILive, "gemini-live-duplex-1"].includes(active.realtime);
    if (
      !current ||
      !active.realtime ||
      !active.micReady ||
      current.id !== value?.id ||
      current.frame !== event.senderFrame ||
      current.until == null ||
      !voiceVisible() ||
      opening ||
      active.previewing ||
      current.typed ||
      (!duplex && (current.busy || operation || playback))
    )
      fail("VOICE_STOPPED");
    if (duplex && current.completed) return true; // Tail samples awaiting playback drain.
    if (last && !duplex) current.busy = true;
    current.until = 0;
    if (!current.realtime) {
      // The first several chunks can arrive while the key is being unsealed.
      // Await the same promise in arrival order, including the end marker.
      current.connecting ??= connectRealtime(current);
      await current.connecting;
      if (call !== current || !current.realtime) fail("VOICE_STOPPED");
    }
    if (last && continuous(active) && !duplex) {
      // Finish the visual read that overlaps the end of speech. Do not let an
      // older idle frame win a race against the user's window switch.
      try {
        if (current.reading) await current.reading;
        if (!current.captured || performance.now() - current.captured.capturedAt > 550)
          await prepareScreen(current);
      } catch {
        fail("VOICE_STOPPED");
      }
      if (call !== current) fail("VOICE_STOPPED");
    }
    if (!current.realtime.push(value.pcm, last) || call !== current) fail("VOICE_STOPPED");
    current.speechPending = false;
    if (current === call && !current.capturing) {
      current.capturing = true;
      if (duplex) notify();
      if (!last || !continuous(active)) void prepareScreen(current);
    }
    return true;
  }
  // One playback ticket can drain several public messages from the same turn.
  // Only the main process can append text. The panel only requests audio.
  function startPlayback(parts, turn) {
    playback = { id: randomUUID(), parts, turn, abort: new AbortController() };
    active.playbackId = playback.id;
  }
  function queueReply(parts, turn, progress = false) {
    if (!parts.length) return false;
    const entries = parts.map((text) => ({ text, progress }));
    if (turn && playback?.turn === turn) playback.parts.push(...entries);
    else {
      stopPlayback();
      startPlayback(entries, turn);
    }
    return true;
  }
  function beginNarration(voiceTurn) {
    const chat = active;
    const turn = { stopped: false, progressFailed: false };
    const revision = chat.voiceRevision;
    const read = createProgressReader();
    const enabled = () =>
      !turn.stopped &&
      active === chat &&
      chat.voiceRevision === revision &&
      voiceVisible() &&
      !chat.micMuted &&
      (chat.voiceEnabled || (voiceTurn && call === voiceTurn));
    return {
      progress(frame) {
        if (!enabled() || turn.progressFailed) return;
        const parts = read(frame);
        if (queueReply(parts, turn, true)) notify();
      },
      finish(text) {
        if (!enabled()) return;
        if (text === undefined) {
          if (playback?.turn === turn) stopPlayback();
          return;
        }
        try {
          queueReply(spokenParts(text), turn);
        } catch (error) {
          chat.error = error.code || "VOICE_SPEECH";
        }
      },
    };
  }
  // Explicit attachments and quoted media use Chat's normal send path.
  // Listen only for live sends in the visible, opted-in companion session.
  function observeChatSend(backendId, key, runId) {
    if (active?.realtime && active.target.backendId === backendId && active.key === key) {
      const chat = active;
      if (!call) closeScreenSession();
      dropContext();
      return {
        progress() {},
        finish() {
          if (active !== chat || !chat.agentContext) return;
          // The mic may have been armed while an attachment was processing.
          dropContext();
          if (chat.listenId && voiceVisible()) {
            if (
              chat.micReady &&
              continuous(chat) &&
              call &&
              !call.capturing &&
              !call.speechPending &&
              !call.busy &&
              !playback
            ) {
              nextSpeechTurn(undefined, { refresh: true });
              notify();
            } else primeContext();
          }
        },
      };
    }
    if (
      !voiceVisible() ||
      active.realtime ||
      !active.voiceEnabled ||
      active.target.backendId !== backendId ||
      active.key !== key ||
      !runId ||
      typeof runId !== "string" ||
      runId.length > 256 ||
      active.recentSends?.includes(runId)
    )
      return;
    const chat = active;
    chat.recentSends = [...(chat.recentSends || []).slice(-31), runId];
    stopPlayback();
    if (chat.error?.startsWith("VOICE_")) chat.error = "";
    chat.directSend = runId;
    const narration = beginNarration();
    notify();
    return {
      progress(frame) {
        if (active === chat && chat.directSend === runId) narration.progress(frame);
      },
      finish(message) {
        if (active !== chat || chat.directSend !== runId) return;
        chat.directSend = null;
        let text;
        if (
          voiceVisible() &&
          chat.voiceEnabled &&
          message?.role === "assistant" &&
          Array.isArray(message.content)
        ) {
          text = message.content
            .filter(
              (part) => !part?.activity && part?.type === "text" && typeof part.text === "string",
            )
            .map((part) => part.text)
            .join("\n\n");
          chat.history = [...chat.history.slice(-15), { role: "assistant", text }];
        }
        narration.finish(text);
        notify();
      },
    };
  }
  async function nextAudio(id) {
    const current = playback;
    if (!current || current.id !== id || !voiceVisible() || current.busy) fail("VOICE_STOPPED");
    if ((!current.realtime && !current.parts.length) || current.failure) fail("DENIED");
    current.busy = true;
    try {
      const signal = current.abort.signal;
      if (current.realtime) return await current.realtime.next();
      current.service ??= await voice.load();
      if (signal.aborted) fail("VOICE_STOPPED");
      // Commit each passage only after its end marker. Keep at most one
      // request open and let the renderer pull frames at playback speed.
      while (current.parts.length) {
        const part = current.parts[0];
        current.stream ??= voice.stream(current.service, part.text, signal);
        let frame;
        try {
          frame = await current.stream.next();
        } catch (error) {
          if (!part.progress || signal.aborted) throw error;
          // Do not let a stalled progress provider delay or suppress the answer.
          current.turn.progressFailed = true;
          current.parts = current.parts.filter((item) => !item.progress);
          current.stream = null;
          continue;
        }
        if (signal.aborted) fail("VOICE_STOPPED");
        const { value, done } = frame;
        if (value?.pcm) return { ...value, more: true };
        current.parts.shift();
        current.stream = null;
        if (!done) return { ...value, more: !!current.parts.length };
      }
      return { audio: new Uint8Array(), more: false };
    } catch (error) {
      // Let the renderer finish the audio it already has before unmuting.
      if (playback === current) current.failure = error.code || "VOICE_NETWORK";
      throw error;
    } finally {
      current.busy = false;
    }
  }
  async function voiceTurn(event, value) {
    const current = call;
    if (
      !current ||
      current.id !== value?.id ||
      current.frame !== event.senderFrame ||
      current.until == null ||
      !voiceVisible() ||
      current.busy
    )
      fail("VOICE_STOPPED");
    if (operation || playback || opening || active.previewing || active.directSend) return false;
    const { signal } = current.abort;
    current.busy = true;
    try {
      const question = await dictation.recognize(value.pcm, active.locale, signal);
      if (signal.aborted || !trusted(event, panel, ROUTE)) fail("VOICE_STOPPED");
      if (!question) return false;
      return await send(question, current);
    } catch (error) {
      if (call === current) {
        active.error = error.code || "VOICE_TRANSCRIBE";
        active.micMuted = true;
        stopMic();
        notify();
      }
      throw error;
    } finally {
      current.busy = false;
    }
  }
  // Raw window identifiers and titles stay in this native menu. Only a
  // selection made here can pin capture, never data supplied by a renderer.
  async function chooseSource() {
    const chat = active,
      view = panel;
    const available = () =>
      chat === active &&
      panel === view &&
      alive(view) &&
      !chat.ending &&
      !chat.compact &&
      !opening &&
      !operation &&
      !chat.job &&
      !call?.busy &&
      !call?.executing;
    if (!available() || !allowed()) return;
    const abort = new AbortController();
    const { windows } = await capture(
      { action: "list", panel: Number(view.getMediaSourceId().split(":")[1]) },
      abort.signal,
    );
    if (!available() || !Array.isArray(windows)) return;
    const choose = (source) => {
      if (!available() || chat.windowSource?.id === source?.id) return;
      stopVoice();
      chat.micMuted = true;
      chat.windowSource = source;
      chat.source = sourceFor(chat, view.getBounds());
      if (chat.error === "SOURCE") chat.error = "";
      notify();
    };
    const choices = windows
      .filter((w) => /^window:\d+:\d+$/.test(w.id) && w.app)
      .map((w) => ({
        type: "radio",
        checked: chat.windowSource?.id === w.id,
        label: [w.app, w.title]
          .filter(Boolean)
          .join(" · ")
          // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional control character regex
          .replace(/[\x00-\x1f\u202a-\u202e]/gu, " ")
          .slice(0, 100),
        click: () => choose({ id: w.id, name: w.app }),
      }));
    Menu.buildFromTemplate([
      {
        label: zh() ? "共享浮窗所在屏幕" : "Share this display",
        type: "radio",
        checked: !chat.windowSource,
        click: () => choose(),
      },
      { type: "separator" },
      {
        label: zh()
          ? "只共享一个窗口 · 切换后需重新开麦"
          : "One window · Turn the mic back on after switching",
        enabled: false,
      },
      ...choices,
    ]).popup({ window: view });
  }
  async function launch(chat, source) {
    const display =
      screen.getAllDisplays().find((d) => "screen:" + d.id === source.id) ||
      screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const area = display.workArea;
    const panelSize = prefs().panelSize;
    const width = ORB_SIZE,
      height = ORB_SIZE;
    const view = new BrowserWindow({
      ...fitToArea({ x: area.x + area.width - width - 24, y: area.y + 16, width, height }, area),
      show: false,
      title: zh() ? "陪伴模式" : "Companion",
      type: "panel",
      frame: false,
      transparent: true,
      hasShadow: false,
      resizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      webPreferences: {
        preload: path.join(__dirname, "desktop-companion-preload.js"),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        partition: "companion",
      },
    });
    active = {
      ...chat,
      source,
      height,
      panelSize,
      glass: false,
      paused: false,
      compact: true,
      anchor: { x: 1, y: 0 },
      locale: getLocale(),
      error: "",
      ...voiceMode(),
      voiceRevision: 0,
    };
    panel = view;
    allowMic(view);
    view.setAlwaysOnTop(true, "floating");
    view.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });
    view.webContents.setWindowOpenHandler(({ url }) => {
      if (view === panel && !active?.compact && shouldOpenExternalUrl(url))
        void shell.openExternal(url);
      return { action: "deny" };
    });
    view.webContents.on("will-navigate", (event) => event.preventDefault());
    view.webContents.on("context-menu", (event, { x, y, isEditable, selectionText }) => {
      if (view !== panel || !active || active.ending) return;
      event.preventDefault();
      const items = [];
      if (isEditable) items.push({ role: "cut" }, { role: "copy" }, { role: "paste" });
      else if (selectionText) items.push({ role: "copy" });
      if (items.length) items.push({ type: "separator" });
      const add = (cn, en, action) =>
        items.push({
          label: active.locale === "zh-CN" ? cn : en,
          click: () => {
            if (panel === view && active) action();
          },
        });
      if (!active.compact) {
        add("收起", "Collapse", () => resize(true));
        if (!active.paused) add("暂停陪伴", "Pause", pause);
        add("陪伴设置", "Companion settings", showSettings);
        items.push({ type: "separator" });
      }
      add("关闭陪伴", "Close companion", () => {
        if (active.compact) return end();
        active.ending = true;
        cancel();
        resize(true);
      });
      Menu.buildFromTemplate(items).popup({ window: view, x, y });
    });
    view.webContents.on("render-process-gone", () => {
      if (panel === view) end();
    });
    view.once("closed", () => {
      if (panel === view) end();
    });
    try {
      await view.loadURL(new URL("/" + ROUTE, getUiOrigin()).href);
      if (view !== panel || !alive(view)) return;
      view.showInactive();
      if (active.voiceEnabled && !active.paused) resize(false);
      changed();
    } catch {
      if (panel === view) end();
      fail("OPEN");
    }
  }
  async function send(question, voiceTurn = null, senderFrame) {
    // The explicit voice call may continue while the user works in another app.
    // Ordinary keyboard sends still require the foreground window.
    if (
      !voiceVisible() ||
      operation ||
      opening ||
      (voiceTurn ? voiceTurn !== call : !panel.isFocused() || call?.busy)
    )
      fail("BUSY");
    if (active.motion) finishMotion();
    if (
      typeof question !== "string" ||
      !question.trim() ||
      !question.isWellFormed() ||
      question.includes("\0") ||
      Buffer.byteLength(question) > CHAT_MAX_PROMPT_BYTES
    )
      fail("QUESTION");
    const chat = active;
    if (
      !voiceTurn &&
      senderFrame &&
      question.length <= 8000 &&
      (bidiGemini(chat.realtime) || chat.realtime === "gpt-realtime-2.1") &&
      actions.options(chat.target, chat.realtime)?.enabled
    ) {
      if (
        chat.previewing ||
        audition ||
        (chat.listenId && (!chat.micReady || !call || call.until == null))
      )
        fail("BUSY");
      if (!checkedVoiceText(question)) fail("VOICE_PRIVATE");
      stopPlayback();
      releaseTurn();
      if (chat.continuousScreen) closeScreenSession();
      chat.error = "";
      // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
      const current = (call = {
        id: randomUUID(),
        frame: senderFrame,
        typed: question.trim(),
        busy: true,
        abort: new AbortController(),
      });
      notify();
      // Resolve the profile and open the socket while the one checked frame
      // is being prepared. Neither can submit the request on its own.
      current.connecting = connectRealtime(current);
      await prepareScreen(current);
      return call === current || current.completed === true;
    }
    if (!voiceTurn?.realtime) {
      dropContext();
      if (call?.connecting) nextSpeechTurn();
      stopPlayback();
    }
    if (chat.job) fail("COMPANION_BUSY");
    const narration = chat.realtime ? null : beginNarration(voiceTurn);
    // Resolve the pointer against the panel the user saw before the first question expands it.
    const point = screen.getCursorScreenPoint(),
      bounds = panel.getBounds();
    const op = {
      id: randomUUID(),
      startedAt: Date.now(),
      question: question.trim(),
      controller: voiceTurn?.taskAbort ?? new AbortController(),
    };
    // The pending question, and then its canonical Chat row, take over from
    // this exact spoken turn. Never compare questions by text.
    if (voiceTurn?.realtime && chat.caption?.id === voiceTurn.id) {
      chat.caption.delegated = true;
      voiceTurn.caption = chat.caption;
      voiceTurn.caption.startedAt = op.startedAt;
    }
    operation = op;
    chat.error = "";
    notify();
    const signal = op.controller.signal;
    try {
      if (!allowed()) fail("PERMISSION");
      const panelId = Number(panel.getMediaSourceId().split(":")[1]);
      // Follow the floating panel when it is dragged between displays.
      if (!voiceTurn?.captured) chat.source = sourceFor(chat, bounds);
      const frame =
        voiceTurn?.captured ||
        (await capture({ action: "capture", id: chat.source.id, panel: panelId }, signal));
      signal.throwIfAborted();
      if (!allowed()) fail("PERMISSION");
      if (!frame.data || !Array.isArray(frame.frame) || frame.frame.length !== 4) fail("CAPTURE");
      const answer = await registry.askCompanion(
        {
          ...chat.target,
          data: frame.data,
          question: op.question,
          pointer: voiceTurn?.captured ? frame.pointer : relativePoint(point, frame.frame, bounds),
          sessionKey: chat.sessionKey,
          saveScreenshots: chat.saveScreenshots,
        },
        {
          signal,
          onEvent(frame) {
            if (operation === op && !signal.aborted) narration?.progress(frame);
          },
          onTarget(target) {
            if (operation === op) chat.target = { ...chat.target, ...target };
          },
          onImageReady(userEventId) {
            if (operation !== op) return;
            op.userEventId = userEventId;
            if (voiceTurn?.caption) voiceTurn.caption.userEventId = userEventId;
            notify();
          },
          onAccepted() {
            if (operation !== op) return;
            op.accepted = true;
            if (voiceTurn?.taskReply) {
              chat.job = op;
              operation = null;
              voiceTurn.taskReply.accepted();
            }
            notify();
          },
        },
      );
      signal.throwIfAborted();
      if (voiceTurn?.taskReply) voiceTurn.taskText = answer.text;
      if (answer.screenshotMissing) chat.error = "COMPANION_STORAGE";
      chat.history = [
        ...chat.history.slice(-14),
        { role: "user", text: op.question },
        { role: "assistant", text: answer.text },
      ];
      narration?.finish(answer.text);
      return true;
    } catch (error) {
      if (operation === op || (active === chat && chat.job === op && !signal.aborted)) {
        narration?.finish();
        chat.error = error?.code || "CAPTURE";
        if (chat.error === "COMPANION_SENSITIVE") stopVoice();
        if (["SOURCE", "PERMISSION", "COMPANION_STALE"].includes(chat.error)) pause();
      }
      return false;
    } finally {
      if (chat.job === op) {
        chat.job = null;
        if (active === chat) {
          dropContext();
          if (
            chat.listenId &&
            voiceVisible() &&
            !chat.previewing &&
            call &&
            !call.capturing &&
            !call.speechPending &&
            !call.busy &&
            !playback
          ) {
            if (chat.micReady && continuous(chat)) nextSpeechTurn(undefined, { refresh: true });
            else primeContext();
          }
          notify();
        }
      }
      if (operation === op) {
        if (voiceTurn?.caption && !op.accepted && !op.userEventId)
          voiceTurn.caption.delegated = false;
        operation = null;
        if (!voiceTurn && active === chat && chat.listenId && voiceVisible()) primeContext();
        notify();
      }
    }
  }
  async function settings(event, action, value) {
    if (action === "realtimeCancel") {
      if (disposed || !trusted(event, getMainWindow(), null)) fail("DENIED");
      audition?.abort();
      return true;
    }
    // A preview can end as the Settings route unmounts. Only accept that
    // release from the same trusted desktop window, never from the panel.
    if (action === "voicePreview") {
      if (
        disposed ||
        typeof value !== "boolean" ||
        !trusted(event, getMainWindow(), value ? "#/settings" : null)
      )
        fail("DENIED");
      setPreview(value);
      return true;
    }
    const check = () => {
      if (disposed || !trusted(event, getMainWindow(), "#/settings")) fail("DENIED");
    };
    check();
    if (action === "get") {
      const rows = await registry.listCompanionAgents();
      check();
      agents = rows;
    } else if (action === "directSave") {
      const agent = selected(),
        profile = voice.realtime();
      const direct = actions.options(agent, profile?.model);
      if (!direct || value?.agent !== direct.agent || value.model !== direct.model)
        fail("COMPANION_STALE");
      if (
        typeof value.enabled !== "boolean" ||
        Object.keys(value).some((k) => !["agent", "model", "enabled"].includes(k))
      )
        fail("DENIED");
      if (active) stopVoice();
      configStore.write({
        companion: {
          ...prefs(),
          agent: direct.agent,
          direct: { agent: direct.agent, model: direct.model, enabled: value.enabled },
        },
      });
      notify();
    } else if (
      [
        "voiceSave",
        "voiceRemove",
        "voiceTest",
        "voiceEnabled",
        "realtimeSave",
        "realtimeEnabled",
        "realtimeRemove",
        "realtimeTest",
      ].includes(action)
    ) {
      if (voiceEdit) fail("COMPANION_BUSY");
      voiceEdit = new AbortController();
      let held;
      try {
        if (action === "realtimeTest") {
          if (
            call?.connecting &&
            active.listenId &&
            continuous(active) &&
            !active.previewing &&
            !call.capturing &&
            !call.speechPending &&
            !call.busy &&
            !playback
          ) {
            held = active;
            setPreview(true);
          }
          if (call?.connecting || playback) fail("COMPANION_BUSY");
          audition = voiceEdit;
          const profile = await voice.previewProfile(value);
          check();
          const sample = await previewRealtime({
            profile,
            signal: audition.signal,
            socketFactory,
            locale: getLocale(),
          });
          check();
          return { sample };
        }
        if (action === "voiceTest") {
          const sample = await voice.test(value, voiceEdit.signal, zh());
          check();
          return { sample };
        } else {
          if (action === "voiceRemove") voice.remove();
          else if (action === "voiceEnabled") voice.setEnabled(value);
          else if (action === "realtimeSave") await voice.saveRealtime(value, check);
          else if (action === "realtimeEnabled") voice.enableRealtime(value);
          else if (action === "realtimeRemove") voice.removeRealtime(value?.model);
          else await voice.save(value, check);
          const prior = prefs();
          if (
            (action === "realtimeRemove" || (action === "realtimeSave" && value?.apiKey?.trim())) &&
            prior.direct &&
            findModel(prior.direct.model)?.provider === findModel(value?.model)?.provider
          ) {
            configStore.write({ companion: { ...prior, direct: undefined } });
          }
          updateVoice();
        }
      } finally {
        voiceEdit = null;
        audition = null;
        if (held && held === active) setPreview(false);
      }
    } else if (action === "permission") {
      await shell.openExternal(
        "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
      );
    } else if (action === "enabled" && value === false) {
      configStore.write({ companion: { ...prefs(), enabled: false, saveScreenshots: true } });
      end();
    } else if (
      action === "agent" ||
      action === "model" ||
      (action === "enabled" && value === true)
    ) {
      if (opening || operation || call?.busy) fail("COMPANION_BUSY");
      const agent = action === "agent" ? agents.find((row) => agentKey(row) === value) : selected();
      if (!agent) fail("COMPANION_UNAVAILABLE");
      if (
        action === "model" &&
        (value?.agent !== agentKey(agent) ||
          typeof value.model !== "string" ||
          !value.model ||
          value.model.length > 512)
      )
        fail("COMPANION_MODEL");
      const token = ++epoch;
      const ensureCurrent = () => {
        check();
        if (token !== epoch) fail("COMPANION_STALE");
      };
      const start =
        (action === "enabled" && !active) ||
        (action === "agent" && active && agentKey(agent) !== agentKey(active.target));
      opening = true;
      if (active && (start || action === "model")) {
        stopVoice();
        notify();
      }
      try {
        if (start && !allowed()) {
          await desktopCapturer
            .getSources({ types: ["screen"], thumbnailSize: { width: 0, height: 0 } })
            .catch(() => {});
          ensureCurrent();
          if (!allowed()) fail("PERMISSION");
        }
        if (start || action === "model") {
          const chat = await registry.openCompanion({
            ...agent,
            label: zh() ? "陪伴" : "Companion",
            ...(action === "model" ? { selectedModel: value.model } : {}),
          });
          ensureCurrent();
          if (start) {
            const source = currentScreen(
              alive(panel) ? panel.getBounds() : getMainWindow().getBounds(),
            );
            if (active) end();
            await launch({ ...chat, saveScreenshots: true }, source);
            if (!active || active.key !== chat.key) fail("OPEN");
          } else if (active) {
            if (active.key !== chat.key || agentKey(active.target) !== agentKey(agent))
              fail("COMPANION_STALE");
            active.target = chat.target;
            notify();
          }
        }
        const companion = {
          ...prefs(),
          enabled: !!active,
          agent: agentKey(agent),
          saveScreenshots: true,
        };
        // Only an explicit off → on transition applies defaults. Agent changes
        // also launch a panel, but must not grant control to another agent.
        if (start && action === "enabled" && active.realtime) {
          try {
            ensureCurrent();
            const stored = configStore.readCompanionVoice();
            const realtime = stored?.realtime && voice.withContinuousScreen(stored.realtime);
            const profile = realtime && voice.realtime(realtime);
            if (!profile?.enabled || profile.model !== active.realtime) fail("COMPANION_STALE");
            const direct = actions.options(agent, active.realtime);
            if (direct) companion.direct = { ...direct, enabled: true };
            configStore.write({ companion }, { companionVoice: { ...stored, realtime } });
            active.continuousScreen = !!profile.continuousScreen;
          } catch (error) {
            end();
            throw error;
          }
        } else configStore.write({ companion });
      } finally {
        opening = false;
        notify();
      }
    } else fail("DENIED");
    const result = await state();
    check();
    return result;
  }
  async function control(event, action, value) {
    if (disposed || !active || !trusted(event, panel, ROUTE)) fail("DENIED");
    switch (action) {
      case "get":
        return panelState();
      case "session": {
        if (value !== undefined || active.compact) fail("DENIED");
        const owner = registry.getBackend(active.target.backendId);
        if (!owner?.getBackendDescriptor().surfaces?.screenCompanion) fail("DENIED");
        return owner.getSessionRows().find((row) => row.key === active.key);
      }
      case "hasThread": {
        if (typeof value !== "boolean" || active.compact) fail("DENIED");
        if (!!active.hasThread !== value) {
          active.hasThread = value;
          notify();
        }
        break;
      }
      case "voiceListen":
        if (
          !voiceVisible() ||
          !active.voiceConfigured ||
          !panel.isFocused() ||
          opening ||
          operation ||
          call?.typed
        )
          fail("DENIED");
        if (active.realtime && (playback || active.previewing || audition)) fail("DENIED");
        if (!active.listenId) {
          active.micMuted = false;
          active.error = "";
          active.listenId = randomUUID();
          notify();
        }
        break;
      case "voiceRead":
        if (active.realtime) fail("DENIED");
        if (
          !voiceVisible() ||
          !active.voiceConfigured ||
          !panel.isFocused() ||
          opening ||
          operation ||
          playback ||
          call?.busy ||
          active.directSend ||
          active.previewing
        )
          fail("DENIED");
        if (active.history.at(-1)?.role !== "assistant") fail("VOICE_EMPTY");
        if (
          !queueReply(
            value?.resume ? active.resumeParts || [] : spokenParts(active.history.at(-1).text),
          )
        )
          fail("VOICE_EMPTY");
        active.error = "";
        notify();
        break;
      case "voiceStart":
        return startVoice(event, value?.id);
      case "voiceReady":
        return voiceReady(event, value?.id);
      case "voiceSpeechStart":
        return speechStart(event, value?.id);
      case "voiceChunk":
        return realtimeChunk(event, value, false);
      case "voiceTurn":
        return active.realtime ? realtimeChunk(event, value, true) : voiceTurn(event, value);
      case "voiceNext":
        return nextAudio(value?.id);
      case "voiceStop":
        if (active.listenId && active.listenId === value?.id) {
          if (["VOICE_MIC", "VOICE_INPUT", "VOICE_LONG"].includes(value.error))
            active.error = value.error;
          active.micMuted = true;
          stopMic();
          stopPlayback();
          active.voiceRevision++;
          dropContext();
          notify();
        } else if (playback && playback.id === value?.id) {
          const { failure, parts, turn } = playback;
          if (playback.realtime && call?.realtime === playback.realtime) {
            if (value.completed && !value.error && call.completed) {
              nextSpeechTurn();
              if (!continuous(active)) primeContext();
            } else stopMic();
          }
          stopPlayback();
          if (value.completed && parts.length && !value.error) {
            // A new event arrived after the last pull, while the already
            // scheduled audio was still playing. Continue with a fresh ticket.
            startPlayback(parts, turn);
          } else if (value.error && failure) {
            active.error = failure;
            const remaining = parts.filter((part) => !part.progress).map((part) => part.text);
            if (
              remaining.length &&
              ["VOICE_TIMEOUT", "VOICE_NETWORK", "VOICE_SPEECH", "VOICE_RATE"].includes(failure)
            )
              active.resumeParts = remaining;
          } else if (value.error === "VOICE_SPEECH") active.error = value.error;
          else if (!value.completed && turn) turn.stopped = true;
          notify();
        }
        break;
      case "send":
        return send(value, null, event.senderFrame);
      case "pause":
        pause();
        break;
      case "resume":
        ++epoch;
        active.paused = false;
        active.error = "";
        primeContext();
        notify();
        changed();
        break;
      case "source":
        await chooseSource();
        break;
      case "stopTask":
        if (active.job?.id && active.job.id === value) active.job.controller.abort();
        break;
      case "stop":
        cancel();
        notify();
        break;
      case "retry":
        if (!active.paused && active.error === "COMPANION_SENSITIVE") {
          active.error = "";
          notify();
        }
        break;
      case "motionStart":
        if (active.motion && active.motion.id === value && active.glass) {
          maskPanel(app, panel, active.motion);
        }
        break;
      case "motionEnd":
        if (active.motion && active.motion.id === value) finishMotion();
        break;
      case "compact":
        resize(!(active.motion?.closing ?? active.compact), value === "instant");
        break;
      case "resize":
        resizeFromEdge(value);
        break;
      case "move": {
        if (active.motion?.closing || !Number.isInteger(value?.x) || !Number.isInteger(value?.y))
          fail("DENIED");
        if (active.motion) finishMotion();
        if (active.compact) active.anchor = { x: 0.5, y: 0 };
        const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
        // A smaller display can temporarily constrain the panel. Moving back
        // should restore the preferred size without another drag on an edge.
        const width = active.compact ? ORB_SIZE : (active.panelSize?.width ?? PANEL_WIDTH);
        panel.setBounds(fitToArea({ x: value.x, y: value.y, width, height: active.height }, area));
        break;
      }
      case "settings":
        showSettings();
        break;
      default:
        fail("DENIED");
    }
    return true;
  }
  const register = (name, handler) =>
    ipcMain.handle(PREFIX + name, async (...args) => {
      try {
        return { result: await handler(...args) };
      } catch (error) {
        return { error: error.code || "OPEN" };
      }
    });
  register("settings", settings);
  register("control", control);
  const removed = (_, display) => {
    if (active?.source.id === "screen:" + display.id) {
      active.error = "SOURCE";
      pause();
    }
  };
  powerMonitor.on("lock-screen", pause);
  powerMonitor.on("suspend", pause);
  screen.on("display-removed", removed);
  return {
    observeChatSend,
    // Native card handlers re-check this identity after every await, including
    // the native dialog. The renderer never chooses the owning conversation.
    chatForEvent(event) {
      if (
        disposed ||
        !active ||
        active.compact ||
        active.motion?.closing ||
        active.ending ||
        !trusted(event, panel, ROUTE) ||
        !panel.isVisible() ||
        !panel.isFocused()
      )
        return null;
      return {
        window: panel,
        backendId: active.target.backendId,
        agentId: active.target.agentId,
        sessionKey: active.key,
        sessionId: active.sessionKey,
      };
    },
    open() {
      if (alive(panel)) {
        resize(false);
        panel.show();
      } else openSettings();
    },
    dispose() {
      disposed = true;
      voiceEdit?.abort();
      end();
      for (const name of ["settings", "control"]) ipcMain.removeHandler(PREFIX + name);
      powerMonitor.removeListener("lock-screen", pause);
      powerMonitor.removeListener("suspend", pause);
      screen.removeListener("display-removed", removed);
    },
  };
}

module.exports = { createDesktopCompanionController, requestFrame, relativePoint };
