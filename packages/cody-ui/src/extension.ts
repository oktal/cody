import { defineExtension } from "cody-core";
import { registerAgentActivityIndicator } from "./activity.ts";
import { Config } from "./config.ts";
import { registerEditorBorderStyle } from "./editor.ts";
import { installHeader } from "./header.ts";
import { installTools } from "./tools.ts";
import { registerTranscriptMessageStyling } from "./transcript.ts";

export default defineExtension({
  id: "ui",
  config: Config,
  setup(pi, config) {
    const groups = installTools(pi, config.tools);
    pi.on("session_start", (_event, ctx) =>
      groups.rebuildFromBranch(ctx.sessionManager.getBranch()),
    );
    pi.on("session_tree", (_event, ctx) =>
      groups.rebuildFromBranch(ctx.sessionManager.getBranch()),
    );
    pi.on("session_compact", (_event, ctx) =>
      groups.rebuildFromBranch(ctx.sessionManager.getBranch()),
    );
    pi.on("message_start", (event) => {
      if (event.message.role === "assistant") groups.beginMessage();
      else groups.observeMessage(event.message);
    });
    pi.on("message_update", (event) => groups.observeMessage(event.message));
    pi.on("message_end", (event) => groups.observeMessage(event.message));
    pi.on("tool_execution_start", (event) => {
      if (!event.parentToolCallId) groups.start(event.toolCallId);
    });
    pi.on("tool_execution_update", (event) => {
      if (!event.parentToolCallId)
        groups.recordPartialResult(event.toolCallId, event.partialResult);
    });
    pi.on("tool_execution_end", (event) => {
      if (!event.parentToolCallId)
        groups.recordFinalResult(event.toolCallId, event.result, {
          isError: event.isError,
        });
    });
    pi.on("agent_settled", () => groups.settle());
    pi.on("session_shutdown", () => groups.rebuildFromBranch([]));
    registerAgentActivityIndicator(pi, config.activity);
    registerEditorBorderStyle(pi, config.editor);
    installHeader(pi, config.header);
    registerTranscriptMessageStyling(pi);
  },
});
