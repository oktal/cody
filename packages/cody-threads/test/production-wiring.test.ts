import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import {
  SessionManager,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type ExtensionToolContext,
} from "@earendil-works/pi-coding-agent";
import threadsExtension from "../src/extension.ts";

// Thread launches are recorded without opening real tabs.
const native = `#!${process.execPath}
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { basename } from 'node:path';
const statePath = process.env.THREADS_TEST_NATIVE_STATE;
const state = JSON.parse(readFileSync(statePath, 'utf8'));
const program = basename(process.argv[1]);
const args = process.argv.slice(2);
appendFileSync(process.env.THREADS_TEST_NATIVE_LOG, JSON.stringify({program,args})+'\\n');
let result;
if (program === 'hc' && args[0] === 'get') {
  result = {address:args[1],state:'live',labels:args[1]==='t1'?state.rootLabels:{'threads.id':state.childId},parent:args[1]==='t2'?'t1':null,status:{app:'pi',state:'idle'}};
} else if (program === 'hc' && args[0] === 'ls') {
  result = {terminals:[{address:'t1',state:'live'},...(state.childId?[{address:'t2',state:'live'}]:[])]};
} else if (program === 'hc' && args[0] === 'run') {
  const file = args[args.indexOf('--session')+1];
  state.childFile = file;
  state.childId = JSON.parse(readFileSync(file,'utf8').split('\\n')[0]).id;
  result = {address:'t2'};
} else if (program === 'hc' && args[0] === 'label') {
  state.rootLabels['threads.id'] = args[2].slice('threads.id='.length);
  result = {};
} else if (program === 'herdr-app' && args[0] === 'ls') {
  result = {spaces:[{id:'source-space',tabs:[{id:'parent-tab',terminals:[{terminal:'t1'}]},...(state.childId?[{id:'child-tab',terminals:[{terminal:'t2'}]}]:[])]}]};
} else if (program === 'herdr-app' && args[0] === 'do') {
  result = {ok:true};
} else throw new Error('Unexpected native command: '+program+' '+JSON.stringify(args));
writeFileSync(statePath,JSON.stringify(state));
console.log(JSON.stringify(result));
`;

test("production factory relaunches the same Cody and Node and refuses an unverified pane close", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "threads-backend-' $(no)-"));
  const prior = {
    PATH: process.env.PATH,
    HC_TERMINAL_ID: process.env.HC_TERMINAL_ID,
    THREADS_TEST_NATIVE_STATE: process.env.THREADS_TEST_NATIVE_STATE,
    THREADS_TEST_NATIVE_LOG: process.env.THREADS_TEST_NATIVE_LOG,
  };
  t.after(async () => {
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(root, { recursive: true, force: true });
  });
  const bin = join(root, "bin");
  await mkdir(bin);
  for (const name of ["hc", "herdr-app"])
    await writeFile(join(bin, name), native, { mode: 0o700 });
  const statePath = join(root, "native.json");
  const logPath = join(root, "native.jsonl");
  await writeFile(statePath, JSON.stringify({ rootLabels: {} }));
  await writeFile(logPath, "");
  process.env.PATH = bin;
  process.env.HC_TERMINAL_ID = "t1";
  process.env.THREADS_TEST_NATIVE_STATE = statePath;
  process.env.THREADS_TEST_NATIVE_LOG = logPath;
  const parent = SessionManager.create(root, join(root, "sessions"));
  parent.appendMessage({
    role: "user",
    content: "Parent conversation",
    timestamp: Date.now(),
  });
  const parentBefore = await readFile(parent.getSessionFile()!, "utf8");
  let command!: Parameters<ExtensionAPI["registerCommand"]>[1];
  let tool!: Parameters<ExtensionAPI["registerTool"]>[0];
  threadsExtension({
    on() {},
    registerCommand(_name: string, value: typeof command) {
      command = value;
    },
    registerTool(value: typeof tool) {
      tool = value as typeof tool;
    },
  } as unknown as ExtensionAPI);
  assert.equal(
    await readFile(logPath, "utf8"),
    "",
    "loading never starts native commands",
  );
  const notices: string[] = [];
  const ctx = {
    sessionManager: parent,
    cwd: root,
    mode: "tui",
    hasUI: true,
    isIdle: () => true,
    ui: {
      custom: async () => ({ title: "Title '; $(no)", context: "full" }),
      notify: (text: string) => notices.push(text),
    },
  } as unknown as ExtensionCommandContext;
  await command.handler("Title prefill", ctx);
  const state = JSON.parse(await readFile(statePath, "utf8"));
  assert.ok(state.childId, JSON.stringify(notices));
  const child = SessionManager.open(state.childFile);
  assert.equal(state.childId, child.getSessionId());
  assert.equal(state.rootLabels["threads.id"], parent.getSessionId());
  assert.deepEqual(notices, [
    `Thread opened: ${child.getSessionId()}\nHerdr terminal: t2`,
  ]);
  assert.equal(child.getSessionName(), "Title '; $(no)");
  assert.equal(child.getHeader()?.parentSession, parent.getSessionFile());
  assert.equal(await readFile(parent.getSessionFile()!, "utf8"), parentBefore);
  const calls = (await readFile(logPath, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const launch = calls.find(
    (call) => call.program === "hc" && call.args[0] === "run",
  ).args as string[];
  assert.equal(launch[launch.indexOf("--parent") + 1], "t1");
  assert.ok(launch.includes(`threads.id=${child.getSessionId()}`));
  assert.ok(launch.includes("herdr.space=source-space"));
  assert.ok(!launch.includes(child.getSessionName()!));
  assert.ok(
    calls.some(
      (call) =>
        call.program === "herdr-app" &&
        call.args[1] === "tab.rename" &&
        JSON.parse(call.args[2]).name === child.getSessionName(),
    ),
  );
  assert.deepEqual(launch.slice(launch.indexOf("--") + 1), [
    process.execPath,
    resolve("bin/cody"),
    "--session",
    child.getSessionFile(),
  ]);
  const beforeClose = await readFile(logPath, "utf8");
  const closed = await tool.execute(
    "close",
    { action: "close", threadId: child.getSessionId() },
    undefined,
    undefined,
    ctx as unknown as ExtensionToolContext,
  );
  assert.equal(closed.isError, true);
  assert.match(JSON.stringify(closed.content), /exactly one local pane/);
  assert.ok((await readFile(logPath, "utf8")).startsWith(beforeClose));
  assert.doesNotMatch(
    (await readFile(logPath, "utf8")).slice(beforeClose.length),
    /pane.close/,
    "an unverified pane is never closed",
  );
});
