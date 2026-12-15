import { Type as TypeBox, type TSchema, type TUnsafe } from "typebox";
import type { BranchCases } from "#typing/branching";
import type { Branch, Value } from "./types.ts";

export type { Static, TSchema } from "typebox";

/** One choice available to an agent and the data it can supply with that choice. */
export interface BranchCase {
  /** Guidance for the agent about when to choose this case. */
  readonly description: string;
  /** The schema of the payload that accompanies this case. When unspecified, the payload is null. */
  readonly value?: TSchema;
}

declare const branchCases: unique symbol;

/**
 * An agent response schema that accepts exactly one named case and its payload.
 * The schema determines the payload type each `match` callback receives.
 */
export interface TBranches<C extends Record<string, Value>>
  extends TUnsafe<Branch<C>> {
  /** Carries the payload type of each case for TypeScript; no value is stored here at runtime. */
  readonly [branchCases]: C;
}

/**
 * Defines the response schema for an agent that chooses one case.
 *
 * Each description tells the agent when to choose that case. The response
 * must contain exactly one case name and a payload matching its schema.
 * A case without a `value` schema accepts only `null`.
 *
 * @example
 * ```ts
 * const decision = Type.Branches({
 *   fix: { description: "Defects that can be fixed.", value: Type.String() },
 *   skip: { description: "Nothing to do." }, // Submitted as { skip: null }.
 * });
 * ```
 */
function Branches<const Cases extends Record<string, BranchCase>>(
  cases: Cases,
): TBranches<BranchCases<Cases>> {
  const names = Object.keys(cases);
  if (!names.length)
    throw new TypeError("Type.Branches requires at least one case");
  const options = names.map((name) =>
    TypeBox.Object(
      { [name]: cases[name]!.value ?? TypeBox.Null() },
      { additionalProperties: false, description: cases[name]!.description },
    ),
  );
  const schema = TypeBox.Union(options);
  // The static type comes from the case record, which TypeBox cannot infer from computed keys.
  return schema as unknown as TBranches<BranchCases<Cases>>;
}

/** Schema builders for agent responses, including TypeBox schemas and `Type.Branches`. */
export const Type = Object.freeze({ ...TypeBox, Branches });
