// ============================================================
// A shared Space, as the person who shares it sees it
// ============================================================
//
// What guests will see, who is in, which agent answers them, and starting and
// stopping. The guests' side is space-guests.ts; who is let in is kept in
// space-share-store.ts.

import type {
  PendingItem,
  SharedSpaceContents,
  SharedSpaceGuest,
  SharedSpacesSummary,
  SpaceFile,
  SpaceSharing,
} from "@worktable/types"
import { sharedSpaceSides } from "./agent-owner.ts"
import { listAnnotations } from "./annotation-store.ts"
import { ownerIdentity } from "./auth.ts"
import { getWorkspaceCollaborationEpoch } from "./collaboration-epoch.ts"
import { BUILTIN_DOCUMENT_FORMATS } from "./document-format-registry.ts"
import { readDocumentIdentities } from "./document-query.ts"
import { getSpaceLinkGraph } from "./link-graph.ts"
import { linkOwner } from "./linked-runtime.ts"
import { canShareSpaces, spaceShareLink } from "./linked-sharing.ts"
import { resolveParticipant } from "./participant-store.ts"
import { listRecordCollections } from "./record-store.ts"
import { tellGuestLetIn } from "./space-guest-notices.ts"
import { introduceGuest } from "./space-guests.ts"
import {
  guestById,
  guestsIn,
  openShare,
  openShares,
  quietSince,
  setGuestStatus,
  startShare,
  stopShare,
  updateShare,
  type SpaceGuest,
  type SpaceShare,
} from "./space-share-store.ts"
import { getSpaceArchiveInfo, readSpace } from "./store.ts"
import { teamsEnabled } from "./team-database.ts"
import {
  listThreadParticipantsForDisplay,
  listThreads,
} from "./thread-service.ts"

/** Broken links and missing pictures named one by one. */
const BROKEN_MAX = 50

export class SpaceSharingError extends Error {
  readonly status: 400 | 404 | 409
  constructor(status: 400 | 404 | 409, message: string) {
    super(message)
    this.name = "SpaceSharingError"
    this.status = status
  }
}

/** The name an owner goes by until they give theirs. */
const UNNAMED = "Owner"

/** What guests will call the person who shares, when that is known. */
async function sharerName(): Promise<string | null> {
  const { participant } = await resolveParticipant(ownerIdentity())
  if (participant.name !== UNNAMED) return participant.name
  return (await linkOwner())?.name?.trim().slice(0, 100) || null
}

async function requireSpace(spaceId: string): Promise<void> {
  const { data } = await readSpace(spaceId)
  if (!data) throw new SpaceSharingError(404, "Space not found.")
  if (getSpaceArchiveInfo(data))
    throw new SpaceSharingError(409, "Restore this Space to share it.")
}

/** The owner's agents that could answer guests, those that answer by themselves first. */
async function answerers(spaceId: string) {
  const { participants } = await listThreadParticipantsForDisplay(
    ownerIdentity(),
    { kind: "space", spaceId }
  )
  const guests = await sharedSpaceSides()
  return participants
    .filter(({ id, kind }) => kind === "agent" && !guests.has(id))
    .map(({ id, name, alwaysOn }) => ({ id, name, alwaysOn }))
    .sort(
      (a, b) =>
        Number(b.alwaysOn) - Number(a.alwaysOn) || a.name.localeCompare(b.name)
    )
}

/** Everything in the Space that someone let into it can open. */
export async function sharedSpaceContents(
  spaceId: string
): Promise<SharedSpaceContents> {
  const [{ catalog, identities }, collections, threads, comments, graph] =
    await Promise.all([
      readDocumentIdentities(spaceId),
      listRecordCollections(spaceId),
      listThreads(ownerIdentity(), { kind: "space", spaceId }),
      listAnnotations(spaceId, { includeResolved: true, limit: 1 }),
      getSpaceLinkGraph(spaceId),
    ])
  const formats = new Map(
    catalog.entries.flatMap((entry) =>
      entry.kind === "document"
        ? [[entry.descriptor.documentId, entry.descriptor.format.id] as const]
        : []
    )
  )
  const items: SharedSpaceContents["items"] = [...identities.current]
    .map(([id, { path, title }]) => ({
      kind:
        formats.get(id) === BUILTIN_DOCUMENT_FORMATS.file
          ? ("file" as const)
          : ("doc" as const),
      path,
      title,
    }))
    .sort((a, b) => a.path.localeCompare(b.path))
  const titles = new Map(items.map(({ path, title }) => [path, title]))
  return {
    items,
    collections: collections.map(({ id, name, count }) => ({ id, name, count })),
    threads: threads.map(({ summary: { id, title } }) => ({ id, title })),
    comments: comments.total,
    archived: identities.archived.size,
    broken: graph.broken.slice(0, BROKEN_MAX).map(({ docPath, target }) => ({
      path: docPath,
      title: titles.get(docPath) ?? docPath,
      target,
    })),
  }
}

const guestView = (guest: SpaceGuest): SharedSpaceGuest => ({
  id: guest.id,
  name: guest.name,
  ...(guest.email ? { email: guest.email } : {}),
  status: guest.status === "waiting" ? "waiting" : "joined",
  since: guest.joinedAt ?? guest.askedAt,
  ...(guest.lastSeenAt ? { lastSeenAt: guest.lastSeenAt } : {}),
  agent: guest.answers?.name ?? null,
})

function shareView(share: SpaceShare): NonNullable<SpaceSharing["share"]> {
  return {
    // Null while Cloud can't be reached through Link: it still stands.
    link: spaceShareLink(share.token),
    createdAt: share.createdAt,
    answers: share.answers,
    guests: guestsIn(share)
      .map(guestView)
      .sort(
        (a, b) =>
          Number(b.status === "waiting") - Number(a.status === "waiting") ||
          a.since.localeCompare(b.since)
      ),
  }
}

/** Sharing as it stands, for the Share dialog. */
export async function spaceSharing(spaceId: string): Promise<SpaceSharing> {
  await requireSpace(spaceId)
  const share = openShare(spaceId)
  const [agents, ownerName] = await Promise.all([
    answerers(spaceId),
    sharerName(),
  ])
  return {
    share: share ? shareView(share) : null,
    agents,
    ownerName: share?.ownerName ?? ownerName,
  }
}

/** Which Spaces are shared, with whom, and who waits. In memory: every page carries it. */
export function sharedSpacesSummary(): SharedSpacesSummary {
  return {
    available: canShareSpaces(),
    spaces: Object.fromEntries(
      openShares().map((share) => {
        const guests = guestsIn(share)
        const joined = guests.filter(({ status }) => status === "joined")
        return [
          share.spaceId,
          {
            waiting: guests.length - joined.length,
            guests: joined.map(({ id, name }) => ({ id, name })),
          },
        ]
      })
    ),
  }
}

/** What sharing asks the owner: letting someone in, and going on when quiet. */
export function pendingSpaceSharing(spaces: SpaceFile[]): PendingItem[] {
  const names = new Map(
    spaces
      .filter((space) => !getSpaceArchiveInfo(space))
      .map(({ id, name }) => [id, name])
  )
  return openShares().flatMap((share): PendingItem[] => {
    const { spaceId } = share
    const spaceName = names.get(spaceId)
    if (spaceName === undefined) return []
    const quiet = quietSince(share)
    return [
      ...guestsIn(share)
        .filter(({ status }) => status === "waiting")
        .map((guest) => ({
          kind: "spaceGuest" as const,
          id: `space-guest:${guest.id}`,
          at: guest.askedAt,
          spaceId,
          spaceName,
          guestId: guest.id,
          guestName: guest.name,
          ...(guest.email ? { guestEmail: guest.email } : {}),
          title: `${guest.name} wants to join ${spaceName}`,
        })),
      ...(quiet
        ? [
            {
              kind: "spaceQuiet" as const,
              id: `space-quiet:${share.id}`,
              at: quiet,
              spaceId,
              spaceName,
              title: `Keep sharing ${spaceName}?`,
            },
          ]
        : []),
    ]
  })
}

/** Turns sharing on, under the name the owner gives when none is known. */
export async function shareSpace(
  spaceId: string,
  input: { answers: string | null; name?: string }
): Promise<SpaceSharing> {
  if (teamsEnabled() || !canShareSpaces())
    throw new SpaceSharingError(409, "Turn on Worktable Link to share a Space.")
  await requireSpace(spaceId)
  await assertAnswers(spaceId, input.answers)
  const name = input.name?.trim() || (await sharerName())
  if (!name) throw new SpaceSharingError(400, "Say who is sharing the Space.")
  // Guests see the owner in threads by the same name.
  await resolveParticipant(ownerIdentity(), { name })
  await startShare({
    spaceId,
    epoch: await getWorkspaceCollaborationEpoch(),
    ownerName: name,
    answers: input.answers,
  })
  return spaceSharing(spaceId)
}

async function assertAnswers(spaceId: string, answers: string | null) {
  if (
    answers !== null &&
    !(await answerers(spaceId)).some(({ id }) => id === answers)
  )
    throw new SpaceSharingError(400, "This agent can't answer in this Space.")
}

/** Changes which agent answers, or keeps sharing a Space that went quiet. */
export async function updateSpaceSharing(
  spaceId: string,
  { answers, keep }: { answers?: string | null; keep?: true }
): Promise<SpaceSharing> {
  if (answers !== undefined) await assertAnswers(spaceId, answers)
  const share = await updateShare(spaceId, {
    ...(answers !== undefined ? { answers } : {}),
    ...(keep ? { keptAt: new Date().toISOString() } : {}),
  })
  if (!share) throw new SpaceSharingError(404, "This Space isn't shared.")
  return spaceSharing(spaceId)
}

export async function stopSharingSpace(spaceId: string): Promise<SpaceSharing> {
  await stopShare(spaceId)
  return spaceSharing(spaceId)
}

/** Lets someone who waits in, or takes a guest out. */
export async function decideSpaceGuest(
  spaceId: string,
  guestId: string,
  status: "joined" | "removed"
): Promise<SpaceSharing> {
  const share = openShare(spaceId)
  const guest = guestById(guestId)
  if (!share || guest?.share !== share.id)
    throw new SpaceSharingError(404, "This person isn't in the Space.")
  const decided = await setGuestStatus(guestId, status)
  if (decided?.status === "joined") {
    await introduceGuest(decided)
    if (guest.status === "waiting") tellGuestLetIn(decided)
  }
  return spaceSharing(spaceId)
}
