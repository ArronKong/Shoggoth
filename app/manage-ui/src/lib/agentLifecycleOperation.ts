import { ApiError } from "../api/client";

export type LifecycleRetryOperation = { target: string; operationId: string; createdAt: number };
const RETRYABLE_LIFECYCLE_CODES = new Set([
  "AGENT_INITIALIZATION_FAILED",
  "AGENT_RUNTIME_CLEANUP_FAILED",
  "AGENT_CONNECTOR_REVOKE_FAILED",
  "AGENT_COMMIT_UNCERTAIN",
  "AGENT_SERVICE_CLOSED",
  "REQUEST_TIMEOUT",
]);

export function retainLifecycleOperation(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true;
  return error.status >= 500 || RETRYABLE_LIFECYCLE_CODES.has(error.code || "");
}

export function lifecycleOperation(prefix: string, target: string): LifecycleRetryOperation {
  return {
    target,
    operationId: `${prefix}-${globalThis.crypto.randomUUID()}`,
    createdAt: Date.now(),
  };
}
