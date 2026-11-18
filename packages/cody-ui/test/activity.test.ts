import assert from "node:assert/strict";
import { test } from "node:test";
import { Activity } from "../src/activity.ts";
import { diffStats } from "../src/diff.ts";

test("retry starts retain the live interval and settlement clears outstanding activity", () => {
  const activity = new Activity();
  activity.start(1000);
  activity.active.add("a");
  activity.active.add("b");
  activity.start(5000);
  assert.equal(activity.started, 1000);
  activity.outcome = "error";
  assert.deepEqual(activity.settle(7000, false), {
    seconds: 6,
    outcome: "error",
  });
  assert.equal(activity.started, undefined);
  assert.deepEqual([...activity.active], []);
  assert.equal(activity.settle(9000, false), undefined);
  activity.start(10000);
  assert.deepEqual(activity.settle(11000, true), {
    seconds: 1,
    outcome: "aborted",
  });
});

test("recorded diff counts changed lines, not patch metadata or unchanged context", () => {
  assert.deepEqual(
    diffStats(
      "--- a/file\n+++ b/file\n@@ -1 +1 @@\n-1 previous\n+1 next\n 2 unchanged\n+3 appended",
    ),
    { added: 2, removed: 1 },
  );
});
