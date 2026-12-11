import type { BackendDescriptor,ChatCapabilities } from "../../types";

export type ChatDescriptorMap = ReadonlyMap<string, BackendDescriptor>;

export function chatSurfacesOf(
  descriptors: ChatDescriptorMap,
  backendId: string | undefined,
): BackendDescriptor["surfaces"] | undefined {
  return backendId ? descriptors.get(backendId)?.surfaces : undefined;
}

export function usesAgentModelCatalog(
  descriptors: ChatDescriptorMap,
  backendId: string | undefined,
): boolean {
  return chatSurfacesOf(descriptors, backendId)?.agentModelCatalog === true;
}

export function supportsOptimisticHistory(
  descriptors: ChatDescriptorMap,
  backendId: string | undefined,
): boolean {
  return chatSurfacesOf(descriptors, backendId)?.optimisticHistory === true;
}

export function supportsSessionArchive(
  descriptors: ChatDescriptorMap,
  backendId: string | undefined,
): boolean {
  return chatSurfacesOf(descriptors, backendId)?.sessionArchive === true;
}

export function usesLegacyThinkingDefaults(
  descriptors: ChatDescriptorMap,
  backendId: string | undefined,
): boolean {
  return chatSurfacesOf(descriptors, backendId)?.legacyThinkingDefaults === true;
}

export function usesChatOperationKind(
  descriptors: ChatDescriptorMap,
  backendId: string | undefined,
  caps?: ChatCapabilities,
): boolean {
  return caps?.operationPollMode === "gateway"
    || chatSurfacesOf(descriptors, backendId)?.chatOperationKind === true;
}

export function supportsAuthoritativeOperationRecovery(
  descriptors: ChatDescriptorMap,
  backendId: string | undefined,
  caps?: ChatCapabilities,
): boolean {
  return caps?.operationPollMode === "authoritative"
    || chatSurfacesOf(descriptors, backendId)?.authoritativeOperationRecovery === true;
}

export function usesQuietModelPatch(
  descriptors: ChatDescriptorMap,
  backendId: string | undefined,
): boolean {
  return chatSurfacesOf(descriptors, backendId)?.quietModelPatch === true;
}

export function supportsLocalFileReference(
  descriptors: ChatDescriptorMap,
  backendId: string | undefined,
  caps?: ChatCapabilities,
): boolean {
  return caps?.localFileReference === true
    || chatSurfacesOf(descriptors, backendId)?.localFileReference === true;
}

export function supportsPageQuote(
  descriptors: ChatDescriptorMap,
  backendId: string | undefined,
  caps?: ChatCapabilities,
): boolean {
  return caps?.pageQuote === true
    || chatSurfacesOf(descriptors, backendId)?.localFileReference === true;
}

export function supportsContextCompactionResume(
  descriptors: ChatDescriptorMap,
  backendId: string | undefined,
  caps?: ChatCapabilities,
): boolean {
  return caps?.contextCompactionResume === true
    || chatSurfacesOf(descriptors, backendId)?.localFileReference === true;
}

export function supportsStructuredContinuation(
  descriptors: ChatDescriptorMap,
  backendId: string | undefined,
): boolean {
  return chatSurfacesOf(descriptors, backendId)?.structuredChatContinuation === true;
}

export function requiresExplicitComposerModel(
  caps: ChatCapabilities | undefined,
  usesRuntimeModelPicker: boolean,
  hasConfiguredModel: boolean,
): boolean {
  if (caps?.requireExplicitModelBeforeSend === true) return true;
  if (caps?.requireExplicitModelBeforeSend === false) return false;
  return usesRuntimeModelPicker && !hasConfiguredModel;
}
