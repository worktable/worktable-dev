// A guest of a shared Space lives on Cloud's page for it, and may not have it
// open when someone asks them something, or when the owner lets them in. Cloud
// emails them then. It is told who and where, never what was asked.

import {
  COMMENT_HASH_PREFIX,
  documentReferenceHref,
} from "@worktable/types"
import type { SpaceNotice } from "@worktable/hosted-contract"
import { logError } from "./debug-log.ts"
import { sendSpaceNotice } from "./linked-runtime.ts"
import { cachedParticipants } from "./participant-store.ts"
import { asksPerson } from "./pending.ts"
import { onPendingChange, type PendingEntry } from "./pending-list.ts"
import {
  guestPrincipalId,
  guestsIn,
  openShare,
  type SpaceGuest,
} from "./space-share-store.ts"
import { wsManager } from "./ws.ts"

/** Someone who has the Space open likely answers, or at least sees it, by then. */
const HAS_IT_OPEN_MS = 10 * 60_000

const keyOf = (guest: SpaceGuest) => `principal:${guestPrincipalId(guest.id)}`

/** The guest an item in the pending list asks, when it asks one in person. */
function guestAsked({ recipient, scope, source }: PendingEntry) {
  if (source.kind !== "threadRequest" && source.kind !== "comment") return null
  const share = scope.spaceId === null ? null : openShare(scope.spaceId)
  const guest =
    share &&
    guestsIn(share).find(
      (candidate) =>
        candidate.status === "joined" &&
        cachedParticipants().get(keyOf(candidate))?.id ===
          recipient.participantId
    )
  return guest ? { guest, source } : null
}

function pathOf(
  spaceId: string,
  source: Extract<PendingEntry["source"], { kind: "threadRequest" | "comment" }>
): string {
  return source.kind === "comment"
    ? `${documentReferenceHref(spaceId, source.path)}#${COMMENT_HASH_PREFIX}${source.annotationId}`
    : `/spaces/${encodeURIComponent(spaceId)}/threads/${encodeURIComponent(source.threadId)}?message=${encodeURIComponent(source.messageId)}`
}

function tell(notice: SpaceNotice): void {
  void sendSpaceNotice(notice).catch((error: unknown) => {
    // It waits in the Space all the same.
    console.warn("[space-guests] could not tell a guest:", logError(error))
  })
}

/** The owner let this person in, who may have gone since they asked. */
export function tellGuestLetIn({ share, subject }: SpaceGuest): void {
  tell({ about: "joined", share, subject })
}

/** Start telling guests what they are asked. Returns what stops it. */
export function startSpaceGuestNotices(): () => void {
  const held = new Map<string, ReturnType<typeof setTimeout>>()
  const drop = (itemId: string) => {
    clearTimeout(held.get(itemId))
    held.delete(itemId)
  }
  const stop = onPendingChange(({ type, entry }) => {
    if (type === "closed") return drop(entry.itemId)
    const asked = type === "added" ? guestAsked(entry) : null
    if (!asked || !asksPerson(asked.source)) return
    const { guest, source } = asked
    const send = () => {
      held.delete(entry.itemId)
      // Taken out, or left, meanwhile.
      if (!guestAsked(entry)) return
      tell({
        about: "asked",
        share: guest.share,
        subject: guest.subject,
        from: source.from.name?.trim().slice(0, 200) || "Someone",
        path: pathOf(guest.spaceId, source),
      })
    }
    if (!wsManager.hasPerson(keyOf(guest))) return send()
    const timer = setTimeout(send, HAS_IT_OPEN_MS)
    timer.unref?.()
    held.set(entry.itemId, timer)
  })
  return () => {
    stop()
    for (const itemId of [...held.keys()]) drop(itemId)
  }
}
