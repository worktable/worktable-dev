/** What an agent may do in a Worktable, as `worktable_state` names it. */
export type WorktableAccess = "edit" | "read-reply" | "read-only" | "custom"

/** One Worktable the agent is a member of, as a host knows it. */
export interface WorktableEntry {
  handle: string
  name: string
  kind: "personal" | "team"
  access: WorktableAccess
  spaces: Array<{ id: string; name: string }>
  /** Where new work goes when nothing names a Worktable. At most one. */
  isDefault: boolean
  /** False when the last call to it failed or timed out. */
  available: boolean
}

export interface Directory {
  worktables: WorktableEntry[]
}

export function defaultWorktable(directory: Directory): WorktableEntry | undefined {
  return directory.worktables.find((worktable) => worktable.isDefault)
}

/**
 * Every Worktable in the order the router tries them one at a time: the
 * Default first, then by name.
 */
export function claimOrder(directory: Directory): string[] {
  return [...directory.worktables]
    .sort(
      (a, b) =>
        Number(b.isDefault) - Number(a.isDefault) ||
        a.name.localeCompare(b.name, "en", { sensitivity: "base" }) ||
        a.handle.localeCompare(b.handle)
    )
    .map((worktable) => worktable.handle)
}
