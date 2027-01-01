import { z } from "zod"
import type { DocumentSummary } from "./documents"
import type { ThreadQuestionSet } from "./thread-questions"

// ============================================================
// Workspace activity
// ============================================================
//
// An append-only history of what people and agents did: created and edited
// docs, comments, thread messages, record changes, pins, and lifetime changes.
// Home and Space Home show it beside their content; the Activity page lists it
// in full. Events name their actor and target; readers resolve current names.

export const ActivityActorSchema = z.object({
  kind: z.enum(["person", "agent", "system"]),
  /** Stable principal key, e.g. "local:owner" or "local-token:<id>". */
  id: z.string().min(1),
  /** Name when the event was recorded; readers may substitute a current one. */
  name: z.string().optional(),
})

export const ActivityActionSchema = z.enum([
  "doc.created",
  "doc.edited",
  "doc.archived",
  "doc.restored",
  "doc.moved",
  "doc.deleted",
  "doc.kept",
  "doc.madeTemporary",
  "doc.pinned",
  "doc.unpinned",
  "comment.created",
  "comment.replied",
  "comment.resolved",
  "thread.started",
  "thread.replied",
  "records.added",
  "records.updated",
  "records.removed",
  "records.archived",
  "records.restored",
  "collection.added",
  "collection.changed",
])

export const ActivityTargetSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("doc"),
    path: z.string().min(1),
    /**
     * The Doc's durable id, recorded on comment events, so its words go with
     * that Doc and never show for a new one at the same path.
     */
    documentId: z.string().optional(),
    title: z.string().optional(),
    formatId: z.string().optional(),
    /** The path names a folder of Docs, not one Doc. */
    folder: z.boolean().optional(),
    /** Set when read, never stored: nothing is at this path now. */
    missing: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal("thread"),
    threadId: z.string().min(1),
    title: z.string().optional(),
  }),
  z.object({
    kind: z.literal("collection"),
    collectionId: z.string().min(1),
    name: z.string().optional(),
  }),
])

export const ActivityEventSchema = z.object({
  id: z.string().min(1),
  at: z.string(),
  /** Null for Worktable-level threads that belong to no Space. */
  spaceId: z.string().nullable(),
  action: ActivityActionSchema,
  actor: ActivityActorSchema,
  target: ActivityTargetSchema,
  /** Short excerpt, such as the text of a comment or instruction. */
  quote: z.string().max(280).optional(),
  /** Comment events: whether the comment asks an agent to act. */
  category: z.enum(["comment", "instruction"]).optional(),
  /** Number of items the event covers, such as records added. */
  count: z.number().int().positive().optional(),
  /** Records events: the records it covers, up to the first 50. */
  records: z.array(z.string().min(1)).max(50).optional(),
  /** Records events: the calls that made it, so its changes can be found. */
  calls: z.array(z.string().min(1)).max(50).optional(),
  /** Records events that put changes back, and whose changes they were. */
  reverted: z.object({ of: ActivityActorSchema.optional() }).optional(),
  /**
   * A move: where it moved from and to. The target's own path follows later
   * moves, so the line can still open what moved.
   */
  from: z.string().optional(),
  to: z.string().optional(),
  /** A move between Spaces: the Space it came from, in the one it entered. */
  fromSpaceId: z.string().optional(),
  /** A move between Spaces: the Space it went to, in the one it left. */
  toSpaceId: z.string().optional(),
})

export type ActivityActor = z.infer<typeof ActivityActorSchema>
export type ActivityAction = z.infer<typeof ActivityActionSchema>
export type ActivityTarget = z.infer<typeof ActivityTargetSchema>
export type ActivityEvent = z.infer<typeof ActivityEventSchema>

/** One row as shown to people: consecutive repeats on a day are combined. */
export interface ActivityEntry extends ActivityEvent {
  /** How many recorded events this entry combines. */
  repeats: number
}

export interface ActivityPage {
  entries: ActivityEntry[]
  nextCursor: string | null
}

// ============================================================
// Pending: things waiting on the person using Worktable
// ============================================================

/** One change in an agent's proposals for the skill libraries. */
export interface PendingSkillChange {
  entryId: string
  /** The entry's revision; approving or discarding names it. */
  revision: number
  /** A skill proposed in one library and for removal from another moves. */
  change: "add" | "update" | "remove" | "move"
  skillName: string
  /** The Doc's title; absent when the Doc no longer opens. */
  skillTitle?: string
  /** When agents use it, as it would be. */
  description?: string
  libraryLabel: string
  /** Where a skill that moves is now; the same decision takes it out. */
  from?: { entryId: string; revision: number; libraryLabel: string }
  /** A move that changes what agents read, too. */
  edited?: true
  /** Why, in the agent's words. */
  reason?: string
  /** Only in Inbox history. */
  approved?: boolean
}

export type PendingItem =
  | {
      kind: "visitorComments" | "visitorCommentsPaused"
      id: string
      at: string
      spaceId: string
      documentId: string
      docPath: string
      docTitle?: string
      linkId: string
      linkLabel: string
      count: number
      reason?: "sharer" | "spike"
    }
  | {
      /** A thread that asks the reader, once however many messages ask. */
      kind: "threadRequest"
      guestReviews?: number
      id: string
      /** When it last asked. */
      at: string
      spaceId: string | null
      threadId: string
      threadTitle: string
      /** Number of open asks grouped under this thread. */
      count?: number
      /** The oldest message still waiting on the reader. */
      messageId: string
      from: ActivityActor
      excerpt: string
      /** The message `excerpt` begins, when it isn't the oldest. */
      excerptMessageId?: string
      /** What that message asks, when an agent asked it with choices. */
      question?: ThreadQuestionSet
      /** Only on a request returned by Inbox history. */
      outcome?: "answered" | "closed"
    }
  | {
      /** A comment sent to the reader. */
      kind: "commentRequest"
      id: string
      at: string
      spaceId: string
      annotationId: string
      docPath: string
      docTitle?: string
      from: ActivityActor
      excerpt: string
      /** Only on a request returned by Inbox history. */
      outcome?: "answered" | "closed"
    }
  | {
      /** A member's agent asking to join, for an owner or admin to approve. */
      kind: "agentJoinRequest"
      id: string
      /** When it asked. */
      at: string
      spaceId: null
      agentId: string
      agentName: string
      /** The member whose agent it is. */
      from: ActivityActor
    }
  | {
      /** Someone who opened a shared Space's link and waits to be let in. */
      kind: "spaceGuest"
      id: string
      /** When they asked. */
      at: string
      spaceId: string
      spaceName: string
      guestId: string
      guestName: string
      guestEmail?: string
      /** The question, for apps that don't know this kind. */
      title: string
    }
  | {
      /** No guest has been in a shared Space for a month: keep sharing it? */
      kind: "spaceQuiet"
      id: string
      at: string
      spaceId: string
      spaceName: string
      title: string
    }
  | {
      kind: "deliveryFailed"
      id: string
      at: string
      spaceId: string | null
      threadId: string
      threadTitle: string
      messageId?: string
      /** Whom it was for; sending it again or withdrawing it names them. */
      identityId?: string
      /** How the message begins. */
      excerpt?: string
      agentName: string
      /** The agent took it and went quiet: whether it ran is unknown. */
      unconfirmed?: true
    }
  | {
      /**
       * Everything one agent proposes for the skill libraries, for a person
       * who may approve it. The fields of a single change describe the first
       * of `changes`, for apps from before they came together.
       */
      kind: "skillProposal"
      id: string
      /** Absent from a server that lists each change by itself. */
      changes?: PendingSkillChange[]
      /** The agent's participant. */
      agentId?: string
      /** Only on a request returned by Inbox history. */
      outcome?: "answered" | "closed"
      at: string
      /** Which library: the Worktable's, a Space's or an agent's own. */
      library: "worktable" | "space" | "agent"
      /** The library's Space; null for the Worktable's library and agents' own. */
      spaceId: string | null
      entryId: string
      /** The entry's revision; approving or discarding names it. */
      revision: number
      skillName: string
      /** The Doc's title, which people know the skill by; absent when the Doc no longer opens. */
      skillTitle?: string
      libraryLabel: string
      agentName: string
      change: "add" | "update" | "remove"
    }

export interface PendingResult {
  /** Everything that waits, newest first, with skill proposals last. */
  items: PendingItem[]
  /** How many items wait in all. */
  total: number
}

// ============================================================
// Home: the newest work, and where it happened
// ============================================================

/** One doc a run of work touched. */
export interface HomeRunDoc {
  path: string
  title: string
  formatId: string
  at: string
  /** Created in this run; otherwise edited. */
  created: boolean
}

/** One sitting by one person or agent in one Space, newest doc first. */
export interface HomeRun {
  id: string
  actor: ActivityActor
  spaceId: string
  /** When the run last touched a doc. */
  at: string
  docs: HomeRunDoc[]
  /** Docs the run touched beyond the ones listed. */
  more: number
}

/** The last two weeks of a Space, or of a top-level folder in one Space. */
export interface HomePlace {
  /** The Space's id; in one Space, the folder's name in its path. */
  id: string
  /** Docs touched on each of the last 14 days, oldest first; the last is today. */
  days: number[]
  /** Who touched them on each of those days, most recent first. */
  who: ActivityActor[][]
  /** Who worked there, most recent first. */
  actors: ActivityActor[]
  lastAt: string
  /** The newest sittings there, each listing only the docs in this place. */
  runs: HomeRun[]
}

/** Who last changed each doc in one Space, where its history says. */
export interface HomeEditors {
  actors: ActivityActor[]
  /** By doc path, an index into `actors`. */
  byPath: Record<string, number>
}

/** A doc one person pinned to their own Home. */
export const HomePinRefSchema = z.object({
  spaceId: z.string().min(1).max(200),
  path: z.string().min(1).max(4096),
})
export type HomePinRef = z.infer<typeof HomePinRefSchema>

export interface HomePin extends HomePinRef {
  status: "active" | "archived" | "missing"
  title?: string
  formatId?: string
  /** The content revision, which addresses a page's preview. */
  revision?: string
  /** For an item with a picture, the version its picture is of. */
  picture?: string
  /** When the doc last changed. */
  updatedAt?: string
}

export interface HomeFeed {
  runs: HomeRun[]
  places: HomePlace[]
  /** In one Space: who last changed each of its docs. */
  editors?: HomeEditors
  /** The reader's own Home pins; absent in one Space, and for agents. */
  pins?: HomePin[]
  /** Across Spaces: temporary docs, soonest to archive first. */
  temporary?: Array<{
    spaceId: string
    spaceName: string
    document: DocumentSummary
  }>
}
