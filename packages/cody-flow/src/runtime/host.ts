import { formatProgramStatus } from "@earendil-works/pi-tui";
import type { CommandSpec } from "cody-core";

/**
 * The root terminal for one workflow run. It displays the execution log without running the workflow.
 *
 * Y-ADR: Keep the workflow tree visible independently of execution.
 * In the context of Herdr’s Agents sidebar,
 * faced with the requirement that a root must report a status to appear,
 * we decided to report idle once and follow the durable execution log with tail,
 * rather than run the workflow in the root or build a separate dashboard,
 * to keep progress visible and let Herdr prioritize the tree by its children,
 * accepting that tail survives tab closure and commands without status leave the tree idle.
 */
export class WorkflowHost implements CommandSpec {
  /** Shell that reports the initial terminal status before replacing itself with tail. */
  readonly executable = "sh";
  /** The startup command, initial terminal status and execution log path. */
  readonly args: readonly string[];
  /** The workflow's project directory. */
  readonly cwd: string;

  constructor(logPath: string, cwd: string) {
    this.cwd = cwd;
    this.args = [
      "-c",
      `printf '%s' "$1"; exec tail -n +1 -f "$2"`,
      "workflow",
      formatProgramStatus({ state: "idle", app: "cody" }),
      logPath,
    ];
  }
}
