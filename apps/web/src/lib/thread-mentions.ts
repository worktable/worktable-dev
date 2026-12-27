import {
  THREAD_IDENTITY_NAME_MAX_LENGTH,
  threadBodyMentionsIdentity,
  type ParticipantRef,
} from "@worktable/types"

export interface ThreadMentionTarget {
  id: string
  name: string
  description?: string
  /** Whose picture the list shows. */
  participant?: ParticipantRef
}

export interface ThreadMentionQuery {
  start: number
  end: number
  query: string
}

const THREAD_MENTION_QUERY_PATTERN = new RegExp(
  `(?:^|[^\\p{L}\\p{N}_@])@([^\\n@]{0,${THREAD_IDENTITY_NAME_MAX_LENGTH}})$`,
  "u"
)

export function threadMentionQuery(
  value: string,
  cursor: number
): ThreadMentionQuery | undefined {
  const prefix = value.slice(0, cursor)
  const match = THREAD_MENTION_QUERY_PATTERN.exec(prefix)
  if (!match) return undefined
  const query = match[1] ?? ""
  return {
    start: cursor - query.length - 1,
    end: cursor,
    query: query.trimStart(),
  }
}

export function insertThreadMention(
  value: string,
  mention: ThreadMentionQuery,
  target: ThreadMentionTarget
): { value: string; cursor: number } {
  const suffix = value.slice(mention.end)
  const token = `@${target.name}${/^\s/u.test(suffix) ? "" : " "}`
  return {
    value: `${value.slice(0, mention.start)}${token}${suffix}`,
    cursor: mention.start + token.length,
  }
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
