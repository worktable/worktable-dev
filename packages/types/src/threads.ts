import { z } from "zod"
import {
  THREAD_LIFETIME_STATES,
  THREAD_TITLE_MAX_LENGTH,
  type ThreadLifetimeChoice,
} from "./constants"
import { ReactionSchema } from "./reactions"

export const THREAD_IDENTITY_NAME_MAX_LENGTH = 120
export const ThreadTitleSchema = z
  .string()
  .trim()
  .min(1)
  .max(THREAD_TITLE_MAX_LENGTH)
  .refine(
    (title) => !/[\r\n]/.test(title),
    "A thread title must be a single line"
  )

export const ParticipantKindSchema = z.enum(["human", "agent", "system"])
export const ThreadLocationSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("worktable") }),
  z.object({
    kind: z.literal("space"),
    spaceId: z.string().min(1),
  }),
])
export const ThreadMessageIdSchema = z
  .string()
  .regex(/^msg_[A-Za-z0-9_-]{12,}$/)

export const ThreadLifetimeStateSchema = z.enum(THREAD_LIFETIME_STATES)
export const ConversationIdentityIdSchema = z
  .string()
  .regex(/^idt_[A-Za-z0-9_-]{12,}$/)

export function threadBodyMentionsIdentity(
  body: string,
  identityName: string
): boolean {
  const escapedName = identityName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  return new RegExp(
    `(^|[^\\p{L}\\p{N}_@])@${escapedName}(?=$|[^\\p{L}\\p{N}_])`,
    "iu"
  ).test(body)
}

export const ParticipantRefSchema = z.object({
  id: z.string().regex(/^ptc_[A-Za-z0-9_-]{12,}$/),
  kind: ParticipantKindSchema,
  name: z.string().trim().min(1).max(THREAD_IDENTITY_NAME_MAX_LENGTH),
  identityFingerprint: z
    .string()
    .regex(/^pid_[A-Za-z0-9_-]{43}$/)
    .optional(),
})

export const LegacyThreadMessageSchema = z.object({
  id: ThreadMessageIdSchema,
  sequence: z.number().int().positive(),
  authorId: z.string().regex(/^ptc_[A-Za-z0-9_-]{12,}$/),
  recipientIds: z
    .array(z.string().regex(/^ptc_[A-Za-z0-9_-]{12,}$/))
    .min(1)
    .max(1),
  body: z.string().min(1).max(100_000),
  inReplyTo: ThreadMessageIdSchema.optional(),
  expectsReply: z.boolean(),
  idempotencyKey: z.string().trim().min(1).max(200),
  createdAt: z.string(),
})
/** @deprecated V1/V2 compatibility schema. */
export const ThreadMessageSchema = LegacyThreadMessageSchema

export const ThreadMemberSchema = ParticipantRefSchema.extend({
  addedAt: z.string(),
})

export const ConversationIdentitySchema = z
  .object({
    id: ConversationIdentityIdSchema,
    memberId: z.string().regex(/^ptc_[A-Za-z0-9_-]{12,}$/),
    name: z.string().trim().min(1).max(THREAD_IDENTITY_NAME_MAX_LENGTH),
    default: z.boolean(),
    status: z.enum(["active", "inactive"]),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .strict()

export const ThreadResponseRequestSchema = z
  .object({
    identityId: ConversationIdentityIdSchema,
    status: z.enum(["open", "responded", "withdrawn"]),
    respondedBy: ThreadMessageIdSchema.optional(),
    resolvedAt: z.string().optional(),
  })
  .strict()
  .superRefine((request, ctx) => {
    if (request.status === "responded" && !request.respondedBy) {
      ctx.addIssue({
        code: "custom",
        path: ["respondedBy"],
        message: "Responded requests must reference the response message",
      })
    }
    if (request.status !== "responded" && request.respondedBy) {
      ctx.addIssue({
        code: "custom",
        path: ["respondedBy"],
        message: "Only responded requests may reference a response message",
      })
    }
    if (request.status === "open" && request.resolvedAt) {
      ctx.addIssue({
        code: "custom",
        path: ["resolvedAt"],
        message: "Open requests cannot have a resolution timestamp",
      })
    }
    if (request.status !== "open" && !request.resolvedAt) {
      ctx.addIssue({
        code: "custom",
        path: ["resolvedAt"],
        message: "Resolved requests must record when they were resolved",
      })
    }
  })

export const ThreadMessageV3Schema = z
  .object({
    id: ThreadMessageIdSchema,
    sequence: z.number().int().positive(),
    authorIdentityId: ConversationIdentityIdSchema,
    authorMemberId: z.string().regex(/^ptc_[A-Za-z0-9_-]{12,}$/),
    notifyIdentityIds: z.array(ConversationIdentityIdSchema).max(100),
    responseRequest: ThreadResponseRequestSchema.optional(),
    guestDelivery: z
      .object({
        guestId: z.string(),
        format: z.literal("plain").optional(),
        name: z.string(),
        questionIds: z.array(z.string()),
        reviewer: z.string().nullable(),
      })
      .optional(),
    creationIntent: z
      .object({
        notifyIdentityIds: z.array(ConversationIdentityIdSchema).max(100),
        responseIdentityId: ConversationIdentityIdSchema.nullable(),
      })
      .strict()
      .optional(),
    body: z.string().min(1).max(100_000),
    inReplyTo: ThreadMessageIdSchema.optional(),
    idempotencyKey: z.string().trim().min(1).max(200),
    createdAt: z.string(),
    /** Emoji people and agents put on it. Each is by a thread member. */
    reactions: z.array(ReactionSchema).optional(),
    /**
     * The earlier message this one answers, and its author, who is told of
     * the reply. Set when the message was written; absent when it asks that
     * author already, or answers nobody else.
     */
    answers: z
      .object({
        messageId: ThreadMessageIdSchema,
        identityId: ConversationIdentityIdSchema,
      })
      .strict()
      .optional(),
  })
  .strict()

const ThreadContentSchema = z.object({
  type: z.literal("worktable.thread"),
  id: z.string().regex(/^thr_[A-Za-z0-9_-]{12,}$/),
  title: z.string().min(1).max(160),
  participants: z
    .array(ParticipantRefSchema)
    .min(2)
    .refine(
      (participants) =>
        new Set(participants.map((participant) => participant.id)).size ===
        participants.length,
      "Thread participants must have unique IDs"
    ),
  revision: z.number().int().positive(),
  messages: z.array(LegacyThreadMessageSchema).min(1),
  createdAt: z.string(),
  updatedAt: z.string(),
})

export const ThreadV1Schema = ThreadContentSchema.extend({
  version: z.literal(1),
  spaceId: z.string().min(1),
})
  // V1 has historically been an additive portable envelope. Preserve fields
  // written by file-aware tools while still rejecting the V2 discriminator.
  .passthrough()
  .superRefine((thread, ctx) => {
    if ("location" in thread) {
      ctx.addIssue({
        code: "custom",
        path: ["location"],
        message: "V1 threads cannot declare a V2 location",
      })
    }
  })

export const ThreadV2Schema = ThreadContentSchema.extend({
  version: z.literal(2),
  location: ThreadLocationSchema,
}).strict()

export const ThreadV3Schema = z
  .object({
    type: z.literal("worktable.thread"),
    version: z.literal(3),
    id: z.string().regex(/^thr_[A-Za-z0-9_-]{12,}$/),
    location: ThreadLocationSchema,
    /** @deprecated Retained only to preserve V1 Space integration keys. */
    spaceId: z.string().min(1).optional(),
    title: z.string().min(1).max(160),
    /** Append-only conversation roster for attribution and discovery, never authorization. */
    members: z.array(ThreadMemberSchema).min(1),
    identities: z.array(ConversationIdentitySchema).min(1),
    revision: z.number().int().positive(),
    messages: z.array(ThreadMessageV3Schema).min(1),
    // The inviter's scoped turns, keyed by message id. An invitation id
    // identifies an audience, never an access grant. The guest store pins
    // the versions it actually published.
    guestAudience: z.record(z.string(), z.string()).optional(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  // V1 portable threads allowed file-aware tools to add top-level metadata.
  // Keep V3 additive at that same envelope boundary so a migration followed
  // by an ordinary Worktable mutation does not discard another tool's data.
  .passthrough()
  .superRefine((thread, ctx) => {
    if (
      thread.spaceId &&
      (thread.location.kind !== "space" ||
        thread.location.spaceId !== thread.spaceId)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["spaceId"],
        message: "A legacy Space ID must match the thread location",
      })
    }
    const members = new Map(thread.members.map((member) => [member.id, member]))
    if (members.size !== thread.members.length) {
      ctx.addIssue({
        code: "custom",
        path: ["members"],
        message: "Thread members must have unique IDs",
      })
    }

    const identities = new Map(
      thread.identities.map((identity) => [identity.id, identity])
    )
    if (identities.size !== thread.identities.length) {
      ctx.addIssue({
        code: "custom",
        path: ["identities"],
        message: "Conversation identities must have unique IDs",
      })
    }
    const activeIdentityNames = new Map<string, number>()
    for (const [index, identity] of thread.identities.entries()) {
      if (!members.has(identity.memberId)) {
        ctx.addIssue({
          code: "custom",
          path: ["identities", index, "memberId"],
          message: "Conversation identities must belong to a thread member",
        })
      }
      if (identity.status === "active") {
        const matchingName = [...activeIdentityNames.keys()].find(
          (name) =>
            name.localeCompare(identity.name, undefined, {
              sensitivity: "accent",
            }) === 0
        )
        if (matchingName !== undefined) {
          ctx.addIssue({
            code: "custom",
            path: ["identities", index, "name"],
            message: "Active conversation identities must have unique names",
          })
        } else {
          activeIdentityNames.set(identity.name, index)
        }
      }
    }
    for (const [memberIndex, member] of thread.members.entries()) {
      const defaults = thread.identities.filter(
        (identity) => identity.memberId === member.id && identity.default
      )
      if (defaults.length !== 1) {
        ctx.addIssue({
          code: "custom",
          path: ["members", memberIndex],
          message:
            "Every thread member must have one default conversation identity",
        })
      }
    }

    const messageIndexes = new Map(
      thread.messages.map((message, index) => [message.id, index])
    )
    if (messageIndexes.size !== thread.messages.length) {
      ctx.addIssue({
        code: "custom",
        path: ["messages"],
        message: "Thread message IDs must be unique",
      })
    }
    thread.messages.forEach((message, index) => {
      if (message.sequence !== index + 1) {
        ctx.addIssue({
          code: "custom",
          path: ["messages", index, "sequence"],
          message: "Thread message sequences must be ordered and contiguous",
        })
      }
      const authorIdentity = identities.get(message.authorIdentityId)
      if (!authorIdentity) {
        ctx.addIssue({
          code: "custom",
          path: ["messages", index, "authorIdentityId"],
          message: "Thread message authors must be conversation identities",
        })
      } else if (authorIdentity.memberId !== message.authorMemberId) {
        ctx.addIssue({
          code: "custom",
          path: ["messages", index, "authorMemberId"],
          message:
            "Message member provenance must match its conversation identity",
        })
      }
      const attentionTargets = [
        ...message.notifyIdentityIds,
        ...(message.responseRequest
          ? [message.responseRequest.identityId]
          : []),
        ...(message.creationIntent?.notifyIdentityIds ?? []),
        ...(message.creationIntent?.responseIdentityId
          ? [message.creationIntent.responseIdentityId]
          : []),
      ]
      if (
        new Set(message.notifyIdentityIds).size !==
        message.notifyIdentityIds.length
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["messages", index, "notifyIdentityIds"],
          message: "A message cannot notify one identity more than once",
        })
      }
      if (
        message.creationIntent &&
        new Set(message.creationIntent.notifyIdentityIds).size !==
          message.creationIntent.notifyIdentityIds.length
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["messages", index, "creationIntent", "notifyIdentityIds"],
          message:
            "A message creation intent cannot notify one identity more than once",
        })
      }
      if (
        message.creationIntent?.responseIdentityId &&
        message.creationIntent.notifyIdentityIds.includes(
          message.creationIntent.responseIdentityId
        )
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["messages", index, "creationIntent"],
          message:
            "A message creation intent cannot both notify and assign one identity",
        })
      }
      for (const [
        notifyIndex,
        identityId,
      ] of message.notifyIdentityIds.entries()) {
        if (message.responseRequest?.identityId === identityId) {
          ctx.addIssue({
            code: "custom",
            path: ["messages", index, "notifyIdentityIds", notifyIndex],
            message: "An assignment already directs attention to its identity",
          })
        }
      }
      for (const identityId of attentionTargets) {
        if (!identities.has(identityId)) {
          ctx.addIssue({
            code: "custom",
            path: ["messages", index],
            message:
              "Message attention targets must be conversation identities",
          })
        }
      }
      for (const [reactionIndex, reaction] of (
        message.reactions ?? []
      ).entries()) {
        if (!members.has(reaction.by)) {
          ctx.addIssue({
            code: "custom",
            path: ["messages", index, "reactions", reactionIndex, "by"],
            message: "Reactions must be by thread members",
          })
        }
      }
      if (message.answers) {
        const answeredIndex = messageIndexes.get(message.answers.messageId)
        if (
          answeredIndex === undefined ||
          answeredIndex >= index ||
          thread.messages[answeredIndex]!.authorIdentityId !==
            message.answers.identityId
        ) {
          ctx.addIssue({
            code: "custom",
            path: ["messages", index, "answers"],
            message:
              "A reply must answer an earlier message, told to its author",
          })
        }
      }
      if (message.inReplyTo) {
        const targetIndex = messageIndexes.get(message.inReplyTo)
        if (targetIndex === undefined || targetIndex >= index) {
          ctx.addIssue({
            code: "custom",
            path: ["messages", index, "inReplyTo"],
            message:
              "Thread replies must target an earlier message in the same thread",
          })
        }
      }
      const request = message.responseRequest
      if (request?.respondedBy) {
        const responseIndex = messageIndexes.get(request.respondedBy)
        const response =
          responseIndex === undefined
            ? undefined
            : thread.messages[responseIndex]
        if (
          responseIndex === undefined ||
          responseIndex <= index ||
          response?.authorIdentityId !== request.identityId ||
          response.inReplyTo !== message.id
        ) {
          ctx.addIssue({
            code: "custom",
            path: ["messages", index, "responseRequest", "respondedBy"],
            message:
              "An assignment must be resolved by a later reply from its identity",
          })
        }
      }
    })
  })

export const ThreadSchema = z
  .union([ThreadV1Schema, ThreadV2Schema])
  .superRefine((thread, ctx) => {
    const participantIds = new Set(
      thread.participants.map((participant) => participant.id)
    )
    const messageIds = new Set<string>()
    thread.messages.forEach((message, index) => {
      if (message.sequence !== index + 1) {
        ctx.addIssue({
          code: "custom",
          path: ["messages", index, "sequence"],
          message: "Thread message sequences must be ordered and contiguous",
        })
      }
      if (messageIds.has(message.id)) {
        ctx.addIssue({
          code: "custom",
          path: ["messages", index, "id"],
          message: "Thread message IDs must be unique",
        })
      }
      messageIds.add(message.id)
      if (!participantIds.has(message.authorId)) {
        ctx.addIssue({
          code: "custom",
          path: ["messages", index, "authorId"],
          message: "Thread message authors must be thread participants",
        })
      }
      message.recipientIds.forEach((recipientId, recipientIndex) => {
        if (!participantIds.has(recipientId)) {
          ctx.addIssue({
            code: "custom",
            path: ["messages", index, "recipientIds", recipientIndex],
            message: "Thread message recipients must be thread participants",
          })
        }
        if (recipientId === message.authorId) {
          ctx.addIssue({
            code: "custom",
            path: ["messages", index, "recipientIds", recipientIndex],
            message: "Thread messages cannot be addressed to their author",
          })
        }
      })
      if (message.inReplyTo) {
        const replyTargetIndex = thread.messages.findIndex(
          (candidate) => candidate.id === message.inReplyTo
        )
        if (replyTargetIndex < 0 || replyTargetIndex >= index) {
          ctx.addIssue({
            code: "custom",
            path: ["messages", index, "inReplyTo"],
            message:
              "Thread replies must target an earlier message in the same thread",
          })
        }
      }
    })
  })

export const PortableThreadSchema = z.union([ThreadSchema, ThreadV3Schema])

export const ThreadDeliveryStateSchema = z.enum([
  "queued",
  "working",
  "receiving",
  "replied",
  "failed",
])

export const ThreadActivitySchema = z.object({
  messageId: ThreadMessageIdSchema,
  participantId: z.string().regex(/^ptc_[A-Za-z0-9_-]{12,}$/),
  identityId: ConversationIdentityIdSchema.optional(),
  state: ThreadDeliveryStateSchema,
  revision: z.number().int().nonnegative(),
  attempts: z.number().int().nonnegative(),
  receivedCharacters: z.number().int().nonnegative().optional(),
  updatedAt: z.string(),
  error: z
    .object({
      code: z.string(),
      message: z.string(),
      retryable: z.boolean(),
    })
    .optional(),
})

export type ParticipantKind = z.infer<typeof ParticipantKindSchema>
export type ParticipantRef = z.infer<typeof ParticipantRefSchema>
export type LegacyThreadMessage = z.infer<typeof LegacyThreadMessageSchema>
export type ThreadMember = z.infer<typeof ThreadMemberSchema>
export type ConversationIdentity = z.infer<typeof ConversationIdentitySchema>
export type ThreadResponseRequest = z.infer<typeof ThreadResponseRequestSchema>

/** What one message asks of one conversation identity. */
export type ThreadAsk = ThreadResponseRequest

/** An ask a person's @mention made, and how it ended. */
export type ThreadMentionAsk = ThreadAsk & { messageId: string }

/**
 * The asks people's @mentions made, kept at the thread's top level, which
 * every V3 reader keeps as it is. Mentions from before they asked, and every
 * agent's, are not there: those only tell. Kept out of the schema, so no
 * listed result changes shape.
 */
export const MENTION_ASKS_KEY = "mentionAsks"

const ThreadMentionAskSchema = z
  .object({
    messageId: z.string(),
    identityId: z.string(),
    status: z.enum(["open", "responded", "withdrawn"]),
    respondedBy: z.string().optional(),
    resolvedAt: z.string().optional(),
  })
  .strict()

/** A thread's mention-asks; none when it has no readable list. */
export function threadMentionAsks(thread: object): ThreadMentionAsk[] {
  const parsed = z
    .array(ThreadMentionAskSchema)
    .safeParse((thread as Record<string, unknown>)[MENTION_ASKS_KEY])
  return parsed.success ? parsed.data : []
}

/**
 * The messages people wrote to the room for every agent there to read, kept
 * at the thread's top level like mention-asks: the newest ROOM_MESSAGES_KEPT.
 * Messages from before this was kept are not there, so they tell nobody.
 */
export const ROOM_MESSAGES_KEY = "roomMessages"
export const ROOM_MESSAGES_KEPT = 100

/** Kept outside the versioned schema so older readers preserve the control. */
export const THREAD_AGENTS_KEY = "agentReplies"
const ThreadAgentRepliesSchema = z.object({
  stopped: z.boolean(),
  by: z.string(),
  at: z.string(),
  through: z.number().int().nonnegative(),
})

export function threadAgentReplies(thread: object) {
  const parsed = ThreadAgentRepliesSchema.safeParse(
    (thread as Record<string, unknown>)[THREAD_AGENTS_KEY]
  )
  return parsed.success ? parsed.data : undefined
}

/**
 * The messages a person wrote in the app, not an agent or a connected app
 * signed in as them: only their words are quoted to an agent unasked. Kept
 * at the thread's top level like mention-asks, the newest PERSON_WORDS_KEPT.
 * A message with no record, older or dropped, is never quoted unasked.
 */
export const PERSON_WORDS_KEY = "personWords"
export const PERSON_WORDS_KEPT = 200

/**
 * Where development builds kept the same, for messages to the room only.
 * Still read; no longer written.
 */
export const ROOM_PERSON_WORDS_KEY = "roomPersonWords"

/** A thread's messages a person wrote in the app, by id. */
export function threadPersonWords(thread: object): string[] {
  const record = thread as Record<string, unknown>
  const ids = (key: string) => {
    const parsed = z.array(z.string()).safeParse(record[key])
    return parsed.success ? parsed.data : []
  }
  return [...ids(ROOM_PERSON_WORDS_KEY), ...ids(PERSON_WORDS_KEY)]
}

/** A thread's messages to the room, by id; none when it has no readable list. */
export function threadRoomMessages(thread: object): string[] {
  const parsed = z
    .array(z.string())
    .safeParse((thread as Record<string, unknown>)[ROOM_MESSAGES_KEY])
  return parsed.success ? parsed.data : []
}

/**
 * Assignments a reply answered as part of its turn, beside the one it names:
 * a reply under a turn's lease answers every ask the turn handed its
 * identity. Kept at the thread's top level like mention-asks, so the
 * assignment itself is unchanged and an older Worktable shows it open.
 */
export const TURN_ANSWERS_KEY = "turnAnswers"

const ThreadTurnAnswerSchema = z
  .object({
    messageId: z.string(),
    identityId: z.string(),
    respondedBy: z.string(),
    resolvedAt: z.string(),
  })
  .strict()

export type ThreadTurnAnswer = z.infer<typeof ThreadTurnAnswerSchema>

/** A thread's turn answers; none when it has no readable list. */
export function threadTurnAnswers(thread: object): ThreadTurnAnswer[] {
  const parsed = z
    .array(ThreadTurnAnswerSchema)
    .safeParse((thread as Record<string, unknown>)[TURN_ANSWERS_KEY])
  return parsed.success ? parsed.data : []
}

// Read once per thread as it stands: a change makes a new thread object.
const turnAnswerIndexes = new WeakMap<object, Map<string, ThreadTurnAnswer>>()

function turnAnswerIndex(thread: object): Map<string, ThreadTurnAnswer> {
  let index = turnAnswerIndexes.get(thread)
  if (!index) {
    index = new Map(
      threadTurnAnswers(thread).map((answer) => [
        `${answer.messageId}\0${answer.identityId}`,
        answer,
      ])
    )
    turnAnswerIndexes.set(thread, index)
  }
  return index
}

/** An open ask as it stands: answered by a reply's turn when the thread's turn answers say so. */
function askInTurn<Ask extends ThreadAsk>(
  thread: object,
  messageId: string,
  ask: Ask
): Ask {
  if (ask.status !== "open") return ask
  const answer = turnAnswerIndex(thread).get(`${messageId}\0${ask.identityId}`)
  return answer
    ? {
        ...ask,
        status: "responded",
        respondedBy: answer.respondedBy,
        resolvedAt: answer.resolvedAt,
      }
    : ask
}

/**
 * A message's assignment as it stands: answered by a reply's turn when the
 * thread's turn answers say so, though the assignment still reads open.
 */
export function messageAssignment(
  thread: object,
  message: Pick<ThreadMessageV3, "id" | "responseRequest">
): ThreadResponseRequest | undefined {
  const request = message.responseRequest
  return request ? askInTurn(thread, message.id, request) : request
}

/** A thread's mention-asks by message, read once for a pass over the thread. */
export function mentionAsksByMessage(thread: object): Map<string, ThreadAsk[]> {
  const byMessage = new Map<string, ThreadAsk[]>()
  for (const { messageId, ...ask } of threadMentionAsks(thread)) {
    const asks = byMessage.get(messageId)
    if (asks) asks.push(ask)
    else byMessage.set(messageId, [ask])
  }
  return byMessage
}

/**
 * What a message asks, and of whom: its assigned request, then its mentions'.
 * An assignment stands for a mention of the same identity. A pass over many
 * messages hands in mentionAsksByMessage(thread).
 */
export function messageAsks(
  thread: object,
  message: ThreadMessageV3,
  mentions: Map<string, ThreadAsk[]> = mentionAsksByMessage(thread)
): ThreadAsk[] {
  const request = messageAssignment(thread, message)
  const asked = (mentions.get(message.id) ?? [])
    .filter((ask) => ask.identityId !== request?.identityId)
    .map((ask) => askInTurn(thread, message.id, ask))
  return request ? [request, ...asked] : asked
}

/**
 * The asks a person's message makes of the identities it notifies that may
 * reply: each one not already asked by its assignment and not the author's
 * own.
 */
export function newMentionAsks(
  thread: { identities: readonly { id: string; memberId: string }[] },
  message: ThreadMessageV3,
  mayReply: readonly string[]
): ThreadMentionAsk[] {
  return message.notifyIdentityIds
    .flatMap((identityId) => {
      if (!mayReply.includes(identityId)) return []
      if (identityId === message.responseRequest?.identityId) return []
      const identity = thread.identities.find((candidate) => candidate.id === identityId)
      if (!identity || identity.memberId === message.authorMemberId) return []
      return [{ messageId: message.id, identityId, status: "open" as const }]
    })
    .slice(0, MAX_MENTION_ASKS)
}

/** The most members one message's mentions ask; mentions past it only tell. */
export const MAX_MENTION_ASKS = 10

/** The most @ marks a body is read for mentions; more are left as text. */
export const MAX_BODY_MENTION_MARKS = 100

/** The whole character before index i, a surrogate pair read as one. */
function characterBefore(text: string, index: number): string {
  if (index <= 0) return ""
  const low = text.charCodeAt(index - 1)
  const start =
    index >= 2 &&
    low >= 0xdc00 &&
    low <= 0xdfff &&
    text.charCodeAt(index - 2) >= 0xd800 &&
    text.charCodeAt(index - 2) <= 0xdbff
      ? index - 2
      : index - 1
  return String.fromCodePoint(text.codePointAt(start)!)
}

/** The whole character at index i, a surrogate pair read as one. */
function characterAt(text: string, index: number): string {
  const point = text.codePointAt(index)
  return point === undefined ? "" : String.fromCodePoint(point)
}

/**
 * The identities a body mentions as @Name, from these. At each @ the longest
 * name that fits wins, so @Claude Code is not also @Claude, and a name the
 * author goes by is matched before being left out: "@Ann Marie" by Ann Marie
 * names nobody, not Ann. Only the first MAX_BODY_MENTION_MARKS marks are read.
 */
export function bodyMentions(
  body: string,
  identities: readonly { id: string; name: string; memberId?: string }[],
  authorMemberId?: string
): string[] {
  const byName = new Map<string, string>()
  for (const identity of identities) {
    const name = identity.name.toLowerCase()
    if (name && !byName.has(name)) byName.set(name, identity.id)
  }
  const lengths = [...new Set([...byName.keys()].map((name) => name.length))].sort(
    (a, b) => b - a
  )
  const found = new Set<string>()
  let marks = 0
  for (const at of body.matchAll(/@/g)) {
    if (++marks > MAX_BODY_MENTION_MARKS) break
    const index = at.index ?? 0
    if (/[\p{L}\p{N}_@]/u.test(characterBefore(body, index))) continue
    for (const length of lengths) {
      const end = index + 1 + length
      if (end > body.length) continue
      const id = byName.get(body.slice(index + 1, end).toLowerCase())
      if (id && !/[\p{L}\p{N}_]/u.test(characterAt(body, end))) {
        found.add(id)
        break
      }
    }
  }
  const authors = new Set(
    identities.flatMap((identity) =>
      authorMemberId !== undefined && identity.memberId === authorMemberId
        ? [identity.id]
        : []
    )
  )
  return [...found].filter((id) => !authors.has(id))
}

/**
 * The identities each person's message named by @mention in its body, as
 * they were when it was posted: a retry checks against these, whatever the
 * names are now. Kept at the thread's top level like mention-asks.
 */
export const BODY_MENTIONS_KEY = "bodyMentions"

/** A thread's saved body mentions by message; none when it has no readable record. */
export function threadBodyMentions(thread: object): Record<string, string[]> {
  const parsed = z
    .record(z.string(), z.array(z.string()))
    .safeParse((thread as Record<string, unknown>)[BODY_MENTIONS_KEY])
  return parsed.success ? parsed.data : {}
}
export type ThreadMessageV3 = z.infer<typeof ThreadMessageV3Schema>
export type ThreadMessage = ThreadMessageV3
export type ThreadLocation = z.infer<typeof ThreadLocationSchema>
export type ThreadV1 = z.infer<typeof ThreadV1Schema>
export type ThreadV2 = z.infer<typeof ThreadV2Schema>
export type ThreadV3 = z.infer<typeof ThreadV3Schema>
export type LegacyThread = z.infer<typeof ThreadSchema>
export type Thread = ThreadV3
export type PortableThread = z.infer<typeof PortableThreadSchema>
export type ThreadDeliveryState = z.infer<typeof ThreadDeliveryStateSchema>
export type ThreadActivity = z.infer<typeof ThreadActivitySchema>

export function threadLocation(thread: PortableThread): ThreadLocation {
  return thread.version === 1
    ? { kind: "space", spaceId: thread.spaceId }
    : thread.location
}

export function defaultConversationIdentityId(memberId: string): string {
  return `idt_${memberId.replace(/^ptc_/, "")}`
}

function identityNamesMatch(left: string, right: string): boolean {
  return left.localeCompare(right, undefined, { sensitivity: "accent" }) === 0
}

export function uniqueConversationIdentityNames(
  requestedNames: string[]
): string[] {
  const allocatedNames: string[] = []
  return requestedNames.map((requestedName) => {
    let candidate = requestedName
    for (
      let suffixNumber = 2;
      allocatedNames.some((name) => identityNamesMatch(name, candidate));
      suffixNumber += 1
    ) {
      const suffix = ` (${suffixNumber})`
      candidate = `${requestedName
        .slice(0, THREAD_IDENTITY_NAME_MAX_LENGTH - suffix.length)
        .trimEnd()}${suffix}`
    }
    allocatedNames.push(candidate)
    return candidate
  })
}

export function prospectiveDefaultConversationIdentities(
  identities: Array<Pick<ConversationIdentity, "id" | "name" | "status">>,
  participants: ParticipantRef[]
): Array<Pick<ConversationIdentity, "id" | "memberId" | "name" | "default">> {
  const activeIdentities = identities.filter(
    (identity) => identity.status === "active"
  )
  const activeIdentityIds = new Set(
    activeIdentities.map((identity) => identity.id)
  )
  const candidates = [
    ...new Map(
      participants.map((participant) => [participant.id, participant])
    ).values(),
  ]
    .filter(
      (participant) =>
        !activeIdentityIds.has(defaultConversationIdentityId(participant.id))
    )
    .sort((left, right) => left.id.localeCompare(right.id))
  const names = uniqueConversationIdentityNames([
    ...activeIdentities.map((identity) => identity.name),
    ...candidates.map((participant) => participant.name),
  ]).slice(-candidates.length)

  return candidates.map((participant, index) => ({
    id: defaultConversationIdentityId(participant.id),
    memberId: participant.id,
    name: names[index]!,
    default: true,
  }))
}

export function upgradeThreadToV3(thread: PortableThread): ThreadV3 {
  if (thread.version === 3) return thread
  const legacyExtensions =
    thread.version === 1
      ? Object.fromEntries(
          Object.entries(thread).filter(
            ([key]) =>
              ![
                "type",
                "version",
                "id",
                "spaceId",
                "title",
                "participants",
                "revision",
                "messages",
                "createdAt",
                "updatedAt",
              ].includes(key)
          )
        )
      : {}
  const location = threadLocation(thread)
  const identityNames = uniqueConversationIdentityNames(
    thread.participants.map((participant) => participant.name)
  )
  const identities = thread.participants.map((participant, index) => ({
    id: defaultConversationIdentityId(participant.id),
    memberId: participant.id,
    name: identityNames[index]!,
    default: true,
    status: "active" as const,
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
  }))
  const identityByMember = new Map(
    identities.map((identity) => [identity.memberId, identity.id])
  )
  const responsesBySource = new Map<string, LegacyThreadMessage[]>()
  for (const message of thread.messages) {
    if (message.inReplyTo) {
      responsesBySource.set(message.inReplyTo, [
        ...(responsesBySource.get(message.inReplyTo) ?? []),
        message,
      ])
    }
  }
  return ThreadV3Schema.parse({
    ...legacyExtensions,
    type: "worktable.thread",
    version: 3,
    id: thread.id,
    location,
    ...(thread.version === 1 ? { spaceId: thread.spaceId } : {}),
    title: thread.title,
    members: thread.participants.map((participant) => ({
      ...participant,
      addedAt: thread.createdAt,
    })),
    identities,
    revision: thread.revision,
    messages: thread.messages.map((message) => {
      const responseRecipientId = message.expectsReply
        ? message.recipientIds[0]
        : undefined
      const responseIdentityId = responseRecipientId
        ? identityByMember.get(responseRecipientId)
        : undefined
      const response = responseRecipientId
        ? responsesBySource
            .get(message.id)
            ?.find((candidate) => candidate.authorId === responseRecipientId)
        : undefined
      return {
        id: message.id,
        sequence: message.sequence,
        authorIdentityId: identityByMember.get(message.authorId),
        authorMemberId: message.authorId,
        notifyIdentityIds: [],
        creationIntent: {
          notifyIdentityIds: [],
          responseIdentityId: responseIdentityId ?? null,
        },
        ...(responseIdentityId
          ? {
              responseRequest: {
                identityId: responseIdentityId,
                status: response ? ("responded" as const) : ("open" as const),
                ...(response
                  ? {
                      respondedBy: response.id,
                      resolvedAt: response.createdAt,
                    }
                  : {}),
              },
            }
          : {}),
        body: message.body,
        ...(message.inReplyTo ? { inReplyTo: message.inReplyTo } : {}),
        idempotencyKey: message.idempotencyKey,
        createdAt: message.createdAt,
      }
    }),
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
  })
}

export interface ThreadSummary {
  id: string
  version: 3
  location: ThreadLocation
  /** @deprecated Use location instead. */
  spaceId?: string
  title: string
  members: ThreadMember[]
  identities: ConversationIdentity[]
  revision: number
  messageCount: number
  lastMessage: ThreadMessage
  activity?: ThreadActivity
  /** The last Keep or Archive choice; absent while nobody has made one. */
  lifetime?: ThreadLifetimeChoice
  createdAt: string
  updatedAt: string
}

/** Which threads a list returns; every thread when omitted. */
export type ThreadArchiveFilter = "exclude" | "only"

/** A thread list row in the app: a plain-text excerpt of the last message. */
export interface ThreadListItem extends Omit<ThreadSummary, "lastMessage"> {
  guestReviews?: number
  lastMessage: {
    id: string
    excerpt: string
    /** Absent when a guest wrote it. */
    authorMemberId?: string
    /** Whom it asks, names or answers. Empty when it's to everyone. */
    toMemberIds: string[]
  }
}

export interface ThreadLifetimeResult {
  threadId: string
  revision: number
  lifetime: ThreadLifetimeChoice
  archived: boolean
}

/** How far a member has read in a thread: the newest message they have read. */
export interface ThreadPlace {
  memberId: string
  sequence: number
}

/** A member whose turn in a thread is held now, by one of its sessions or runtimes. */
export interface ThreadHeldTurn {
  /** When this attempt was handed to the agent, if known. */
  startedAt?: string
  memberId: string
  identityId: string
  /** When the hold runs out if nothing renews it. */
  until?: string
}

/** An ask still waiting on its identity's answer (preview). */
export interface ThreadOpenAsk {
  messageId: string
  identityId: string
}

export interface ThreadReadResult {
  canStopAgents?: boolean
  hasGuests?: boolean
  /** Browser capability: naming is available only with preview agent tools. */
  canRename?: boolean
  /**
   * Each member's place in the thread (preview). The app draws the chat
   * look, with read places, typing and failures, only when this is present.
   */
  places?: ThreadPlace[]
  /**
   * The person gets notifications on a phone, so the open thread says how far
   * they have read, also without the chat look: the phone then clears its own.
   */
  tellRead?: boolean
  /** Who holds a turn in the thread now (preview). */
  turns?: ThreadHeldTurn[]
  /**
   * Which reading of the delivery state `turns` is from: the app keeps the
   * later one, and the socket's at a tie (preview).
   */
  turnsVersion?: number
  /** The asks the thread still waits on (preview). */
  openAsks?: ThreadOpenAsk[]
  /** The thread revision `openAsks` is from (preview). */
  openAsksRevision?: number
  location: ThreadLocation
  /** @deprecated Use location instead. */
  spaceId?: string
  thread: Thread
  messages: ThreadMessage[]
  cursor: number
  oldestCursor: number
  hasOlder: boolean
  hasNewer: boolean
  activities: ThreadActivity[]
  activity?: ThreadActivity
  viewerMemberId: string
  viewerIdentityId?: string
  /** @deprecated Use viewerMemberId instead. */
  viewerParticipantId: string
}

export interface ThreadRenameResult {
  threadId: string
  title: string
  revision: number
  updatedAt: string
}

export interface ThreadWaitResult extends ThreadReadResult {
  timedOut: boolean
}

export interface ThreadPostResult {
  threadId: string
  location: ThreadLocation
  /** @deprecated Use location instead. */
  spaceId?: string
  messageId: string
  cursor: number
  createdThread: boolean
  activity?: ThreadActivity
  replies: ThreadMessage[]
  timedOut: boolean
}

/** The browser's post response: the result plus the posted message as stored. */
export interface ThreadPostResponse extends ThreadPostResult {
  message: ThreadMessage
}
