import {
  defineTool,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { Type, type TSchema } from "typebox";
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
          const reference = ModelReference.parse(input.model);
          const model = await reference.resolve(ctx);
          if (!(await pi.setModel(model)))
            throw new Error(
              `Authentication unavailable for agent model '${reference}'`,
            );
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

/** A model name written as `provider/model-id`. */
class ModelReference {
  /** The provider's registry key. */
  readonly provider: string;
  /** The complete model ID within the provider, including any slashes. */
  readonly id: string;

  private constructor(provider: string, id: string) {
    this.provider = provider;
    this.id = id;
  }

  /** Reads the provider before the first slash. In `provider/org/model`, the model ID is `org/model`. */
  static parse(input: string): ModelReference {
    const [provider, ...parts] = input.split("/");
    const id = parts.join("/");
    if (!provider || !id)
      throw new Error(
        "Agent model must be a provider/model-id reference with nonempty components",
      );
    return new ModelReference(provider, id);
  }

  /** Returns the matching registered model or throws if the model or its credentials are unavailable. */
  async resolve(ctx: ExtensionContext) {
    const registry = ctx.modelRegistry;
    const { provider, id } = this;
    if (!registry.getProvider(provider))
      throw new Error(`Unknown agent model provider '${provider}'`);
    const model = registry.find(provider, id);
    if (!model || model.provider !== provider || model.id !== id)
      throw new Error(`Unknown registered agent model '${this}'`);
    const auth = await registry.getApiKeyAndHeaders(model);
    if (!auth.ok)
      throw new Error(
        `Authentication unavailable for agent model '${this}': ${auth.error}`,
      );
    return model;
  }

  toString(): string {
    return `${this.provider}/${this.id}`;
  }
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
