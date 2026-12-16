import {
  agent,
  branch,
  exec,
  fn,
  match,
  Type,
  when,
  workflow,
  type CommandResult,
  type Model,
  type Node,
  type Output,
  type WorkflowSpec,
} from "cody-flow";

const size: Node<[string], number> = fn("size", (text: string) => text.length);
const shell = exec("print", (text: string) => ({
  executable: "printf",
  args: ["%s", text],
}));
const route = fn(
  "route",
  branch((n: number) => (n > 0 ? { use: n } : { skip: null })),
);
const review = agent("review", {
  systemPrompt: "Choose a case",
  prompt: (n: number) => String(n),
  returns: Type.Branches({
    use: { description: "Use text", value: Type.String() },
    skip: { description: "Skip" },
  }),
});
const yes = fn("yes", () => true);
const mode = fn("mode", (): "fast" | "full" => "fast");
const label = fn("label", (): string => "fast");

const unparsed: Model = {
  // @ts-expect-error Model.id is a parsed ModelId, not a string.
  id: "claude-code/claude-opus-5-5",
};

export const example: WorkflowSpec<[string], string | number | null> = workflow(
  "example",
  (text: string) => {
    const command: Output<CommandResult> = shell(text);
    const number: Output<number> = size(text);
    const routed: Output<number | null> = match(route(number), {
      use: (n) => n,
      skip: () => null,
    });
    const reviewed: Output<number | null> = match(review(number), {
      use: (payload) => size(payload),
      skip: () => null,
    });
    const cases = { fast: () => number, full: () => null };
    const timeout: Output<number | null> = match(mode(), cases);
    // @ts-expect-error A plain string cannot be matched exhaustively.
    match(label(), cases);
    // @ts-expect-error Both possible strings need a handler.
    match(mode(), { fast: () => 1 });
    const extra = { ...cases, slow: () => 0 };
    // @ts-expect-error Extra cases are rejected even on existing objects.
    match(mode(), extra);
    // @ts-expect-error Match accepts exactly two arguments.
    match(mode(), cases, undefined);
    // @ts-expect-error Output types must match the argument type.
    size(command);
    // @ts-expect-error A branch must provide all cases.
    match(route(0), { use: (n: Output<number>) => n });
    // @ts-expect-error Agent payloads have the type from their schema.
    const invalid: Output<number> = match(review(0), {
      use: (s) => s,
      skip: () => 0,
    });
    return when(
      yes(),
      () => routed,
      () => reviewed,
    );
  },
);

export const plain: WorkflowSpec<[string], number> = {
  name: "length",
  builder: (text) => text.length,
};
// @ts-expect-error A workflow declaration requires a builder.
export const incomplete: WorkflowSpec<[], null> = { name: "incomplete" };
// @ts-expect-error Builders are synchronous.
workflow("async", async () => null);
// @ts-expect-error Rest arguments have no fixed arity.
fn("rest", (...args: string[]) => args.length);
// @ts-expect-error Branch decisions cannot select two cases.
branch(() => ({ left: 1, right: 2 }));
// @ts-expect-error Loaded workflows, not declarations, have build().
example.build("hello");
