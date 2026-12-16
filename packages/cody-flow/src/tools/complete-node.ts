import {
  defineTool,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { Type, type TSchema } from "typebox";
import type { ModelId } from "#dsl/model";
import { validateAgentOutput } from "#nodes/output";
import { NodeStore } from "#runtime/store";

/** Registers result submission and starts the child agent when launched for a node. */
export async function registerNodeAgent(pi: ExtensionAPI): Promise<void> {
  const nodeDir = process.env.CODY_FLOW_NODE_DIR;
  if (nodeDir) {
    delete process.env.CODY_FLOW_NODE_DIR;
    const store = new NodeStore(nodeDir);
    const input = await store.readInput();
    pi.registerTool(completeNode(store, input.returns));

    pi.on("before_agent_start", (event) => ({
      systemPrompt: `${event.systemPrompt}\n\n${input.systemPrompt}\nWhen finished, call complete_node with your final result.`,
    }));
    let started = false;
    pi.on("session_start", async (event, ctx) => {
      if (started || event.reason !== "startup") return;
      started = true;
      try {
        if (input.model !== undefined) {
          const { id, reasoning } = input.model;
          const model = await resolveModel(ctx, id);
          if (!(await pi.setModel(model)))
            throw new Error(
              `Authentication unavailable for agent model '${id}'`,
            );
          // pi.setThinkingLevel is a passthrough: it clamps to the model's supported
          // levels itself, silently, rather than cody-flow rejecting unsupported ones.
          if (reasoning !== undefined)
            pi.setThinkingLevel(reasoning === "none" ? "off" : reasoning);
        }
      } catch (error) {
        await store.writeOutput({
          error: error instanceof Error ? error : new Error(String(error)),
        });
        ctx.shutdown();
        return;
      }
      pi.sendUserMessage(input.prompt);
    });
  }
}

/** Returns the registered model for `id`, or throws if the model or its credentials are unavailable. */
async function resolveModel(ctx: ExtensionContext, id: ModelId) {
  const registry = ctx.modelRegistry;
  const { provider, name } = id;
  if (!registry.getProvider(provider))
    throw new Error(`Unknown agent model provider '${provider}'`);
  const model = registry.find(provider, name);
  if (!model || model.provider !== provider || model.id !== name)
    throw new Error(`Unknown registered agent model '${id}'`);
  const auth = await registry.getApiKeyAndHeaders(model);
  if (!auth.ok)
    throw new Error(
      `Authentication unavailable for agent model '${id}': ${auth.error}`,
    );
  return model;
}

function completeNode(store: NodeStore, returns: TSchema) {
  let submitted = false;
  return defineTool({
    name: "complete_node",
    label: "Complete node",
    description: "Return the final result of this workflow node.",
    parameters: Type.Object(
      { result: returns },
      { additionalProperties: false },
    ),
    executionMode: "sequential",
    async execute(_id, { result }) {
      if (submitted) throw new Error("This node has already completed");
      await store.writeOutput({ value: validateAgentOutput(returns, result) });
      submitted = true;
      return {
        content: [{ type: "text", text: "Result submitted." }],
        details: {},
      };
    },
  });
}
