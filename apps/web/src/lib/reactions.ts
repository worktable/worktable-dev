import type { Reaction } from "@worktable/types"

/** One emoji on a message, with who put it there. */
export interface ReactionGroup {
  emoji: string
  names: string[]
  mine: boolean
}

/** A message's reactions by emoji, in the order each emoji first came. */
export function groupReactions(
  reactions: readonly Reaction[] | undefined,
  selfId: string | undefined
): ReactionGroup[] {
  const groups = new Map<string, ReactionGroup>()
  for (const reaction of reactions ?? []) {
    const mine = reaction.by === selfId
    const group = groups.get(reaction.emoji) ?? {
      emoji: reaction.emoji,
      names: [],
      mine: false,
    }
    group.names.push(mine ? "You" : reaction.name)
    group.mine ||= mine
    groups.set(reaction.emoji, group)
  }
  return [...groups.values()]
}

/** The reactions after the viewer adds or takes away one, shown before the server answers. */
export function withOwnReaction(
  reactions: readonly Reaction[] | undefined,
  self: { id: string; name: string; kind: "human" | "agent" },
  emoji: string,
  remove: boolean
): Reaction[] | undefined {
  const others = (reactions ?? []).filter(
    (reaction) => !(reaction.by === self.id && reaction.emoji === emoji)
  )
  const next = remove
    ? others
    : [
        ...others,
        {
          emoji,
          by: self.id,
          kind: self.kind,
          name: self.name,
          at: new Date().toISOString(),
        },
      ]
  return next.length ? next : undefined
}
