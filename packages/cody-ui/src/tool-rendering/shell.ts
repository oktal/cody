import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";

/** Display-only recognizer for simple Bash lists; don't reinterpret scripts. */
export function shellChain(command: string): string[] | undefined {
  if (!command.includes(";") || /[\r\n]/.test(command)) return;
  const reserved = /(?:if|for|while|until|case|select|function|coproc)\b/y;
  const braceList = /\{[\w./-]+(?:,[\w./-]+)+\}/y;
  const parts: string[] = [];
  const stack: string[] = [];
  let start = 0;
  for (let i = 0; i < command.length; i++) {
    const ch = command.charAt(i);
    const top = stack.at(-1);
    if (ch === "\\" && top !== "'") {
      if (++i === command.length) return;
      continue;
    }
    if (top === ch && (ch === "'" || ch === '"' || ch === ")")) {
      stack.pop();
      continue;
    }
    if (top !== "'" && command.startsWith("$(", i)) {
      stack.push(")");
      i++;
      continue;
    }
    if (ch === "`" && top !== "'") return;
    if (top === "'" || top === '"') continue;
    // A simple filename list is one word, not a shell command group.
    if (ch === "{" && command[i - 1] !== "$") {
      braceList.lastIndex = i;
      if (braceList.test(command)) {
        i = braceList.lastIndex - 1;
        continue;
      }
    }
    if (
      /[#{}\[]/.test(ch) ||
      command.startsWith("<<", i) ||
      command.startsWith("$'", i)
    )
      return;
    reserved.lastIndex = i;
    if (
      (i === 0 || /[\s;&|()]/.test(command.charAt(i - 1))) &&
      reserved.test(command)
    )
      return;
    if (ch === "'" || ch === '"') stack.push(ch);
    else if (ch === "(" || ch === ")") return;
    else if (!top && ch === ";") {
      const part = command.slice(start, i).trim();
      if (!part || command[i + 1] === "&") return;
      parts.push(part);
      start = i + 1;
    }
  }
  if (stack.length) return;
  const tail = command.slice(start).trim();
  if (tail) parts.push(tail);
  return parts.length > 1 ? parts : undefined;
}

export function chainLines(
  parts: string[],
  width: number | undefined,
  theme: Theme,
): string[] {
  return parts.map((part, i) => {
    const match = /^((?:[\w]+=[\t ]*\$\()?)((?:[\w./*+-])+)(?=\s|$)/.exec(part);
    let label = theme.fg("text", part);
    if (match) {
      const [, prefix = "", executable = ""] = match;
      const name =
        width === undefined
          ? executable
          : executable.replace(
              /^\/nix\/store\/[^/]+\/bin\//,
              "/nix/store/…/bin/",
            );
      label =
        theme.fg("text", prefix) +
        theme.fg("accent", name) +
        theme.fg("text", part.slice(match[0].length));
    }
    const branch = i === parts.length - 1 ? "└─ " : "├─ ";
    const line = theme.fg("dim", branch) + label;
    return width === undefined
      ? line
      : truncateToWidth(line, Math.max(1, width), "…");
  });
}
