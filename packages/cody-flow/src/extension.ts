import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { MemoryStorage } from "@earendil-works/pi-durable";
import { Type } from "typebox";
import { WorkflowEngine } from "cody-flow";
import { openWorkflowView } from "#tui/view/main";
import { highlightedSource } from "#tui/view/code";
import { Text } from "@earendil-works/pi-tui";

/** Registers the source-based workflow authoring tool for interactive Cody sessions. */
export default function flowExtension(pi: ExtensionAPI): void {
  let trusted = false;
  pi.on("session_start", () => {
    trusted = false;
  });
  pi.registerTool({
    name: "create_workflow",
    label: "Create workflow",
    description:
      "Build a workflow draft from inline TypeScript and show its Code and Graph for review. Does not save a workflow definition or run its tasks.",
    promptSnippet: "Create a TypeScript workflow draft and show its graph",
    promptGuidelines: [
      "When asked to create a workflow, read the cody-flow-authoring skill, then call create_workflow with the full module source and positional inputs instead of writing a file.",
    ],
    executionMode: "sequential",
    renderCall(args, theme, context) {
      const title = theme.fg("toolTitle", "Create workflow");
      const source =
        context.argsComplete && typeof args.source === "string"
          ? highlightedSource(args.source)
          : [];
      return new Text([title, ...source].join("\n"), 0, 0);
    },
    parameters: Type.Object(
      {
        source: Type.String({
          minLength: 1,
          description:
            "Complete TypeScript source, default-exporting a workflow from cody-flow. No Markdown fences.",
        }),
        inputs: Type.Optional(
          Type.Array(
            Type.Union([
              Type.String(),
              Type.Number(),
              Type.Boolean(),
              Type.Null(),
            ]),
            {
              description:
                "Concrete arguments in builder parameter order; omitted for zero arguments.",
            },
          ),
        ),
      },
      { additionalProperties: false },
    ),
    async execute(_id, { source, inputs = [] }, signal, _update, ctx) {
      if (ctx.mode !== "tui")
        throw new Error("Workflow review requires interactive Cody");
      signal?.throwIfAborted();
      if (!trusted) {
        const allowed = await ctx.ui.confirm(
          "Trust generated workflow code for this session?",
          "To draw the graph, Cody evaluates TypeScript modules and builders with your account’s permissions. This is not sandboxed. Workflow tasks are not run by the viewer.",
          signal ? { signal } : {},
        );
        signal?.throwIfAborted();
        if (!allowed)
          return {
            content: [
              {
                type: "text",
                text: "Source evaluation declined. No draft was built.",
              },
            ],
            details: {},
            terminate: true,
          };
        trusted = true;
      }
      await using engine = new WorkflowEngine({
        projectRoot: ctx.cwd,
        storage: new MemoryStorage(),
      });
      const workflow = await engine.load({ source });
      signal?.throwIfAborted();
      const plan = workflow.build(...inputs);
      await openWorkflowView(ctx, plan);
      return {
        content: [
          {
            type: "text",
            text: `Review closed. The draft has ${plan.graph.nodes.length} task invocations. No workflow run was started.`,
          },
        ],
        details: { nodeCount: plan.graph.nodes.length },
      };
    },
  });
}
