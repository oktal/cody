import type {
  ResponseCreateParamsStreaming,
  ResponseStreamEvent,
} from "openai/resources/responses/responses";
import type { ClientFactory } from "../src/providers/openai-codex.ts";
import type { SearchConfig } from "../src/config.ts";
import type { SearchRegistry } from "../src/types.ts";

export const defaults: SearchConfig = {
  provider: "openai-codex",
  providers: { "openai-codex": { model: "gpt-6.1-sol" } },
  timeoutMs: 90000,
  maxOutputBytes: 30000,
};
export const token = `test.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "account" } })).toString("base64url")}.test`;
export function registry(ids = ["gpt-6.1-sol"]): SearchRegistry {
  return {
    getAll: () =>
      ids.map(
        (id) =>
          ({
            id,
            provider: "openai-codex",
            api: "openai-codex-responses",
            baseUrl: "https://chatgpt.com/backend-api",
          }) as ReturnType<SearchRegistry["getAll"]>[number],
      ),
    getApiKeyAndHeaders: async () => ({ ok: true, apiKey: token }),
  };
}
export const call = (
  id = "search",
  action: object = {
    type: "search",
    query: "real query",
    sources: [{ type: "url", url: "https://example.org/discovered" }],
  },
  status = "completed",
) => ({ type: "web_search_call", id, status, action });
export const message = (
  text = "A finding. cited",
  annotations: object[] = [
    {
      type: "url_citation",
      start_index: 11,
      end_index: 16,
      url: "https://example.org/evidence",
      title: "Evidence",
    },
  ],
  id = "message",
) => ({
  type: "message",
  id,
  status: "completed",
  role: "assistant",
  content: [{ type: "output_text", text, annotations }],
});
export const done = (
  output: object[] = [call(), message()],
  status = "completed",
) => ({ type: `response.${status}`, response: { status, output } });
export const item = (output: object, phase = "done") => ({
  type: `response.output_item.${phase}`,
  item: output,
});
export function sdk(events: object[]) {
  let options: Parameters<ClientFactory>[0];
  const requests: {
    body: ResponseCreateParamsStreaming;
    signal: AbortSignal;
  }[] = [];
  const factory: ClientFactory = (input) => {
    options = input;
    return {
      responses: {
        async create(body, requestOptions) {
          requests.push({ body, signal: requestOptions.signal });
          return (async function* () {
            for (const event of events) yield event as ResponseStreamEvent;
          })();
        },
      },
    };
  };
  return { factory, requests, options: () => options };
}
