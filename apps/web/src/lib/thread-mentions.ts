import {
  replaceThreadMention,
  threadBodyMentionsIdentity,
  type ParticipantRef,
  type ThreadMentionQuery,
} from "@worktable/types"

export { threadMentionQuery, type ThreadMentionQuery } from "@worktable/types"

export interface ThreadMentionTarget {
  id: string
  name: string
  description?: string
  /** Whose picture the list shows. */
  participant?: ParticipantRef
}

export function insertThreadMention(
  value: string,
  mention: ThreadMentionQuery,
  target: ThreadMentionTarget
): { value: string; cursor: number } {
  return replaceThreadMention(value, mention, "@" + target.name)
}

export function retainedThreadMentionIds(
  value: string,
  selectedIds: string[],
  targets: ThreadMentionTarget[]
): string[] {
  const selected = new Set(selectedIds)
  return targets.flatMap((target) => {
    if (!selected.has(target.id)) return []
    return threadBodyMentionsIdentity(value, target.name) ? [target.id] : []
  })
}
