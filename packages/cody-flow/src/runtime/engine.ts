import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import {
  createRegistry,
  Harness,
  type Storage,
} from "@earendil-works/pi-durable";
import { isAbsolute, join } from "node:path";
import { createJiti } from "jiti";
import * as typebox from "typebox";
import { HerdrMux } from "cody-core";
import * as codyFlow from "#dsl/index";
import type { Value } from "#dsl/types";
import type { WorkflowModule } from "#graph/types";
import { runBuild, validateValue } from "#graph/build";
import type { ExecutionContext } from "#nodes/types";
import type { PhysicalPlan } from "./prepare.ts";
import type { RunOptions, Workflow } from "./types.ts";
import { DurableRun } from "./durable.ts";
import { Execution } from "./execution.ts";
import { WorkflowRepository } from "./repository.ts";

/** The project whose workflows the engine loads. */
export interface WorkflowEngineOptions {
  /** Absolute path to the project directory. */
  readonly projectRoot: string;
  /** Terminal host used by agent nodes. */
  readonly mux?: ExecutionContext["mux"];
  /** The durable store owned and closed by this engine. */
  readonly storage: Storage;
  /**
   * Where saved workflows are loaded from by name.
   * When unspecified, the project's standard folders are used.
   */
  readonly repository?: WorkflowRepository;
}

/** An exact text replacement applied to a workflow's source before it is loaded. */
export interface SourcePatch {
  /** Text that occurs exactly once in the source. */
  readonly oldText: string;
  /** The text that takes its place. */
  readonly newText: string;
}

/**
 * The source of a workflow to load.
 * Exactly one of a saved filename or inline source is supplied.
 */
export type WorkflowSource =
  | {
      /**
       * A workflow name listed by the engine's workflow repository.
       * Paths and subdirectories are not supported.
       */
      readonly name: string;
      /** Replacements applied in memory; the saved file is unchanged. */
      readonly patches?: readonly SourcePatch[];
      /** Inline source cannot accompany a saved filename. */
      readonly source?: never;
    }
  | {
      /** Trusted TypeScript source that default-exports one workflow. */
      readonly source: string;
      /** A saved filename cannot accompany inline source. */
      readonly name?: never;
    };

/** Applies patches in order, each to the result of the previous one. */
function applyPatches(source: string, patches: readonly SourcePatch[]): string {
  return patches.reduce((current, { oldText, newText }, index) => {
    const matches = current.split(oldText).length - 1;
    if (matches !== 1)
      throw new Error(
        `Patch ${index + 1} must match the workflow source exactly once, but matched ${matches} times`,
      );
    return current.replace(oldText, () => newText);
  }, source);
}

/**
 * Coordinates workflow execution, running task calls as their inputs become
 * available and persisting their progress.
 */
export class WorkflowEngine implements AsyncDisposable {
  private readonly projectRoot: string;
  private readonly mux: ExecutionContext["mux"];
  /** Where saved workflows are loaded from by name. */
  private readonly repository: WorkflowRepository;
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
    this.repository =
      options.repository ?? WorkflowRepository.forProject(this.projectRoot);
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
    let module: WorkflowModule;
    if (input.name !== undefined) {
      const saved = await this.repository.read(input.name);
      if (!saved) throw new Error(`No saved workflow named "${input.name}"`);
      module = input.patches?.length
        ? {
            ...saved,
            source: applyPatches(saved.source, input.patches),
            original: saved.source,
          }
        : saved;
    } else {
      module = {
        source: input.source,
        filename: join(this.projectRoot, "__cody_inline_workflow__.ts"),
      };
    }

    const jiti = createJiti(import.meta.url, {
      fsCache: false,
      moduleCache: true,
      tryNative: false,
      interopDefault: false,
      virtualModules: { "cody-flow": codyFlow, typebox },
    });
    const namespace = (await jiti.evalModule(module.source, {
      filename: module.filename,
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
    Object.freeze(module);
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
