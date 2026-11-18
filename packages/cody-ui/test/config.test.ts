import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Cody } from "cody-core";
import { Config } from "../src/config.ts";

test("partial ui sections default through Cody without coercion or appearance switches", async (t) => {
  const homeDir = await mkdtemp(join(tmpdir(), "cody-ui-config-"));
  t.after(() => rm(homeDir, { recursive: true, force: true }));
  const cody = new Cody({ homeDir });
  await mkdir(cody.configDir);
  const file = join(cody.configDir, "config.json");
  await writeFile(
    file,
    JSON.stringify({
      extensions: {
        ui: { tools: { diffPreviewLines: 0 }, header: { title: "界" } },
      },
    }),
  );
  const config = await cody.loadConfig("ui", Config);
  assert.equal(config.tools.diffPreviewLines, 0);
  assert.equal(config.tools.grouping, "consecutive");
  assert.deepEqual(config.header, { title: "界", subtitle: "Powered by Pi" });
  assert.deepEqual(config.activity, {
    showElapsed: true,
    completion: "hidden",
  });
  assert.deepEqual(config.editor, { border: "standard" });
  for (const value of [
    { enabled: true },
    { editor: { paddingX: 2 } },
    { tools: { enabled: true } },
    { tools: { diffPreviewLines: -1 } },
    { tools: { diffPreviewLines: 1.5 } },
    { tools: { diffPreviewLines: "16" } },
    { activity: { completion: "always" } },
    { header: { color: "red" } },
  ]) {
    await writeFile(file, JSON.stringify({ extensions: { ui: value } }));
    await assert.rejects(cody.loadConfig("ui", Config));
  }
});
