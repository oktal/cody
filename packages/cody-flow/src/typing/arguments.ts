/**
 * A constraint that limits task and workflow parameters to a known maximum count.
 *
 * How it works, comparing `(name: string, count: number)` with `(...names: string[])`:
 *
 * 1. `Args["length"]` reads the length type of the parameter list.
 *    For `[string, number]` it is the literal `2`. For `string[]` it is `number`.
 * 2. `number extends Args["length"]` asks whether any number fits that type.
 *    `number extends 2` is false, but `number extends number` is true.
 * 3. The first function gets `unknown`. Intersecting its type with `unknown`
 *    leaves it unchanged. The rest-parameter function gets `never`, so no
 *    function can satisfy the intersection.
 */
export type FixedArgs<Args extends unknown[]> = number extends Args["length"]
  ? never
  : unknown;
