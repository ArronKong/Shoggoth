"use strict";

const { serviceError } = require("./security");
const { validOAuthToken } = require("./mcp-transport-utils");

const GEMINI_NOTEBOOK_MCP_URL = "https://notebook.googleapis.com/mcp";
const NOTEBOOK_SCOPE = "https://www.googleapis.com/auth/notebook";
const GOOGLE_ISSUER = "https://accounts.google.com";
const metadata = {
  issuer: GOOGLE_ISSUER,
  authorization_endpoint: `${GOOGLE_ISSUER}/o/oauth2/v2/auth`,
  token_endpoint: "https://oauth2.googleapis.com/token",
  response_types_supported: ["code"],
  code_challenge_methods_supported: ["S256"],
  token_endpoint_auth_methods_supported: ["client_secret_post"],
};

function isGeminiNotebookOAuth(record) {
  return (
    record?.auth?.kind === "oauth-client" &&
    record.transport?.kind === "remote" &&
    record.transport.protocol === "streamable-http" &&
    record.transport.url === GEMINI_NOTEBOOK_MCP_URL
  );
}

async function startGeminiNotebookAuthorization(client, redirectUri, state) {
  // The desktop server also imports this module for provider matching. Load
  // the SDK only on an actual authorization, code exchange or token refresh.
  const { startAuthorization } = require("@modelcontextprotocol/client");
  const result = await startAuthorization(GOOGLE_ISSUER, {
    metadata,
    clientInformation: client,
    redirectUrl: redirectUri,
    scope: NOTEBOOK_SCOPE,
    state,
  });
  result.authorizationUrl.searchParams.set("access_type", "offline");
  result.authorizationUrl.searchParams.set("prompt", "consent");
  return result;
}

function validateTokens(tokens) {
  if (
    !validOAuthToken(tokens.access_token) ||
    !validOAuthToken(tokens.refresh_token) ||
    tokens.token_type?.toLowerCase() !== "bearer" ||
    !Number.isSafeInteger(tokens.expires_in) ||
    tokens.expires_in <= 0 ||
    (tokens.scope !== undefined && !tokens.scope.split(/\s+/u).includes(NOTEBOOK_SCOPE))
  ) {
    throw serviceError("MCP_SERVER_RESPONSE_INVALID", "Google 未返回有效的笔记本授权凭据");
  }
  return tokens;
}

async function exchangeGeminiNotebookCode(
  client,
  { code, iss, redirectUri, codeVerifier, fetchFn },
) {
  const { exchangeAuthorization } = require("@modelcontextprotocol/client");
  return validateTokens(
    await exchangeAuthorization(GOOGLE_ISSUER, {
      metadata,
      clientInformation: client,
      authorizationCode: code,
      iss,
      redirectUri,
      codeVerifier,
      fetchFn,
    }),
  );
}

async function refreshGeminiNotebookTokens(client, refreshToken, fetchFn) {
  const { refreshAuthorization } = require("@modelcontextprotocol/client");
  return validateTokens(
    await refreshAuthorization(GOOGLE_ISSUER, {
      metadata,
      clientInformation: client,
      refreshToken,
      fetchFn,
    }),
  );
}

module.exports = {
  GOOGLE_ISSUER,
  isGeminiNotebookOAuth,
  startGeminiNotebookAuthorization,
  exchangeGeminiNotebookCode,
  refreshGeminiNotebookTokens,
};
