import type { ThreadLocation } from "@worktable/types"
import { mentionAsksByMessage, messageAsks, threadLocationKey } from "@worktable/types"
import { onWorkspaceChange, threadEventLocation } from "./workspace-events.ts"
import { readThread } from "./thread-store.ts"
import { timing } from "./request-timing.ts"
import {
  isWorkspaceDraining,
  onWorkspaceDrain,
} from "./workspace-request-lifecycle.ts"

type Resolve = () => void

const threadWaiters = new Map<string, Set<Resolve>>()
const inboxWaiters = new Map<string, Set<Resolve>>()
const threadRevisions = new Map<string, number>()
const inboxRevisions = new Map<string, number>()

function wake(
  map: Map<string, Set<Resolve>>,
  revisions: Map<string, number>,
  key: string
): void {
  revisions.set(key, (revisions.get(key) ?? 0) + 1)
  const waiters = map.get(key)
  if (!waiters) return
  map.delete(key)
  for (const resolve of waiters) resolve()
}

onWorkspaceChange(async (event) => {
  if (event.type === "thread") {
    const location = threadEventLocation(event)
    wake(
      threadWaiters,
      threadRevisions,
      `${threadLocationKey(location)}\0${event.threadId}`
    )
    wake(threadWaiters, threadRevisions, event.threadId)
    try {
      const thread = await readThread(location, event.threadId)
      // An agent's mentions only tell; an assignment, or a person's mention,
      // asks, and wakes the inbox it waits in.
      const mentions = mentionAsksByMessage(thread)
      const requestedIdentityIds = new Set(
        thread.messages.flatMap((message) =>
          messageAsks(thread, message, mentions).map((ask) => ask.identityId)
        )
      )
      const memberIds = new Set(
        thread.identities
          .filter((identity) => requestedIdentityIds.has(identity.id))
          .map((identity) => identity.memberId)
      )
      for (const memberId of memberIds) {
        wake(inboxWaiters, inboxRevisions, memberId)
      }
    } catch {
      // Deletions still wake thread readers. There is no remaining portable
      // membership or recipient set to target at the inbox layer.
    }
  } else if (event.type === "threadActivity") {
    const location = threadEventLocation(event)
    wake(
      threadWaiters,
      threadRevisions,
      `${threadLocationKey(location)}\0${event.threadId}`
    )
    wake(threadWaiters, threadRevisions, event.threadId)
    wake(inboxWaiters, inboxRevisions, event.participantId)
  }
})

function wait(
  map: Map<string, Set<Resolve>>,
  revisions: Map<string, number>,
  key: string,
  timeoutMs: number,
  afterRevision: number,
  signal?: AbortSignal
): Promise<boolean> {
  if ((revisions.get(key) ?? 0) !== afterRevision) {
    return Promise.resolve(true)
  }
  // A backup or replacement is waiting on admitted requests, or the caller
  // has gone: answer now.
  if (timeoutMs <= 0 || isWorkspaceDraining() || signal?.aborted)
    return Promise.resolve(false)
  // A held long-poll is reported as `wait`, not counted as a slow request.
  return timing.span("wait", () => new Promise<boolean>((resolve) => {
    const waiters = map.get(key) ?? new Set<Resolve>()
    let settled = false
    const finish = (changed: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      stopOnDrain()
      signal?.removeEventListener("abort", onAbort)
      waiters.delete(onChange)
      if (waiters.size === 0) map.delete(key)
      resolve(changed)
    }
    const onChange = () => finish(true)
    const onAbort = () => finish(false)
    waiters.add(onChange)
    map.set(key, waiters)
    const timer = setTimeout(() => finish(false), timeoutMs)
    const stopOnDrain = onWorkspaceDrain(() => finish(false))
    signal?.addEventListener("abort", onAbort, { once: true })
  }))
}

export function threadSignalRevision(
  locationOrThreadId: ThreadLocation | string,
  threadId?: string
): number {
  const key =
    typeof locationOrThreadId === "string"
      ? locationOrThreadId
      : `${threadLocationKey(locationOrThreadId)}\0${threadId ?? ""}`
  return threadRevisions.get(key) ?? 0
}

/** SPIKE: wake a participant's waiting claim for something other than a thread. */
export function signalInbox(participantId: string): void {
  wake(inboxWaiters, inboxRevisions, participantId)
}

export function inboxSignalRevision(participantId: string): number {
  return inboxRevisions.get(participantId) ?? 0
}

export function waitForThreadSignal(
  locationOrThreadId: ThreadLocation | string,
  threadIdOrTimeout: string | number,
  timeoutOrRevision?: number,
  afterRevision?: number
): Promise<boolean> {
  const qualified = typeof locationOrThreadId !== "string"
  const threadId = qualified ? String(threadIdOrTimeout) : locationOrThreadId
  const key = qualified
    ? `${threadLocationKey(locationOrThreadId)}\0${threadId}`
    : threadId
  const timeoutMs = qualified
    ? (timeoutOrRevision ?? 0)
    : Number(threadIdOrTimeout)
  const revision =
    afterRevision ??
    (qualified
      ? threadSignalRevision(locationOrThreadId, threadId)
      : (timeoutOrRevision ?? threadSignalRevision(threadId)))
  return wait(threadWaiters, threadRevisions, key, timeoutMs, revision)
}

export function waitForInboxSignal(
  participantId: string,
  timeoutMs: number,
  afterRevision = inboxSignalRevision(participantId),
  signal?: AbortSignal
): Promise<boolean> {
  return wait(
    inboxWaiters,
    inboxRevisions,
    participantId,
    timeoutMs,
    afterRevision,
    signal
  )
}
