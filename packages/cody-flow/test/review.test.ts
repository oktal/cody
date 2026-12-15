import { MemoryStorage } from "@earendil-works/pi-durable";
import assert from "node:assert/strict";
import test from "node:test";
import { WorkflowEngine } from "cody-flow/runtime";
import { ReviewController } from "#ui/controller/review";

test("review can execute the displayed plan only once and dismissal revokes approval", async () => {
  await using engine = new WorkflowEngine({
    projectRoot: import.meta.dirname,
    storage: new MemoryStorage(),
  });
  const workflow = await engine.load({
    source: `
    import { workflow } from "cody-flow";
    export default workflow("draft", value => value);`,
  });
  const stale = workflow.build("stale");
  const approved = workflow.build("approved");
  const review = new ReviewController(engine);
  review.review(stale);
  review.review(approved);
  await assert.rejects(review.approve(stale), /not awaiting approval/);
  const running = review.approve(approved);
  await assert.rejects(review.approve(approved), /not awaiting approval/);
  assert.equal(await running, "approved");
  review.review(stale);
  review.invalidate();
  await assert.rejects(review.approve(stale), /not awaiting approval/);
});
