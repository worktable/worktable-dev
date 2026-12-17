import { createClaimableDedupe } from "openclaw/plugin-sdk/persistent-dedupe"
import {
  decideAccess,
  memberId,
  resolveOwnership,
  type WorktableAccess,
} from "./access.js"
import {
  turnsInProcess,
  type ReplyOutbox,
  type RetainedWorktableReply,
} from "./reply-outbox.js"
import { splitTopic } from "./thread-topic.js"
import { createHash } from "node:crypto"
import type {
  AgentDispatcher,
  ClaimedWorktableComments,
  ClaimedWorktableDelivery,
  WorktableClient,
  WorktableMessage,
  WorktableParticipant,
  WorktableThreadLocation,
} from "./types.js"

const HEARTBEAT_MS = 15_000
/** Times the agent reads what others wrote before its answer is posted. */
const MAX_MOVED_ROUNDS = 3
/** How long a handed-back turn waits for the answer OpenClaw finishes alone. */
const RECOVERED_WAIT_MS = 180_000
const RECOVERED_POLL_MS = 2_000
const MAX_CONCURRENT_TURNS = 4
const DEFAULT_SHUTDOWN_DRAIN_MS = 5_000

export interface ConnectorLogger {
  debug?(message: string): void
  info?(message: string): void
  warn?(message: string): void
  error?(message: string): void
}

export interface DeliveryDedupe {
  claim(
    key: string,
    options?: { namespace?: string }
  ): Promise<
    | { kind: "claimed" }
    | { kind: "duplicate" }
    | { kind: "inflight"; pending: Promise<boolean> }
  >
  commit(key: string, options?: { namespace?: string }): Promise<boolean>
  release(key: string, options?: { namespace?: string; error?: unknown }): void
  warmup(namespace?: string): Promise<number>
}

export interface ConnectorConnectionState {
  connected: boolean
  errorCode?: string
}

type SettledDeliveryClaim = Exclude<
  Awaited<ReturnType<DeliveryDedupe["claim"]>>,
  { kind: "inflight" }
>

async function claimSettledDelivery(
  dedupe: DeliveryDedupe,
  eventId: string,
  namespace: string
): Promise<SettledDeliveryClaim> {
  while (true) {
    const claim = await dedupe.claim(eventId, { namespace })
    if (claim.kind !== "inflight") return claim
    // OpenClaw rejects the pending claim when the other attempt releases it.
    if (await claim.pending.catch(() => false)) return { kind: "duplicate" }
  }
}

function errorCode(error: unknown): string {
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    typeof error.code === "string"
  ) {
    return error.code.slice(0, 100)
  }
  return "OPENCLAW_DISPATCH_FAILED"
}

function localStateFailure(error: unknown): boolean {
  return [
    "ENOSPC",
    "EDQUOT",
    "EROFS",
    "DURABLE_INGRESS_UNAVAILABLE",
    "DURABLE_REPLY_OUTBOX_UNAVAILABLE",
    "DURABLE_REPLY_OUTBOX_FULL",
  ].includes(errorCode(error))
}

function safeErrorMessage(error: unknown): string {
  // A reason this connector wrote for the author to read.
  if (
    error &&
    typeof error === "object" &&
    "authorMessage" in error &&
    typeof error.authorMessage === "string"
  ) {
    return error.authorMessage
  }
  const code = errorCode(error)
  return `OpenClaw could not complete this message (${code}).`
}

/**
 * What OpenClaw answers in place of a turn the Gateway cut short to restart.
 * It is a notice to the person, not the agent's answer: the turn didn't
 * finish, so the work waits for its next lease instead of being answered.
 */
const GATEWAY_RESTART_NOTICES = new Set([
  "⚠️ Gateway is restarting. Please wait a few seconds and try again.",
  "Gateway is restarting. Please try again shortly.",
])

export function isGatewayRestartNotice(reply: string): boolean {
  return GATEWAY_RESTART_NOTICES.has(reply.trim())
}

function channelStoppedError(): Error {
  return Object.assign(new Error("Worktable channel stopped"), {
    code: "CHANNEL_STOPPED",
  })
}

function deliveryLocation(
  delivery: ClaimedWorktableDelivery
): WorktableThreadLocation {
  return delivery.location
}

function deliveryLocationKey(delivery: ClaimedWorktableDelivery): string {
  const location = deliveryLocation(delivery)
  return location.kind === "worktable"
    ? "worktable"
    : `space:${location.spaceId}`
}

function deliveryConversationId(delivery: ClaimedWorktableDelivery): string {
  const location = deliveryLocation(delivery)
  const threadId =
    location.kind === "space" && delivery.thread.spaceId === location.spaceId
      ? `${location.spaceId}/${delivery.threadId}`
      : `${deliveryLocationKey(delivery)}/${delivery.threadId}`
  const identity = delivery.thread.identities.find(
    (candidate) => candidate.id === delivery.identityId
  )
  return identity?.default ? threadId : `${threadId}/${delivery.identityId}`
}

function deliveryThreadTarget(delivery: ClaimedWorktableDelivery): string {
  const location = deliveryLocation(delivery)
  const thread =
    location.kind === "space"
      ? `thread:${location.spaceId}/${delivery.threadId}`
      : `thread:${delivery.threadId}`
  // Each identity is its own conversation, as Worktable keeps them: a
  // non-default one names itself, so what is sent there goes out as it.
  const identity = delivery.thread.identities.find(
    (candidate) => candidate.id === delivery.identityId
  )
  return identity?.default ? thread : `${thread}/${delivery.identityId}`
}

function deliveryEventId(delivery: ClaimedWorktableDelivery): string {
  return `${deliveryConversationId(delivery)}/${delivery.messageId}`
}

/**
 * The message's author as the thread lists them, under the name they posted
 * as. An author the thread does not list is nobody this OpenClaw answers.
 */
function deliveryAuthor(
  delivery: ClaimedWorktableDelivery,
  message: WorktableMessage = delivery.message
): { id: string; listed?: WorktableParticipant } {
  const id = message.authorMemberId ?? message.authorId ?? ""
  const member = delivery.thread.members.find(
    (participant) => participant.id === id
  )
  if (!id || !member) return { id }
  const identity = delivery.thread.identities.find(
    (candidate) =>
      candidate.id === message.authorIdentityId && candidate.memberId === id
  )
  return { id, listed: { ...member, name: identity?.name ?? member.name } }
}

/** OpenClaw's notice that it is finishing an interrupted turn on its own. */
const RECOVERY_NOTICE = /^I'm continuing your interrupted request now\b/

/**
 * A notice OpenClaw sends about a restart, not an answer: it is never posted
 * to Worktable.
 */
export function isRestartNotice(text: string): boolean {
  return isGatewayRestartNotice(text) || RECOVERY_NOTICE.test(text.trim())
}

const INTERRUPTED_NOTE =
  "You started on this before and were stopped before you finished. Check in Worktable what you already did, and don't repeat anything that's done."
const QUIET_NOTE =
  "Nothing here asks you to answer. Reply only if you have something useful to add; otherwise reply NO_REPLY."

/** A person replied to the agent: they get a response, even a short one. */
const REPLY_NOTE =
  "A person replied to you. Answer them, even if only to say what you can't do from here."

/** A turn as the agent reads it: who wrote what, and what asks it. */
function turnText(delivery: ClaimedWorktableDelivery): string {
  const turn = delivery.turn!
  const asks = new Set(turn.asks)
  const replies = new Set(turn.personReplies ?? [])
  const lines: string[] = []
  if (delivery.interrupted) lines.push(INTERRUPTED_NOTE, "")
  for (const message of turn.messages) {
    const author = deliveryAuthor(delivery, message)
    const mark = asks.has(message.id)
      ? " (asks you)"
      : replies.has(message.id)
        ? " (replies to you)"
        : ""
    const writer = message.guestDelivery
      ? message.guestDelivery.name + " (guest)"
      : (author.listed?.name ?? "Someone")
    lines.push(`${writer}${mark}:`, message.body, "")
  }
  lines.push(
    asks.size && replies.size
      ? "Answer what asks you, and the person who replied to you."
      : asks.size
        ? "Answer what asks you."
        : replies.size
          ? REPLY_NOTE
          : QUIET_NOTE
  )
  return lines.join("\n")
}

/** Others wrote before the agent's answer was posted: what they said. */
function movedText(
  messages: ReadonlyArray<{ from?: string; body?: string }>,
  asks: boolean
): string {
  return [
    "Your answer wasn't posted: others wrote in this thread first.",
    "",
    ...messages.flatMap((message) => [
      `${message.from ?? "Someone"}:`,
      message.body ?? "",
      "",
    ]),
    asks
      ? "Reply with your answer as you'd post it now."
      : "Reply with what you'd post now, or NO_REPLY to post nothing.",
  ].join("\n")
}

/** The messages a refused post missed, and how far to read to post again. */
function movedDetails(
  error: unknown
):
  | {
      messages: Array<{ from?: string; body?: string; authorMemberId?: string }>
      readThrough: number
    }
  | undefined {
  if (errorCode(error) !== "CONVERSATION_MOVED") return undefined
  const details = (error as { details?: Record<string, unknown> }).details
  const readThrough = details?.readThrough
  const messages = details?.messages
  return typeof readThrough === "number" && Array.isArray(messages)
    ? {
        messages: messages as Array<{
          from?: string
          body?: string
          authorMemberId?: string
        }>,
        readThrough,
      }
    : undefined
}

function upgradeRetainedReply(
  delivery: ClaimedWorktableDelivery,
  reply: RetainedWorktableReply
): RetainedWorktableReply {
  const location = deliveryLocation(delivery)
  return {
    location,
    ...(location.kind === "space" ? { spaceId: location.spaceId } : {}),
    threadId: delivery.threadId,
    inReplyTo: delivery.messageId,
    responseTo: delivery.messageId,
    authorIdentityId: delivery.identityId,
    body: reply.body,
    ...(reply.title ? { title: reply.title } : {}),
    idempotencyKey: reply.idempotencyKey,
  }
}

/**
 * What one claimed delivery means for a turn: which conversation it runs in,
 * what the agent reads, whose words they are, and where the answer goes. A
 * thread message and a page of comments differ only here; leases, dedupe,
 * the reply outbox and recovery are the same code for both.
 */
interface DeliveryTurn {
  conversationId: string
  eventId: string
  threadTarget: string
  threadId: string
  /** What the agent reads. */
  body: string
  /** What the agent reads instead, when it isn't the message alone. */
  agentBody?: string
  /** Whether the agent is asked to name the thread in its answer. */
  nameThread: boolean
  /** Nothing in the turn asks for an answer: it may end without one. */
  quietAllowed: boolean
  /** Whose words start the turn; each must pass the owner rule. */
  authors: Array<{
    id: string
    listed?: WorktableParticipant
    /** Who connected this author, when Worktable says so per author. */
    connectedBy?: string | null
  }>
  /** The retained answer for this delivery, from the turn's reply. */
  retain(reply: string): RetainedWorktableReply
  /** A retained answer brought up to date for this lease. */
  upgrade(reply: RetainedWorktableReply): RetainedWorktableReply
}

function threadTurn(
  delivery: ClaimedWorktableDelivery,
  worktableOrigin: string | undefined
): DeliveryTurn {
  const location = deliveryLocation(delivery)
  // Only a Worktable that says nobody named the thread takes a title on a
  // reply; an older one says nothing.
  const nameThread = delivery.titleChosen === false
  const turn = delivery.turn
  // A turn of one ask reads as that message, as one message always did, so
  // the owner's commands in it still work.
  const whole =
    turn !== undefined &&
    !(turn.messages.length === 1 && turn.asks.length === 1)
  // Every author must pass the owner rule, as on a page of comments; the
  // message the turn leads with comes first.
  const lead = deliveryAuthor(delivery)
  const authors = turn
    ? [
        lead,
        ...turn.messages
          .map((message) => {
            const author = deliveryAuthor(delivery, message)
            return author.listed?.kind === "agent"
              ? { ...author, connectedBy: turn.connectedBy?.[author.id] ?? null }
              : author
          })
          .filter((author) => author.id !== lead.id),
      ].filter(
        (author, index, all) =>
          all.findIndex((other) => other.id === author.id) === index
      )
    : [lead]
  const text = whole
    ? turnText(delivery)
    : delivery.interrupted
      ? `${INTERRUPTED_NOTE}\n\n${delivery.message.body}`
      : delivery.message.body
  const agentBody = text.includes("/threads/files/att_")
    ? `${text}\n\nOpen attachments with worktable_thread_file_read using threadId ${delivery.threadId} and the att_ ID in each link. To send a file, include the Markdown from worktable_thread_file_upload in your reply.`
    : text
  return {
    conversationId: deliveryConversationId(delivery),
    // A turn keeps its id across retries, so a turn handed back meets its
    // retained answer even if a line left it.
    eventId: turn
      ? `${deliveryConversationId(delivery)}/${turn.id}`
      : deliveryEventId(delivery),
    threadTarget: deliveryThreadTarget(delivery),
    threadId: delivery.threadId,
    body: delivery.message.body,
    ...(whole || agentBody !== delivery.message.body ? { agentBody } : {}),
    nameThread,
    // A person's reply to the agent gets a response, as an ask does.
    quietAllowed:
      turn !== undefined &&
      turn.asks.length === 0 &&
      !turn.personReplies?.length,
    authors,
    retain: (answer) => {
      const { topic, body } = nameThread
        ? splitTopic(answer)
        : { topic: undefined, body: answer }
      return {
        location,
        ...(location.kind === "space" ? { spaceId: location.spaceId } : {}),
        threadId: delivery.threadId,
        inReplyTo: delivery.messageId,
        responseTo: delivery.messageId,
        authorIdentityId: delivery.identityId,
        body: portableWorktableDocLinks(
          body,
          location.kind === "space" ? location.spaceId : "",
          worktableOrigin
        ),
        ...(topic ? { title: topic } : {}),
        idempotencyKey: `openclaw:${turn?.id ?? delivery.messageId}:${delivery.identityId}:reply`,
      }
    },
    upgrade: (reply) => upgradeRetainedReply(delivery, reply),
  }
}

/** The comments, as the agent reads them: where, what each says, and how to answer. */
function commentsText(delivery: ClaimedWorktableComments): string {
  const { page, comments } = delivery
  // The page by its path, not its title: anyone who can edit the page can
  // change the title, and the owner rule checks only the comments' authors.
  const where = `\`${page.path}\` in Space \`${page.spaceId}\``
  const lines = [
    comments.length === 1
      ? `A comment on ${where} was sent to you in Worktable.`
      : `${comments.length} comments on ${where} were sent to you in Worktable.`,
  ]
  for (const comment of comments) {
    lines.push("", `Comment ${comment.annotationId}, from ${comment.from.name}:`)
    if (comment.quote) lines.push(`On the text: “${comment.quote}”`)
    // Only the words that asked: earlier replies may come from people the
    // owner rule never checked. The agent can read them with its tools.
    lines.push(comment.body)
  }
  lines.push(
    "",
    "Do what they ask with your Worktable tools. You can answer a comment in it yourself; what you answer here is posted on each comment you didn't answer."
  )
  return lines.join("\n")
}

function commentsTurn(delivery: ClaimedWorktableComments): DeliveryTurn {
  const { spaceId, path } = delivery.page
  // Keyed on the page's id when Worktable gives one, so a renamed page keeps
  // its conversation and a retried batch its retained answer.
  const conversationId = `${spaceId}/comments/${delivery.page.id ?? path}`
  // A batch keeps its id across retries, so a turn retried under a new lease
  // meets its retained answer. Without one, the same comments make the
  // same event.
  const requests = delivery.comments.map((comment) => comment.requestId).sort()
  const eventId = `${conversationId}/${
    delivery.batchId ??
    createHash("sha256")
      .update(requests.join(","))
      .digest("base64url")
      .slice(0, 22)
  }`
  return {
    conversationId,
    eventId,
    // Names the comments this turn answers, so an answer OpenClaw recovers
    // after a restart goes to them through the outbound route.
    threadTarget: `comments:${spaceId}/${delivery.comments
      .map((comment) => comment.annotationId)
      .join(",")}`,
    threadId: `comments:${path}`,
    body: commentsText(delivery),
    ...(delivery.interrupted
      ? { agentBody: `${INTERRUPTED_NOTE}\n\n${commentsText(delivery)}` }
      : {}),
    nameThread: false,
    quietAllowed: false,
    authors: delivery.comments.map((comment) => ({
      id: comment.from.id,
      listed: comment.from,
      ...(comment.from.connectedBy !== undefined
        ? { connectedBy: comment.from.connectedBy }
        : {}),
    })),
    // Thread-reply fields too, so every version of the outbox reads it.
    retain: (reply) => ({
      comments: true,
      location: delivery.location,
      spaceId,
      threadId: conversationId,
      inReplyTo: delivery.messageId,
      responseTo: delivery.messageId,
      authorIdentityId: delivery.identityId,
      body: reply,
      idempotencyKey: `openclaw:${eventId}:reply`,
    }),
    upgrade: (reply) => reply,
  }
}

function transformOutsideInlineCode(
  markdown: string,
  transform: (prose: string) => string
): string {
  let output = ""
  let proseStart = 0
  let index = 0
  while (index < markdown.length) {
    if (markdown[index] !== "`") {
      index += 1
      continue
    }
    let openingEnd = index + 1
    while (markdown[openingEnd] === "`") openingEnd += 1
    const width = openingEnd - index
    let closingStart = openingEnd
    let found = false
    while (closingStart < markdown.length) {
      closingStart = markdown.indexOf("`", closingStart)
      if (closingStart < 0) break
      let closingEnd = closingStart + 1
      while (markdown[closingEnd] === "`") closingEnd += 1
      if (closingEnd - closingStart === width) {
        output += transform(markdown.slice(proseStart, index))
        output += markdown.slice(index, closingEnd)
        proseStart = closingEnd
        index = closingEnd
        found = true
        break
      }
      closingStart = closingEnd
    }
    if (!found) index = openingEnd
  }
  return output + transform(markdown.slice(proseStart))
}

function transformMarkdownProse(
  markdown: string,
  transform: (prose: string) => string
): string {
  const lines = markdown.match(/[^\n]*\n|[^\n]+$/g) ?? []
  let output = ""
  let prose = ""
  let fence: { marker: "`" | "~"; width: number } | undefined
  const flushProse = () => {
    output += transformOutsideInlineCode(prose, transform)
    prose = ""
  }

  for (const line of lines) {
    const content = line.endsWith("\n") ? line.slice(0, -1) : line
    const opening = content.match(/^ {0,3}(`{3,}|~{3,})(.*)$/)
    if (!fence && opening) {
      const marker = opening[1]![0] as "`" | "~"
      if (marker === "~" || !opening[2]!.includes("`")) {
        flushProse()
        fence = { marker, width: opening[1]!.length }
        output += line
        continue
      }
    }
    if (fence) {
      output += line
      const closing = content.match(/^ {0,3}(`+|~+)[ \t]*\r?$/)
      if (
        closing &&
        closing[1]![0] === fence.marker &&
        closing[1]!.length >= fence.width
      ) {
        fence = undefined
      }
      continue
    }
    if (/^(?: {4}|\t)/.test(content)) {
      flushProse()
      output += line
      continue
    }
    prose += line
  }
  flushProse()
  return output
}

export function portableWorktableDocLinks(
  body: string,
  spaceId: string,
  worktableOrigin?: string
): string {
  let knownOrigin: string
  try {
    knownOrigin = new URL(worktableOrigin ?? "").origin
  } catch {
    return body
  }
  return transformMarkdownProse(body, (prose) =>
    prose.replace(
      /(\]\()?<?(https?:\/\/[^\s<>)\]]+)>?/gi,
      (value, markdownPrefix: string | undefined, urlValue: string) => {
        try {
          const wrapped = Boolean(markdownPrefix) || value.startsWith("<")
          const trailing = wrapped
            ? ""
            : (urlValue.match(/[,.;:!?]+$/)?.[0] ?? "")
          const normalizedUrl = trailing
            ? urlValue.slice(0, -trailing.length)
            : urlValue
          const url = new URL(normalizedUrl)
          if (url.origin !== knownOrigin) return value
          const match = url.pathname.match(/^\/spaces\/([^/]+)\/docs\/(.+)$/)
          if (
            !match ||
            (spaceId && decodeURIComponent(match[1]!) !== spaceId)
          ) {
            return value
          }
          const portable = spaceId
            ? `/${match[2]}${url.search}${url.hash}`
            : `${url.pathname}${url.search}${url.hash}`
          return markdownPrefix
            ? `${markdownPrefix}${portable}${trailing}`
            : `[${portable}](${portable})${trailing}`
        } catch {
          return value
        }
      }
    )
  )
}

export function createOpenClawDeliveryDedupe(
  env?: NodeJS.ProcessEnv
): DeliveryDedupe {
  let persistenceError: unknown
  const guard = createClaimableDedupe({
    pluginId: "worktable",
    namespacePrefix: "thread-ingress",
    ttlMs: 30 * 24 * 60 * 60 * 1000,
    memoryMaxSize: 2_000,
    stateMaxEntries: 2_000,
    env,
    onDiskError: (error) => {
      persistenceError = error
    },
  })
  const requirePersistence = () => {
    if (persistenceError) {
      throw Object.assign(
        new Error(
          "OpenClaw durable plugin state is unavailable; refusing restart-unsafe Worktable delivery.",
          { cause: persistenceError }
        ),
        { code: "DURABLE_INGRESS_UNAVAILABLE" }
      )
    }
  }
  return {
    async warmup(namespace) {
      const result = await guard.warmup(namespace, (error) => {
        persistenceError = error
      })
      requirePersistence()
      return result
    },
    async claim(key, options) {
      const result = await guard.claim(key, {
        ...options,
        onDiskError: (error) => {
          persistenceError = error
        },
      })
      requirePersistence()
      return result
    },
    async commit(key, options) {
      const result = await guard.commit(key, {
        ...options,
        onDiskError: (error) => {
          persistenceError = error
        },
      })
      requirePersistence()
      return result
    },
    release: (key, options) => guard.release(key, options),
  }
}

export function waitForReconnectDelay(
  delayMs: number,
  signal: AbortSignal
): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise<void>((resolve) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout>
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal.removeEventListener("abort", finish)
      resolve()
    }
    timer = setTimeout(finish, delayMs)
    signal.addEventListener("abort", finish, { once: true })
    // Close the race where abort happens between the initial check and
    // listener registration.
    if (signal.aborted) finish()
  })
}

export class WorktableConnector {
  readonly #client: WorktableClient
  readonly #dispatcher: AgentDispatcher
  readonly #dedupe: DeliveryDedupe
  readonly #replyOutbox: ReplyOutbox
  readonly #accountId: string
  readonly #logger: ConnectorLogger
  readonly #active = new Set<Promise<void>>()
  readonly #threadTails = new Map<string, Promise<void>>()
  readonly #onConnected?: () => void | Promise<void>
  readonly #onConnectionState?: (state: ConnectorConnectionState) => void
  readonly #shutdownDrainMs: number
  readonly #heartbeatMs: number
  readonly #startHeartbeat: (
    callback: () => void | Promise<void>,
    intervalMs: number
  ) => ReturnType<typeof setInterval>
  readonly #stopHeartbeat: (timer: ReturnType<typeof setInterval>) => void
  readonly #worktableOrigin?: string
  readonly #access: () => WorktableAccess
  readonly #isOnePersonWorktable: () => Promise<boolean>
  readonly #name: string

  constructor(options: {
    client: WorktableClient
    dispatcher: AgentDispatcher
    /**
     * Who may direct this OpenClaw, asked for every message so a change holds
     * for the next one. Everyone else is refused.
     */
    access: () => WorktableAccess
    /**
     * Asked only of a Worktable too old to say who connected its agents:
     * whether it has one person, so that everyone it lists is that person or
     * theirs. Unknown is no.
     */
    isOnePersonWorktable?: () => Promise<boolean>
    /** What this agent is called in Worktable, for a refusal's wording. */
    name?: string
    dedupe?: DeliveryDedupe
    replyOutbox: ReplyOutbox
    accountId: string
    logger?: ConnectorLogger
    onConnected?: () => void | Promise<void>
    onConnectionState?: (state: ConnectorConnectionState) => void
    shutdownDrainMs?: number
    heartbeatMs?: number
    heartbeatTimer?: {
      start(
        callback: () => void | Promise<void>,
        intervalMs: number
      ): ReturnType<typeof setInterval>
      stop(timer: ReturnType<typeof setInterval>): void
    }
    worktableOrigin?: string
  }) {
    this.#client = options.client
    this.#dispatcher = options.dispatcher
    this.#dedupe = options.dedupe ?? createOpenClawDeliveryDedupe()
    this.#replyOutbox = options.replyOutbox
    this.#accountId = options.accountId
    this.#logger = options.logger ?? {}
    this.#onConnected = options.onConnected
    this.#onConnectionState = options.onConnectionState
    this.#shutdownDrainMs = options.shutdownDrainMs ?? DEFAULT_SHUTDOWN_DRAIN_MS
    this.#heartbeatMs = options.heartbeatMs ?? HEARTBEAT_MS
    this.#startHeartbeat =
      options.heartbeatTimer?.start ??
      ((callback, ms) => setInterval(() => void callback(), ms))
    this.#stopHeartbeat =
      options.heartbeatTimer?.stop ?? ((timer) => clearInterval(timer))
    this.#worktableOrigin = options.worktableOrigin
    this.#access = options.access
    this.#isOnePersonWorktable =
      options.isOnePersonWorktable ?? (() => Promise.resolve(false))
    this.#name = options.name?.trim() || "OpenClaw"
  }

  async processOne(): Promise<boolean> {
    const delivery = await this.#client.claim(0)
    if (!delivery) return false
    await this.#handle(delivery)
    return true
  }

  async run(stopSignal: AbortSignal): Promise<void> {
    const failed = new AbortController()
    const signal = AbortSignal.any([stopSignal, failed.signal])
    let fatalError: unknown
    const stopOnLocalFailure = (error: unknown) => {
      if (!localStateFailure(error) || failed.signal.aborted) return
      fatalError = error
      failed.abort(error)
    }

    try {
      await this.#dedupe.warmup(this.#accountId)
    } catch (error) {
      this.#onConnectionState?.({
        connected: false,
        errorCode: errorCode(error),
      })
      await this.#client.close()
      throw error
    }
    let backoffMs = 500
    let connected = false
    while (!signal.aborted) {
      try {
        if (!connected) {
          await this.#client.participants(signal)
          await this.#onConnected?.()
          connected = true
          this.#onConnectionState?.({ connected: true })
        }
        if (this.#active.size >= MAX_CONCURRENT_TURNS) {
          let cancelCapacityWait: (() => void) | undefined
          const aborted = new Promise<void>((resolve) => {
            if (signal.aborted) {
              resolve()
              return
            }
            cancelCapacityWait = resolve
            signal.addEventListener("abort", cancelCapacityWait, {
              once: true,
            })
          })
          try {
            await Promise.race([Promise.race(this.#active), aborted])
          } finally {
            if (cancelCapacityWait) {
              signal.removeEventListener("abort", cancelCapacityWait)
            }
          }
          continue
        }
        const delivery = await this.#client.claim(25, signal)
        if (signal.aborted) break
        if (!delivery) continue
        const running = this.#handle(delivery, signal, stopOnLocalFailure)
          .catch((error) => {
            if (signal.aborted) return
            stopOnLocalFailure(error)
            connected = false
            this.#onConnectionState?.({
              connected: false,
              errorCode: errorCode(error),
            })
            this.#logger.error?.(
              `Worktable delivery task failed before guarded dispatch (${errorCode(error)}); its lease will recover after expiry`
            )
          })
          .finally(() => {
            this.#active.delete(running)
          })
        this.#active.add(running)
        backoffMs = 500
      } catch (error) {
        if (signal.aborted) break
        connected = false
        this.#onConnectionState?.({
          connected: false,
          errorCode: errorCode(error),
        })
        stopOnLocalFailure(error)
        if (signal.aborted) break
        this.#logger.warn?.(
          `Worktable claim failed (${errorCode(error)}); reconnecting`
        )
        await waitForReconnectDelay(backoffMs, signal)
        backoffMs = Math.min(backoffMs * 2, 10_000)
      }
    }
    if (this.#active.size > 0) {
      let timeout: ReturnType<typeof setTimeout> | undefined
      const drained = await Promise.race([
        Promise.allSettled([...this.#active]).then(() => true),
        new Promise<boolean>((resolve) => {
          timeout = setTimeout(() => resolve(false), this.#shutdownDrainMs)
        }),
      ])
      if (timeout) clearTimeout(timeout)
      if (!drained) {
        this.#logger.warn?.(
          `Timed out draining ${this.#active.size} active Worktable turn(s); their leases will recover after expiry`
        )
      }
    }
    await this.#client.close()
    if (fatalError) throw fatalError
  }

  async #handle(
    delivery: ClaimedWorktableDelivery | ClaimedWorktableComments,
    signal?: AbortSignal,
    stopOnLocalFailure?: (error: unknown) => void
  ): Promise<void> {
    const namespace = this.#accountId
    const location = delivery.location
    const turn =
      delivery.kind === "comments"
        ? commentsTurn(delivery)
        : threadTurn(delivery, this.#worktableOrigin)
    const { conversationId, eventId } = turn

    let heartbeat: ReturnType<typeof setInterval> | undefined
    let heartbeatRunning = false
    // Set when Worktable reports that this lease expired. The turn still
    // finishes; its retained reply is posted when the message is claimed again.
    let lostLease: unknown
    let claimed = false
    const turnAbort = new AbortController()
    const abortTurn = () => turnAbort.abort(signal?.reason)
    signal?.addEventListener("abort", abortTurn, { once: true })
    let progressPhase: "working" | "receiving" = "working"
    let receivedCharacters: number | undefined
    let terminalAfterDispatch = false
    let replyAppended = false
    const reportProgress = async (
      phase: "working" | "receiving",
      characters?: number
    ) => {
      if (phase === "receiving") progressPhase = "receiving"
      if (characters !== undefined) {
        receivedCharacters = Math.max(receivedCharacters ?? 0, characters)
      }
      await this.#client.progress(
        delivery.messageId,
        delivery.leaseId,
        progressPhase,
        receivedCharacters
      )
    }
    const stopHeartbeat = () => {
      if (heartbeat) {
        this.#stopHeartbeat(heartbeat)
        heartbeat = undefined
      }
    }
    // Renewal failures never cancel the turn: Worktable may be briefly
    // unreachable, for example while it restarts.
    const renewLease = async (
      phase: "working" | "receiving" = progressPhase,
      characters = receivedCharacters
    ) => {
      if (lostLease) return
      try {
        await reportProgress(phase, characters)
      } catch (error) {
        const code = errorCode(error)
        if (code !== "LEASE_LOST") {
          this.#logger.warn?.(
            `Worktable heartbeat failed for ${delivery.messageId} (${code}); the turn continues`
          )
          return
        }
        lostLease = error
        stopHeartbeat()
        this.#logger.warn?.(
          `Worktable lease for ${delivery.messageId} expired; its reply will be posted when the message is claimed again`
        )
      }
    }
    const heartbeatTick = async () => {
      if (heartbeatRunning || turnAbort.signal.aborted) return
      heartbeatRunning = true
      try {
        await renewLease()
      } finally {
        heartbeatRunning = false
      }
    }
    try {
      // Before anything reaches OpenClaw: a refused author's words never
      // start a turn, and the refusal shows on their message.
      const access = this.#access()
      const ownership = await resolveOwnership(
        delivery.connectedBy,
        access.ownerMemberId,
        this.#isOnePersonWorktable
      )
      // Every author must pass: a page of comments is one turn, so a
      // refused author's words would reach it alongside the rest.
      const decide = (current: WorktableAccess) => {
        const decisions = turn.authors.map((author) =>
          decideAccess(
            current,
            // Each agent on a page is judged by who connected it, not by
            // whoever's comment came first.
            author.connectedBy === undefined
              ? ownership
              : { ...ownership, authorOwner: memberId(author.connectedBy) },
            { id: author.id, kind: author.listed?.kind },
            this.#name
          )
        )
        return decisions.find((decision) => !decision.allowed) ?? decisions[0]!
      }
      const decision = decide(access)
      const author = turn.authors[0]!
      if (!decision.allowed) {
        this.#logger.warn?.(
          `Refused Worktable message ${delivery.messageId} from ${author.id || "an unnamed author"} (${decision.code})`
        )
        await this.#client
          .fail(
            delivery.messageId,
            delivery.leaseId,
            false,
            decision.code,
            decision.message
          )
          .catch(() => undefined)
        return
      }
      const sender = author.listed
      if (!sender) {
        // Unreachable: the rule lets in no author the thread does not list.
        throw Object.assign(
          new Error("Worktable delivery has no listed author"),
          { code: "INVALID_DELIVERY" }
        )
      }
      await this.#client.accept(delivery.messageId, delivery.leaseId)
      await reportProgress("working")
      heartbeat = this.#startHeartbeat(heartbeatTick, this.#heartbeatMs)
      turnAbort.signal.addEventListener("abort", stopHeartbeat, { once: true })
      // An earlier lease for this message may still be finishing its turn in
      // this process. Keep this lease alive while waiting for its outcome.
      const claim = await claimSettledDelivery(this.#dedupe, eventId, namespace)
      if (claim.kind === "duplicate") {
        await this.#replyOutbox.delete(eventId).catch((error) => {
          stopOnLocalFailure?.(error)
        })
        await this.#client
          .fail(
            delivery.messageId,
            delivery.leaseId,
            false,
            "DUPLICATE_EVENT",
            "This message was already completed by OpenClaw."
          )
          .catch(() => undefined)
        return
      }
      claimed = true
      // Set when the turn asks nothing and the agent had nothing to add.
      let quiet = false
      await this.#withThreadTurn(conversationId, turnAbort.signal, async () => {
        let retained = await this.#replyOutbox.get(eventId)
        // Kept for a message that has left the turn since, say once it
        // stopped asking: it answers nothing here, so the turn runs again.
        if (
          retained &&
          delivery.kind !== "comments" &&
          delivery.turn &&
          !delivery.turn.messages.some(
            (message) =>
              message.id === (retained!.responseTo ?? retained!.inReplyTo)
          )
        ) {
          await this.#replyOutbox.delete(eventId)
          retained = undefined
        }
        if (retained) retained = turn.upgrade(retained)
        if (!retained) {
          // The turn may have waited behind another in its thread. The rule
          // it meets is the one saved now, not the one it was claimed under.
          const current = decide(this.#access())
          if (!current.allowed) {
            terminalAfterDispatch = true
            throw Object.assign(
              new Error("Refused after waiting for its thread"),
              { code: current.code, authorMessage: current.message }
            )
          }
          // An answer OpenClaw delivers after a restart takes another route
          // to Worktable; this tells that route the answer starts with a topic.
          // A turn that isn't asked clears an ask that route left behind.
          if (turn.nameThread)
            await this.#replyOutbox
              .askTopic(turn.threadTarget)
              .catch(() => undefined)
          else if (delivery.kind !== "comments")
            await this.#replyOutbox
              .forgetTopic(turn.threadTarget)
              .catch(() => undefined)
          // Should OpenClaw finish this turn on its own after a restart, its
          // answer is kept for the turn rather than posted on its own.
          turnsInProcess.set(eventId, "running")
          // Without this record the agent doesn't run: an answer finished
          // after a restart would have nowhere to go but straight out.
          await this.#replyOutbox.beginTurn(turn.threadTarget, {
            eventId,
            reply: turn.retain(""),
            ...(turn.nameThread ? { nameThread: true } : {}),
          })
          // The grant belongs to the connector owner. The speaker does not.
          const guest = delivery.kind === "comments" ? undefined :
            delivery.message.guestDelivery ?? delivery.turn?.messages.find(item => item.guestDelivery)?.guestDelivery
          const dispatchInput = {
            accountId: this.#accountId,
            location,
            conversationId,
            threadTarget: turn.threadTarget,
            ...(location.kind === "space"
              ? { spaceId: location.spaceId }
              : {}),
            threadId: turn.threadId,
            messageId: delivery.messageId,
            body: turn.body,
            ...(turn.agentBody ? { agentBody: turn.agentBody } : {}),
            ...(delivery.worktable ? { worktable: delivery.worktable } : {}),
            ...(turn.nameThread ? { nameThread: true } : {}),
            sender: guest ? { ...sender, id: "guest:" + guest.guestId, name: guest.name + " (guest)" } : sender,
            commandAuthorized: current.owner && !guest,
          }
          const callbacks = {
            onWorking: () => renewLease(),
            onReceiving: (characters: number) =>
              renewLease("receiving", characters),
          }
          const reply = await this.#dispatcher.dispatch(
            dispatchInput,
            callbacks,
            turnAbort.signal
          )
          // OpenClaw returns normally from an interrupted turn. Its output is
          // incomplete, so the message must be retried rather than finalized.
          // A Gateway restart can answer before the channel hears it stop.
          if (turnAbort.signal.aborted || isGatewayRestartNotice(reply))
            throw channelStoppedError()
          if (!reply.trim() && delivery.interrupted) {
            // OpenClaw may still be finishing this turn on its own after the
            // restart; its answer arrives on the outbound route, kept here.
            turnsInProcess.set(eventId, "awaiting")
            const recovered = await this.#awaitRecovered(
              eventId,
              turnAbort.signal
            )
            // Stopped while waiting: the turn waits for its next lease.
            if (turnAbort.signal.aborted) throw channelStoppedError()
            turnsInProcess.set(eventId, "running")
            if (recovered) retained = turn.upgrade(recovered)
          }
          if (!retained && !reply.trim() && turn.quietAllowed) {
            quiet = true
            return
          }
          if (!retained && !reply.trim()) {
            terminalAfterDispatch = true
            // OpenClaw answers nothing to a command from someone it does not
            // take commands from. Say so, rather than report a failed turn.
            if (!current.owner && /^\s*[/!]/.test(turn.body)) {
              throw Object.assign(
                new Error("OpenClaw did not run a command from this author"),
                {
                  code: "COMMANDS_OWNER_ONLY",
                  authorMessage: `Only the person who connected ${this.#name} can use OpenClaw commands.`,
                }
              )
            }
            throw Object.assign(new Error("OpenClaw returned an empty reply"), {
              code: "EMPTY_REPLY",
            })
          }
          if (!retained) {
            retained = turn.retain(reply)
            try {
              await this.#replyOutbox.put(eventId, retained)
            } catch (error) {
              terminalAfterDispatch = true
              throw error
            }
          }
        }
        if (turnAbort.signal.aborted) throw channelStoppedError()
        if (lostLease) throw lostLease
        if (delivery.kind === "comments") {
          await this.#client.replyToComments({
            messageId: delivery.messageId,
            leaseId: delivery.leaseId,
            body: retained.body,
          })
        } else {
          // Others may have written since the turn was handed out: the agent
          // reads what they said, then posts again or, when nothing asked
          // it, stays quiet. The turn never fails to be tried again for it.
          let readThrough: number | undefined
          for (let round = 1; ; round += 1) {
            try {
              await this.#client.reply({
                ...retained,
                ...(delivery.thread.version === 3
                  ? { deliveryLeaseId: delivery.leaseId }
                  : {}),
                ...(readThrough !== undefined ? { readThrough } : {}),
              })
              break
            } catch (error) {
              const moved = movedDetails(error)
              if (!moved || round > MAX_MOVED_ROUNDS) throw error
              readThrough = moved.readThrough
              // The owner rule holds here as for the turn: words from an
              // author it refuses, or one the thread didn't list, never reach
              // the agent.
              const trusted = moved.messages.filter((message) =>
                this.#trustedAuthor(delivery, ownership, message.authorMemberId)
              )
              // Nothing it may read: the answer it wrote from what it could
              // read is posted as it is.
              if (!trusted.length) continue
              const again = await this.#dispatcher.dispatch(
                {
                  accountId: this.#accountId,
                  location,
                  conversationId,
                  threadTarget: turn.threadTarget,
                  ...(location.kind === "space"
                    ? { spaceId: location.spaceId }
                    : {}),
                  threadId: turn.threadId,
                  messageId: `${delivery.messageId}/moved-${round}`,
                  body: movedText(trusted, !turn.quietAllowed),
                  ...(delivery.worktable ? { worktable: delivery.worktable } : {}),
                  sender,
                  commandAuthorized: false,
                },
                {
                  onWorking: () => renewLease(),
                  onReceiving: (characters: number) =>
                    renewLease("receiving", characters),
                },
                turnAbort.signal
              )
              if (turnAbort.signal.aborted || isGatewayRestartNotice(again))
                throw channelStoppedError()
              if (!again.trim()) {
                if (turn.quietAllowed) {
                  quiet = true
                  return
                }
                // An ask still gets its answer: the one already written.
                continue
              }
              const answer: RetainedWorktableReply = {
                ...turn.retain(again),
                idempotencyKey: retained.idempotencyKey,
              }
              await this.#replyOutbox.replace(eventId, answer)
              retained = answer
            }
          }
        }
        replyAppended = true
        if (turn.nameThread)
          await this.#replyOutbox
            .forgetTopic(turn.threadTarget)
            .catch(() => undefined)
      })
      if (quiet) {
        // Nothing asked it, and it had nothing to add: the turn ends without
        // a post, and nothing shows as failed.
        await this.#client
          .fail(
            delivery.messageId,
            delivery.leaseId,
            false,
            "NOTHING_TO_ADD",
            "Nothing to add."
          )
          .catch(() => undefined)
        await this.#dedupe.commit(eventId, { namespace }).catch((error) => {
          stopOnLocalFailure?.(error)
          this.#dedupe.release(eventId, { namespace, error })
        })
        await this.#replyOutbox.delete(eventId).catch(() => undefined)
        await this.#replyOutbox
          .endTurn(turn.threadTarget, eventId)
          .catch(() => undefined)
        this.#logger.info?.(
          `Ended Worktable turn ${delivery.messageId} in ${delivery.threadId} with nothing to add`
        )
        return
      }
      try {
        await this.#dedupe.commit(eventId, { namespace })
      } catch (error) {
        stopOnLocalFailure?.(error)
        this.#dedupe.release(eventId, { namespace, error })
        this.#logger.warn?.(
          `Worktable reply for ${delivery.messageId} was appended, but durable ingress completion failed (${errorCode(error)})`
        )
        return
      }
      await this.#replyOutbox.delete(eventId).catch((error) => {
        stopOnLocalFailure?.(error)
        this.#logger.warn?.(
          `Worktable reply outbox cleanup failed for ${delivery.messageId} (${errorCode(error)})`
        )
      })
      await this.#replyOutbox
        .endTurn(turn.threadTarget, eventId)
        .catch(() => undefined)
      this.#logger.info?.(
        `Completed Worktable message ${delivery.messageId} in ${delivery.threadId}`
      )
    } catch (error) {
      stopOnLocalFailure?.(error)
      if (replyAppended) {
        this.#dedupe.release(eventId, { namespace, error })
        this.#logger.warn?.(
          `Worktable reply for ${delivery.messageId} was already appended; skipped agent redispatch after ${errorCode(error)}`
        )
        return
      }
      if (terminalAfterDispatch) {
        try {
          await this.#dedupe.commit(eventId, { namespace })
        } catch (commitError) {
          stopOnLocalFailure?.(commitError)
          this.#dedupe.release(eventId, {
            namespace,
            error: commitError,
          })
        }
        this.#logger.error?.(
          `Worktable message ${delivery.messageId} ended without a safely retryable reply (${errorCode(error)})`
        )
        await this.#replyOutbox
          .endTurn(turn.threadTarget, eventId)
          .catch(() => undefined)
        await this.#client
          .fail(
            delivery.messageId,
            delivery.leaseId,
            false,
            errorCode(error),
            safeErrorMessage(error)
          )
          .catch(() => undefined)
        return
      }
      if (claimed) this.#dedupe.release(eventId, { namespace, error })
      if (signal?.aborted) {
        this.#logger.info?.(
          `Stopped Worktable message ${delivery.messageId}; its lease will recover`
        )
        return
      }
      if (lostLease) {
        this.#logger.info?.(
          `Worktable message ${delivery.messageId} will continue under its next lease (${errorCode(error)})`
        )
        return
      }
      this.#logger.error?.(
        `Worktable message ${delivery.messageId} failed (${errorCode(error)})`
      )
      await this.#replyOutbox
        .endTurn(turn.threadTarget, eventId)
        .catch(() => undefined)
      await this.#client
        .fail(
          delivery.messageId,
          delivery.leaseId,
          true,
          errorCode(error),
          safeErrorMessage(error)
        )
        .catch(() => undefined)
    } finally {
      turnsInProcess.delete(eventId)
      signal?.removeEventListener("abort", abortTurn)
      turnAbort.signal.removeEventListener("abort", stopHeartbeat)
      stopHeartbeat()
    }
  }

  /**
   * Whether a message by this author may reach the agent, by the owner rule
   * as it stands now: never one the thread didn't list.
   */
  #trustedAuthor(
    delivery: ClaimedWorktableDelivery | ClaimedWorktableComments,
    ownership: Awaited<ReturnType<typeof resolveOwnership>>,
    authorId: string | undefined
  ): boolean {
    if (delivery.kind === "comments" || !authorId) return false
    const listed = delivery.thread.members.find(
      (member) => member.id === authorId
    )
    if (!listed) return false
    const connectedBy =
      listed.kind === "agent"
        ? (delivery.turn?.connectedBy?.[authorId] ?? null)
        : undefined
    return decideAccess(
      this.#access(),
      connectedBy === undefined
        ? ownership
        : { ...ownership, authorOwner: memberId(connectedBy) },
      { id: authorId, kind: listed.kind },
      this.#name
    ).allowed
  }

  /**
   * The answer OpenClaw finished on its own for a turn cut short by a
   * restart, once the outbound route has kept it; undefined if none comes.
   */
  async #awaitRecovered(
    eventId: string,
    signal: AbortSignal
  ): Promise<RetainedWorktableReply | undefined> {
    const deadline = Date.now() + RECOVERED_WAIT_MS
    while (!signal.aborted && Date.now() < deadline) {
      const kept = await this.#replyOutbox.get(eventId).catch(() => undefined)
      if (kept) return kept
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, RECOVERED_POLL_MS)
        signal.addEventListener(
          "abort",
          () => {
            clearTimeout(timer)
            resolve()
          },
          { once: true }
        )
      })
    }
    return undefined
  }

  async #withThreadTurn<T>(
    threadKey: string,
    signal: AbortSignal,
    run: () => Promise<T>
  ): Promise<T> {
    const previous = this.#threadTails.get(threadKey) ?? Promise.resolve()
    let release: (() => void) | undefined
    const own = new Promise<void>((resolve) => {
      release = resolve
    })
    const tail = previous.then(() => own)
    this.#threadTails.set(threadKey, tail)

    let cancelWait: (() => void) | undefined
    const aborted = new Promise<void>((_, reject) => {
      if (signal.aborted) {
        reject(channelStoppedError())
        return
      }
      cancelWait = () => reject(channelStoppedError())
      signal.addEventListener("abort", cancelWait, { once: true })
    })

    try {
      await Promise.race([previous, aborted])
      if (cancelWait) signal.removeEventListener("abort", cancelWait)
      return await run()
    } finally {
      if (cancelWait) signal.removeEventListener("abort", cancelWait)
      release?.()
      if (this.#threadTails.get(threadKey) === tail) {
        this.#threadTails.delete(threadKey)
      }
    }
  }
}
