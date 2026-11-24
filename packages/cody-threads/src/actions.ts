import { Type, type Static } from "typebox";
import { Check } from "typebox/value";

const title = () =>
  Type.Optional(
    Type.String({
      description:
        "Suggested tab title. It can be edited before the thread opens.",
    }),
  );

const threadId = () =>
  Type.String({
    minLength: 1,
    pattern: "\\S",
    description: "Pi session ID of the thread.",
  });

/** Parameters for the threads tool. */
export const Parameters = Type.Object(
  {
    action: Type.String({ enum: ["open", "close"] }),
    title: title(),
    threadId: Type.Optional(threadId()),
  },
  { additionalProperties: false },
);

const Action = Type.Union([
  Type.Object(
    { action: Type.Literal("open"), title: title() },
    { additionalProperties: false },
  ),
  Type.Object(
    { action: Type.Literal("close"), threadId: threadId() },
    { additionalProperties: false },
  ),
]);

export type ThreadAction = Static<typeof Action>;

export function validateAction(value: unknown): ThreadAction {
  if (Check(Action, value)) return value;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Expected an object with a thread action.");
  }
  if ("action" in value) {
    if (value.action === "open")
      throw new Error('For "open", the only optional field is a text title.');
    if (value.action === "close")
      throw new Error('For "close", provide only a non-empty threadId.');
  }
  throw new Error('Set action to "open" or "close".');
}
