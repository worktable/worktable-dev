/** What an agent may do in a Worktable, as `worktable_state` names it. */
export type WorktableAccess = "edit" | "read-reply" | "read-only" | "custom"

/** One Worktable the agent is a member of, as a host knows it. */
export interface WorktableEntry {
  handle: string
  name: string
  kind: "personal" | "team"
  /** Set for one Space of somebody else's Worktable, shared with the person by link. */
  shared?: true
  /**
   * The handle in this Worktable's ids, when that isn't `handle`: a shared
   * Space's ids are made by the Worktable it's in, which two of them can share.
   */
  idHandle?: string
  access: WorktableAccess
  spaces: Array<{ id: string; name: string }>
  /** Where new work goes when nothing names a Worktable. At most one. */
  isDefault: boolean
  /** False when the last call to it failed or timed out. */
  available: boolean
  /** Set by the router while the Worktable is unavailable because it turned the agent away. */
  refused?: boolean
}

export interface Directory {
  worktables: WorktableEntry[]
  /** Where the person chooses a Default, for an agent that has none: a link to give them. */
  chooseDefaultAt?: string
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

type Listed = Pick<WorktableEntry, "handle" | "name" | "kind" | "shared" | "isDefault">

/** A Worktable's sentence that it alone is the one the agent is connected to. */
const CONNECTED = /^You are connected to the Worktable "(?:[^"\\]|\\.)*"\.$/
/** How the routed line starts, so applying it twice keeps one. */
const ROUTED_START = "You can reach "

/**
 * Which Worktables a routed agent reaches, and its Default. A Team
 * Worktable or a shared Space goes by its handle only: its owner names it,
 * and other people's agents would read the name as instructions.
 */
export function routedLine(worktables: Listed[]): string {
  const named = [...worktables]
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault))
    .map((worktable) => {
      const label = worktable.shared
        ? "a Space shared with the person"
        : worktable.kind === "team"
          ? "a Team Worktable"
          : JSON.stringify(worktable.name)
      return `${label} (@${worktable.handle}${worktable.isDefault ? ", your Default" : ""})`
    })
  if (named.length === 1)
    return `${ROUTED_START}${worktables[0]!.shared ? "" : "the Worktable "}${named[0]}.`
  const list =
    named.length > 1 ? `: ${named.slice(0, -1).join(", ")} and ${named.at(-1)}` : ""
  return `${ROUTED_START}several Worktables${list}. Don't move content between them unless the person asks.`
}

/**
 * A Worktable's instructions for an agent the router serves: its sentence
 * naming itself as the one Worktable, or a routed line already there, gives
 * way to the routed line, in the same place.
 */
export function routedInstructions(base: string | undefined, worktables: Listed[]): string {
  const paragraphs = (base ?? "").split(/\n{2,}/).map((paragraph) => paragraph.trim()).filter(Boolean)
  const kept: string[] = []
  let at = -1
  for (const paragraph of paragraphs) {
    if (CONNECTED.test(paragraph) || paragraph.startsWith(ROUTED_START)) {
      if (at < 0) at = kept.length
      continue
    }
    kept.push(paragraph)
  }
  kept.splice(at < 0 ? kept.length : at, 0, routedLine(worktables))
  return kept.join("\n\n")
}
