import {
  Type as TypeBox,
  type Static,
  type TSchema,
  type TUnsafe,
} from "typebox";
import type { Branch, Value } from "./index.ts";

export type { Static, TSchema } from "typebox";

/** One outcome an agent can choose among. */
export interface BranchCase {
  /** What choosing this case means; shown to the agent that must pick one. */
  readonly description: string;
  /** The schema of the payload that accompanies this case. When unspecified, the payload is null. */
  readonly value?: TSchema;
}

/** A type narrowed to the values a workflow can pass between tasks. */
export type AsValue<T> = [T] extends [Value] ? T : T & Value;

/**
 * The payload type of each case given to `Type.Branches`. For
 * `{ fix: { description, value: Type.String() }, skip: { description } }` it is
 * `{ fix: string; skip: null }`.
 *
 * How it works, following that example:
 *
 * 1. It goes through every case name.
 *    Example: `fix`, then `skip`.
 * 2. When the case has a `value` schema, `infer V` captures it, `Static<V>` gives the type the
 *    schema accepts, and `AsValue` narrows it to a workflow value.
 *    Example: `fix` gives `string`.
 * 3. When the case has no `value`, its payload is `null`, which is what the agent submits.
 *    Example: `skip` gives `null`, submitted as `{ skip: null }`.
 */
type BranchCases<Cases extends Record<string, BranchCase>> = {
  [Name in keyof Cases & string]: Cases[Name] extends {
    readonly value: infer V extends TSchema;
  }
    ? AsValue<Static<V>>
    : null;
};

declare const branchCases: unique symbol;

/**
 * The schema built by `Type.Branches`: its static type is the single-key objects,
 * and it also exposes the payload type of each case.
 */
export interface TBranches<C extends Record<string, Value>>
  extends TUnsafe<Branch<C>> {
  /** Carries the payload type of each case for TypeScript; no value is stored here at runtime. */
  readonly [branchCases]: C;
}

/**
 * Creates the schema of an agent that chooses one case and supplies its payload,
 * such as `{ fix: { patch: "..." } }`. The agent cannot submit two cases at once.
 * A case without `value` carries `null`.
 *
 * @example
 * ```ts
 * Type.Branches({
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

/** TypeBox's `Type` builders, plus `Branches` for agents that choose among cases. */
export const Type = Object.freeze({ ...TypeBox, Branches });
