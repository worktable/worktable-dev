import { createClaimableDedupe } from "openclaw/plugin-sdk/persistent-dedupe"
import {
  decideAccess,
  memberId,
  resolveOwnership,
  type WorktableAccess,
} from "./access.js"
import type { ReplyOutbox, RetainedWorktableReply } from "./reply-outbox.js"
import { createHash } from "node:crypto"
import type {
  AgentDispatcher,
  ClaimedWorktableComments,
  ClaimedWorktableReply,
  ClaimedWorktableDelivery,
  WorktableClient,
  WorktableParticipant,
  WorktableThreadLocation,
} from "./types.js"

const HEARTBEAT_MS = 15_000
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
  return location.kind === "space"
    ? `thread:${location.spaceId}/${delivery.threadId}`
    : `thread:${delivery.threadId}`
}

function deliveryEventId(delivery: ClaimedWorktableDelivery): string {
  return `${deliveryConversationId(delivery)}/${delivery.messageId}`
}

/**
 * The message's author as the thread lists them, under the name they posted
 * as. An author the thread does not list is nobody this OpenClaw answers.
 */
function deliveryAuthor(
  delivery: ClaimedWorktableDelivery
): { id: string; listed?: WorktableParticipant } {
  const id = delivery.message.authorMemberId ?? delivery.message.authorId ?? ""
  const member = delivery.thread.members.find(
    (participant) => participant.id === id
  )
  if (!id || !member) return { id }
  const identity = delivery.thread.identities.find(
    (candidate) =>
      candidate.id === delivery.message.authorIdentityId &&
      candidate.memberId === id
  )
  return { id, listed: { ...member, name: identity?.name ?? member.name } }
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
  return {
    conversationId: deliveryConversationId(delivery),
    eventId: deliveryEventId(delivery),
    threadTarget: deliveryThreadTarget(delivery),
    threadId: delivery.threadId,
    body: delivery.message.body,
    authors: [deliveryAuthor(delivery)],
    retain: (reply) => ({
      location,
      ...(location.kind === "space" ? { spaceId: location.spaceId } : {}),
      threadId: delivery.threadId,
      inReplyTo: delivery.messageId,
      responseTo: delivery.messageId,
      authorIdentityId: delivery.identityId,
      body: portableWorktableDocLinks(
        reply,
        location.kind === "space" ? location.spaceId : "",
        worktableOrigin
      ),
      idempotencyKey: `openclaw:${delivery.messageId}:${delivery.identityId}:reply`,
    }),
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

/**
 * A reply to this agent's message or comment, as a turn in the conversation
 * it belongs to. It asks nothing, so its retained answer, when the agent has
 * one, goes back without asking anything in return.
 */
function replyTurn(
  delivery: ClaimedWorktableReply,
  worktableOrigin: string | undefined
): DeliveryTurn {
  if (delivery.on === "thread") {
    const asMessage = { ...delivery, kind: undefined } as ClaimedWorktableDelivery
    const turn = threadTurn(asMessage, worktableOrigin)
    const author = turn.authors[0]?.listed?.name ?? "Someone"
    return {
      ...turn,
      body: `${author} replied to your message in Worktable. Nothing is owed: answer only if it needs an answer, and otherwise reply with exactly NO_REPLY.\n\n${delivery.message.body}`,
      retain: (reply) => ({
        ...turn.retain(reply),
        responseTo: undefined,
        idempotencyKey: `openclaw:${delivery.messageId}:${delivery.identityId}:reply`,
      }),
      // A retained answer recovered later still asks nothing back.
      upgrade: (reply) => ({ ...turn.upgrade(reply), responseTo: undefined }),
    }
  }
  const { spaceId, path, comment } = delivery
  const conversationId = `${spaceId}/comments/${comment.annotationId}`
  return {
    conversationId,
    eventId: `${conversationId}/${delivery.messageId}`,
    threadTarget: `comments:${spaceId}/${comment.annotationId}`,
    threadId: `comments:${path}`,
    body: `${comment.from.name} replied to you on comment ${comment.annotationId} on \`${path}\` in Space \`${spaceId}\`. Nothing is owed: answer only if it needs an answer, and otherwise reply with exactly NO_REPLY.\n\n${comment.body}`,
    authors: [
      {
        id: comment.from.id,
        listed: comment.from,
        ...(comment.from.connectedBy !== undefined
          ? { connectedBy: comment.from.connectedBy }
          : {}),
      },
    ],
    retain: (reply) => ({
      comments: true,
      location: { kind: "space", spaceId },
      spaceId,
      threadId: conversationId,
      inReplyTo: delivery.messageId,
      body: reply,
      idempotencyKey: `openclaw:${conversationId}/${delivery.messageId}:reply`,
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
    delivery:
      | ClaimedWorktableDelivery
      | ClaimedWorktableComments
      | ClaimedWorktableReply,
    signal?: AbortSignal,
    stopOnLocalFailure?: (error: unknown) => void
  ): Promise<void> {
    const namespace = this.#accountId
    const location: WorktableThreadLocation =
      delivery.kind === "reply" && delivery.on === "comment"
        ? { kind: "space", spaceId: delivery.spaceId }
        : delivery.location
    const turn =
      delivery.kind === "comments"
        ? commentsTurn(delivery)
        : delivery.kind === "reply"
          ? replyTurn(delivery, this.#worktableOrigin)
          : threadTurn(delivery, this.#worktableOrigin)
    // A reply asks nothing: a turn that says nothing ends it quietly.
    let quiet = false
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
      await this.#withThreadTurn(conversationId, turnAbort.signal, async () => {
        let retained = await this.#replyOutbox.get(eventId)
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
          const reply = await this.#dispatcher.dispatch(
            {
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
              sender,
              commandAuthorized: current.owner,
              ...(delivery.kind === "reply" ? { optional: true } : {}),
            },
            {
              onWorking: () => renewLease(),
              onReceiving: (characters) => renewLease("receiving", characters),
            },
            turnAbort.signal
          )
          // OpenClaw returns normally from an interrupted turn. Its output is
          // incomplete, so the message must be retried rather than finalized.
          // A Gateway restart can answer before the channel hears it stop.
          if (turnAbort.signal.aborted || isGatewayRestartNotice(reply))
            throw channelStoppedError()
          // A reply asks nothing: no answer, or OpenClaw's silent token, ends it.
          if (delivery.kind === "reply" && (!reply.trim() || /^no_reply$/i.test(reply.trim()))) {
            quiet = true
            return
          }
          if (!reply.trim()) {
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
          retained = turn.retain(reply)
          try {
            await this.#replyOutbox.put(eventId, retained)
          } catch (error) {
            terminalAfterDispatch = true
            throw error
          }
        }
        if (turnAbort.signal.aborted) throw channelStoppedError()
        if (lostLease) throw lostLease
        if (delivery.kind === "reply" && delivery.on === "comment")
          await this.#client.answerComments({
            spaceId: delivery.spaceId,
            annotationIds: [delivery.comment.annotationId],
            body: retained.body,
            deliveryId: turn.eventId,
          })
        else if (delivery.kind === "reply")
          await this.#client.reply(retained)
        else if (delivery.kind === "comments")
          await this.#client.replyToComments({
            messageId: delivery.messageId,
            leaseId: delivery.leaseId,
            body: retained.body,
          })
        else
          await this.#client.reply({
            ...retained,
            ...(delivery.thread.version === 3
              ? { deliveryLeaseId: delivery.leaseId }
              : {}),
          })
        replyAppended = true
      })
      // The reply was seen, whether or not the agent said anything.
      if (delivery.kind === "reply") {
        await this.#client.handled(delivery.messageId, delivery.leaseId)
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
      this.#logger.info?.(
        `Completed Worktable message ${delivery.messageId} in ${turn.threadId}`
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
      signal?.removeEventListener("abort", abortTurn)
      turnAbort.signal.removeEventListener("abort", stopHeartbeat)
      stopHeartbeat()
    }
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
