import type { SearchProvider } from "../types.ts";
import { createCodexProvider } from "./openai-codex.ts";

export function createProviderRegistry(
  providers: readonly SearchProvider[] = [createCodexProvider()],
): ReadonlyMap<string, SearchProvider> {
  const registry = new Map<string, SearchProvider>();
  for (const provider of providers) {
    if (registry.has(provider.id))
      throw new Error(`Duplicate search provider: ${provider.id}`);
    registry.set(provider.id, provider);
  }
  return registry;
}
