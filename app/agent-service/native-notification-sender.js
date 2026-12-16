"use strict";
const { notificationPolicy } = require("./notification-policy");
const {
  createNotificationCoordinator,
  nativeNoticeKey,
  RETENTION,
} = require("./notification-coordination");

// Electron only keeps a weak wrapper. Retain each notification until its user
// interaction completes, including the time it remains in Notification Center.
const activeNotifications = new Set();
function showNativeNotification(Notification, options, onClick) {
  const note = new Notification(options);
  if (typeof note?.show !== "function")
    throw Object.assign(new Error("native_notification_invalid"), {
      code: "NOTIFICATION_INVALID",
      submitted: false,
    });
  activeNotifications.add(note);
  const release = () => activeNotifications.delete(note);
  note.on?.("close", release);
  note.on?.("failed", release);
  note.on?.("click", () => {
    if (!release()) return;
    try {
      void Promise.resolve(onClick?.()).catch(() => {});
    } catch {
      /* best-effort navigation */
    }
  });
  try {
    note.show();
  } catch (error) {
    release();
    throw error;
  }
}

function createNativeNotificationSender({
  Notification,
  readConfig,
  isFocused = async () => false,
  openTarget = async () => {},
  now = Date.now,
  getStore,
  enabledSources,
  onComparison,
}) {
  const shown = new Map();
  const coordinate = createNotificationCoordinator({ getStore, enabledSources, onComparison });
  return async (input) => {
    const focused = await isFocused();
    const current = now();
    for (const [key, time] of shown)
      if (time + RETENTION < current || time > current) shown.delete(key);
    const key = nativeNoticeKey(input);
    if (key && shown.has(key)) return { state: "submitted" };
    const policy = notificationPolicy({
      config: readConfig(),
      category: input.category || "task",
      focused,
      now: current,
    });
    if (!policy.allowed) return { state: "suppressed", reason: policy.reason };
    if (input.coordination?.isCurrent && !input.coordination.isCurrent())
      return { state: "suppressed", reason: "source_or_monitor_changed" };
    return coordinate(input, current, () => {
      if (typeof Notification?.isSupported !== "function" || !Notification.isSupported()) {
        throw Object.assign(new Error("native_notification_unsupported"), {
          code: "NOTIFICATION_UNSUPPORTED",
          submitted: false,
        });
      }
      const { coordination, ...navigation } = input;
      showNativeNotification(Notification, { title: input.title, body: input.body }, () =>
        openTarget(navigation),
      );
      if (key) shown.set(key, current);
      return { state: "submitted" };
    });
  };
}
module.exports = { createNativeNotificationSender, showNativeNotification };
