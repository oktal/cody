import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  TuiAltScreen,
  visibleWidth,
  type Component,
  type Terminal,
} from "@earendil-works/pi-tui";
import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import {
  decodeFrame,
  FrameClient,
  type FrameRequest,
} from "../pi/frame-client.ts";
import { currentRoot, MapDock } from "../pi/dock.ts";
import { SessionCollector } from "../pi/collector.ts";

const binary = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../target/release/cody-activitymap",
);
const require = createRequire(import.meta.url);
const { renderLayoutFrame } = await import(
  pathToFileURL(
    join(dirname(require.resolve("@earendil-works/pi-tui")), "layout.js"),
  ).href
);
const request: FrameRequest = {
  width: 36,
  height: 40,
  tab: 0,
  node: null,
  scroll: 0,
  session: new SessionCollector().snapshot(),
};
const theme = { fg: (_token: string, text: string) => text } as Theme;

async function until(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await delay(20);
  }
  assert.fail("Timed out waiting for renderer");
}

test("frame decoder rejects terminal controls and malformed frames", () => {
  const frame = { width: 3, height: 1, lines: ["\x1b[38;2;1;2;3mabc\x1b[0m"] };
  assert.equal(decodeFrame(frame).width, 3);
  for (const line of [
    "\x1b[2J",
    "\x1b]0;title\x07",
    "a\nb",
    "abcd",
    "\x9b2J",
  ]) {
    assert.throws(() => decodeFrame({ ...frame, lines: [line] }));
  }
  for (const value of [
    { ...frame, width: 0 },
    { ...frame, height: 2 },
    { ...frame, lines: [null] },
  ]) {
    assert.throws(() => decodeFrame(value));
  }
});

test("collector data renders through the Rust pipe and session changes replace old activity", async (t) => {
  let id = "session-a";
  const collector = new SessionCollector();
  const ctx = {
    cwd: "/test",
    isIdle: () => true,
    getContextUsage: () => undefined,
    sessionManager: {
      getBranch: () => [],
      getSessionId: () => id,
      getSessionName: () => "Test",
    },
  } as unknown as ExtensionContext;
  collector.reset(ctx);
  collector.toolStart("call", "web_search", { query: "PRIVATE_SENTINEL" });
  const client = new FrameClient(binary, () => {});
  t.after(() => client.dispose());
  client.request({ ...request, session: collector.snapshot() });
  await until(() => !!client.frame || !!client.error);
  assert.equal(client.error, undefined);
  const output = client.frame!.lines.join("\n");
  assert.ok(output.includes("web_search"));
  assert.ok(output.includes("Context unknown"));
  assert.ok(!output.includes("PRIVATE_SENTINEL"));
  assert.ok(
    client.frame!.lines.every((line) => visibleWidth(line) <= request.width),
  );

  id = "session-b";
  collector.reset(ctx);
  client.request({
    ...request,
    width: 120,
    tab: 1,
    session: collector.snapshot(),
  });
  await until(() => client.frame?.width === 120 || !!client.error);
  assert.equal(client.error, undefined);
  const replacement = client.frame!.lines.join("\n");
  assert.ok(replacement.includes("No matching activity"));
  assert.ok(!replacement.includes("web_search"));
});

test("renderer startup failures are contained", async (t) => {
  const client = new FrameClient("/does-not-exist/cody-map", () => {});
  t.after(() => client.dispose());
  await until(() => !!client.error);
  assert.match(client.error!, /ENOENT/u);
  assert.equal(client.frame, undefined);
});

test("dock reserves columns, manages focus, hides when small, and restores the original root", () => {
  const tui = new TuiAltScreen({ columns: 120, rows: 40 } as Terminal);
  const base: Component = { invalidate() {}, render: () => ["PI TRANSCRIPT"] };
  const editor: Component = { invalidate() {}, render: () => ["> "] };
  tui.setLayoutRoot(base);
  tui.setFocus(editor);
  const dock = new MapDock(tui, theme, binary, () => request.session);
  try {
    const layout = renderLayoutFrame(currentRoot(tui), 120, 40, () => {});
    assert.equal(layout.root.children[0].rect.width, 83);
    assert.equal(layout.root.children[2].rect.width, 36);
    assert.equal(tui.getFocusedComponent(), editor);
    dock.toggleFocus();
    assert.notEqual(tui.getFocusedComponent(), editor);
    tui.getFocusedComponent()?.handleInput?.("\x1b");
    assert.equal(tui.getFocusedComponent(), editor);
    const narrow = renderLayoutFrame(currentRoot(tui), 80, 24, () => {});
    assert.equal(narrow.root.children.length, 1);
    assert.equal(narrow.root.children[0].rect.width, 80);
  } finally {
    dock.dispose();
  }
  assert.equal(currentRoot(tui), base);
  assert.equal(tui.getFocusedComponent(), editor);
});

test("closing the dock preserves a newer layout owner", () => {
  const tui = new TuiAltScreen({ columns: 120, rows: 40 } as Terminal);
  const component = (): Component => ({ invalidate() {}, render: () => [] });
  tui.setLayoutRoot(component());
  const dock = new MapDock(tui, theme, binary, () => request.session);
  const replacement = component();
  tui.setLayoutRoot(replacement);
  dock.dispose();
  assert.equal(currentRoot(tui), replacement);
});
