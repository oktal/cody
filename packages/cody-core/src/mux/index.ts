declare const sessionId: unique symbol;

/** An opaque reference to one program run hosted by a Mux. */
export type SessionId = string & { readonly [sessionId]: true };

/** A program invocation with literal arguments and an explicit working directory. */
export interface CommandSpec {
  /** Executable path or name resolved on the host. */
  executable: string;
  /** Literal arguments passed to the executable, without shell expansion. */
  args?: readonly string[];
  /** Absolute working directory of the program. */
  cwd: string;
  /** Environment overrides layered over the host's inherited environment. */
  env?: Readonly<Record<string, string>>;
}

/** A presentation group shared by sessions belonging to one run. */
export interface MuxGroup {
  /** Unique identity of this run, independent of its display title. */
  key: string;
  /** Display title shared by the run's sessions. */
  title: string;
}

/** Presentation preferences for an existing session. */
export interface ShowOptions {
  /** Run whose sessions should be presented together. */
  group?: MuxGroup;
  /** Display title for the session's view. */
  title?: string;
  /** Session under which the new view should appear. */
  parent?: SessionId | undefined;
}

/**
 * A Mux hosts interactive programs independently of how they are presented.
 * Each time it starts a program, it creates a session: a terminal dedicated to that run.
 * Callers can return to the same session or present several sessions together without knowing how the terminal interface is arranged.
 * A program continues to run even when its terminal is no longer on screen.
 */
export interface Mux {
  /** Session from which the mux was invoked, when known. */
  readonly currentSession?: SessionId | undefined;
  /** Starts a program in a new session without presenting its terminal. */
  start(command: CommandSpec): Promise<SessionId>;
  /** Presents an existing session without restarting its program, when presentation is available. */
  show?(session: SessionId, options?: ShowOptions): Promise<void>;
  /** Ends the program hosted by a session, independently of its presentation. */
  stop(session: SessionId): Promise<void>;
}
