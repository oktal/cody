import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test as base } from "node:test";
import { Cody } from "cody-core";

export interface CodyFixture {
  cody: Cody;
  file: string;
  writeConfig(config: Record<string, unknown>): Promise<void>;
  writeRawConfig(text: string): Promise<void>;
}

export function test(
  name: string,
  run: (fixture: CodyFixture) => void | Promise<void>,
): Promise<void> {
  return base(name, async (t) => {
    const homeDir = await mkdtemp(join(tmpdir(), "cody-home-"));
    t.after(() => rm(homeDir, { recursive: true, force: true }));
    const cody = new Cody({ homeDir });
    await mkdir(cody.configDir);
    const file = join(cody.configDir, "config.json");
    await run({
      cody,
      file,
      writeConfig: (config) => writeFile(file, JSON.stringify(config)),
      writeRawConfig: (text) => writeFile(file, text),
    });
  });
}
