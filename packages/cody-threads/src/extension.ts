import { unlink } from "node:fs/promises";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { createHerdrThreadApi } from "./backend/herdr.ts";
import { ThreadLaunchNotStartedError } from "./backend/index.ts";
import { Parameters, validateAction } from "./actions.ts";
import { showThreadDialog, type ThreadChoice } from "./dialog.ts";
import {
  captureConversation,
  prepareThread,
  summarizeConversation,
  type ThreadConversation,
} from "./session.ts";

function failure(error: unknown): string {
  return (
    error instanceof Error ? error.message : "Thread creation failed."
  ).slice(0, 1500);
}

export function setupThreads(pi: ExtensionAPI) {
  const threads = createHerdrThreadApi();
  async function create(
    conversation: ThreadConversation,
    choice: ThreadChoice,
    ctx: ExtensionContext,
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted();
    const recap =
      choice.context === "summary"
        ? await summarizeConversation(conversation, choice.title, ctx, signal)
        : undefined;
    signal?.throwIfAborted();
    const prepared = await prepareThread(conversation, choice, recap);
    if (signal?.aborted) {
      await unlink(prepared.sessionFile);
      signal.throwIfAborted();
    }
    // A failed launch may still have opened a tab.
    try {
      const { sessionFile, parentSessionId, title, cwd } = prepared;
      const result = await threads.open({
        sessionFile,
        parentSessionId,
        title,
        cwd,
      });
      return [`Thread opened: ${result.threadId}`, result.backendInfo]
        .filter(Boolean)
        .join("\n");
    } catch (error) {
      if (error instanceof ThreadLaunchNotStartedError) {
        await unlink(prepared.sessionFile);
        throw new Error(`No thread was opened: ${failure(error)}`);
      }
      throw new Error(
        `Thread launch outcome unknown. Do not retry automatically; reconcile with the backend. Prepared session retained: ${prepared.sessionFile}\n${failure(error)}`,
      );
    }
  }

  pi.registerCommand("thread", {
    description:
      "Fork this conversation into a thread with an editable title and context mode",
    async handler(title, ctx) {
      try {
        if (!ctx.isIdle())
          throw new Error(
            "Wait for the current turn to finish before using /thread.",
          );
        const conversation = captureConversation(ctx);
        const choice = await showThreadDialog(ctx, title);
        if (!choice) return;
        ctx.ui.notify(await create(conversation, choice, ctx), "info");
      } catch (error) {
        const text = failure(error);
        if (ctx.mode === "print") process.stderr.write(`${text}\n`);
        else if (ctx.hasUI) ctx.ui.notify(text, "error");
      }
    },
  });

  pi.registerTool({
    name: "threads",
    label: "Threads",
    description:
      "Open a new thread from this conversation in a separate tab. The user chooses a title and either full conversation history or a summary. The new thread waits for user input.",
    parameters: Parameters,
    exposure: "model-only",
    executionMode: "sequential",
    async execute(_id, params, signal, _onUpdate, ctx) {
      try {
        const action = validateAction(params);
        signal?.throwIfAborted();
        if (action.action === "close") {
          await threads.close(action.threadId);
          return {
            content: [
              { type: "text", text: `Thread closed: ${action.threadId}` },
            ],
            details: undefined,
          };
        }
        const conversation = captureConversation(ctx);
        const choice = await showThreadDialog(ctx, action.title ?? "", signal);
        signal?.throwIfAborted();
        if (!choice)
          return {
            content: [
              {
                type: "text",
                text: "Thread creation cancelled; no thread was opened.",
              },
            ],
            details: undefined,
          };
        const message = await create(conversation, choice, ctx, signal);
        return {
          content: [
            {
              type: "text",
              text: message,
            },
          ],
          details: undefined,
        };
      } catch (error) {
        return {
          content: [{ type: "text", text: failure(error) }],
          details: undefined,
          isError: true,
        };
      }
    },
  });
}

export default function threadsExtension(pi: ExtensionAPI) {
  setupThreads(pi);
}
