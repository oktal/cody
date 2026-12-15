import { isJsonValue } from "@earendil-works/chord/json";
import type { Static, TSchema } from "typebox";
import { Check } from "typebox/value";
import type { Value } from "#dsl/types";

/** Checks an agent result without converting it or applying schema defaults. */
export function validateAgentOutput<S extends TSchema>(
  schema: S,
  result: unknown,
): Static<S> & Value {
  if (!isJsonValue(result) || !Check(schema, result))
    throw new Error("Output does not match the node's return schema");
  return result;
}
