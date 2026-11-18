import type { SearchConfig } from "./config.ts";
import { createProviderRegistry } from "./providers/index.ts";
import type {
  SearchProgress,
  SearchProvider,
  SearchRegistry,
  SearchResult,
} from "./types.ts";

// Registry auth resolution has no signal parameter. Race it (and the whole
// provider operation) so caller cancellation/deadline also covers OAuth refresh.
// Pi may finish persisting a rotated credential after the caller has stopped.
export async function search(
  query: string,
  config: SearchConfig,
  registry: SearchRegistry,
  signal?: AbortSignal,
  onProgress?: (progress: SearchProgress) => void,
  providers: ReadonlyMap<string, SearchProvider> = createProviderRegistry(),
): Promise<SearchResult> {
  if (!query.trim()) throw new Error("web_search query must not be empty.");
  const provider = providers.get(config.provider);
  if (!provider) throw new Error("Unsupported web search provider.");
  const controller = new AbortController();
  const cancel = () =>
    controller.abort(new DOMException("Web search cancelled.", "AbortError"));
  signal?.addEventListener("abort", cancel, { once: true });
  if (signal?.aborted) cancel();
  const timer = setTimeout(
    () =>
      controller.abort(
        new Error("Web search timed out; research is incomplete."),
      ),
    config.timeoutMs,
  );
  let stop: (() => void) | undefined;
  try {
    controller.signal.throwIfAborted();
    const aborted = new Promise<never>((_resolve, reject) => {
      stop = () => reject(controller.signal.reason);
      controller.signal.addEventListener("abort", stop, { once: true });
    });
    return await Promise.race([
      provider.search({
        query,
        model: config.providers[config.provider].model,
        registry,
        signal: controller.signal,
        onProgress: onProgress
          ? (progress) => {
              if (!controller.signal.aborted) onProgress(progress);
            }
          : undefined,
      }),
      aborted,
    ]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
    if (stop) controller.signal.removeEventListener("abort", stop);
  }
}
