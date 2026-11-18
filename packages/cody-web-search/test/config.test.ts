import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { Cody } from "cody-core";
import { Config } from "../src/config.ts";
import { defaults } from "./fixtures.ts";

test("missing configuration and empty nested objects supply all defaults", async (t) => {
  const homeDir = await mkdtemp(join(tmpdir(), "cody-web-search-"));
  t.after(() => rm(homeDir, { recursive: true, force: true }));
  const cody = new Cody({ homeDir });
  assert.deepEqual(await cody.loadConfig("web-search", Config), defaults);
  await mkdir(cody.configDir, { recursive: true });
  for (const config of [
    {},
    { providers: {} },
    { providers: { "openai-codex": {} } },
  ]) {
    await writeFile(
      join(cody.configDir, "config.json"),
      JSON.stringify({ extensions: { "web-search": config } }),
    );
    assert.deepEqual(await cody.loadConfig("web-search", Config), defaults);
  }
});

test("validates provider configuration, timeout and output byte limits", async (t) => {
  const homeDir = await mkdtemp(join(tmpdir(), "cody-web-search-"));
  t.after(() => rm(homeDir, { recursive: true, force: true }));
  const cody = new Cody({ homeDir });
  await mkdir(cody.configDir, { recursive: true });
  const file = join(cody.configDir, "config.json");
  for (const config of [
    { provider: "other" },
    { timeoutMs: 0 },
    { maxOutputBytes: 0 },
    { maxOutputBytes: 50001 },
    { model: "old-top-level" },
    { providers: { "openai-codex": { model: "" } } },
    { providers: { "openai-codex": { model: "  " } } },
  ]) {
    await writeFile(
      file,
      JSON.stringify({ extensions: { "web-search": config } }),
    );
    await assert.rejects(cody.loadConfig("web-search", Config));
  }
  const configured = {
    ...defaults,
    timeoutMs: 1000,
    maxOutputBytes: 512,
    providers: { "openai-codex": { model: "custom-model" } },
  };
  await writeFile(
    file,
    JSON.stringify({
      extensions: { "web-search": configured, other: { ignored: true } },
    }),
  );
  assert.deepEqual(await cody.loadConfig("web-search", Config), configured);
});
