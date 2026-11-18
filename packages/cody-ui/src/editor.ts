import {
  CustomEditor,
  type ExtensionAPI,
  type ExtensionUIContext,
} from "@earendil-works/pi-coding-agent";
import type { UIConfig } from "./config.ts";

export function registerEditorBorderStyle(
  pi: ExtensionAPI,
  config: UIConfig["editor"],
): void {
  let owner: ExtensionUIContext | undefined;
  let factory: Parameters<ExtensionUIContext["setEditorComponent"]>[0];

  class CodyEditor extends CustomEditor {
    protected override renderBottomBorder(
      width: number,
      hiddenLineCount: number,
    ): string {
      // Keep native scroll indicators and the complete top border's model/thinking-mode color cues.
      if (config.border === "standard" || hiddenLineCount > 0)
        return super.renderBottomBorder(width, hiddenLineCount);
      return this.borderColor("─".repeat(Math.min(3, Math.max(0, width))));
    }
  }

  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    const previous = ctx.ui.getEditorComponent();
    // Do not assume another editor's input, cursor or geometry is compatible with our border hooks.
    if (previous && previous !== factory) return;
    owner = ctx.ui;
    factory = (tui, theme, keybindings) =>
      new CodyEditor(tui, theme, keybindings);
    ctx.ui.setEditorComponent(factory);
  });
  pi.on("session_shutdown", () => {
    if (factory && owner?.getEditorComponent() === factory)
      owner.setEditorComponent(undefined);
    owner = undefined;
    factory = undefined;
  });
}
