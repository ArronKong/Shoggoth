"use strict";

// Each entry describes an inbound subscription to this product, on the named connector's
// account. Job-completion callbacks and merchant APIs for consumer connectors are separate.
const webhookProviders = {
  "black-forest-labs": {
    auth: "sha256-prefixed",
    header: "x-bfl-signature",
    docs: "https://github.com/black-forest-labs/skills/blob/master/skills/bfl-api/references/webhook-integration.md",
  },
  canva: {
    auth: "canva",
    docs: "https://www.canva.dev/docs/apps/rest-apis/reference/webhooks/keys/",
  },
  higgsfield: { auth: "higgsfield", docs: "https://github.com/higgsfield-ai/higgsfield-js#readme" },
  plaid: { auth: "plaid", docs: "https://plaid.com/docs/api/webhooks/webhook-verification/" },
  "fal-ai": { auth: "fal", docs: "https://docs.fal.ai/model-apis/model-endpoints/webhooks" },
  parallel: { auth: "standard", docs: "https://docs.parallel.ai/resources/webhook-setup" },
  granola: { auth: "bearer", docs: "https://www.granola.ai/integrations/zapier" },
  fantastical: { auth: "private-url", docs: "https://flexibits.com/account/help/webhooks" },
  atlassian: {
    auth: "jira",
    header: "x-hub-signature",
    docs: "https://developer.atlassian.com/cloud/jira/platform/webhooks/",
  },
  netlify: {
    auth: "netlify",
    docs: "https://docs.netlify.com/manage/accounts-and-billing/organization-webhooks/",
  },
  readwise: { auth: "readwise", docs: "https://docs.readwise.io/highlights/docs/webhooks" },
  pocket: { auth: "pocket", docs: "https://docs.heypocketai.com/docs/api/webhooks" },
  healthex: {
    auth: "standard",
    docs: "https://docs.healthex.io/api-documentation/org-management/webhooks/",
  },
  highlevel: {
    auth: "highlevel",
    docs: "https://marketplace.gohighlevel.com/docs/webhook/WebhookIntegrationGuide/",
  },
  uber: {
    auth: "hex",
    header: "x-uber-signature",
    docs: "https://developer.uber.com/docs/riders/guides/webhooks",
  },
  strava: { auth: "strava", docs: "https://developers.strava.com/docs/webhooks/" },
  evernote: {
    auth: "evernote",
    docs: "https://dev.evernote.com/legacy/doc/articles/polling_notification",
  },
  withings: {
    auth: "withings",
    docs: "https://developer.withings.com/developer-guide/v3/integration-guide/dropship-sdk/data-api/notifications/notification-subscribe/",
  },
  flightaware: {
    auth: "alert-url",
    docs: "https://support.flightaware.com/hc/en-us/articles/33381502369175-How-Do-I-Create-A-Post-Alert-In-AeroAPI",
  },
  tessie: {
    auth: "websocket",
    docs: "https://developer.tessie.com/reference/access-tesla-fleet-telemetry",
  },
  github: {
    auth: "github",
    docs: "https://docs.github.com/en/webhooks/using-webhooks/creating-webhooks",
  },
  linear: {
    header: "linear-signature",
    auth: "linear",
    docs: "https://linear.app/developers/webhooks",
  },
  stripe: {
    header: "stripe-signature",
    auth: "timestamp",
    docs: "https://docs.stripe.com/webhooks",
  },
  calendly: {
    header: "calendly-webhook-signature",
    auth: "timestamp",
    docs: "https://developer.calendly.com/how-to-verify-webhook-signatures",
  },
  tailscale: {
    header: "tailscale-webhook-signature",
    auth: "timestamp",
    docs: "https://tailscale.com/kb/1213/webhooks",
  },
  clickup: {
    header: "x-signature",
    auth: "hex",
    docs: "https://developer.clickup.com/docs/webhooksignature",
  },
  todoist: {
    header: "x-todoist-hmac-sha256",
    auth: "base64",
    docs: "https://developer.todoist.com/api/v1/#tag/Webhooks",
  },
  attio: {
    header: "attio-signature",
    auth: "hex",
    docs: "https://docs.attio.com/rest-api/guides/webhooks",
  },
  sentry: {
    header: "sentry-hook-signature",
    auth: "hex",
    docs: "https://docs.sentry.io/organization/integrations/integration-platform/webhooks/",
  },
  vercel: {
    header: "x-vercel-signature",
    auth: "sha1",
    docs: "https://vercel.com/docs/webhooks/webhooks-api",
  },
  quickbooks: {
    header: "intuit-signature",
    auth: "base64",
    docs: "https://developer.intuit.com/app/developer/qbo/docs/develop/webhooks",
  },
  intercom: {
    header: "x-hub-signature",
    auth: "sha1-prefixed",
    docs: "https://developers.intercom.com/docs/webhooks",
  },
  notion: {
    header: "x-notion-signature",
    auth: "notion",
    docs: "https://developers.notion.com/reference/webhooks",
  },
  figma: { auth: "passcode", docs: "https://developers.figma.com/docs/rest-api/webhooks/" },
  asana: { auth: "asana", docs: "https://developers.asana.com/docs/webhooks-guide" },
  box: { auth: "box", docs: "https://developer.box.com/guides/webhooks/v2/signatures-v2/" },
  zoom: { auth: "zoom", docs: "https://developers.zoom.us/docs/api/webhooks/" },
  dropbox: { auth: "dropbox", docs: "https://www.dropbox.com/developers/reference/webhooks" },
  airtable: {
    auth: "airtable",
    docs: "https://airtable.com/developers/web/api/model/webhooks-notification",
  },
  klaviyo: {
    auth: "klaviyo",
    docs: "https://developers.klaviyo.com/en/docs/working_with_system_webhooks",
  },
  webflow: {
    auth: "webflow",
    docs: "https://developers.webflow.com/data/docs/working-with-webhooks",
  },
  huggingface: {
    header: "x-webhook-secret",
    auth: "header",
    docs: "https://huggingface.co/docs/hub/webhooks",
  },
  cloudflare: {
    header: "cf-webhook-auth",
    auth: "header",
    docs: "https://developers.cloudflare.com/notifications/get-started/configure-webhooks/",
  },
  "outlook-mail": {
    auth: "graph",
    docs: "https://learn.microsoft.com/en-us/graph/outlook-change-notifications-overview",
  },
  "outlook-calendar": {
    auth: "graph",
    docs: "https://learn.microsoft.com/en-us/graph/outlook-change-notifications-overview",
  },
  "google-workspace": {
    auth: "google",
    docs: "https://developers.google.com/workspace/drive/api/guides/push",
  },
  monday: {
    auth: "challenge-url",
    docs: "https://developer.monday.com/api-reference/reference/webhooks",
  },
  supabase: { auth: "bearer", docs: "https://supabase.com/docs/guides/database/webhooks" },
  posthog: { auth: "bearer", docs: "https://posthog.com/docs/data-pipelines/destinations/webhook" },
  amplitude: {
    auth: "bearer",
    docs: "https://amplitude.com/docs/data/destination-catalog/webhooks",
  },
  "home-assistant": {
    auth: "bearer",
    docs: "https://developers.home-assistant.io/docs/api/websocket/",
  },
  mijia: { auth: "bearer", docs: "https://github.com/XiaoMi/ha_xiaomi_home" },
  n8n: {
    auth: "bearer",
    docs: "https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.httprequest/",
  },
  zapier: {
    auth: "bearer",
    docs: "https://help.zapier.com/hc/en-us/articles/8496326446989-Send-webhooks-in-Zaps",
  },
};
const githubDocs = "https://docs.github.com/en/webhooks/webhook-events-and-payloads";
const presets = require("./data/mcp-featured-presets.json");
const registry = {
  github: "io.github.github/github-mcp-server",
  stripe: "com.stripe/mcp",
  notion: "com.notion/mcp",
  figma: "com.figma.mcp/mcp",
  linear: "app.linear/linear",
  supabase: "com.supabase/mcp",
  huggingface: "co.huggingface/hf-mcp-server",
  atlassian: "com.atlassian/atlassian-mcp-server",
};
const origins = {
  parallel: "https://mcp.parallel.ai",
  github: "https://api.githubcopilot.com",
  stripe: "https://mcp.stripe.com",
  notion: "https://mcp.notion.com",
  figma: "https://mcp.figma.com",
  linear: "https://mcp.linear.app",
  supabase: "https://mcp.supabase.com",
  huggingface: "https://huggingface.co",
  atlassian: "https://mcp.atlassian.com",
  vercel: "https://mcp.vercel.com",
};
function matchesConnector(provider, record) {
  if (!record || !Object.hasOwn(webhookProviders, provider)) return false;
  const transport = record.transport;
  if (provider === "fantastical")
    return (
      transport?.kind === "stdio-command" &&
      transport.command ===
        "/Applications/Fantastical.app/Contents/Helpers/FantasticalMCP.app/Contents/MacOS/FantasticalMCP"
    );
  if (provider === "github")
    return (
      transport?.kind === "remote" &&
      transport.url.replace(/\/$/u, "") === "https://api.githubcopilot.com/mcp"
    );
  if (registry[provider] && record.source?.registryName === registry[provider]) return true;
  if (provider === record.recommendationId) return true;
  const preset = presets.find((item) => item.id === provider);
  if (transport?.kind === "remote") {
    const url = new URL(transport.url);
    if (
      (preset?.url && new URL(preset.url).origin === url.origin) ||
      origins[provider] === url.origin
    )
      return true;
    if (["home-assistant", "mijia"].includes(provider))
      return url.pathname.replace(/\/$/u, "") === "/api/mcp";
    if (["outlook-mail", "outlook-calendar"].includes(provider))
      return (
        url.hostname === "agent365.svc.cloud.microsoft" &&
        url.pathname.toLowerCase().includes(provider.endsWith("mail") ? "mail" : "calendar")
      );
  }
  // These presets accept owner-specific commands or URLs. Bind the actual selected
  // installation identity during setup. Names below only suggest owner-selected custom entries.
  return (
    [
      "n8n",
      "quickbooks",
      "tailscale",
      "outlook-calendar",
      "outlook-mail",
      "google-workspace",
    ].includes(provider) &&
    (record.recommendationId === provider ||
      record.id === provider ||
      (record.name === preset?.name && provider !== "google-workspace"))
  );
}
function matchingWatchProviders(record) {
  if (
    record?.transport?.kind === "stdio-package" &&
    record.transport.identifier === "@modelcontextprotocol/server-filesystem"
  )
    return ["filesystem"];
  const official =
    record?.source?.kind === "custom" &&
    record.transport?.kind === "stdio-command" &&
    /^official-(agently-mail|obsidian)-[a-f0-9]{8}$/u.exec(record.id);
  if (official) return [official[1]];
  return Object.keys(webhookProviders).filter((provider) => matchesConnector(provider, record));
}
module.exports = { webhookProviders, githubDocs, matchesConnector, matchingWatchProviders };
