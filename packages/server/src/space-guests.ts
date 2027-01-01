// ============================================================
// Guests of a shared Space, as Cloud sends them
// ============================================================
//
// Cloud signs who a person is and carries their requests over Link; this
// Worktable decides everything else (space-share-store.ts holds who is in).
// The Link ingress calls these, and nothing else makes a guest's identity.

import {
  SPACE_GUEST_REFUSALS,
  SpaceGuestChange,
  SpaceInviteRequest,
  type LinkedRequestGrant,
  type SpaceGuestCall,
  type SpaceGuestReply,
  type SpaceInviteReply,
} from "@worktable/hosted-contract"
import { getWorkspaceCollaborationEpoch } from "./collaboration-epoch.ts"
import {
  guestAgentKey,
  guestInShare,
  guestPrincipalId,
  joinShare,
  noteGuestSeen,
  openShares,
  setGuestAnswers,
  setGuestStatus,
  shareForToken,
  type SpaceGuest,
  type SpaceShare,
} from "./space-share-store.ts"
import { recognitionColor } from "@worktable/types/recognition"
import { resolveParticipant } from "./participant-store.ts"
import { getSpaceArchiveInfo, readSpace } from "./store.ts"
import { teamsEnabled } from "./team-database.ts"
import { runWithoutTeamIdentity } from "./team-policy.ts"
import type { TokenIdentity } from "./token-store.ts"
import {
  currentWorktable,
  noteSharedSpaceName,
  worktableHandle,
} from "./worktable-handle.ts"

type Refusal = keyof typeof SPACE_GUEST_REFUSALS

const REFUSED: Record<Refusal, { status: number; error: string }> = {
  ENDED: { status: 410, error: "This Space is no longer shared." },
  WAITING: { status: 403, error: "The person who shared this Space hasn't approved you yet." },
  FULL: { status: 409, error: "This Space has as many guests as it can take." },
}
const NO_STORE = { "Cache-Control": "no-store" }

function refuse(reason: Refusal): Response {
  const { status, error } = REFUSED[reason]
  return Response.json(
    { error, code: SPACE_GUEST_REFUSALS[reason] },
    { status, headers: NO_STORE }
  )
}

/** A sharing that still stands for the content this Worktable has now. */
async function standing(share: SpaceShare | null): Promise<SpaceShare | null> {
  if (!share || teamsEnabled()) return null
  return share.epoch === (await getWorkspaceCollaborationEpoch()) ? share : null
}

/** How the shared Space looks, or null when it is gone or archived. */
async function lookOf(share: SpaceShare) {
  const { data } = await runWithoutTeamIdentity(() => readSpace(share.spaceId))
  if (!data || getSpaceArchiveInfo(data)) return null
  noteSharedSpaceName(share.id, data.name)
  return {
    name: data.name.slice(0, 200),
    icon: data.icon?.slice(0, 64) ?? null,
    // The color the app draws it in, its own pick for one never chosen.
    color: recognitionColor(data.settings["color"], share.spaceId),
  }
}

const handlesOf = (share: SpaceShare) => ({
  space: worktableHandle(share.id),
  ids: currentWorktable()?.handle ?? worktableHandle(share.id),
})

/** `POST /linked/space-invites`: what a link opens, and joining with it. */
export async function answerSpaceInvite(
  grant: Extract<LinkedRequestGrant, { kind: "space-invite" }>,
  ownerSubject: string,
  body: Uint8Array
): Promise<Response> {
  const request = SpaceInviteRequest.safeParse(readJson(body))
  if (!request.success) return badRequest()
  const share = await standing(shareForToken(grant.token))
  const space = share && (await lookOf(share))
  if (!share || !space) return refuse("ENDED")
  const { person } = grant
  const reply = (
    standsAs?: SpaceInviteReply["person"]
  ): Response =>
    Response.json(
      {
        share: share.id,
        space: {
          ...space,
          ...(standsAs === "joined" || standsAs === "owner"
            ? { id: share.spaceId }
            : {}),
        },
        ...(standsAs === "joined" ? { handles: handlesOf(share) } : {}),
        owner: { name: share.ownerName },
        ...(standsAs ? { person: standsAs } : {}),
      } satisfies SpaceInviteReply,
      { headers: NO_STORE }
    )
  if (!person) return request.data.action === "join" ? badRequest() : reply()
  if (person.subject === ownerSubject) return reply("owner")
  if (request.data.action === "look") {
    const guest = guestInShare(share.id, person.subject)
    if (guest?.status === "removed") return refuse("ENDED")
    return reply(
      guest?.status === "joined" || guest?.status === "waiting"
        ? guest.status
        : "new"
    )
  }
  const joined = await joinShare(share.id, person)
  if (joined.state === "full") return refuse("FULL")
  if (joined.state === "ended" || joined.state === "removed")
    return refuse("ENDED")
  if (joined.state === "joined") await introduceGuest(joined.guest)
  return reply(joined.state)
}

/** The guest a signed request names, as they stand now. */
async function guestOf(
  shareId: string,
  subject: string
): Promise<
  { guest: SpaceGuest; share: SpaceShare } | { refused: "ENDED" | "WAITING" }
> {
  const share = await standing(
    openShares().find((candidate) => candidate.id === shareId) ?? null
  )
  const guest = share && guestInShare(share.id, subject)
  if (!share || !guest) return { refused: "ENDED" }
  if (guest.status === "joined") return { guest, share }
  return { refused: guest.status === "waiting" ? "WAITING" : "ENDED" }
}

/** `/linked/space-guests`: where a guest stands, who answers for them, leaving. */
export async function answerSpaceGuest(
  method: string,
  grant: Extract<LinkedRequestGrant, { kind: "space-guest" }>,
  body: Uint8Array
): Promise<Response> {
  const { share: shareId, person } = grant
  const share = await standing(
    openShares().find((candidate) => candidate.id === shareId) ?? null
  )
  let guest = share && guestInShare(share.id, person.subject)
  const space = share && (await lookOf(share))
  if (
    !share ||
    !space ||
    (guest?.status !== "joined" && guest?.status !== "waiting")
  )
    return refuse("ENDED")
  if (method === "DELETE") {
    await setGuestStatus(guest.id, "left")
    return new Response(null, { status: 204, headers: NO_STORE })
  }
  if (method === "POST") {
    if (guest.status !== "joined") return refuse("WAITING")
    const change = SpaceGuestChange.safeParse(readJson(body))
    if (!change.success) return badRequest()
    guest = await setGuestAnswers(guest.id, change.data.answers)
    if (!guest) return refuse("ENDED")
    await introduceGuest(guest)
  }
  return Response.json(
    {
      share: share.id,
      status: guest.status === "joined" ? "joined" : "waiting",
      space: { ...space, id: share.spaceId },
      handles: handlesOf(share),
      owner: { name: share.ownerName },
      answers: guest.answers,
    } satisfies SpaceGuestReply,
    { headers: NO_STORE }
  )
}

/** These guests left while this Worktable was away, as Cloud now says. */
export async function takeGuestsLeft(
  left: readonly { share: string; subject: string }[]
): Promise<void> {
  for (const { share, subject } of left) {
    const guest = guestInShare(share, subject)
    if (guest) await setGuestStatus(guest.id, "left")
  }
}

/**
 * Makes a guest, and the agent that answers for them, someone others in the
 * Space can write to, before they have written anything themselves.
 */
export async function introduceGuest(guest: SpaceGuest): Promise<void> {
  const id = guestPrincipalId(guest.id)
  await resolveParticipant(
    {
      agent: null,
      principal: { id, type: "human", displayName: guest.name },
    },
    { name: guest.name }
  )
  if (!guest.answers) return
  const { key, name } = guest.answers
  const identity = guestAgent(guest, key, name)
  await resolveParticipant(identity, { name: identity.agent })
}

/** One of a guest's agents, under the key Cloud knows it by. */
const guestAgent = (guest: SpaceGuest, key: string, agent: string) => {
  const name = guestAgentName(guest.name, agent)
  return {
    agent: name,
    principal: {
      id: key,
      type: "agent" as const,
      displayName: name,
      authorizedBy: guestPrincipalId(guest.id),
      participantKey: guestAgentKey(guest.id, key),
    },
  }
}

/** "Ana Costa" is "Ana" in "Ana's ChatGPT". */
export function guestAgentName(person: string, agent: string): string {
  const first = person.trim().split(/\s+/)[0] || person
  return `${first}'s ${agent.trim() || "Agent"}`.slice(0, 100)
}

/**
 * The identity a guest's MCP request runs as, or why it is refused. A guest
 * on their page is a person working through a connection, so everything that
 * needs the owner in person (`through`) is closed to them as well.
 */
export async function spaceGuestIdentity(
  call: SpaceGuestCall,
  request: {
    principalId: string
    displayName: string
    credentialIssuedAt?: number
    scopes: string[]
    workspace: string
  }
): Promise<TokenIdentity | Response> {
  const found = await guestOf(call.share, call.subject)
  if ("refused" in found) return refuse(found.refused)
  const { guest, share } = found
  if (!(await lookOf(share))) return refuse("ENDED")
  void noteGuestSeen(guest).catch(() => undefined)
  const person = guestPrincipalId(guest.id)
  const common = {
    user: person,
    workspace: request.workspace,
    credentialClass: "resource" as const,
    scopes: request.scopes,
    ...(request.credentialIssuedAt !== undefined
      ? { credentialIssuedAt: request.credentialIssuedAt }
      : {}),
  }
  if (call.via === "agent")
    return {
      ...common,
      ...guestAgent(guest, request.principalId, request.displayName),
    }
  const identity: TokenIdentity = {
    ...common,
    agent: null,
    principal: { id: person, type: "human", displayName: guest.name },
  }
  return { ...identity, through: identity }
}

function readJson(body: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(body))
  } catch {
    return null
  }
}

function badRequest(): Response {
  return Response.json(
    { error: "Invalid request", code: "BAD_REQUEST" },
    { status: 400, headers: NO_STORE }
  )
}

