/** How much a model reasons before answering, from no reasoning to the most it supports. */
export type ReasoningEffort =
  | "none"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max";

/**
 * A registered model, named by its provider and the model's name within that provider.
 * An instance always has both parts; `parse` is what rejects a bare model name.
 */
export class ModelId {
  /** The provider's registry key, such as `claude-code`. */
  readonly provider: string;
  /** The model's name within the provider. It can contain slashes. */
  readonly name: string;

  private constructor(provider: string, name: string) {
    this.provider = provider;
    this.name = name;
  }

  /**
   * Reads `provider/name`, splitting at the first slash.
   * `"openrouter/anthropic/claude-x"` has the provider `openrouter` and the name `anthropic/claude-x`;
   * `"claude-opus-5-5"` is rejected because it has no provider.
   */
  static parse(text: string): ModelId {
    const [provider, ...rest] = text.split("/");
    const name = rest.join("/");
    if (!provider || !name)
      throw new Error(
        "Model id must be a provider/name reference with nonempty components",
      );
    return new ModelId(provider, name);
  }

  /** The `provider/name` form that `parse` accepts. */
  toString(): string {
    return `${this.provider}/${this.name}`;
  }

  /** Serializes as the `provider/name` text that `parse` reads back. */
  toJSON(): string {
    return this.toString();
  }
}

/**
 * A model for an agent to use, with optional reasoning effort.
 * Reasoning exists only here, never on its own, because which levels a model accepts depends on it.
 */
export interface Model {
  /** The model to run. */
  readonly id: ModelId;
  /** How much the model reasons before answering. When unspecified, the model's default applies. */
  readonly reasoning?: ReasoningEffort;
}

/**
 * Normalizes any form `AgentOptions.model` accepts into a `Model`.
 * A string is read with `ModelId.parse`, so `"claude-opus-5-5"` throws while
 * `"claude-code/claude-opus-5-5"` is accepted. Returns undefined when no model was given,
 * so the backend can choose one.
 */
export function resolveModelOption(
  model: string | ModelId | Model | undefined,
): Model | undefined {
  if (typeof model === "string") return { id: ModelId.parse(model) };
  if (model instanceof ModelId) return { id: model };
  return model;
}
