import type { ActivityActor, PendingItem } from "@worktable/types"

// What an Inbox item says, on every screen. The phone app says the same, from
// here.

/** An item in the words every list and screen uses for it. */
export interface ItemWords {
  /** Who it is from, where someone asked. */
  actor?: ActivityActor
  who: string
  /** The thread, Doc or library it belongs to. */
  place?: string
  /** What is asked, or what happened. */
  title: string
  /** What opening it opens. */
  opens: string
}

const PROPOSED = { add: "Add", update: "Update", remove: "Remove" } as const

export function itemWords(
  item: PendingItem,
  nameOf: (actor: ActivityActor) => string
): ItemWords {
  switch (item.kind) {
    case "threadRequest":
      return {
        actor: item.from,
        who: nameOf(item.from),
        place: item.threadTitle,
        title: item.guestReviews
          ? "A reply needs your review"
          : (item.question?.questions[0]!.question ??
            (item.excerpt || item.threadTitle)),
        opens: "Open Thread",
      }
    case "commentRequest":
      return {
        actor: item.from,
        who: nameOf(item.from),
        place: item.docTitle ?? item.docPath,
        title: item.excerpt || "Comment",
        opens: "Open Comment",
      }
    case "deliveryFailed":
      return {
        who: item.agentName,
        place: item.threadTitle,
        title: item.unconfirmed
          ? `No reply from ${item.agentName}`
          : `Not delivered to ${item.agentName}`,
        opens: "Open Thread",
      }
    case "visitorComments":
      return {
        who: item.linkLabel || "Untitled link",
        place: item.docTitle ?? item.docPath,
        title: `${item.count} visitor comment${item.count === 1 ? "" : "s"}`,
        opens: "Open Comments",
      }
    case "visitorCommentsPaused":
      return {
        who: item.linkLabel || "Untitled link",
        title: "Comments paused",
        opens: "Open Comments",
      }
    case "agentJoinRequest":
      return {
        actor: item.from,
        who: nameOf(item.from),
        title: `Add ${item.agentName}?`,
        opens: "Review Agent",
      }
    case "skillProposal":
      return {
        who: item.agentName,
        place: item.libraryLabel,
        title: `${PROPOSED[item.change]} ${item.skillTitle ?? item.skillName}?`,
        opens: "Review Skill",
      }
  }
}

/** Someone wrote to the reader, so it can be answered or let go right here. */
export function answeredHere(
  item: PendingItem
): item is Extract<PendingItem, { kind: "threadRequest" | "commentRequest" }> {
  return (
    (item.kind === "threadRequest" && !item.guestReviews) ||
    item.kind === "commentRequest"
  )
}
