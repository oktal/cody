import type {
  ExtensionAPI,
  ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import type { Static, TSchema } from "typebox";
import { Cody } from "./cody.ts";

/** Describes an extension's identity, configuration schema and pi setup function. */
export interface ExtensionSpec<S extends TSchema> {
  /** The stable key under extensions in Cody's configuration file. */
  id: string;
  /** The TypeBox schema supplies validation, defaults and the inferred setup configuration type. */
  config: S;
  /**
   * Registers with pi after configuration loading succeeds; asynchronous setup is awaited.
   * Receives the same Cody runtime that loaded the configuration.
   */
  setup(pi: ExtensionAPI, config: Static<S>, cody: Cody): void | Promise<void>;
}

/**
 * Adapts a spec to pi's extension factory using a default Cody runtime.
 * The home is resolved when the factory is defined; configuration is loaded before each setup.
 * Configuration errors prevent setup from running and propagate to pi's extension loader.
 */
export function defineExtension<S extends TSchema>(
  spec: ExtensionSpec<S>,
): ExtensionFactory {
  const cody = new Cody();
  return async (pi) => {
    const config = await cody.loadConfig(spec.id, spec.config);
    await spec.setup(pi, config, cody);
  };
}
