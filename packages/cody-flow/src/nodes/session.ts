import type { SessionId } from "cody-core";
import type { ExecutionContext } from "./types.ts";

/** Attempts to stop a failed session without masking the original failure. */
export async function stopNodeSession(
  mux: ExecutionContext["mux"],
  session: SessionId,
  { checkRunning, warning }: { checkRunning?: boolean; warning: string },
): Promise<void> {
  try {
    if (!checkRunning || (await mux.isRunning(session).catch(() => true))) {
      await mux.stop(session);
    }
  } catch (error) {
    console.warn(warning, error);
  }
}
