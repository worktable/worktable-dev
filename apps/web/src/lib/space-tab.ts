/** Space Home's tabs on a phone, as its address keeps them; Latest is plain. */
export interface SpaceTabSearch {
  tab?: "files" | "threads"
}

export function spaceTab(value: unknown): SpaceTabSearch {
  return value === "files" || value === "threads" ? { tab: value } : {}
}
