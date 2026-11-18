import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  stripTerminalSequences,
  truncateToWidth,
} from "@earendil-works/pi-tui";
import type { UIConfig } from "./config.ts";

export function installHeader(
  pi: ExtensionAPI,
  config: UIConfig["header"],
): void {
  const title = stripTerminalSequences(config.title).replace(/[\r\n]/g, " ");
  const subtitle = stripTerminalSequences(config.subtitle).replace(
    /[\r\n]/g,
    " ",
  );
  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui" || pi.getSettings().quietStartup === true) return;
    ctx.ui.setHeader(() => ({
      invalidate() {},
      render(width) {
        const theme = ctx.ui.theme;
        const line =
          theme.fg("accent", theme.bold(title)) +
          (title && subtitle ? theme.fg("dim", " · ") : "") +
          theme.fg("muted", subtitle);
        return title || subtitle
          ? [truncateToWidth(line, Math.max(0, width))]
          : [];
      },
    }));
  });
}
