// Exercise the real panel and modal with synthetic accounts and native input.
// FOLLOW_UP_PERMISSIONS_PREVIEW=1 node scripts/follow-up-ui-regression.mjs
export async function* exercisePermissions(immersive) {
  const { alpha, header, clickPanel, i18n, wait, settle, check } = window.followUpFixture;
  const t = (key) => i18n.t("chat.followUp.sendPermission." + key);
  const row = { account: "gmail-work", email: null, revision: "1".repeat(64), expiresAt: null };
  const accounts = [row, { ...row, account: "gmail-personal", revision: "2".repeat(64) }];
  const identity = { backend: alpha.backendId, agentId: alpha.id };
  let calls = 0;
  window.openclawDesktop = {
    followUp: {
      sendAccounts: async (request) => {
        check(JSON.stringify(request) === JSON.stringify(identity), "Expected current agent only");
        return { ok: true, canGrant: true, accounts: structuredClone(accounts) };
      },
      permission: async (request) => {
        check(
          JSON.stringify(request) ===
            JSON.stringify({
              ...identity,
              account: row.account,
              revision: row.revision,
              enable: !row.email,
            }),
          "Only an explicit connection and revision, no mailbox or draft",
        );
        if (++calls === 1) return { ok: false, code: "USER_CANCELED" };
        row.email = request.enable ? "buyer@example.test" : null;
        row.expiresAt = request.enable ? Date.now() + 30 * 86400_000 : null;
        row.revision = String(calls + 1).repeat(64);
        return { ok: true, canGrant: true, accounts: structuredClone(accounts) };
      },
    },
  };
  window.followUpFetch = async () => Response.json({ supported: true, items: [] });
  const cron = () =>
    document.querySelector('button[title="' + i18n.t("chat.panelCron") + '"]:not(.chat-headbtn)');
  const tab = () => document.querySelector('[role="tab"][value="follow-ups"]');
  const menu = () => document.querySelector("[data-follow-up-gmail-permissions]");
  const button = () => document.querySelector("[data-follow-up-gmail-permission]");
  const modal = () => button()?.closest('[role="dialog"]');
  await wait(() => header() && (!immersive || cron()), "Chat ready");
  await settle();
  if (immersive) {
    await i18n.changeLanguage("en");
    document.documentElement.dataset.theme = "dark";
    yield { size: [760, 760] };
  }
  immersive ? cron().click() : clickPanel("cron");
  await wait(tab, "Open tasks");
  tab().click();
  await wait(menu, "Permissions entry");
  menu().click();
  await settle();
  check(!button(), "Synthetic click cannot load permissions");
  yield "permissions-entry";
  yield { action: "gmail-permissions" };
  await wait(button, "Open Gmail permissions");
  check(!row.email && button().textContent === t("enable"), "Default off");
  check(
    button().classList.contains("btn-dark") &&
      getComputedStyle(button()).backgroundImage === "none",
    "Gmail enable uses the monochrome action",
  );
  yield "permissions-off";
  yield { action: "gmail-permission" };
  await wait(() => calls === 1 && !button()?.disabled, "Canceled");
  check(!row.email && button().textContent === t("enable"), "Cancel leaves permission off");
  yield { action: "gmail-permission" };
  await wait(() => modal()?.textContent.includes(t("enabled")), "Allowed");
  check(button().classList.contains("btn-secondary"), "Gmail revoke uses an outlined action");
  check(
    modal().scrollWidth <= modal().clientWidth + 1 &&
      modal().textContent.includes(row.email) &&
      button().textContent === t("revoke"),
    "Verified email is visible without horizontal overflow",
  );
  yield "permissions-on";
  yield { action: "gmail-permission" };
  await wait(() => modal()?.textContent.includes(t("revoked")), "Revoked");
  check(!row.email && button().textContent === t("enable") && calls === 3, "Revoked");
  yield "permissions-revoked";
  return { passed: true, immersive, calls };
}
