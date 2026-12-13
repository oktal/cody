import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { inheritedExtensionArgs } from "../src/extension-args.ts";

test("extension options are inherited with absolute paths and other arguments are dropped", () => {
  assert.deepEqual(
    inheritedExtensionArgs([
      "--extension",
      "a.ts",
      "--session",
      "s1",
      "-e",
      "b.ts",
      "--extension=c.ts",
      "prompt",
      "-e",
    ]),
    [
      "--extension",
      resolve("a.ts"),
      "--extension",
      resolve("b.ts"),
      "--extension",
      resolve("c.ts"),
    ],
  );
});
