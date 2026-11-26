import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { copyFile, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";
import manifest from "../package.json" with { type: "json" };
import { fileURLToPath } from "node:url";
import { Cody } from "../lib/cody/cody.mjs";

test("Cody loads only bundled extensions and ignores project settings", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "cody-project-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const agentDir = join(cwd, "agent");
  const extensions = join(cwd, ".pi", "extensions");
  await mkdir(extensions, { recursive: true });
  await mkdir(agentDir);
  new ProjectTrustStore(agentDir).set(cwd, true);
  await writeFile(
    join(cwd, ".pi", "settings.json"),
    '{"defaultModel":"project-only"}',
  );
  const marker = join(cwd, "executed");
  await writeFile(
    join(extensions, "probe.ts"),
    `import { writeFileSync } from 'node:fs';
     export default function () { writeFileSync(${JSON.stringify(marker)}, 'executed'); }`,
  );

  const userExtensions = join(agentDir, "extensions");
  await mkdir(userExtensions);
  await copyFile(
    join(extensions, "probe.ts"),
    join(userExtensions, "probe.ts"),
  );

  const runtime = await new Cody({ cwd, agentDir }).createRuntime();
  t.after(() => runtime.dispose());
  assert.deepEqual(runtime.diagnostics, []);
  const loaded = runtime.services.resourceLoader.getExtensions().extensions;
  const root = new URL("../", import.meta.url);
  assert.deepEqual(
    new Set(loaded.map((extension) => extension.path)),
    new Set(
      manifest.pi.extensions.map((entry) =>
        fileURLToPath(new URL(entry, root)),
      ),
    ),
  );

  assert.notEqual(
    runtime.services.settingsManager.getSettings().defaultModel,
    "project-only",
  );
  assert.equal(existsSync(marker), false);
});
