import releasePolicy from "../../../release-policy.json";
import type { SessionRuntimeModels } from "../types";

// An empty JSON array imports as never[]; the policy lists runtime ids.
const disabledRuntimes: readonly string[] = releasePolicy.disabledRuntimes;

export const isVisibleRuntime = (runtime: string): boolean => !disabledRuntimes.includes(runtime);

// Agent readiness describes its default binding. A conversation may use another.
export function sessionRuntimeReadiness(
  catalog: SessionRuntimeModels | undefined,
  savedRuntime?: string,
): boolean | undefined {
  const runtime = catalog?.selection.runtime ?? savedRuntime;
  if (runtime && !isVisibleRuntime(runtime)) return false;
  if (!catalog?.defaultRuntime || isVisibleRuntime(catalog.defaultRuntime)) return undefined;
  return catalog.runtimes.some(
    (group) => group.bindingId === catalog.selection.bindingId && group.available,
  );
}
