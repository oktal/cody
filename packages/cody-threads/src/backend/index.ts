/** Parameters used to open a thread. */
export interface OpenThreadParameters {
  /** Absolute path to the saved Pi session for the new thread. */
  sessionFile: string;
  /** Pi session ID of the conversation the thread branches from. */
  parentSessionId: string;
  /** Name shown on the new tab. */
  title: string;
  /** Working directory for the new session. */
  cwd: string;
}

export interface OpenThreadResult {
  /** Pi session ID of the child conversation. */
  threadId: string;
  /** Display text identifying where the backend opened the thread. */
  backendInfo?: string;
}

/** The backend API for opening and closing Pi threads. */
export interface ThreadApi {
  open(parameters: OpenThreadParameters): Promise<OpenThreadResult>;
  /** Closes only the live pane for this Pi session, preserving other threads and saved sessions. */
  close(threadId: string): Promise<void>;
}

/** An open failure that guarantees no thread was started. */
export class ThreadLaunchNotStartedError extends Error {}
