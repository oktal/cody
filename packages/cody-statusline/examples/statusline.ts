import type { SessionData } from "cody-core";
import { style } from "cody-statusline";

export default function statusline(session: SessionData): string {
  const percentage = session.context_window.used_percentage;
  const context =
    percentage === null
      ? "Context unknown"
      : `${Math.round(percentage)}% context`;
  return [
    style.bold.magenta(session.model?.display_name ?? "No model"),
    style.cyan(context),
    style.yellow(`$${session.cost.total_cost_usd.toFixed(2)}`),
  ].join(style.dim(" | "));
}
