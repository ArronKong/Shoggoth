"use strict";

const path = require("node:path");
const { readPrivateFile } = require("./private-file");
const { serviceError } = require("./security");
const { isGeminiNotebookOAuth } = require("./gemini-notebook-oauth");

const SHARED_CLIENT_ID = "google-desktop-client";

function normalizeGoogleDesktopClient(input) {
  const clientId = input?.clientId ?? input?.client_id;
  const clientSecret = input?.clientSecret ?? input?.client_secret;
  if (
    typeof clientId !== "string" ||
    !/^[0-9A-Za-z_-]{1,180}\.apps\.googleusercontent\.com$/u.test(clientId)
  )
    return null;
  if (
    clientSecret !== undefined &&
    (typeof clientSecret !== "string" || !/^[!-~]{1,512}$/u.test(clientSecret))
  )
    return null;
  return { clientId, ...(clientSecret ? { clientSecret } : {}) };
}

function sameGoogleDesktopClient(left, right) {
  const a = normalizeGoogleDesktopClient(left),
    b = normalizeGoogleDesktopClient(right);
  return !!a && !!b && a.clientId === b.clientId && a.clientSecret === b.clientSecret;
}

function readGoogleWorkspaceClient(homeDir) {
  const file = path.join(
    homeDir,
    "Library",
    "Application Support",
    "gwscli",
    "client_credentials.json",
  );
  try {
    const credentials = JSON.parse(readPrivateFile(file, { maxBytes: 64 * 1024 }).toString("utf8"));
    return normalizeGoogleDesktopClient(credentials);
  } catch {
    return null;
  }
}

class SharedGoogleDesktopClient {
  constructor({ secrets, store, homeDir }) {
    Object.assign(this, { secrets, store, homeDir });
  }

  async get(workspace = readGoogleWorkspaceClient(this.homeDir)) {
    const saved = await this.secrets.get(SHARED_CLIENT_ID);
    if (saved) {
      const client = normalizeGoogleDesktopClient(saved.oauthClient);
      if (!client) throw serviceError("MCP_CREDENTIALS_LOCKED");
      return client;
    }
    if (workspace) return workspace;
    // A pre-sharing installation may already have a Notebook client in its vault.
    const notebooks = this.store
      .list()
      .servers.filter((server) => server.enabled && isGeminiNotebookOAuth(server));
    if (notebooks.length !== 1) return null;
    const record = this.store.getPrivate(notebooks[0].id);
    const credentials = record?.secretRef ? await this.secrets.get(record.secretRef) : null;
    return normalizeGoogleDesktopClient(credentials?.oauthClient);
  }

  async status() {
    const workspace = readGoogleWorkspaceClient(this.homeDir);
    const client = await this.get(workspace);
    return {
      configured: !!client,
      workspaceNeedsSetup: !!client?.clientSecret && !sameGoogleDesktopClient(client, workspace),
    };
  }

  async save(input) {
    const oauthClient = normalizeGoogleDesktopClient(input);
    if (!oauthClient) throw serviceError("MCP_SECRET_INVALID");
    await this.secrets.write(SHARED_CLIENT_ID, { oauthClient });
    return { configured: true };
  }
}

module.exports = {
  SharedGoogleDesktopClient,
  normalizeGoogleDesktopClient,
  sameGoogleDesktopClient,
  readGoogleWorkspaceClient,
};
