import type { CodyTypeError } from "cody-core";
import type { Static, TSchema } from "typebox";
import type { AsValue, Output, Value } from "#dsl/types";

/**
 * The required string keys of a branch result.
 *
 * TypeScript can infer an unchosen case as an optional property. Only the
 * required key names the case that was actually selected.
 *
 * How it works, following `T = { fix: number; skip?: undefined }`:
 *
 * 1. `[Key in keyof T]` visits `"fix"` and `"skip"`. `Pick<T, Key>` isolates
 *    each property, giving `{ fix: number }` and `{ skip?: undefined }`.
 * 2. `{} extends Pick<T, Key>` asks whether the property can be omitted.
 *    An empty object satisfies the `skip` type but not the `fix` type, so
 *    the conditional keeps `"fix"` and replaces `"skip"` with `never`.
 * 3. `-?` removes the optional marker, giving `{ fix: "fix"; skip: never }`.
 *    Otherwise, reading the optional `skip` property would add `undefined`.
 * 4. `[keyof T]` reads all the property types as a union. `"fix" | never`
 *    simplifies to `"fix"` because `never` contributes no possible values.
 * 5. `& string` drops numeric and symbol keys. Here, `"fix"` remains.
 */
type RequiredKeys<T> = {
  [Key in keyof T]-?: {} extends Pick<T, Key> ? never : Key;
}[keyof T] &
  string;

/**
 * A check for a branch result with no required case name or more than one.
 *
 * How it works:
 *
 * 1. `RequiredKeys<T> extends never` checks for an empty set of names.
 *    For `{}` the check returns `true` to flag the missing case.
 * 2. Otherwise, `Exclude<RequiredKeys<T>, K>` lists the names other than `K`.
 *    With just `"fix"`, this gives `{ fix: never }`. With `"fix" | "skip"`,
 *    it gives `{ fix: "skip"; skip: "fix" }`.
 * 3. `[RequiredKeys<T>]` reads those lists as a union. The first example
 *    gives `never`, meaning no other name exists. The second gives
 *    `"skip" | "fix"`, flagging the extra names.
 */
type NotSingleKey<T> =
  RequiredKeys<T> extends never
    ? true
    : { [K in RequiredKeys<T>]: Exclude<RequiredKeys<T>, K> }[RequiredKeys<T>];

/**
 * A constraint that requires every possible result of `branch` to name one case.
 *
 * How it works, following `R = { fix: number } | { skip: null }`:
 *
 * 1. `R extends unknown ? NotSingleKey<R> : never` applies the check to
 *    each union member separately. Both objects have one required key,
 *    so each check gives `never`.
 * 2. The outer `extends never` checks the combined result. Here,
 *    `never | never` simplifies to `never`, so every possible result passed.
 * 3. The constraint returns `unknown`. Intersecting the function type with
 *    `unknown` leaves it unchanged.
 *
 * If either result named both cases, its check would contribute `"fix" | "skip"`.
 * The combined result would no longer be `never`, so `CodyTypeError` would
 * explain why the function is rejected.
 */
export type ValidateBranchResults<R> = (
  R extends unknown ? NotSingleKey<R> : never
) extends never
  ? unknown
  : CodyTypeError<"a branch body must return objects with exactly one key, such as { fix: payload }">;

/**
 * The payload type of each case a `branch` function can choose.
 *
 * How it works, following `R = { fix: number } | { skip: null }`:
 *
 * 1. `[M in R]` visits each possible result. First `M` is `{ fix: number }`,
 *    then it is `{ skip: null }`.
 * 2. `as RequiredKeys<M>` names each new property after the required key
 *    of that result: `"fix"` for the first and `"skip"` for the second.
 * 3. `M[RequiredKeys<M> & keyof M]` looks up the payload under that name.
 *    `& keyof M` tells TypeScript the name is a valid key of `M`. The two
 *    lookups give `number` and `null`.
 * 4. `infer Cases extends Record<string, Value>` captures the resulting
 *    `{ fix: number; skip: null }` if every payload is a workflow value.
 *    Otherwise the result is `never`.
 */
export type CasesOf<R> = {
  [M in R as RequiredKeys<M>]: M[RequiredKeys<M> & keyof M];
} extends infer Cases extends Record<string, Value>
  ? Cases
  : never;

/**
 * The payload type of each case an agent can choose through `Type.Branches`.
 *
 * How it works, following a `fix` case with `value: Type.String()` and a
 * `skip` case with only a description:
 *
 * 1. `[Name in keyof Cases & string]` visits each string case name:
 *    first `"fix"`, then `"skip"`.
 * 2. For `fix`, `infer V extends TSchema` captures the type of the `value`
 *    schema. `Static<V>` gives `string`, the type that schema accepts.
 * 3. `AsValue<string>` keeps the part that can pass between tasks. Here
 *    the entire type is valid, so the payload remains `string`.
 * 4. For `skip`, there is no `value` property, so the conditional gives
 *    `null`. The complete result is `{ fix: string; skip: null }`.
 */
export type BranchCases<Cases> = {
  [Name in keyof Cases & string]: Cases[Name] extends {
    readonly value: infer V extends TSchema;
  }
    ? AsValue<Static<V>>
    : null;
};

/** A concrete value or deferred output returned by a case callback. */
type CaseOutput = Value | Output<Value>;

/**
 * The concrete result type of a case.
 *
 * How it works, following `O = Output<number> | null`:
 *
 * 1. TypeScript checks each union member separately. `Output<number>`
 *    matches `Output<infer V>`, so `V` captures `number`.
 * 2. `null` is not an output, so the second check asks whether it is a
 *    `Value`. It is, so `null` stays unchanged.
 * 3. The results combine into `number | null`. A type matching neither
 *    check would contribute `never` and disappear from the union.
 */
type Resolved<O> = O extends Output<infer V> ? V : O extends Value ? O : never;

/**
 * The callbacks for a decision that carries a payload.
 *
 * How it works, following `Cases = { fix: string; skip: null }`:
 *
 * 1. `[Name in keyof Cases]` creates a callback property for each name,
 *    `"fix"` and `"skip"`.
 * 2. `Cases[Name]` looks up the corresponding payload: `string` or `null`.
 * 3. `Output<Cases[Name]>` makes that payload deferred. The `fix` callback
 *    receives `Output<string>` and `skip` receives `Output<null>`. Either
 *    callback can return a concrete value or another output.
 */
export type BranchHandlers<Cases extends Record<string, Value>> = {
  [Name in keyof Cases]: (payload: Output<Cases[Name]>) => CaseOutput;
};

/**
 * The parameterless callbacks for a string decision.
 *
 * How it works, following `Key = "fast" | "full"`:
 *
 * 1. `Record<Key, ...>` creates two required properties, `fast` and `full`.
 * 2. `() => CaseOutput` gives both properties the same callback type.
 *    A string selects a case without supplying a payload, so neither
 *    callback takes an argument.
 */
export type StringHandlers<Key extends string> = Record<Key, () => CaseOutput>;

/**
 * A constraint that rejects callbacks for undeclared cases, even when the
 * callbacks come from an existing object. The handler types separately
 * require a callback for every declared case.
 *
 * How it works, following a match that allows `"fast" | "full"` but also
 * receives a `slow` callback:
 *
 * 1. `keyof Handlers` lists the supplied names: `"fast" | "full" | "slow"`.
 * 2. `Exclude<keyof Handlers, Keys>` removes the allowed names, leaving `"slow"`.
 * 3. `Record<"slow", never>` creates `{ slow: never }`. Intersecting this
 *    with `Handlers` rejects the extra callback because it cannot be `never`.
 * 4. Without `slow`, `Exclude` gives `never`. `Record<never, never>` adds
 *    no required properties, so the original callbacks are accepted.
 */
export type Exhaustive<Handlers, Keys extends PropertyKey> = Handlers &
  Record<Exclude<keyof Handlers, Keys>, never>;

/**
 * A deferred string whose possible values name the cases of a `match`.
 *
 * How it works, comparing `Key = "fast" | "full"` with `Key = string`:
 *
 * 1. `string extends Key` asks whether every string fits `Key`. The reverse
 *    check would accept both examples because both are string types.
 * 2. For `"fast" | "full"`, the answer is no: `"slow"` does not fit.
 *    The conditional gives `unknown`, so `Output<Key> & unknown` remains
 *    `Output<"fast" | "full">`.
 * 3. For `string`, the answer is yes. The intersection with `CodyTypeError`
 *    rejects `Output<string>` and explains how to narrow the result type.
 */
export type MatchKey<Key extends string> = Output<Key> &
  (string extends Key
    ? CodyTypeError<'a match key must be a union of string literals; annotate the producer\'s return type, such as (): "fast" | "full"'>
    : unknown);

/**
 * The deferred result of the selected case in a `match`.
 *
 * How it works, following `fix: () => Output<number>` and `skip: () => null`:
 *
 * 1. The `(...args: never[]) => CaseOutput` constraint lets TypeScript
 *    inspect each callback's return type without requiring the callbacks
 *    to accept the same arguments.
 * 2. `keyof Handlers` gives `"fix" | "skip"`. `Handlers[keyof Handlers]`
 *    looks up both callbacks, giving `(() => Output<number>) | (() => null)`.
 * 3. `ReturnType` collects their return types: `Output<number> | null`.
 * 4. `Resolved` unwraps the deferred number and keeps the concrete `null`,
 *    giving `number | null`.
 * 5. `Output` wraps that union once. The result is `Output<number | null>`
 *    because the choice itself is deferred.
 */
export type MatchOutput<
  Handlers extends Record<keyof Handlers, (...args: never[]) => CaseOutput>,
> = Output<Resolved<ReturnType<Handlers[keyof Handlers]>>>;
