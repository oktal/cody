import { HerdrRpcError, NativeCommandNotStartedError } from "./commands.ts";

/** A failed launch with evidence about whether a program could have started. */
export class HerdrLaunchError extends Error {
  /** Whether launch was rejected before starting, or could have partially succeeded. */
  readonly outcome: "not-started" | "unknown";

  constructor(outcome: "not-started" | "unknown", cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(
      outcome === "not-started"
        ? `Herdr program was not started. ${detail}`
        : `Herdr start outcome is unknown; inspect hc before retrying. No automatic retry was made. ${detail}`,
      { cause },
    );
    this.name = "HerdrLaunchError";
    this.outcome = outcome;
  }
}

/** Whether hc 0.1.19 proves a local launch was rejected before queuing a spawn. */
export function launchWasRejected(error: unknown): boolean {
  // spawn_failed also covers holder timeouts; unavailable can follow a
  // completed spawn when flushing the registry times out. Both are ambiguous.
  return (
    error instanceof NativeCommandNotStartedError ||
    (error instanceof HerdrRpcError &&
      [
        "invalid_params",
        "invalid_template",
        "config",
        "name_taken",
        "not_found",
      ].includes(error.kind ?? ""))
  );
}
