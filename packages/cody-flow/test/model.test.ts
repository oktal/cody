import assert from "node:assert/strict";
import test from "node:test";
import { ModelId } from "#dsl/model";

test("ModelId.parse rejects a bare name with no provider", () => {
  assert.throws(() => ModelId.parse("claude-opus-5-5"), /provider\/name/);
  assert.throws(() => ModelId.parse(""), /provider\/name/);
  assert.throws(() => ModelId.parse("provider/"), /provider\/name/);
});
