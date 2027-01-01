import { useMemo } from "react"
import { useQuery } from "@tanstack/react-query"
import { readPassageAuthor } from "@/lib/documents-api"
import { browserTeamMemberId } from "@/lib/team-context"
import type { ActivityActor, DocumentPage } from "@worktable/types"
import { useDeploymentInfo } from "@/hooks/use-deployment-info"
import { useWorkspace } from "@/lib/queries"
import { useSpaceParticipants } from "@/lib/threads-queries"
import type { ThreadParticipant } from "@/lib/threads-api"

export const NO_RECIPIENT = "none"

/**
 * Who has changed a Doc, newest first. Until the Space's activity summary is
 * built (after a restart) the page has none, so the last writer stands in.
 */
export function docContributors(
  page: Pick<DocumentPage, "contributors" | "provenance"> | null | undefined
): readonly ActivityActor[] | undefined {
  if (page?.contributors) return page.contributors.recent
  const provenance = page?.provenance
  const writer = provenance?.updatedBy
  if (!writer) return undefined
  // MCP writes record the principal itself, which for a Teams agent starts
  // with "agent:"; REST writes add that prefix to the principal.
  if (provenance.source === "mcp") return [{ kind: "agent", id: writer }]
  return writer.startsWith("agent:")
    ? [{ kind: "agent", id: writer.slice("agent:".length) }]
    : undefined
}

/** Selected text a comment is about. */
export interface CommentPassage {
  docPath: string
  quote: string
  prefix?: string
  suffix?: string
}

/** Who a comment in this Space can go to, and who it goes to unless changed. */
export interface CommentRecipients {
  /** Who wrote the selected text is still being looked up. */
  settling: boolean
  options: ThreadParticipant[]
  /** The agent that most recently changed the Doc, when it can be sent to. */
  suggested: string
  /** Who wrote the selected text, when they can be sent to. */
  writer?: string
  /** The person commenting. */
  self?: string
}

/**
 * The people and agents a comment can be sent to. It suggests whoever wrote
 * the selected text, or else the agent that last changed the Doc, since that
 * is usually who the comment is for; and no one when the writer of the text
 * is the person commenting.
 */
export function useCommentRecipients(
  spaceId: string | undefined,
  contributors: readonly ActivityActor[] | undefined,
  open: boolean,
  passage?: CommentPassage
): CommentRecipients | null {
  const enabled =
    useDeploymentInfo().data?.capabilities.commentRecipients === true
  const active = enabled && open && Boolean(spaceId)
  const participants = useSpaceParticipants(spaceId ?? "", active)
  const author = useQuery({
    queryKey: [
      "passage-author",
      spaceId,
      passage?.docPath,
      passage?.quote,
      passage?.prefix,
      passage?.suffix,
    ],
    queryFn: () => readPassageAuthor(spaceId!, passage!.docPath, passage!),
    enabled: active && Boolean(passage?.quote.trim()),
    staleTime: 30_000,
  })
  const workspace = useWorkspace().data
  const presentations = workspace?.presentations
  const person = workspace?.person
  return useMemo(() => {
    if (!enabled || !participants.data) return null
    const options = participants.data.participants.filter(
      (participant) => participant.kind !== "system"
    )
    const offered = new Set(options.map((participant) => participant.id))
    const participantOf = (id: string) =>
      presentations?.[id]?.participantId ?? presentations?.[id]?.id ?? id
    const writer = author.data?.author
    // Who shared the Space with the reader, a guest.
    const owner = workspace?.sharedSpace
      ? participantOf("local:owner")
      : undefined
    // Without Teams the owner's own writes are recorded as "user".
    const localOwner =
      !browserTeamMemberId() && ["user", "human"].includes(writer?.by ?? "")
    const writerId = writer
      ? localOwner && owner
        ? owner
        : participantOf(writer.by)
      : null
    const self =
      writer &&
      ((localOwner && !owner) ||
        writerId === person?.id ||
        writer.by === person?.activityId)
    const suggested = self
      ? NO_RECIPIENT
      : writerId && offered.has(writerId)
        ? writerId
        : ((contributors ?? [])
            .filter((actor) => actor.kind === "agent")
            .map((actor) => participantOf(actor.id))
            .find((id) => offered.has(id)) ?? NO_RECIPIENT)
    return {
      options,
      // A guest's comment that suggests nobody is for who shared the Space.
      suggested:
        suggested === NO_RECIPIENT && owner && offered.has(owner)
          ? owner
          : suggested,
      settling: author.isLoading,
      ...(writerId && offered.has(writerId) ? { writer: writerId } : {}),
      ...(person?.id ? { self: person.id } : {}),
    }
  }, [enabled, participants.data, presentations, contributors, author.data, author.isLoading, person, workspace?.sharedSpace])
}

/** Someone a comment or message can go to. */
interface PlaceholderRecipient {
  kind: "human" | "agent" | "system"
  name: string
}

/** A comment box's placeholder, by who the comment goes to. */
export function commentPlaceholder(recipient: PlaceholderRecipient | undefined): string {
  if (recipient?.kind === "agent") return `Ask ${recipient.name}…`
  if (recipient?.kind === "human") return `Write to ${recipient.name}…`
  return "Leave a note…"
}
