/** A Doc's name as a skill name: lowercase words joined by hyphens. */
export function skillNameFrom(title: string): string {
  const name = title
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/, "")
  return name || "skill"
}

/** What a Doc's last save made: its version and the hash of its content. */
export interface DocLastSave {
  versionId: string
  contentHash: string
}

/**
 * Whether a Doc was changed since a skill's live version, so saving the
 * skill would change what agents get. Content hashes compare where the live
 * version recorded one, so a save of the same content, such as another
 * library's Save of the same Doc, changes nothing; otherwise versions do.
 */
export function savedSinceLive(
  live: { generationId: string; contentHash?: string } | null | undefined,
  lastSave: DocLastSave | null | undefined
): boolean {
  if (!live || !lastSave) return false
  return live.contentHash
    ? lastSave.contentHash !== live.contentHash
    : lastSave.versionId !== live.generationId
}

/** A skill library: the Worktable's, a Space's, or an agent's. */
export type SkillLibraryRef =
  | { kind: "worktable" }
  | { kind: "space"; spaceId: string }
  | { kind: "agent"; participantId: string }

/** One key per library, to group and filter by, and in its address. */
export const libraryKey = (library: SkillLibraryRef) =>
  library.kind === "space"
    ? `space:${library.spaceId}`
    : library.kind === "agent"
      ? `agent:${library.participantId}`
      : "worktable"

/** What a search result shows of a Doc that is a Library skill. */
export interface SearchSkill {
  id: string
  library: SkillLibraryRef
  /** The Space's or agent's name; absent for the Worktable's library. */
  libraryName?: string
}
