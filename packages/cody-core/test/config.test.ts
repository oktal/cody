import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { Cody } from "cody-core";
import { Type } from "typebox";
import { test } from "./fixtures.ts";

const Settings = Type.Object(
  {
    enabled: Type.Boolean({ default: true }),
    count: Type.Integer({ minimum: 0, default: 3 }),
    message: Type.String({ default: "ready" }),
    labels: Type.Array(Type.String(), { default: ["default"] }),
  },
  { additionalProperties: false },
);

function assertConfigError(error: unknown, file: string, field?: string) {
  assert.ok(error instanceof Error);
  assert.ok(error.message.includes(file));
  assert.ok(error.message.includes('"jobs"'));
  if (field) assert.ok(error.message.includes(field));
  return true;
}

test("missing files apply schema defaults without sharing mutable values", async ({
  cody,
}) => {
  const first = await cody.loadConfig("jobs", Settings);
  assert.deepEqual(first, {
    enabled: true,
    count: 3,
    message: "ready",
    labels: ["default"],
  });
  first.labels.push("changed");
  assert.deepEqual((await cody.loadConfig("jobs", Settings)).labels, [
    "default",
  ]);
});

test("selects only the requested extension and preserves explicit falsy values", async ({
  cody,
  writeConfig,
}) => {
  await writeConfig({
    extensions: {
      other: { count: "not this extension's schema" },
      jobs: { enabled: false, count: 0, message: "", labels: [] },
    },
  });
  assert.deepEqual(await cody.loadConfig("jobs", Settings), {
    enabled: false,
    count: 0,
    message: "",
    labels: [],
  });
});

test("absent sections do not read inherited object properties", async ({
  cody,
  writeConfig,
}) => {
  await writeConfig({ extensions: {} });
  assert.equal((await cody.loadConfig("toString", Settings)).count, 3);
});

test("fills nested defaults and rereads configuration on initialization", async ({
  cody,
  writeConfig,
}) => {
  const schema = Type.Object({
    output: Type.Object(
      { limit: Type.Integer({ default: 10 }) },
      { default: {} },
    ),
  });
  await writeConfig({ extensions: { jobs: {} } });
  assert.deepEqual(await cody.loadConfig("jobs", schema), {
    output: { limit: 10 },
  });
  await writeConfig({ extensions: { jobs: { output: { limit: 20 } } } });
  assert.deepEqual(await cody.loadConfig("jobs", schema), {
    output: { limit: 20 },
  });
});

for (const { name, text, field } of [
  { name: "malformed JSON", text: "{", field: undefined },
  { name: "non-object documents", text: "[]", field: undefined },
  {
    name: "invalid extension maps",
    text: '{"extensions":null}',
    field: "extensions",
  },
  {
    name: "explicit null sections",
    text: '{"extensions":{"jobs":null}}',
    field: undefined,
  },
  {
    name: "coercible but wrong types",
    text: '{"extensions":{"jobs":{"count":"7"}}}',
    field: "count",
  },
  {
    name: "values outside schema bounds",
    text: '{"extensions":{"jobs":{"count":-1}}}',
    field: "count",
  },
  {
    name: "unknown setting keys",
    text: '{"extensions":{"jobs":{"typo":true}}}',
    field: "typo",
  },
]) {
  test(`rejects ${name} with a configuration diagnostic`, async ({
    cody,
    file,
    writeRawConfig,
  }) => {
    await writeRawConfig(text);
    await assert.rejects(cody.loadConfig("jobs", Settings), (error) =>
      assertConfigError(error, file, field),
    );
  });
}

test("missing required settings do not receive invented defaults", async ({
  cody,
  file,
}) => {
  await assert.rejects(
    cody.loadConfig("jobs", Type.Object({ command: Type.String() })),
    (error) => assertConfigError(error, file, "command"),
  );
});

test("read failures are not treated as an absent configuration file", async ({
  cody,
  file,
}) => {
  await mkdir(file);
  await assert.rejects(cody.loadConfig("jobs", Settings), (error) =>
    assertConfigError(error, file),
  );
});

test("keeps configuration isolated between concurrent Cody instances", async ({
  cody,
  writeConfig,
}) => {
  await writeConfig({ extensions: { jobs: { count: 9 } } });
  const other = new Cody({ homeDir: join(cody.homeDir, "other") });
  const [configured, defaults] = await Promise.all([
    cody.loadConfig("jobs", Settings),
    other.loadConfig("jobs", Settings),
  ]);
  assert.equal(configured.count, 9);
  assert.equal(defaults.count, 3);
});
