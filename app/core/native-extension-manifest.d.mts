export type ExtensionTool = {
  name: string;
  description: string;
  source: string;
  view?: {
    title: string;
    action: string;
    inputLabel: string;
    sample: string;
  };
  inputSchema: {
    type: "object";
    additionalProperties: false;
    required: string[];
    properties: Record<string, { type: "string" | "number" | "integer" | "boolean"; description: string }>;
  };
};
export type ExtensionManifest = {
  schemaVersion: 1;
  id: string;
  version: string;
  name: string;
  description: string;
  tools: ExtensionTool[];
};
export function validExtensionManifest(value: unknown): value is ExtensionManifest;
export function isExtensionId(value: unknown): boolean;
export function isExtensionVersion(value: unknown): boolean;
export function isToolName(value: unknown): boolean;
