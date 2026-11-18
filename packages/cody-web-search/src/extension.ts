import { defineExtension } from "cody-core";
import { Type } from "typebox";
import { Config } from "./config.ts";
import { formatOutput } from "./output.ts";
import { webSearchRenderers } from "./rendering.ts";
import { search } from "./search.ts";

export default defineExtension({
  id: "web-search",
  config: Config,
  setup(pi, config) {
    pi.registerTool({
      name: "web_search",
      label: "Web search",
      ...webSearchRenderers,
      description:
        "Search the web for research findings with numbered native URL citations and sources. Returns evidence for you to assess and synthesize, not a final user answer. Send a self-contained query; no conversation or local files are shared. Discovered URLs alone are not cited evidence. Incomplete or unsuccessful research is explicitly flagged.",
      parameters: Type.Object(
        {
          query: Type.String({
            minLength: 1,
            description: "Self-contained web research query",
          }),
        },
        { additionalProperties: false },
      ),
      async execute(_id, params, signal, onUpdate, ctx) {
        const result = await search(
          params.query,
          config,
          ctx.modelRegistry,
          signal,
          (progress) => {
            const { searchCalls, successfulSearchCalls, pageActions } =
              progress;
            const activity = [...progress.activity]
              .slice(
                0,
                Math.min(400, Math.floor((config.maxOutputBytes - 200) / 4)),
              )
              .join("");
            onUpdate?.({
              content: [
                {
                  type: "text",
                  text: `${activity}\nSearches: ${searchCalls}; successful: ${successfulSearchCalls}; page actions: ${pageActions}`,
                },
              ],
              details: {
                status: "running",
                provider: config.provider,
                model: config.providers[config.provider].model.slice(0, 200),
                searchCalls,
                successfulSearchCalls,
                pageActions,
                truncated: false,
              },
            });
          },
        );
        const output = formatOutput(result, config.maxOutputBytes);
        return {
          content: [{ type: "text", text: output.text }],
          isError: result.status !== "complete",
          // Do not hide an unbounded copy of the provider output in details.
          details: {
            status: result.status,
            provider: result.provider,
            model: result.model.slice(0, 200),
            searchCalls: result.progress.searchCalls,
            successfulSearchCalls: result.progress.successfulSearchCalls,
            pageActions: result.progress.pageActions,
            truncated: output.truncated,
          },
        };
      },
    });
  },
});
