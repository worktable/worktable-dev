// A guest of a shared Space lives on Cloud's page for it, and may not have it
// open when someone asks or answers them or their agent, or when the owner lets
// them in. Cloud emails them then. It is told who and where, never what was
// written.

import {
  COMMENT_HASH_PREFIX,
  documentReferenceHref,
} from "@worktable/types"
import type { SpaceNotice } from "@worktable/hosted-contract"
import { logError } from "./debug-log.ts"
import { sendSpaceNotice } from "./linked-runtime.ts"
import { hasPanelOpen } from "./mcp/panel/sockets.ts"
import { cachedParticipants } from "./participant-store.ts"
import { asksPerson } from "./pending.ts"
import { onPendingChange, type PendingEntry } from "./pending-list.ts"
import {
  guestPrincipalId,
  guestSpace,
  guestsIn,
  openShare,
  type SpaceGuest,
} from "./space-share-store.ts"

/** Someone who has the Space open, or their agent, likely answers by then. */
const MAY_ANSWER_MS = 10 * 60_000
const AGAIN_MS = 5 * 60_000

/** The guest an item in the pending list is for, when it asks or answers one in person. */
function guestTold({ recipient, scope, source }: PendingEntry) {
  if (source.kind !== "threadRequest" && source.kind !== "threadReply" && source.kind !== "comment") return null
  const share = scope.spaceId === null ? null : openShare(scope.spaceId)
  const guest =
    share &&
    guestsIn(share).find(
      (candidate) =>
        candidate.status === "joined" &&
        cachedParticipants().get(`principal:${guestPrincipalId(candidate.id)}`)
          ?.id === recipient.participantId
    )
  return guest &&
    (source.kind === "threadReply" || asksPerson(source, guest.id))
    ? { guest, source }
    : null
}

function pathOf(
  spaceId: string,
  source: Extract<PendingEntry["source"], { kind: "threadRequest" | "threadReply" | "comment" }>
): string {
  return source.kind === "comment"
    ? `${documentReferenceHref(spaceId, source.path)}#${COMMENT_HASH_PREFIX}${source.annotationId}`
    : `/spaces/${encodeURIComponent(spaceId)}/threads/${encodeURIComponent(source.threadId)}?message=${encodeURIComponent(source.messageId)}`
}

// What a guest is still to be told, by what it is about: until they have had
// time to see it themselves, or while Cloud can't be reached.
const held = new Map<string, ReturnType<typeof setTimeout>>()

function drop(about: string): void {
  clearTimeout(held.get(about))
  held.delete(about)
}

/** Tells Cloud in `wait`, and again later while it can't. `notice` is null once it no longer holds. */
function tell(
  about: string,
  notice: () => SpaceNotice | null,
  wait: number
): void {
  drop(about)
  const timer = setTimeout(() => {
    held.delete(about)
    const said = notice()
    if (!said) return
    void sendSpaceNotice(said).catch((error: unknown) => {
      console.warn("[space-guests] could not tell a guest:", logError(error))
      tell(about, notice, AGAIN_MS)
    })
  }, wait)
  timer.unref?.()
  held.set(about, timer)
}

/** The owner let this person in, who may have gone since they asked. */
export function tellGuestLetIn({ id, share, subject }: SpaceGuest): void {
  tell(
    id,
    () =>
      guestSpace(id) === null ? null : { about: "joined", share, subject },
    0
  )
}

/** Start telling guests who wrote to them. Returns what stops it. */
export function startSpaceGuestNotices(): () => void {
  const stop = onPendingChange(({ type, entry }) => {
    // Answered, read, resolved or taken back.
    if (type === "closed") return drop(entry.itemId)
    const told = type === "added" ? guestTold(entry) : null
    if (!told) return
    const { guest, source } = told
    tell(
      entry.itemId,
      () =>
        guestTold(entry) && {
          about: "asked",
          share: guest.share,
          subject: guest.subject,
          from: source.from.name?.trim().slice(0, 200) || "Someone",
          path: pathOf(guest.spaceId, source),
        },
      entry.forAgent || hasPanelOpen(guestPrincipalId(guest.id))
        ? MAY_ANSWER_MS
        : 0
    )
  })
  return () => {
    stop()
    for (const about of [...held.keys()]) drop(about)
  }
}
