import type { SkillLibraryRef } from "./skills"

/** One key per library, to group and filter by, and in its address. */
export const libraryKey = (library: SkillLibraryRef) =>
  library.kind === "space"
    ? `space:${library.spaceId}`
    : library.kind === "agent"
      ? `agent:${library.participantId}`
      : "worktable"
