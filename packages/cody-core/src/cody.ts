import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import type { Static, TSchema } from "typebox";
import { readConfig } from "./config.ts";

/** Options for a Cody runtime's persistent storage. */
export interface CodyOptions {
  /**
   * Sets the persistent root, resolved to an absolute path at construction.
   * Defaults to $XDG_CONFIG_HOME/cody, or ~/.config/cody when XDG_CONFIG_HOME is unset or relative.
   */
  homeDir?: string;
}

function resolveHomeDir(xdgConfigHome: string | undefined): string {
  const configHome =
    xdgConfigHome && isAbsolute(xdgConfigHome)
      ? xdgConfigHome
      : join(homedir(), ".config");
  return join(configHome, "cody");
}

/** Represents the Cody coding harness. */
export class Cody {
  /** The absolute persistent root, fixed at construction. */
  readonly homeDir: string;
  /** The configuration directory at <homeDir>/config. */
  readonly configDir: string;

  /** Resolves storage paths without creating directories or reading configuration. */
  constructor(options: CodyOptions = {}) {
    this.homeDir = resolve(
      options.homeDir ?? resolveHomeDir(process.env.XDG_CONFIG_HOME),
    );
    this.configDir = join(this.homeDir, "config");
  }

  /**
   * Reads extensions[id] from <homeDir>/config/config.json on each call.
   * Missing files or sections start as {}; schema defaults are applied before validation without coercion.
   *
   * @returns The validated settings inferred from the schema.
   * @throws On read errors other than a missing file, invalid JSON, or schema validation failures.
   */
  loadConfig<S extends TSchema>(id: string, schema: S): Promise<Static<S>> {
    return readConfig(id, schema, join(this.configDir, "config.json"));
  }
}
