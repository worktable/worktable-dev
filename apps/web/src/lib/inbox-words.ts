import type {
  ActivityActor,
  PendingItem,
  PendingSkillChange,
  ThreadQuestion,
  ThreadQuestionSet,
} from "@worktable/types"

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

type SkillItem = Extract<PendingItem, { kind: "skillProposal" }>

/** What an agent proposes; an older server lists each change by itself. */
export function skillChanges(item: SkillItem): PendingSkillChange[] {
  return item.changes ?? [item]
}

const KINDS = [
  ["add", "new", "Add"],
  ["update", "updated", "Update"],
  ["move", "moved", "Move"],
  ["remove", "removed", "Remove"],
] as const

/** What a mix of changes comes to, such as "1 new, 8 moved". */
export function skillTally(item: PendingItem): string | undefined {
  if (item.kind !== "skillProposal") return
  const counts = KINDS.flatMap(([kind, word]) => {
    const count = skillChanges(item).filter(
      ({ change }) => change === kind
    ).length
    return count ? [`${count} ${word}`] : []
  })
  return counts.length > 1 ? counts.join(", ") : undefined
}

function skillQuestion(item: SkillItem): string {
  const changes = skillChanges(item)
  const { change, skillTitle, skillName, libraryLabel } = changes[0]!
  if (changes.length > 1) {
    const verb = changes.every((other) => other.change === change)
      ? KINDS.find(([kind]) => kind === change)?.[2]
      : undefined
    return verb
      ? `${verb} ${changes.length} skills?`
      : `Approve ${changes.length} skill changes?`
  }
  const skill = skillTitle ?? skillName
  switch (change) {
    case "add":
      return `Add ${skill} to ${libraryLabel}?`
    case "move":
      return `Move ${skill} to ${libraryLabel}?`
    case "remove":
      return `Remove ${skill} from ${libraryLabel}?`
    case "update":
      return `Update ${skill}?`
  }
}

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
        title:
          item.question?.questions[0]!.question ??
          (item.excerpt || item.threadTitle),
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
        place: item.docTitle ?? item.docPath,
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
    case "spaceGuest":
      return {
        actor: {
          kind: "person",
          id: `guest:${item.guestId}`,
          name: item.guestName,
        },
        who: item.guestName,
        place: item.spaceName,
        title: `Let ${item.guestName} in?`,
        opens: "Open Space",
      }
    case "spaceQuiet":
      return {
        who: item.spaceName,
        title: `Keep sharing ${item.spaceName}?`,
        opens: "Open Space",
      }
    case "skillProposal":
      return {
        ...(item.agentId
          ? { actor: { kind: "agent", id: item.agentId, name: item.agentName } }
          : {}),
        who: item.agentName,
        place: "Library",
        title: skillQuestion(item),
        opens: "Open Library",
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

/** What opens an item over the Doc it was read in, in one word. */
export function itemVerb(item: { kind?: string; question?: object }): string {
  if (item.question) return "Answer"
  return !item.kind ||
    ["threadRequest", "commentRequest", "visitorComments"].includes(item.kind)
    ? "Reply"
    : "Review"
}

/** What a row says there is besides the question. */
export function questionExtras(
  set: ThreadQuestionSet
): { kind: "questions" | "doc" | "files"; text: string } | undefined {
  const [{ link, files = [] }, ...rest] = set.questions as [
    ThreadQuestion,
    ...ThreadQuestion[],
  ]
  if (rest.length)
    return { kind: "questions", text: `${set.questions.length} questions` }
  if (link) return { kind: "doc", text: link.title }
  if (files.length)
    return {
      kind: "files",
      text: files.length === 1 ? files[0]!.title : `${files.length} files`,
    }
}
