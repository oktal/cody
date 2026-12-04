import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { HerdrMux, HerdrLaunchError, type SessionId } from "cody-core";
import { execute, NativeCommandNotStartedError } from "cody-core/herdr";

const spec = { executable: process.execPath, cwd: tmpdir() };
const rejected = (kind: string) => ({
  jsonrpc: "2.0",
  id: 1,
  error: { code: -32000, message: kind, data: { kind } },
});

test("launch distinguishes confirmed prelaunch rejections from ambiguous replies without retrying", async () => {
  for (const [response, outcome] of [
    ...[
      "invalid_params",
      "invalid_template",
      "config",
      "name_taken",
      "not_found",
    ].map((kind) => [rejected(kind), "not-started"]),
    ...[
      rejected("spawn_failed"),
      rejected("unavailable"),
      rejected("internal"),
      null,
      { jsonrpc: "2.0", id: 2, result: {} },
      { jsonrpc: "2.0", id: 1 },
      { jsonrpc: "2.0", id: 1, result: { address: "remote/t1" } },
      { ...rejected("invalid_params"), result: {} },
      new Error("transport timed out"),
    ].map((response) => [response, "unknown"]),
  ]) {
    let calls = 0;
    const mux = new HerdrMux({
      headless: true,
      command: async () => {
        calls++;
        if (response instanceof Error) throw response;
        return response;
      },
    });
    await assert.rejects(
      mux.start(spec),
      (error) => error instanceof HerdrLaunchError && error.outcome === outcome,
    );
    assert.equal(calls, 1);
  }
});

test("hc ENOENT is known before delivery; invalid inputs never invoke hc", async () => {
  const mux = new HerdrMux({
    headless: true,
    command: (_p, argv, input) =>
      execute("cody-missing-hc-827376", argv, input),
  });
  await assert.rejects(
    mux.start(spec),
    (error) =>
      error instanceof HerdrLaunchError &&
      error.outcome === "not-started" &&
      error.cause instanceof NativeCommandNotStartedError,
  );
  const never = new HerdrMux({
    headless: true,
    command: async () => assert.fail("unexpected launch"),
  });
  for (const invalid of [
    { ...spec, executable: "" },
    { ...spec, cwd: "relative" },
    { ...spec, args: ["bad\0arg"] },
    { ...spec, env: { "BAD=KEY": "x" } },
  ])
    await assert.rejects(
      never.start(invalid),
      (error) =>
        error instanceof HerdrLaunchError && error.outcome === "not-started",
    );
});

test("native transport closes stdin and rejects malformed output; stop preserves native errors", async () => {
  assert.deepEqual(
    await execute(
      process.execPath,
      [
        "-e",
        "process.stdin.resume();process.stdin.on('end',()=>console.log('{}'))",
      ],
      "request\n",
    ),
    {},
  );
  await assert.rejects(
    execute(process.execPath, ["-e", "console.log('not json')"]),
    SyntaxError,
  );
  const failure = new Error("stop failed");
  const mux = new HerdrMux({
    headless: true,
    command: async () => {
      throw failure;
    },
  });
  await assert.rejects(
    mux.stop("t1" as SessionId),
    (error) => error === failure,
  );
});
