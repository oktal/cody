import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Responses } from "openai/resources/responses/responses";
import type {
  ExtensionAPI,
  ExtensionToolContext,
} from "@earendil-works/pi-coding-agent";
import { done, message, registry } from "./fixtures.ts";

test("real extension registers query-only tool and marks unsuccessful SDK research isError", async (t) => {
  const configRoot = await mkdtemp(
    join(tmpdir(), "cody-web-search-extension-"),
  );
  t.after(() => rm(configRoot, { recursive: true, force: true }));
  // Linux resolves configuration from XDG_CONFIG_HOME, macOS from HOME.
  const { HOME: oldHome, XDG_CONFIG_HOME: oldRoot } = process.env;
  process.env.HOME = configRoot;
  process.env.XDG_CONFIG_HOME = configRoot;
  let extension;
  try {
    extension = (await import("../src/extension.ts")).default;
  } finally {
    if (oldHome === undefined) delete process.env.HOME;
    else process.env.HOME = oldHome;
    if (oldRoot === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = oldRoot;
  }
  const tools: Parameters<ExtensionAPI["registerTool"]>[0][] = [];
  await extension({
    registerTool(tool) {
      tools.push(
        tool as unknown as Parameters<ExtensionAPI["registerTool"]>[0],
      );
    },
  } as ExtensionAPI);
  assert.equal(tools.length, 1);
  const tool = tools[0]!;
  assert.equal(tool.name, "web_search");
  assert.deepEqual(
    Object.keys(
      (tool.parameters as unknown as { properties: object }).properties,
    ),
    ["query"],
  );
  assert.match(tool.description, /not a final user answer/);
  let output: object[] = [];
  t.mock.method(Responses.prototype, "create", (async () =>
    (async function* () {
      for (const event of output) yield event;
    })()) as unknown as Responses["create"]);
  const ctx = { modelRegistry: registry() } as ExtensionToolContext;
  for (const [event, expectedStatus, isError] of [
    [done(), "complete", false],
    [done([message()]), "no-search", true],
    [done([], "incomplete"), "incomplete", true],
    [done([], "failed"), "error", true],
    [undefined, "disconnected", true],
  ] as const) {
    output = event ? [event] : [];
    const updates: unknown[] = [];
    const result = await tool.execute(
      "id",
      { query: "query" },
      undefined,
      (update) => updates.push(update),
      ctx,
    );
    assert.equal(result.isError, isError);
    assert.equal((result.details as { status: string }).status, expectedStatus);
    assert.equal(
      (result.details as { provider: string }).provider,
      "openai-codex",
    );
    assert.equal((result.details as { model: string }).model, "gpt-6.1-sol");
    assert.ok(updates.length);
    assert.ok(Buffer.byteLength(JSON.stringify(result.details)) < 512);
  }
});
