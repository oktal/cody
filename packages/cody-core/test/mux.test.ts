import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { test } from "node:test";
import {
  HerdrMux,
  HerdrLaunchError,
  type Mux,
  type SessionId,
} from "cody-core";
import type { CommandRunner, Terminal } from "cody-core/herdr";

const spec = { executable: process.execPath, cwd: tmpdir() };
const session = "t1" as SessionId;
const ok = (result: unknown) => ({ jsonrpc: "2.0", id: 1, result });

function scripted(steps: [string, unknown][]): CommandRunner {
  return async (program, argv, input) => {
    const request = input ? JSON.parse(input) : undefined;
    const action = request?.method ?? [program, ...argv.slice(0, 2)].join(" ");
    const step = steps.shift();
    assert.ok(step, action);
    assert.equal(action, step[0]);
    const result =
      typeof step[1] === "function" ? step[1](request?.params) : step[1];
    if (result instanceof Error) throw result;
    return result;
  };
}

test("runtime modes share Mux; headless lifecycle uses literal RPC and has no show property", async () => {
  const requests: { method: string; params: unknown }[] = [];
  const command: CommandRunner = async (program, argv, input) => {
    assert.equal(program, "hc");
    assert.deepEqual(argv, ["connect"]);
    const request = JSON.parse(input!);
    requests.push(request);
    return ok(request.method === "terminal.run" ? { address: "t1" } : {});
  };
  for (const headless of [true, false]) {
    const mux: Mux = new HerdrMux({ headless, command });
    assert.equal("show" in mux, !headless);
    assert.equal("show" in Object.getPrototypeOf(mux), false);
  }
  const mux = new HerdrMux({ headless: true, command });
  const session = await mux.start({
    ...spec,
    args: ["a b", "", "%PATH%", "$(no)"],
    env: { KEY: "literal = value" },
  });
  await mux.stop(session);
  assert.deepEqual(
    requests.map((r) => r.method),
    ["terminal.run", "terminal.kill"],
  );
  assert.deepEqual(requests[0]!.params, {
    argv: [spec.executable, "a b", "", "%PATH%", "$(no)"],
    cwd: spec.cwd,
    env: { KEY: "literal = value" },
    labels: {},
    no_parent: true,
    outlive_parent: true,
    no_notify: true,
    wait: false,
  });
});

test("independent starts do not wait behind another launch", async () => {
  const pending: ((reply: unknown) => void)[] = [];
  const mux = new HerdrMux({
    headless: true,
    command: () => new Promise((resolve) => pending.push(resolve)),
  });
  const first = mux.start(spec);
  const second = mux.start(spec);
  assert.equal(pending.length, 2);
  pending[1]!(ok({ address: "t2" }));
  assert.equal(await second, "t2");
  pending[0]!(ok({ address: "t1" }));
  assert.equal(await first, "t1");
});

test("scripted show reconciles a lost reply, reuses it, and reads current status again", async () => {
  const target: Terminal = { address: "t1", state: "live", labels: {} };
  let host = target;
  const launch = (p: Partial<Terminal>) => {
    host = { ...target, ...p, address: "t2" };
    return new Error("lost launch response");
  };
  const pane = () => ({
    spaces: [
      {
        id: "current",
        tabs: [
          {
            id: host.labels["herdr.tab"],
            terminals: [{ terminal: "t2", pane: "p2" }],
          },
        ],
      },
    ],
  });
  const steps: [string, unknown][] = [
    ["herdr-app status", { space: "current" }],
    ["hc get t1", target],
    ["terminal.list", ok({ terminals: [] })],
    ["terminal.run", launch],
    ["terminal.list", new Error("inventory unavailable")],
    ["herdr-app status", { space: "current" }],
    ["hc get t1", target],
    ["terminal.list", () => ok({ terminals: [host] })],
    ["herdr-app ls", pane],
    ["hc get t2", () => host],
    ["herdr-app do tab.rename", { ok: true }],
    ["herdr-app status", { space: null }],
  ];
  const mux = new HerdrMux({ headless: false, command: scripted(steps) });
  assert.ok(mux.show);
  const options = { title: "A regular agent with a very long title" };
  await assert.rejects(
    mux.show(session, options),
    (error) => error instanceof HerdrLaunchError && error.outcome === "unknown",
  );
  await mux.show(session, options);
  assert.deepEqual(host.argv, ["hc", "attach", "t1"]);
  assert.match(host.name!, /^a-regular-agent-.*-t1$/);
  assert.ok(host.name!.length <= 32);
  assert.deepEqual(host.labels, {
    "cody.mux.session": session,
    "herdr.space": "current",
    "herdr.tab": host.labels["herdr.tab"],
  });
  await assert.rejects(mux.show(session), /current local Herdr space/);
  assert.equal(steps.length, 0);
});

test("a failed open reconciles once without automatically launching again", async () => {
  const target: Terminal = { address: "t1", state: "live", labels: {} };
  const steps: [string, unknown][] = [
    ["herdr-app status", { space: "current" }],
    ["hc get t1", target],
    ["terminal.list", ok({ terminals: [] })],
    ["terminal.run", new Error("lost")],
    ["terminal.list", ok({ terminals: [] })],
  ];
  const mux = new HerdrMux({ headless: false, command: scripted(steps) });
  await assert.rejects(mux.show!(session), /outcome is unknown/);
  assert.equal(steps.length, 0);
});
