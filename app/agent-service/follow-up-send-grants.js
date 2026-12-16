"use strict";

const { randomBytes } = require("node:crypto");
const { digest, fail, fields } = require("./condition-watch-protocol");
const { mailbox } = require("./follow-up-gmail");
const { VERSION } = require("./follow-up-composio");

const REF = "condition-watch.gmail-replies";
const TTL = 30 * 86400_000;
const hex = (value) => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
const deny = () => fail("WATCH_ACCESS_DENIED");
const identity = (profileId, account, scope) =>
  digest(["composio", profileId, account, scope, VERSION]);
const nonce = () => randomBytes(32).toString("hex");

// The credential store belongs to the Service. No settings field, account
// configuration, environment value, backup of the watch DB or tool can mint
// these grants. The random grant id changes even on same-account re-enrolment.
class FollowUpSendGrants {
  #state;
  #sender;
  #pending;
  #busy = false;

  constructor(composio) {
    this.composio = composio;
    this.now = composio.now;
    this.sender = Object.freeze({
      permissions: this,
      canApprove: (input) => this.#sender?.canApprove(input) === true,
      capability: (input, signal) => this.#writer().capability(input, signal),
      prepare: (input, signal) => this.#writer().prepare(input, signal),
      receiptBinding: (input) => this.#reader(input).receiptBinding(input),
      verify: (input, signal) => this.#reader(input).verify(input, signal),
    });
  }

  async open() {
    this.#pending = this.#sender = this.#state = null;
    const raw = await this.composio.secretStore.get(REF);
    if (!raw) {
      this.#state = { key: nonce(), grants: [] };
      return;
    }
    const state = JSON.parse(raw);
    if (
      !fields(state, ["key", "grants"]) ||
      !hex(state.key) ||
      !Array.isArray(state.grants) ||
      state.grants.length > 64 ||
      !state.grants.every(
        (g) =>
          fields(g, ["route", "grant", "email", "expiresAt"]) &&
          hex(g.route) &&
          hex(g.grant) &&
          g.email &&
          mailbox(g.email) === g.email &&
          Number.isSafeInteger(g.expiresAt),
      ) ||
      new Set(state.grants.map((g) => g.route)).size !== state.grants.length
    )
      deny();
    this.#state = state;
    this.#installSender();
  }

  #writer() {
    if (!this.#sender || this.composio.closed) deny();
    return this.#sender;
  }

  #claim(route, grant, write) {
    return {
      ...route,
      ...grant,
      version: VERSION,
      readRaw: true,
      sendRaw: write,
      exactMessageId: true,
      noRetries: true,
      approvalPolicy: "desktop-only",
    };
  }

  #installSender() {
    this.#sender = this.composio.createFollowUpSender({
      proofKey: Buffer.from(this.#state.key, "hex"),
      verifiedGrant: (route, write) => {
        const grant = this.current(route.profileId, route.account, route.scope);
        if (!grant) deny();
        return this.#claim(route, grant, write);
      },
    });
  }

  // A receipt retains the original non-secret grant identifier. The sender
  // authenticates it and the exact route with the private proof key before
  // reading any message. This adapter is incapable of preparing a write.
  #reader({ receiptGrant, mail }) {
    if (!this.#state || !hex(receiptGrant) || !mail?.email) deny();
    return this.composio.createFollowUpSender({
      proofKey: Buffer.from(this.#state.key, "hex"),
      readOnly: true,
      verifiedGrant: (route) =>
        this.#claim(
          route,
          { grant: receiptGrant, email: mail.email, expiresAt: Number.MAX_SAFE_INTEGER },
          false,
        ),
    });
  }

  current(profileId, account, scope) {
    const route = identity(profileId, account, scope);
    const grant = this.#state?.grants.find((item) => item.route === route);
    const now = this.now();
    return !this.#busy && grant && grant.expiresAt > now && grant.expiresAt <= now + TTL
      ? grant
      : null;
  }

  #accounts(profileId) {
    if (!this.#state || this.#busy) deny();
    return this.composio.gmailConnections(profileId).map(({ account, scope }) => {
      const grant = this.current(profileId, account, scope);
      return {
        account,
        revision: digest([identity(profileId, account, scope), grant?.grant ?? null]),
        email: grant?.email ?? null,
        expiresAt: grant?.expiresAt ?? null,
      };
    });
  }

  async handle(method, params, profileId, assertCurrent) {
    const { account, enable, revision, operationId } = params;
    assertCurrent();
    const accounts = this.#accounts(profileId);
    if (method === "followUp.sendAccounts") return { accounts };
    const selected = accounts.find((row) => row.account === account);
    if (!selected || (selected.email !== null) === enable) deny();
    const route = this.composio.gmailConnections(profileId).find((row) => row.account === account);
    const key = identity(profileId, account, route.scope);
    const verify = () => {
      assertCurrent();
      if (
        this.#accounts(profileId).find((row) => row.account === account)?.revision !==
        selected.revision
      )
        deny();
    };
    if (method === "followUp.prepareGrant") {
      if (selected.revision !== revision) deny();
      const email = enable
        ? await this.composio.verifyGmailSendScope(profileId, account, route.scope)
        : selected.email;
      verify();
      const expiresAt = enable ? this.now() + TTL : selected.expiresAt;
      const preview = { account, email, expiresAt, revision: nonce() };
      this.#pending = {
        preview,
        operationId,
        enable,
        key,
        expected: selected.revision,
        until: this.now() + 90_000,
      };
      return preview;
    }
    const pending = this.#pending;
    if (
      method !== "followUp.setGrant" ||
      pending?.key !== key ||
      pending.enable !== enable ||
      pending.operationId !== operationId ||
      pending.preview.revision !== revision ||
      pending.expected !== selected.revision ||
      pending.until <= this.now()
    )
      deny();
    this.#pending = null;
    const { email, expiresAt } = pending.preview;
    if (
      enable &&
      email !== (await this.composio.verifyGmailSendScope(profileId, account, route.scope))
    )
      deny();
    verify();
    if (pending.until <= this.now()) deny();
    const grants = this.#state.grants.filter(
      (item) => item.route !== key && item.expiresAt > this.now(),
    );
    if (enable) grants.push({ route: key, grant: nonce(), email, expiresAt });
    await this.#save(grants);
    return { accounts: this.#accounts(profileId) };
  }

  async #save(grants) {
    if (this.#busy || grants.length > 64) deny();
    this.#busy = true;
    try {
      const state = { key: this.#state.key, grants };
      await this.composio.secretStore.put(REF, JSON.stringify(state), { kind: "composio-watch" });
      this.#state = state;
      if (!this.#sender) this.#installSender();
    } finally {
      this.#busy = false;
    }
  }

  // Called before replacing the underlying connector configuration. Dropping
  // and later re-adding an alias must not revive its previous write authority.
  async retain(connections) {
    this.#pending = null;
    if (!this.#state?.grants.length) return;
    const allowed = new Set(
      connections.map((row) => identity(row.profileId, row.account, row.scope)),
    );
    const keep = this.#state.grants.filter((row) => allowed.has(row.route));
    if (keep.length !== this.#state.grants.length) await this.#save(keep);
  }
}

module.exports = { FollowUpSendGrants };
