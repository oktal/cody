import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { SessionData } from "cody-core";
import { createJiti } from "jiti";
import cody from "./presets/cody.ts";

export async function loadFormatter(
  configDir: string,
  file: string | undefined,
): Promise<(session: SessionData) => string> {
  if (file === undefined) return cody;
  const path = resolve(configDir, file);
  try {
    const jiti = createJiti(import.meta.url, {
      fsCache: false,
      moduleCache: false,
      tryNative: false,
      interopDefault: false,
      // User configuration lives outside the workspace's node_modules resolution tree.
      alias: {
        "cody-statusline": fileURLToPath(
          new URL("./index.ts", import.meta.url),
        ),
        "cody-core": fileURLToPath(import.meta.resolve("cody-core")),
      },
    });
    const module = await jiti.import<{ default?: unknown }>(path);
    const format = module.default;
    if (typeof format !== "function") {
      throw new TypeError(
        "Expected a default-exported function (session: SessionData) => string",
      );
    }
    return (session) => {
      try {
        const output: unknown = format(session);
        if (typeof output !== "string") {
          // An async formatter returns a Promise, even when it immediately throws.
          // Consume its rejection to prevent an unhandled rejection in the runtime.
          if (output instanceof Promise) {
            void output.catch(() => {});
          }
          throw new TypeError("Formatter must return a string synchronously");
        }
        return output;
      } catch (cause) {
        throw new Error(
          `Statusline formatter ${path}: ${cause instanceof Error ? cause.message : String(cause)}`,
          { cause },
        );
      }
    };
  } catch (cause) {
    throw new Error(
      `Cannot load statusline formatter ${path}: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
  }
}
