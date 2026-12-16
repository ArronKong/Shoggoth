import type { McpIcon } from "../api/mcpConnectors";
import { mcpBrandId } from "./mcpRecommendationCatalog";

// Emit connector logos as separate fingerprinted static PNG assets under dist/assets/
// so views rendering a connector icon do not parse ~1 MB of inline base64 data.
// Keep publisher identities exact; an arbitrary server display name must not select a trusted logo.
const artwork = import.meta.glob<string>("../assets/mcp-logos/*.png", { eager: true, query: "?url&no-inline", import: "default" });

export function bundledMcpIcon(identity: string): McpIcon | undefined {
  const id = mcpBrandId(identity);
  const src = artwork[`../assets/mcp-logos/${id}.png`];
  return src ? { src, mimeType: "image/png", sizes: [id === "wind" ? "2570x887" : "128x128"], theme: "light" } : undefined;
}
