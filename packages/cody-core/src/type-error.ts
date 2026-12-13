declare const codyTypeError: unique symbol;

/**
 * A type that stands in for a value TypeScript must reject, carrying a message that explains why.
 * No value can satisfy it, so code that reaches it fails to compile, and the message appears in the
 * compile error.
 *
 * @example
 * ```ts
 * type OnlyStrings<T> = T extends string ? T : CodyTypeError<"expected a string">;
 * ```
 */
export type CodyTypeError<Message extends string> = {
  readonly [codyTypeError]: Message;
};
