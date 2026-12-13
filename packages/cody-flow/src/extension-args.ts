import { resolve } from "node:path";

/**
 * Returns the `--extension PATH` / `-e PATH` / `--extension=PATH` options from a Cody command line, with each path made absolute.
 * An agent started with these loads the same extensions as its parent, so it can resolve models they provide. Other options, such as `--session`, are not inherited.
 */
export function inheritedExtensionArgs(args: readonly string[]): string[] {
  const inherited: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if ((arg === "--extension" || arg === "-e") && i + 1 < args.length)
      inherited.push("--extension", resolve(args[++i]!));
    else if (arg.startsWith("--extension="))
      inherited.push("--extension", resolve(arg.slice("--extension=".length)));
  }
  return inherited;
}
