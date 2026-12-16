import type { SessionId } from "cody-core";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { Type } from "typebox";
import { Agent, Exec } from "#nodes/definitions";
import type { ExecutionContext } from "#nodes/types";

const session = "node-test" as SessionId;

function context(
  overrides: Partial<ExecutionContext["mux"]> = {},
): ExecutionContext {
  return {
    display: {
      show: async () => {},
    } as unknown as ExecutionContext["display"],
    cwd: import.meta.dirname,
    signal: new AbortController().signal,
    store: {
      path: "/node-1",
      async writeInput() {},
      async readOutput() {
        return undefined;
      },
    },
    mux: {
      async start() {
        return session;
      },
      async wait() {
        return { output: "", exitCode: 0, truncated: false };
      },
      async stop() {},
      async isRunning() {
        return false;
      },
      ...overrides,
    },
  };
}

test("exec forwards literal options, bounds output, and applies its own exit policy", async () => {
  const ctx = context({
    async start(command) {
      assert.deepEqual(command, {
        executable: "program",
        args: ["$HOME"],
        cwd: resolve(import.meta.dirname, "child"),
        inheritEnv: true,
        env: { KEY: "value" },
      });
      return session;
    },
    async wait(id, options) {
      assert.equal(id, session);
      assert.deepEqual(options, { maxOutputBytes: 64, signal: ctx.signal });
      return { output: "tail", exitCode: 2, truncated: true };
    },
  });
  const command = () => ({
    executable: "program",
    args: ["$HOME"],
    cwd: "child",
    inheritEnv: true,
    env: { KEY: "value" },
    maxOutputBytes: 64,
  });
  await assert.rejects(
    new Exec("program", command).execute(ctx),
    /exited with code 2/,
  );
  assert.deepEqual(
    await new Exec("program", () => ({
      ...command(),
      rejectOnNonZeroExit: false,
    })).execute(ctx),
    { output: "tail", exitCode: 2, truncated: true },
  );
});

test("exec stops its session when waiting is cancelled", async () => {
  const abort = new AbortController();
  const stopped: SessionId[] = [];
  const ctx = context({
    async wait(_id, { signal } = {}) {
      abort.abort(new Error("cancelled"));
      signal!.throwIfAborted();
      throw new Error("wait was not cancelled");
    },
    async stop(id) {
      stopped.push(id);
    },
  });
  await assert.rejects(
    new Exec("program", () => ({ executable: "program" })).execute({
      ...ctx,
      signal: abort.signal,
    }),
    /cancelled/,
  );
  assert.deepEqual(stopped, [session]);
});

test("agent reads a submission published just as its child exits and validates it", async () => {
  const returns = Type.Number();
  const agent = new Agent("measure", {
    systemPrompt: "Count",
    prompt: (n: number) => `Count ${n}`,
    returns,
  });
  let exited = false;
  const ctx = context({
    async start(command) {
      assert.equal(command.executable, process.execPath);
      assert.equal(
        command.args?.[0],
        resolve(import.meta.dirname, "../../../bin/cody"),
      );
      assert.deepEqual(command.env, { CODY_FLOW_NODE_DIR: "/node-1" });
      return session;
    },
    async isRunning() {
      exited = true;
      return false;
    },
  });
  const store = {
    ...ctx.store,
    async writeInput(
      input: Parameters<ExecutionContext["store"]["writeInput"]>[0],
    ) {
      assert.deepEqual(input, {
        systemPrompt: "Count",
        prompt: "Count 7",
        returns,
      });
    },
    async readOutput() {
      return exited ? 7 : undefined;
    },
  };
  assert.equal(await agent.execute({ ...ctx, store }, 7), 7);
  await assert.rejects(
    agent.execute(
      {
        ...ctx,
        store: {
          ...store,
          async readOutput() {
            return "invalid";
          },
        },
      },
      7,
    ),
    /return schema/,
  );
});

test("agent rejects a model id with no provider as soon as it is declared", () => {
  assert.throws(
    () =>
      new Agent("measure", {
        model: "claude-opus-5-5",
        systemPrompt: "Count",
        prompt: (n: number) => `Count ${n}`,
        returns: Type.Number(),
      }),
    /provider\/name/,
  );
});
