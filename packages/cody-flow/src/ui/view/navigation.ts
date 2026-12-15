import { matchesKey } from "@earendil-works/pi-tui";

/** A movement in the active workflow tab. */
export type Direction = "left" | "down" | "up" | "right";

/** Maps unmodified Vim motion keys and their arrow-key equivalents. */
export function directionForKey(data: string): Direction | undefined {
  for (const [vim, direction] of [
    ["h", "left"],
    ["j", "down"],
    ["k", "up"],
    ["l", "right"],
  ] as const) {
    if (matchesKey(data, vim) || matchesKey(data, direction)) return direction;
  }
  return undefined;
}
