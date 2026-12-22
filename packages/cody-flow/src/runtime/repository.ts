import { readdir, readFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { Cody } from "cody-core";
import type { WorkflowModule } from "#graph/types";

/** A saved workflow file found in one of the repository's folders. */
export interface WorkflowEntry {
  /** The filename without its .ts extension, which is the name that loading accepts. */
  readonly name: string;
  /** The absolute path of the file. */
  readonly filename: string;
}

/**
 * Saved workflow files in a list of folders, found and read by name.
 * Listing and reading only touch the file system; they never evaluate workflow code.
 */
export class WorkflowRepository {
  /** The folders searched in precedence order; earlier folders win. */
  private readonly directories: readonly string[];

  constructor(directories: readonly string[]) {
    this.directories = directories;
  }

  /**
   * The repository for a project: its .cody/workflows folder, then Cody's global
   * workflows folder.
   */
  static forProject(projectRoot: string): WorkflowRepository {
    return new WorkflowRepository([
      join(projectRoot, ".cody", "workflows"),
      join(new Cody().homeDir, "workflows"),
    ]);
  }

  /**
   * Lists the saved workflows sorted by name, re-reading the folders on every call.
   * When several folders contain the same name, the earliest folder's file is listed.
   * Paths that are missing or aren't folders are skipped.
   */
  async list(): Promise<WorkflowEntry[]> {
    const entries = new Map<string, WorkflowEntry>();
    for (const directory of this.directories) {
      let files;
      try {
        files = await readdir(directory, { withFileTypes: true });
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          (error.code === "ENOENT" || error.code === "ENOTDIR")
        )
          continue;
        throw error;
      }
      for (const file of files) {
        // Configuration managers such as Nix install files as symlinks.
        if (!file.isFile() && !file.isSymbolicLink()) continue;
        if (extname(file.name) !== ".ts") continue;
        const name = basename(file.name, ".ts");
        if (!entries.has(name))
          entries.set(name, { name, filename: join(directory, file.name) });
      }
    }
    return [...entries.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * Reads a listed workflow's source. Returns undefined when no listed workflow has
   * that name, which includes names containing path separators.
   */
  async read(name: string): Promise<WorkflowModule | undefined> {
    const entry = (await this.list()).find((entry) => entry.name === name);
    if (!entry) return undefined;
    return {
      source: await readFile(entry.filename, "utf8"),
      filename: entry.filename,
    };
  }
}
