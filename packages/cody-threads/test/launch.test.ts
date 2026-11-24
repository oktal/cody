import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import {
  SessionManager,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { captureConversation, prepareThread } from "../src/session.ts";

const ptyTrial = String.raw`
import errno, fcntl, json, os, pty, select, signal, struct, subprocess, sys, termios, time
master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 40, 120, 0, 0))
p = subprocess.Popen(sys.argv[1:], stdin=slave, stdout=slave, stderr=slave, start_new_session=True)
os.close(slave)
output = b''
seen = None
try:
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        if select.select([master], [], [], 0.05)[0]:
            try:
                part = os.read(master, 65536)
            except OSError as e:
                if e.errno == errno.EIO: break
                raise
            output += part
        if b'RECAP_VISIBLE_SENTINEL' in output and seen is None:
            seen = time.monotonic()
        if seen is not None and time.monotonic() - seen > 0.5: break
        if p.poll() is not None: break
    print(json.dumps({'recapVisible': seen is not None, 'aliveWithoutInput': p.poll() is None, 'output': output.decode(errors='replace')}))
finally:
    if p.poll() is None:
        os.killpg(p.pid, signal.SIGTERM)
        try: p.wait(timeout=3)
        except subprocess.TimeoutExpired:
            os.killpg(p.pid, signal.SIGKILL)
            p.wait()
    os.close(master)
`;

for (const context of ["full", "summary"] as const)
  test(`real pinned Pi --session restores ${context} context and waits without an initial turn (isolated PTY)`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "thread-pi-launch-"));
    t.after(() => rm(root, { force: true, recursive: true }));
    const sm = SessionManager.create(root, join(root, "sessions"));
    sm.appendMessage({
      role: "user",
      content: "RECAP_VISIBLE_SENTINEL: parent discussion",
      timestamp: Date.now(),
    });
    const forkPoint = sm.getLeafId();
    sm.appendMessage({
      role: "user",
      content: "SIBLING_MUST_NOT_LEAK",
      timestamp: Date.now(),
    });
    sm.branch(forkPoint!);
    sm.appendMessage({
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "pending-thread-call",
          name: "threads",
          arguments: { action: "open" },
        },
      ],
      api: "openai-completions",
      provider: "test",
      model: "test",
      stopReason: "toolUse",
      timestamp: Date.now(),
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    });
    const leaf = sm.getLeafId();
    const parentBefore = await readFile(sm.getSessionFile()!, "utf8");
    const conversation = captureConversation({
      sessionManager: sm,
    } as unknown as ExtensionContext);
    const prepared = await prepareThread(
      conversation,
      { title: "Sidebar design", context },
      "RECAP_VISIBLE_SENTINEL: decisions about sidebar layout.",
    );
    assert.equal(sm.getLeafId(), leaf);
    assert.equal(await readFile(sm.getSessionFile()!, "utf8"), parentBefore);
    const child = SessionManager.open(prepared.sessionFile);
    assert.notEqual(child.getSessionId(), sm.getSessionId());
    assert.equal(child.getHeader()?.parentSession, sm.getSessionFile());
    assert.equal(child.getSessionName(), "Sidebar design");
    const before = await readFile(prepared.sessionFile, "utf8");
    assert.doesNotMatch(before, /SIBLING_MUST_NOT_LEAK/);
    if (context === "full") {
      assert.match(before, /pending-thread-call/);
      assert.deepEqual(
        child.getBranch().slice(0, -1),
        conversation.session.getBranch(),
      );
    } else {
      assert.match(before, /Wait for my next message/);
      assert.doesNotMatch(before, /parent discussion/);
    }
    const events = join(root, "events.jsonl");
    const probe = join(root, "probe.ts");
    await writeFile(
      probe,
      `import { appendFileSync } from 'node:fs';
export default function(pi) {
  const log = event => appendFileSync(${JSON.stringify(events)}, JSON.stringify(event) + '\\n');
  pi.on('session_start', (_event, ctx) => log({type: 'ready', messages: ctx.sessionManager.buildSessionProjection().messages}));
  pi.on('before_agent_start', () => log({type: 'unexpected-turn'}));
  pi.on('before_provider_request', () => { throw new Error('Network disabled in isolated launch test'); });
}
`,
    );
    const packageRoot = resolve("node_modules/@earendil-works/pi-coding-agent");
    const manifest = JSON.parse(
      await readFile(join(packageRoot, "package.json"), "utf8"),
    );
    const trial = await new Promise<string>((done, reject) => {
      execFile(
        "python3",
        [
          "-c",
          ptyTrial,
          process.execPath,
          join(packageRoot, manifest.bin.pi),
          "--offline",
          "--session",
          prepared.sessionFile,
          "--no-extensions",
          "--no-skills",
          "--no-prompt-templates",
          "--no-themes",
          "--no-context-files",
          "-e",
          probe,
        ],
        {
          cwd: root,
          timeout: 25000,
          maxBuffer: 2 * 1024 * 1024,
          env: {
            ...process.env,
            TERM: "xterm-256color",
            PI_PACKAGE_DIR: packageRoot,
            PI_CODING_AGENT_DIR: join(root, "pi"),
            XDG_CONFIG_HOME: join(root, "xdg"),
            PI_SKIP_VERSION_CHECK: "1",
          },
        },
        (error, stdout, stderr) =>
          error
            ? reject(Object.assign(error, { stdout, stderr }))
            : done(stdout),
      );
    });
    const observed = JSON.parse(trial);
    assert.equal(observed.recapVisible, true, observed.output);
    assert.equal(observed.aliveWithoutInput, true, observed.output);
    const records = (await readFile(events, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      records.map((r) => r.type),
      ["ready"],
    );
    assert.match(JSON.stringify(records[0].messages), /RECAP_VISIBLE_SENTINEL/);
    const after = await readFile(prepared.sessionFile, "utf8");
    assert.ok(
      after.startsWith(before),
      "startup preserves the prepared branch",
    );
    const added = after
      .slice(before.length)
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    assert.ok(
      added.every(
        (e) => e.type === "model_change" || e.type === "thinking_level_change",
      ),
      "startup may restore model metadata but must not append conversation messages",
    );
  });
