/** Space Home's tabs on a phone, as its address keeps them; Latest is plain. */
export interface SpaceTabSearch {
  tab?: "files" | "threads"
}

export function spaceTab(value: unknown): SpaceTabSearch {
  return value === "files" || value === "threads" ? { tab: value } : {}
}

/** What Space Home's address can ask for: a tab, and the Share dialog open. */
export function spaceSearch(
  search: Record<string, unknown>
): SpaceTabSearch & { share?: true } {
  return {
    ...spaceTab(search["tab"]),
    ...(search["share"] ? { share: true as const } : {}),
  }
}
