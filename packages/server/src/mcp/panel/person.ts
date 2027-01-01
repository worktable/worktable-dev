// ============================================================
// Who is using the panel
// ============================================================
//
// A chat app shows Worktable pages in a panel over its agent's connection.
// The person in front of it reads and types, so the work is recorded as
// theirs, never as the agent's. Two limits hold everywhere:
//
// - The panel never does more than the agent may: the identity below carries
//   the agent's scopes and `through`, which every access check asks too.
// - The agent can't use it to write as the person. Hosts keep the panel's
//   tools from the model, and the tools take a key that only the panel is
//   told, in the part of a result a host doesn't show the model.

import { createHmac, timingSafeEqual } from "node:crypto"
import { isHosted } from "../../hosted.ts"
import {
  guestById,
  guestIdOf,
  guestPrincipalId,
  guestSpace,
} from "../../space-share-store.ts"
import { cachedParticipantForKey } from "../../participant-store.ts"
import { teamsEnabled } from "../../team-database.ts"
import { identityForTeamMember } from "../../team-identity.ts"
import { findTeamMemberById } from "../../team-members.ts"
import { currentRequestIdentity, teamAgentForIdentity } from "../../team-policy.ts"
import { hasScope, type TokenIdentity } from "../../token-store.ts"
import { DEFAULT_AGENT_PRINCIPAL } from "../helpers.ts"
import { mcpSigningSecret } from "../signing-secret.ts"

export interface PanelPerson {
  identity: TokenIdentity
  /** The chat app, as its agent is named here; null when it has no name. */
  app: string | null
}

/**
 * The person this request's agent works for, or null when there is none: an
 * agent the team owns answers to nobody in particular.
 */
export function panelPerson(
  request: TokenIdentity | undefined = currentRequestIdentity()
): PanelPerson | null {
  if (!request || request.operatorVerification || request.team?.joinPending)
    return null
  // The loopback bridge and the legacy token sign in as the owner and act as
  // the default agent, as the tools beside these do.
  const through: TokenIdentity =
    request.principal.id === "local:owner"
      ? {
          ...request,
          agent: DEFAULT_AGENT_PRINCIPAL.displayName,
          principal: DEFAULT_AGENT_PRINCIPAL,
        }
      : request
  const app =
    through.principal.type === "agent" &&
    through.principal.id !== DEFAULT_AGENT_PRINCIPAL.id
      ? through.principal.displayName.trim().slice(0, 80) || null
      : null
  const limits = {
    credentialClass: request.credentialClass,
    ...(request.credentialIssuedAt !== undefined
      ? { credentialIssuedAt: request.credentialIssuedAt }
      : {}),
    ...(request.credentialExpiresAt !== undefined
      ? { credentialExpiresAt: request.credentialExpiresAt }
      : {}),
    through,
  }

  // A guest of a shared Space, on their page or through one of their agents.
  const guestId = guestIdOf(request)
  if (guestId !== null) {
    const guest = guestSpace(guestId) === null ? null : guestById(guestId)
    if (!guest) return null
    const id = guestPrincipalId(guestId)
    return {
      identity: {
        user: id,
        workspace: request.workspace,
        ...limits,
        scopes: request.scopes,
        agent: null,
        principal: { id, type: "human", displayName: guest.name },
      },
      // "Ana's ChatGPT" beside "Ana" would say it twice.
      app: null,
    }
  }

  if (teamsEnabled()) {
    const agent = teamAgentForIdentity(request)
    if (agent?.ownership !== "personal" || !agent.memberId) return null
    const member = findTeamMemberById(agent.memberId)
    if (!member) return null
    const person = identityForTeamMember(member)
    return {
      identity: {
        ...person,
        ...limits,
        scopes: sharedScopes(person.scopes, request.scopes),
      },
      app,
    }
  }

  const id = isHosted() ? request.principal.authorizedBy : "local:owner"
  if (!id || (isHosted() && !id.startsWith("workos:"))) return null
  return {
    identity: {
      user: "owner",
      workspace: request.workspace,
      ...limits,
      scopes: request.scopes,
      agent: null,
      principal: {
        id,
        type: "human",
        displayName: cachedParticipantForKey(`principal:${id}`)?.name ?? "Owner",
      },
    },
    app,
  }
}

/** The scopes both lists allow. */
function sharedScopes(person: string[], agent: string[]): string[] {
  return [
    ...new Set([
      ...agent.filter((scope) => hasScope(person, scope)),
      ...person.filter((scope) => hasScope(agent, scope)),
    ]),
  ]
}

const KEY_PREFIX = "wt.panel.v1."

/**
 * What the panel shows it was opened with. It lasts as long as the agent
 * does: an app reopens a conversation's panel days later with the result it
 * kept. It adds nothing to the agent's own sign-in, which each call still
 * needs.
 */
export async function panelKey(person: PanelPerson): Promise<string> {
  return createHmac("sha256", await mcpSigningSecret())
    .update(`${KEY_PREFIX}${person.identity.through!.principal.id}`)
    .digest("base64url")
}

export async function isPanelKey(
  person: PanelPerson,
  key: string
): Promise<boolean> {
  const expected = Buffer.from(await panelKey(person))
  const given = Buffer.from(key)
  return given.length === expected.length && timingSafeEqual(given, expected)
}
