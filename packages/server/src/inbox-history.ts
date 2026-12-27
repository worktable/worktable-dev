import type { PendingItem } from "@worktable/types"
import type { CommentPlace, IndexedComment } from "./pending-list.ts"
import type { ThreadDigest } from "./thread-store.ts"

type Request = Extract<
  PendingItem,
  { kind: "threadRequest" | "commentRequest" }
>
export interface ClosedRequest {
  participantId: string
  closed: Request
  documentId?: string
}

const retention = 30 * 86_400_000
function recent(at: string | undefined, now: number): at is string {
  if (!at) return false
  const time = Date.parse(at)
  return time <= now && time > now - retention
}

// The original request owns its resolution. Project it alongside the open
// index so a restart, rename or deletion needs no separate history write.
export function threadHistory({
  summary,
  requests,
}: ThreadDigest): ClosedRequest[] {
  const result: ClosedRequest[] = []
  const now = Date.now()
  for (const request of requests) {
    const ask = request.responseRequest
    const at = ask.resolvedAt ?? request.repliedAt
    if (ask.status === "open" || !recent(at, now)) continue
    const participantId = summary.identities.find(
      (i) => i.id === ask.identityId
    )?.memberId
    if (
      !participantId ||
      !summary.members.some((m) => m.id === participantId && m.kind === "human")
    )
      continue
    const author = summary.members.find((m) => m.id === request.authorMemberId)
    if (!author) continue
    result.push({
      participantId,
      closed: {
        kind: "threadRequest",
        id: `history:thread:${summary.id}:${request.messageId}`,
        at,
        outcome: ask.status === "responded" ? "answered" : "closed",
        spaceId:
          summary.location.kind === "space" ? summary.location.spaceId : null,
        threadId: summary.id,
        threadTitle: summary.title,
        messageId: request.messageId,
        from: {
          kind: author.kind === "human" ? "person" : author.kind,
          id: author.id,
          name: author.name,
        },
        excerpt: "",
        ...(request.question ? { question: request.question } : {}),
      },
    })
  }
  return result
}

export function commentHistory(
  spaceId: string,
  annotation: IndexedComment,
  place: CommentPlace
): ClosedRequest[] {
  const result: ClosedRequest[] = []
  const now = Date.now()
  for (const ask of annotation.requests ?? []) {
    const at =
      ask.closedAt ??
      (annotation.status === "resolved"
        ? annotation.resolution?.resolvedAt
        : undefined)
    if (ask.to.kind !== "human" || !recent(at, now)) continue
    const author =
      annotation.thread?.find((m) => m.id === ask.requestedIn)?.author ??
      annotation.author
    result.push({
      participantId: ask.to.id,
      documentId: place.documentId,
      closed: {
        kind: "commentRequest",
        id: `history:comment:${annotation.id}:${ask.id}`,
        at,
        outcome: ask.status === "replied" ? "answered" : "closed",
        spaceId,
        docPath: place.path,
        annotationId: annotation.id,
        from: {
          kind: author.type === "user" ? "person" : author.type,
          id: author.id,
          name: author.name,
        },
        excerpt: "",
      },
    })
  }
  return result
}

/** The latest resolution per conversation and person, separate from delivery marks. */
export class InboxHistory {
  private recipients = new Map<string, Map<string, ClosedRequest>>()
  private groups = new Map<string, Set<string>>()

  keys() {
    return this.groups.keys()
  }

  replace(group: string, requests: ClosedRequest[]) {
    for (const id of this.groups.get(group) ?? []) {
      const rows = this.recipients.get(id)!
      rows.delete(group)
      if (!rows.size) this.recipients.delete(id)
    }
    this.groups.delete(group)
    if (!requests.length) return
    const people = new Set<string>()
    this.groups.set(group, people)
    for (const request of requests) {
      const id = request.participantId
      people.add(id)
      let rows = this.recipients.get(id)
      if (!rows) this.recipients.set(id, (rows = new Map()))
      const previous = rows.get(group)?.closed
      // Answering one question withdraws its siblings at the same instant.
      if (
        !previous ||
        previous.at < request.closed.at ||
        (previous.at === request.closed.at &&
          (request.closed.outcome === "answered" ||
            // Of those let go together, a question says most.
            ("question" in request.closed && previous.outcome !== "answered")))
      ) {
        rows.set(group, request)
      }
    }
  }

  forParticipant(id: string) {
    const now = Date.now()
    return [...(this.recipients.get(id)?.values() ?? [])]
      .filter((row) => recent(row.closed.at, now))
      .sort((a, b) => b.closed.at.localeCompare(a.closed.at))
  }
}
