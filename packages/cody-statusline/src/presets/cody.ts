import { basename } from "node:path";
import type { SessionData } from "cody-core";
import { style } from "../index.ts";

const BAR_WIDTH = 20;
const emptyBlock = style.rgb(60, 60, 60);
// Nerd Fonts: Octicons git-branch and Font Awesome status/model glyphs.
const icons = {
  project: "\uf07c",
  cost: "\uede8",
  unknown: "\uf059",
  branch: "\uf418",
  model: "\uf2db",
  normal: "\uf111",
  active: "\uf0e7",
  high: "\uf06d",
  critical: "\uf071",
};

function formatTokens(tokens: number): string {
  if (tokens >= 999_950) return `${Number((tokens / 1_000_000).toFixed(1))}M`;
  if (tokens >= 1_000) return `${Number((tokens / 1_000).toFixed(1))}k`;
  return String(tokens);
}

function contextBar(percentage: number | null): string {
  if (percentage === null) {
    return `${style.dim(icons.unknown)} ${emptyBlock("░".repeat(BAR_WIDTH))} ${style.dim("--%")}`;
  }
  const percent = Math.round(percentage);
  const filled = Math.round(
    (Math.max(0, Math.min(100, percentage)) * BAR_WIDTH) / 100,
  );
  let bar = "";
  for (let i = 0; i < BAR_WIDTH; i++) {
    if (i >= filled) {
      bar += emptyBlock("░");
      continue;
    }
    const position = i / (BAR_WIDTH - 1);
    const r = position <= 0.5 ? 440 * position : 220;
    const g = position <= 0.5 ? 200 : 200 - 320 * (position - 0.5);
    const b = position <= 0.5 ? 80 - 160 * position : 40 * (position - 0.5);
    bar += style.rgb(Math.round(r), Math.round(g), Math.round(b))("█");
  }
  const icon =
    percent >= 90
      ? icons.critical
      : percent >= 70
        ? icons.high
        : percent >= 20
          ? icons.active
          : icons.normal;
  const color =
    percent >= 90 ? style.red : percent >= 70 ? style.yellow : style.green;
  return `${color(icon)} ${bar} ${color(`${percent}%`)}`;
}

/** Inspired by AKCodez's statusline guide; uses only data supplied by Pi. */
export default function cody(session: SessionData): string {
  const { workspace, context_window, cost, model } = session;
  const project = basename(workspace.project_dir) || workspace.project_dir;
  const branch = workspace.git_branch;
  const location =
    style.bold.yellow(`${icons.project} ${project}`) +
    (branch === null
      ? ""
      : ` ${style.bold.cyan(`${icons.branch} (${branch})`)}`);
  return [
    location,
    `${contextBar(context_window.used_percentage)} ${style.cyan(`↓${formatTokens(context_window.total_input_tokens)} ↑${formatTokens(context_window.total_output_tokens)}`)}`,
    style.yellow(`${icons.cost} $${cost.total_cost_usd.toFixed(2)}`),
    style.magenta(`${icons.model} ${model?.display_name ?? "No model"}`),
  ].join(style.dim(" | "));
}
