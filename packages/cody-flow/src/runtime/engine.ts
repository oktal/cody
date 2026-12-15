import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import {
  createRegistry,
  Harness,
  type Storage,
} from "@earendil-works/pi-durable";
import { readFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import envPaths from "env-paths";
import { createJiti } from "jiti";
import * as typebox from "typebox";
import { HerdrMux } from "cody-core";
import * as codyFlow from "#dsl/index";
import type { Value } from "#dsl/types";
import { runBuild, validateValue } from "#graph/build";
import type { ExecutionContext } from "#nodes/types";
import type { PhysicalPlan } from "./prepare.ts";
import type { RunOptions, Workflow } from "./types.ts";
import { DurableRun } from "./durable.ts";
import { Execution } from "./execution.ts";

/** The project whose workflows the engine loads. */
export interface WorkflowEngineOptions {
  /** Absolute path to the project directory. */
  readonly projectRoot: string;
  /** Terminal host used by agent nodes. */
  readonly mux?: ExecutionContext["mux"];
  /** The durable store owned and closed by this engine. */
  readonly storage: Storage;
  /**
   * Additional workflow directories, searched in order before project and global directories.
   * Relative paths resolve from the project directory.
   */
  readonly workflowDirectories?: readonly string[];
}

/**
 * The source of a workflow to load.
 * Exactly one of a saved filename or inline source is supplied.
 */
export type WorkflowSource =
  | {
      /**
       * The workflow filename without its .ts extension.
       * Project workflows take precedence over global workflows.
       * Paths and subdirectories are not supported.
       */
      readonly name: string;
      /** Inline source cannot accompany a saved filename. */
      readonly source?: never;
    }
  | {
      /** Trusted TypeScript source that default-exports one workflow. */
      readonly source: string;
      /** A saved filename cannot accompany inline source. */
      readonly name?: never;
    };

/**
 * Coordinates workflow execution, running task calls as their inputs become
 * available and persisting their progress.
 */
export class WorkflowEngine implements AsyncDisposable {
  private readonly projectRoot: string;
  private readonly mux: ExecutionContext["mux"];
  /** Additional directories searched for named workflows, in precedence order. */
  private readonly workflowDirectories: readonly string[];
  /** The durable store owned by this engine. */
  private readonly storage: Storage;
  /** The shared completion of storage cleanup. */
  private closePromise: Promise<void> | undefined;
  /** Task registrations available to the shared execution Harness. */
  private readonly durableRegistry = createRegistry();
  /** The lazily opened Harness shared by every run. */
  private harness: Promise<Harness> | undefined;

  constructor(options: WorkflowEngineOptions) {
    if (!isAbsolute(options.projectRoot)) {
      throw new TypeError("Workflow project root must be an absolute path");
    }
    this.projectRoot = options.projectRoot;
    this.mux =
      options.mux ?? new HerdrMux({ headless: !process.env.HC_TERMINAL_ID });
    this.storage = options.storage;
    this.workflowDirectories = (options.workflowDirectories ?? []).map(
      (directory) => resolve(this.projectRoot, directory),
    );
  }

  /**
   * Closes the engine's Harness and durable store.
   * Returns a promise that resolves when cleanup is complete.
   */
  close(): Promise<void> {
    return (this.closePromise ??= (async () => {
      if (this.harness) {
        let harness: Harness;
        try {
          harness = await this.harness;
        } catch {
          await this.storage.close(BACKGROUND_CONTEXT);
          return;
        }
        await harness.close(BACKGROUND_CONTEXT);
      } else {
        await this.storage.close(BACKGROUND_CONTEXT);
      }
    })());
  }

  /**
   * Closes the engine when its using scope ends.
   * Returns the completion of the engine's cleanup.
   */
  [Symbol.asyncDispose](): Promise<void> {
    return this.close();
  }

  /**
   * Executes a physical plan and persists its progress.
   * Returns the workflow's output, or rejects when execution cannot complete.
   */
  async run<Result extends Value>(
    plan: PhysicalPlan<Result>,
    options: RunOptions = {},
  ): Promise<Result> {
    options.signal?.throwIfAborted();
    if (this.closePromise) throw new Error("Workflow engine is closed");
    const harness = await this.openHarness();
    const cancellation = new AbortController();
    using durable = await DurableRun.create(
      plan,
      harness,
      this.durableRegistry,
      this.projectRoot,
      this.mux,
      cancellation.signal,
    );
    return await new Execution(plan, durable, cancellation).run(options);
  }

  /** Opens the shared execution Harness and returns it. */
  private openHarness(): Promise<Harness> {
    return (this.harness ??= Harness.open(
      this.storage,
      {
        models: createModels(),
        registry: this.durableRegistry,
        settings: { restartLimit: Infinity },
      },
      BACKGROUND_CONTEXT,
    ));
  }

  /**
   * Evaluates a fresh workflow module and binds its declaration to the loaded source.
   * Loading runs module-level code, but does not invoke the builder or task bodies.
   * Imported dependencies retain their normal caching behavior.
   */
  async load(input: WorkflowSource): Promise<Workflow<Value[], Value>> {
    let source: string;
    let filename = join(this.projectRoot, "__cody_inline_workflow__.ts");
    if (input.name !== undefined) {
      const paths = [
        ...this.workflowDirectories,
        join(this.projectRoot, ".cody", "workflows"),
        join(envPaths("cody", { suffix: "" }).config, "workflows"),
      ].map((directory) => join(directory, `${input.name}.ts`));
      let loaded: string | undefined;
      let failure: unknown;
      for (const path of paths) {
        try {
          loaded = await readFile(path, "utf8");
          filename = path;
          break;
        } catch (error) {
          failure = error;
          if (
            !(error instanceof Error) ||
            !("code" in error) ||
            error.code !== "ENOENT"
          ) {
            break;
          }
        }
      }
      if (loaded === undefined) throw failure;
      source = loaded;
    } else {
      source = input.source;
    }

    const jiti = createJiti(import.meta.url, {
      fsCache: false,
      moduleCache: true,
      tryNative: false,
      interopDefault: false,
      virtualModules: { "cody-flow": codyFlow, typebox },
    });
    const namespace = (await jiti.evalModule(source, {
      filename,
      async: true,
      forceTranspile: true,
    })) as { default?: unknown } | null | undefined;
    const spec = namespace?.default;
    if (
      typeof spec !== "object" ||
      spec === null ||
      !("name" in spec) ||
      !("builder" in spec) ||
      typeof spec.name !== "string" ||
      typeof spec.builder !== "function"
    ) {
      throw new TypeError("Workflow source must default-export a workflow");
    }
    const { name, builder } = spec;
    const module = Object.freeze({ source, filename });
    return Object.freeze({
      name,
      build(...args: Value[]) {
        args.forEach(validateValue);
        const { graph, tasks } = runBuild(() => builder(...args));
        return Object.freeze({
          module,
          inputs: Object.freeze([...args]),
          name,
          graph,
          tasks,
        });
      },
    });
  }
}
