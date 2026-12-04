import type { CommandRunner } from "./commands.ts";

/** Settings for hc program lifetime and optional desktop attachments. */
export interface HerdrMuxOptions {
  /** Leaves the instance without a show property. */
  headless: boolean;
  /** Native JSON command executor. */
  command?: CommandRunner;
  /** hc executable used by the core for disposable attachments. */
  hcExecutable?: string;
}
