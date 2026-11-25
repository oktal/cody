import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { visibleWidth } from "@earendil-works/pi-tui";
import type { LiveSnapshot } from "./collector.ts";

export interface FrameRequest {
  width: number;
  height: number;
  tab: number;
  node: number | null;
  scroll: number;
  session: LiveSnapshot;
}

export interface MapFrame {
  width: number;
  height: number;
  lines: string[];
}

export function decodeFrame(value: unknown): MapFrame {
  if (!value || typeof value !== "object") throw new Error("Invalid map frame");
  const f = value as MapFrame;
  if (
    !Number.isSafeInteger(f.width) ||
    f.width < 1 ||
    !Number.isSafeInteger(f.height) ||
    f.height < 1 ||
    !Array.isArray(f.lines) ||
    f.lines.length !== f.height
  )
    throw new Error("Invalid map frame dimensions");
  for (const line of f.lines) {
    // Only SGR styling is permitted. Never pass cursor/OSC/terminal-mode controls
    // from the subprocess into Pi's terminal renderer.
    if (
      typeof line !== "string" ||
      /[\x00-\x1f\x7f-\x9f]/u.test(line.replace(/\x1b\[[0-9;]*m/gu, "")) ||
      visibleWidth(line) > f.width
    )
      throw new Error("Unsafe or oversized map frame line");
  }
  return f;
}

export class FrameClient {
  frame: MapFrame | undefined;
  error: string | undefined;
  private child: ChildProcessWithoutNullStreams;
  private pending: FrameRequest | undefined;
  private deadline: ReturnType<typeof setTimeout> | undefined;
  private buffer = "";
  private stderr = "";
  private disposed = false;

  private readonly changed: () => void;

  constructor(binary: string, changed: () => void) {
    this.changed = changed;
    this.child = spawn(binary, [], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => this.receive(chunk));
    this.child.stderr.setEncoding("utf8");
    this.child.stderr.on("data", (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-2048);
    });
    this.child.stdin.on("error", (e) => this.fail(e.message));
    this.child.on("error", (e) => this.fail(e.message));
    this.child.on("close", (code, signal) => {
      if (!this.disposed)
        this.fail(`Map renderer exited (${signal ?? code}): ${this.stderr}`);
    });
  }

  request(request: FrameRequest): void {
    if (this.disposed || this.pending) return; // One outstanding frame; no replay/backlog.
    this.pending = request;
    this.deadline = setTimeout(
      () => this.fail("Map renderer did not respond within 2 seconds"),
      2000,
    );
    this.deadline.unref();
    this.child.stdin.write(`${JSON.stringify(request)}\n`);
  }

  private receive(chunk: string): void {
    if (this.disposed) return;
    this.buffer += chunk;
    for (;;) {
      const end = this.buffer.indexOf("\n");
      if (end < 0) return;
      const line = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end + 1);
      try {
        const frame = decodeFrame(JSON.parse(line));
        if (
          !this.pending ||
          frame.width !== this.pending.width ||
          frame.height !== this.pending.height
        ) {
          throw new Error("Unexpected map frame dimensions");
        }
        clearTimeout(this.deadline);
        this.pending = undefined;
        this.frame = frame;
        this.changed();
      } catch (e) {
        this.fail(e instanceof Error ? e.message : String(e));
        return;
      }
    }
  }

  private fail(message: string): void {
    if (this.disposed) return;
    this.error = message.replace(/[\x00-\x1f\x7f-\x9f]/gu, " ").slice(0, 500);
    this.dispose();
    this.changed();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    clearTimeout(this.deadline);
    this.pending = undefined;
    this.child.stdin.end();
    this.child.kill("SIGTERM");
    if (this.child.exitCode === null && this.child.signalCode === null) {
      const kill = setTimeout(() => this.child.kill("SIGKILL"), 500);
      kill.unref();
      this.child.once("exit", () => clearTimeout(kill));
    }
  }
}
