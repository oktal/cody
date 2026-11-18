import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { defineExtension, type SessionData } from "cody-core";
import { Type } from "typebox";
import { StatuslineFooter } from "./footer.ts";
import { loadFormatter } from "./formatter.ts";

const Config = Type.Object(
  {
    /** Enable the custom footer. */
    enabled: Type.Boolean({ default: true }),
    /**
     * Path to a TypeScript formatter, absolute or relative to Cody's configuration directory.
     */
    formatter: Type.Optional(Type.String({ minLength: 1 })),
  },
  { additionalProperties: false },
);

export default defineExtension({
  id: "statusline",
  config: Config,
  setup(pi, config, cody) {
    if (!config.enabled) return;
    let footer: StatuslineFooter | undefined;
    let formatter: ((session: SessionData) => string) | undefined;

    pi.on("session_start", async (_event, ctx) => {
      if (ctx.mode !== "tui") return;
      formatter ??= await loadFormatter(cody.configDir, config.formatter);
      ctx.ui.setFooter((tui, _theme, data) => {
        footer = new StatuslineFooter(ctx, pi, data, tui, formatter!);
        return footer;
      });
    });

    const update = (_event: unknown, ctx: ExtensionContext) =>
      footer?.update(ctx);
    pi.on("message_end", update);
    pi.on("turn_end", update);
    pi.on("agent_settled", update);
    pi.on("session_info_changed", update);
    pi.on("session_compact", update);
    pi.on("session_tree", update);
    pi.on("model_select", update);
    pi.on("thinking_level_select", update);
    pi.on("session_shutdown", () => {
      footer?.dispose();
      footer = undefined;
    });
  },
});
