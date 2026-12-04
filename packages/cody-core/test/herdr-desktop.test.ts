import assert from "node:assert/strict";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomBytes, randomInt } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { promisify } from "node:util";
import { HerdrMux } from "cody-core";
import { AppList, AppStatus, PaneClose, TerminalFind } from "cody-core/herdr";

const exec = promisify(execFile);
const [hc, app, xvfb, xauth] = ["HC", "HERDR_APP", "XVFB", "XAUTH"].map(
  (key) => process.env[`CODY_TEST_${key}`],
);

async function waitFor(probe: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (await probe()) return;
    await pause(100);
  }
  assert.fail("Isolated native test timed out");
}

async function stop(child: ChildProcess | undefined): Promise<void> {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null)
    return;
  const exited = once(child, "exit");
  child.kill("SIGTERM");
  await Promise.race([exited, pause(3000, undefined, { ref: false })]);
  if (child.exitCode === null && child.signalCode === null)
    child.kill("SIGKILL");
  await exited;
}

test(
  "isolated native grouped views reuse, close and reopen the same interactive process",
  {
    skip:
      process.platform !== "linux" || !hc || !app || !xvfb || !xauth
        ? "requires Linux and CODY_TEST_HC/HERDR_APP/XVFB/XAUTH"
        : false,
    timeout: 60_000,
  },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "cody-mux-desktop-"));
    for (const dir of ["run", "state", "config", "home", "app"])
      await mkdir(join(root, dir));
    const display = randomInt(12000, 15000);
    const authority = join(root, "xauthority");
    await writeFile(authority, "", { mode: 0o600 });
    // No inherited display, terminal identity, socket or user desktop configuration.
    const env = {
      PATH: [
        dirname(process.execPath),
        dirname(hc!),
        dirname(app!),
        "/usr/bin",
        "/bin",
      ].join(delimiter),
      HOME: join(root, "home"),
      XDG_RUNTIME_DIR: join(root, "run"),
      XDG_STATE_HOME: join(root, "state"),
      XDG_CONFIG_HOME: join(root, "config"),
      HC_SESSION: "cody-mux-desktop-test",
      HERDR_APP_HOME: join(root, "app"),
      HERDR_APP_NO_SOUND: "1",
      LIBGL_ALWAYS_SOFTWARE: "1",
      DISPLAY: `127.0.0.1:${display}`,
      XAUTHORITY: authority,
    };
    const run = async (program: string, args: string[], input?: string) => {
      const output = exec(
        program === "hc" ? hc! : program === "herdr-app" ? app! : program,
        args,
        { env, timeout: 10_000 },
      );
      output.child.stdin?.on("error", () => {});
      output.child.stdin?.end(input);
      return JSON.parse((await output).stdout);
    };
    const rpc = async (method: string, params: unknown) => {
      const reply = await run(
        "hc",
        ["connect"],
        JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) + "\n",
      );
      assert.ok(!reply.error, JSON.stringify(reply.error));
      return reply.result;
    };
    let server: ChildProcess | undefined;
    let window: ChildProcess | undefined;
    try {
      await exec(
        xauth!,
        [
          "-f",
          authority,
          "add",
          env.DISPLAY,
          ".",
          randomBytes(16).toString("hex"),
        ],
        { env },
      );
      server = spawn(
        xvfb!,
        [
          `:${display}`,
          "-screen",
          "0",
          "1400x900x24",
          "-nolisten",
          "local",
          "-nolisten",
          "unix",
          "-listen",
          "tcp",
          "-auth",
          authority,
          "-noreset",
        ],
        { env, stdio: "ignore" },
      );
      await once(server, "spawn");
      await waitFor(
        () =>
          new Promise((resolve) => {
            const socket = createConnection({
              host: "127.0.0.1",
              port: 6000 + display,
            });
            const done = (ready: boolean) => {
              socket.destroy();
              resolve(ready);
            };
            socket.once("connect", () => done(true));
            socket.once("error", () => done(false));
            socket.setTimeout(200, () => done(false));
          }),
      );
      window = spawn(app!, [], { env, stdio: "ignore" });
      await once(window, "spawn");
      await waitFor(() =>
        run("herdr-app", ["status"]).then(
          () => true,
          () => false,
        ),
      );
      await run("herdr-app", [
        "do",
        "space.new",
        JSON.stringify({
          name: "Isolated mux test",
          folder: root,
          argv: [process.execPath, "-e", "setInterval(()=>{},1000)"],
        }),
      ]);
      const mux = new HerdrMux({
        headless: false,
        command: run,
        hcExecutable: hc!,
      });
      const other = new HerdrMux({
        headless: false,
        command: (...args) => run(...args),
        hcExecutable: hc!,
      });
      const program =
        "require('node:readline').createInterface({input:process.stdin}).on('line',x=>console.log('ACK:'+x));console.log('READY')";
      const a = await mux.start({
        executable: process.execPath,
        cwd: root,
        args: ["-e", program],
      });
      const b = await mux.start({
        executable: process.execPath,
        cwd: root,
        args: ["-e", program],
      });
      const pid = (await rpc("terminal.get", { terminal: a })).pid;
      assert.equal(typeof pid, "number");
      const group = { key: "run-1", title: "Workflow" };
      const space = await new AppStatus().execute(run);
      const views = async () =>
        (
          await new TerminalFind({ labels: { "herdr.space": space } }).execute(
            run,
          )
        ).filter((t) => t.labels["cody.mux.session"]);
      const output = (terminal: string, marker: string) =>
        waitFor(async () =>
          (await rpc("terminal.read", { terminal, lines: 100 })).text.includes(
            marker,
          ),
        );
      await Promise.all([
        mux.show!(a, { group }),
        other.show!(b, { group }),
        mux.show!(a, { group }),
      ]);
      let hosts = await views();
      assert.equal(hosts.length, 2);
      const tab = hosts[0]!.labels["herdr.tab"]!;
      assert.ok(hosts.every((host) => host.labels["herdr.tab"] === tab));
      const host = hosts.find((host) => host.labels["cody.mux.session"] === a)!;
      await output(host.address, "READY");
      await rpc("terminal.send", { terminal: host.address, text: "before" });
      await output(a, "ACK:before");
      const topology = await new AppList().execute(run);
      const panes = topology.spaces
        .flatMap((s) => s.tabs)
        .find((t) => t.id === tab)!.terminals;
      assert.equal(panes.length, 2);
      await new PaneClose({
        pane: panes.find((p) => p.terminal === host.address)!.pane!,
      }).execute(run);
      await waitFor(
        async () =>
          (await rpc("terminal.get", { terminal: host.address })).state ===
          "finished",
      );
      await mux.show!(a, { group });
      hosts = await views();
      assert.equal(hosts.length, 2);
      const reopened = hosts.find(
        (host) => host.labels["cody.mux.session"] === a,
      )!;
      assert.notEqual(reopened.address, host.address);
      await output(reopened.address, "ACK:before");
      await run("herdr-app", [
        "do",
        "tab.close",
        JSON.stringify({ id: tab, confirmed: true }),
      ]);
      await waitFor(async () => (await views()).length === 0);
      await Promise.all([mux.show!(a, { group }), mux.show!(b, { group })]);
      const final = (await views()).find(
        (host) => host.labels["cody.mux.session"] === a,
      )!;
      await output(final.address, "ACK:before");
      await rpc("terminal.send", { terminal: final.address, text: "after" });
      await output(a, "ACK:after");
      assert.equal((await rpc("terminal.get", { terminal: a })).pid, pid);
      assert.equal((await rpc("terminal.get", { terminal: b })).state, "live");
    } finally {
      await stop(window);
      await exec(hc!, ["server", "stop", "--json"], {
        env,
        timeout: 10_000,
      }).catch(() => {});
      await stop(server);
      await rm(root, { recursive: true, force: true });
    }
  },
);
