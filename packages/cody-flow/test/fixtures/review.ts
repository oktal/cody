import { agent, fn, workflow } from "cody-flow";
import { Type } from "typebox";

const review = agent("review", {
  systemPrompt: "Review the changes.",
  prompt: (_changes: readonly string[]): string => {
    throw new Error("Prompt rendered during planning");
  },
  returns: Type.Object({ approved: Type.Boolean() }),
});
const decision = fn(
  "decision",
  (value: { approved: boolean }) => value.approved,
);

export default workflow("review", (changes: readonly string[]) =>
  decision(review(changes)),
);
