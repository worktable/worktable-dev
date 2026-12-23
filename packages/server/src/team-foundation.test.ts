import { withAutoReply } from "./auto-reply.ts"
import { readPersonSetup } from "./personal-navigation-store.ts"
import { completeSetupItem, OWNER_SETUP_KEY } from "./personal-setup.ts"
import type { SetupItemId } from "@worktable/types/setup"
import { base64url, SignJWT } from "jose"
import {
  BILLING_HEADER,
  encodeTenantBilling,
  ACTOR_HEADERS,
  GATEWAY_HEADER,
  INVITATION_HEADER,
  LINKED_ASSERTION_HEADER,
  LINKED_ASSERTION_ISSUER,
  LINKED_ASSERTION_TYPE,
} from "@worktable/hosted-contract"
import { createHash } from "node:crypto"
import { createLinkedIngress } from "./linked-ingress.ts"
import { Hono } from "hono"
import { gatewayAgentIdentity, trustedLocalIdentity, verifyBearer } from "./auth.ts"
import { apiErrorResponse } from "./api-error-response.ts"
import { teamRouter } from "./routes/team.ts"
import { teamAuthRouter } from "./routes/team-auth.ts"
import { documentsRouter } from "./routes/documents.ts"
import { widgetsRouter } from "./routes/widgets.ts"
import { createHtmlDocument } from "./html-document-create.ts"
import {
  accessForScopes,
  DEFAULT_ACCESS_LEVEL,
  defaultConversationIdentityId,
  permissionGroupsForLevel,
  scopesForLevel,
  type DocumentId,
  type SharingPolicy,
} from "@worktable/types"
import { listDocumentGenerationsV2 } from "./document-version-store-v2.ts"
import {
  createTeamAgentConnection,
  disconnectTeamAgentConnection,
  disconnectedSignIns,
  listTeamAgentConnections,
  updateTeamAgentConnection,
} from "./team-agent-connections.ts"
import { updateTeamAgent } from "./team-policy.ts"
import { resolveCloudTeamAgentCredential } from "./team-cloud.ts"
import { spacesRouter } from "./routes/spaces.ts"
import { profileRouter } from "./routes/profile.ts"
import { workspaceRouter } from "./routes/workspace.ts"
import { systemRouter, type DeploymentInfo } from "./routes/system.ts"
import { setLinkedSharing } from "./linked-sharing.ts"
import { createPublicSharesRouter } from "./routes/public-shares.ts"
import { sharesRouter } from "./routes/shares.ts"
import { closeShareLinkStores } from "./share-links-store.ts"
import { tokensRouter } from "./routes/tokens.ts"
import { commentAccess, TeamAccessError } from "./team-policy.ts"
import { annotationsRouter } from "./routes/annotations.ts"
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test"
import {
  cp,
  mkdtemp,
  rm,
  mkdir,
  writeFile,
  readFile,
  rename,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { existsSync, writeFileSync } from "node:fs"
import { approveAgentConnection, updateAgentConnection } from "./agent-connection-store.ts"
import { handleRemoteMcpRequest, mcpRouter } from "./routes/mcp.ts"
import { join } from "node:path"
import { setAppDirOverride } from "./app-storage.ts"
import {
  ensureWorkspaceManifest,
  writeWorkspaceManifest,
  getWorkspaceRoot,
  workspaceCacheKey,
  prepareWorkspaceTarget,
  setWorkspaceRootOverride,
} from "./workspace.ts"
import {
  activateLocalTeams,
  setLocalTeamInitializationHookForTests,
} from "./team-activation.ts"
import { clearTeamAuthInstances, getTeamAuth } from "./team-auth.ts"
import {
  closeTeamDatabases,
  currentTeamWorktable,
  teamsEnabled,
  requireTeamDatabase,
  advanceTeamPolicy,
} from "./team-database.ts"
import { findTeamMember, findTeamMemberById } from "./team-members.ts"
import { identityForTeamMember } from "./team-identity.ts"
import {
  approveTeamAgent,
  bindTeamAgentCredential,
  canAccessSpace,
  canCreateTeamSpace,
  createTeamAgent,
  getSpaceAccessPolicy,
  registerTeamSpace,
  requireTeamHuman,
  requireTeamOwner,
  resolveTeamAgentCredential,
  runWithTeamIdentity,
  reconnectCloudPersonalAgent,
  setSpaceAccessPolicy,
} from "./team-policy.ts"
import {
  mutateSpace,
  readDoc,
  readSpace,
  setSpaceArchived,
  writeDoc,
  writeSpace,
} from "./store.ts"
import { createDocumentAnnotationForPath } from "./document-annotation-service.ts"
import { replyAnnotation } from "./annotation-store.ts"
import { listPending } from "./pending.ts"
import { createAnnotation } from "./annotation-store.ts"
import type { TokenIdentity } from "./token-store.ts"
import {
  claimNextThreadDelivery,
  cachedParticipantPresentations,
  listThreadParticipants,
  postThreadMessage,
} from "./thread-service.ts"
import { findThread } from "./thread-store.ts"
import { resolveParticipant } from "./participant-store.ts"
import { participantKey } from "./participant-store.ts"
import { dispatchOperation } from "./mcp/dispatcher.ts"
import { answerPanelRequest } from "./mcp/panel/api.ts"
import { panelPerson, type PanelPerson } from "./mcp/panel/person.ts"

let root: string
const origin = "http://localhost:7481"
const password = "Synthetic-members-only-123"

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "worktable-team-foundation-"))
  setAppDirOverride(join(root, "app"))
  setWorkspaceRootOverride(join(root, "workspace"))
  prepareWorkspaceTarget(join(root, "workspace"), "create")
})

afterEach(async () => {
  clearTeamAuthInstances()
  closeTeamDatabases()
  setWorkspaceRootOverride(null)
  setAppDirOverride(null)
  await rm(root, { recursive: true, force: true })
})

function sessionHeaders(headers: Headers): Headers {
  return new Headers({
    Cookie: headers
      .getSetCookie()
      .map((cookie) => cookie.split(";", 1)[0])
      .join("; "),
  })
}

/** Connect an agent with a credential of its own, as `by`. */
async function connectTeamAgent(
  name: string,
  ownership: "personal" | "team",
  by: TokenIdentity,
  owner: TokenIdentity
): Promise<TokenIdentity> {
  const { createToken } = await import("./token-store.ts")
  const agent = createTeamAgent({ name, platform: "codex", ownership }, by)
  // A member's own agent works once the owner lets it in.
  if (agent.joinRequestedAt !== null) approveTeamAgent(agent.id, owner)
  const credential = await createToken({
    agent: "codex",
    scopes: ["threads:read", "threads:write"],
  })
  bindTeamAgentCredential(agent.id, credential.metadata.principal.id, by)
  if (ownership === "team")
    updateTeamAgent(agent.id, { worktableThreads: "edit" }, owner)
  return resolveTeamAgentCredential({
    ...credential.metadata,
    credentialClass: "local",
  } as TokenIdentity)!
}

async function setup() {
  const now = new Date().toISOString()
  await writeSpace({
    type: "worktable.space",
    version: 1,
    id: "original",
    name: "Original",
    createdAt: now,
    updatedAt: now,
    createdBy: "user",
    settings: {},
  })
  const bootstrap: TokenIdentity = {
    user: "owner",
    workspace: join(root, "workspace"),
    credentialClass: "local",
    scopes: ["*"],
    agent: null,
    principal: { id: "local:owner", type: "human", displayName: "Owner" },
  }
  expect(teamsEnabled()).toBe(false)
  const activated = await activateLocalTeams(
    origin,
    { name: "Alice", email: "alice@example.test", password },
    bootstrap
  )
  const auth = await getTeamAuth(origin)
  const ownerHeaders = sessionHeaders(activated.headers)
  const invitation = await auth.api.createInvitation({
    headers: ownerHeaders,
    body: {
      organizationId: currentTeamWorktable()!.organizationId,
      email: "bob@example.test",
      role: "member",
    },
  })
  const bob = await auth.api.signUpEmail({
    body: { name: "Bob", email: "bob@example.test", password },
    returnHeaders: true,
  })
  const bobHeaders = sessionHeaders(bob.headers)
  await auth.api.acceptInvitation({
    headers: bobHeaders,
    body: { invitationId: invitation.id },
  })
  const member = findTeamMember(bob.response.user.id)!
  return {
    auth,
    owner: activated.identity,
    ownerHeaders,
    member: identityForTeamMember(member),
    bobHeaders,
    invitation,
  }
}

describe("team foundation", () => {
  test("thread recipients require current Space access and reply capability; Pending replies belong to their author", async () => {
    const { owner, member } = await setup()
    const bob = (await resolveParticipant(member)).participant
    const location = { kind: "space" as const, spaceId: "original" }
    const offered = () => listThreadParticipants(owner, location)
    expect(
      (await offered()).some((participant) => participant.id === bob.id)
    ).toBe(false)
    await expect(
      runWithTeamIdentity(owner, () =>
        postThreadMessage(owner, {
          location,
          to: bob.id,
          body: "Private request",
          idempotencyKey: crypto.randomUUID(),
        })
      )
    ).rejects.toThrow("Choose a recipient")
    const agent = createTeamAgent(
      { name: "Reader", platform: "codex", ownership: "team" },
      owner
    )
    const { createToken, setTokenScopes } = await import("./token-store.ts")
    const credential = await createToken({
      agent: "codex",
      scopes: ["threads:read"],
    })
    bindTeamAgentCredential(agent.id, credential.metadata.principal.id, owner)
    setSpaceAccessPolicy(
      {
        spaceId: "original",
        visibility: "restricted",
        grants: [
          { subjectType: "agent", subjectId: agent.id, access: "edit" },
          {
            subjectType: "member",
            subjectId: member.team!.memberId!,
            access: "read",
          },
        ],
      },
      owner
    )
    expect(
      (await offered()).some((participant) => participant.name === "Reader")
    ).toBe(false)
    const bobIdentityId = defaultConversationIdentityId(bob.id)
    const mentioned = await runWithTeamIdentity(owner, () =>
      postThreadMessage(owner, {
        location,
        body: `@${bob.name}, for your information.`,
        idempotencyKey: crypto.randomUUID(),
        notifyIdentityIds: [bobIdentityId],
        responseIdentityId: null,
      })
    )
    const shared = await runWithTeamIdentity(member, () => findThread(mentioned.threadId, location))
    expect(shared.messages[0]!.notifyIdentityIds).toEqual([bobIdentityId])
    expect(shared.messages[0]!.responseRequest).toBeUndefined()
    await expect(
      runWithTeamIdentity(owner, () =>
        postThreadMessage(owner, {
          location,
          body: "Please reply",
          idempotencyKey: crypto.randomUUID(),
          responseIdentityId: bobIdentityId,
        })
      )
    ).rejects.toThrow("Choose a recipient who can reply")
    await setTokenScopes(credential.metadata.id, [
      "threads:read",
      "threads:write",
    ])
    const recipient = (await offered()).find(
      (participant) => participant.name === "Reader"
    )!
    expect(recipient).toBeDefined()
    await runWithTeamIdentity(owner, () =>
      postThreadMessage(owner, {
        location,
        to: recipient.id,
        body: "Please reply",
        idempotencyKey: crypto.randomUUID(),
      })
    )
    await runWithTeamIdentity(owner, () =>
      postThreadMessage(owner, {
        location,
        to: bob.id,
        body: "For your information",
        idempotencyKey: crypto.randomUUID(),
        expectsReply: false,
      })
    )
    expect(
      (await writeDoc("original", "pending-proof", "# Pending proof")).ok
    ).toBe(true)
    const { annotation } = await createDocumentAnnotationForPath({
      spaceId: "original",
      path: "pending-proof",
      input: {
        category: "comment",
        body: "Question",
        author: { type: "user", id: owner.principal.id },
      },
    })
    await replyAnnotation("original", annotation.id, "Answer", {
      type: "agent",
      id: agent.actorId,
    })
    // An agent's answer that asks nobody waits on nobody.
    for (const reader of [owner, member]) {
      expect(
        (await runWithTeamIdentity(reader, () => listPending(reader))).items.some(
          (item) => "annotationId" in item && item.annotationId === annotation.id
        )
      ).toBe(false)
    }
    updateTeamAgent(agent.id, { active: false }, owner)
    await expect(
      runWithTeamIdentity(owner, () =>
        postThreadMessage(owner, {
          location,
          to: recipient.id,
          body: "No longer connected",
          idempotencyKey: crypto.randomUUID(),
        })
      )
    ).rejects.toThrow("Choose a recipient")
  })

  test("deliveries wait while an agent cannot reply in their Space and arrive when access returns", async () => {
    const { owner } = await setup()
    const location = { kind: "space" as const, spaceId: "original" }
    const agent = createTeamAgent(
      { name: "Responder", platform: "codex", ownership: "team" },
      owner
    )
    const { createToken } = await import("./token-store.ts")
    const credential = await createToken({
      agent: "codex",
      scopes: ["threads:read", "threads:write"],
    })
    bindTeamAgentCredential(agent.id, credential.metadata.principal.id, owner)
    const grant = (grants: Parameters<typeof setSpaceAccessPolicy>[0]["grants"]) =>
      setSpaceAccessPolicy(
        { spaceId: "original", visibility: "restricted", grants },
        owner
      )
    grant([{ subjectType: "agent", subjectId: agent.id, access: "edit" }])
    const recipient = (await listThreadParticipants(owner, location)).find(
      (participant) => participant.name === "Responder"
    )!
    await runWithTeamIdentity(owner, () =>
      postThreadMessage(owner, {
        location,
        to: recipient.id,
        body: "Please reply when you can",
        idempotencyKey: crypto.randomUUID(),
      })
    )
    const responder = resolveTeamAgentCredential({
      ...credential.metadata,
      credentialClass: "local",
    } as TokenIdentity)!
    const claim = () =>
      runWithTeamIdentity(responder, () =>
        claimNextThreadDelivery(responder, 0, 2)
      )
    grant([])
    // Losing access hides the request without retiring it.
    expect(await claim()).toBeNull()
    grant([{ subjectType: "agent", subjectId: agent.id, access: "edit" }])
    const delivered = await claim()
    expect(delivered?.message.body).toBe("Please reply when you can")
  })

  test("a delivery says who connected its agent and who connected an agent author", async () => {
    const { owner, member } = await setup()
    const worktable = { kind: "worktable" as const }
    const connect = (
      name: string,
      ownership: "personal" | "team",
      by: TokenIdentity
    ) => connectTeamAgent(name, ownership, by, owner)
    const resident = await connect("Resident", "personal", owner)
    const authors = {
      "the owner's other agent": await connect("Sibling", "personal", owner),
      "a teammate's agent": await connect("Visitor", "personal", member),
      "an agent the team owns": await connect("Shared", "team", owner),
      "the owner": owner,
    }
    const alice = (await resolveParticipant(owner)).participant.id
    const bob = (await resolveParticipant(member)).participant.id
    const to = (await resolveParticipant(resident)).participant.id
    const told: Record<string, unknown> = {}
    for (const [who, author] of Object.entries(authors)) {
      await runWithTeamIdentity(author, () =>
        postThreadMessage(author, {
          location: worktable,
          to,
          body: `From ${who}`,
          idempotencyKey: crypto.randomUUID(),
        })
      )
      const claimed = await runWithTeamIdentity(resident, () =>
        claimNextThreadDelivery(resident, 0, 2)
      )
      expect(claimed?.message.body).toBe(`From ${who}`)
      told[who] = claimed?.connectedBy
    }
    // Each person is named as the thread member they post as. An agent the
    // team owns, and an author who is a person, have nobody who connected them.
    const said = (author: string | null) => ({
      onePerson: false,
      recipient: alice,
      author,
    })
    expect(told).toEqual({
      "the owner's other agent": said(alice),
      "a teammate's agent": said(bob),
      "an agent the team owns": said(null),
      "the owner": said(null),
    })

    // An agent the team owns has nobody on record for itself either.
    const shared = authors["an agent the team owns"]
    const sharedId = (await resolveParticipant(shared)).participant.id
    await runWithTeamIdentity(owner, () =>
      postThreadMessage(owner, {
        location: worktable,
        to: sharedId,
        body: "To the shared agent",
        idempotencyKey: crypto.randomUUID(),
      })
    )
    const forShared = await runWithTeamIdentity(shared, () =>
      claimNextThreadDelivery(shared, 0, 2)
    )
    expect(forShared?.connectedBy).toEqual({
      onePerson: false,
      recipient: null,
      author: null,
    })
  })

  test("agents use threads outside Spaces only when their access reaches that far", async () => {
    const { owner, member } = await setup()
    const bob = (await resolveParticipant(member)).participant
    const worktable = { kind: "worktable" as const }
    const posted = await runWithTeamIdentity(owner, () =>
      postThreadMessage(owner, {
        location: worktable,
        to: bob.id,
        body: "Planning outside any Space",
        idempotencyKey: crypto.randomUUID(),
        expectsReply: false,
      })
    )
    const agent = createTeamAgent(
      { name: "Scoped", platform: "codex", ownership: "team" },
      owner
    )
    const { createToken } = await import("./token-store.ts")
    const credential = await createToken({
      agent: "codex",
      scopes: ["threads:read", "threads:write"],
    })
    bindTeamAgentCredential(agent.id, credential.metadata.principal.id, owner)
    setSpaceAccessPolicy(
      {
        spaceId: "original",
        visibility: "restricted",
        grants: [{ subjectType: "agent", subjectId: agent.id, access: "edit" }],
      },
      owner
    )
    const scoped = resolveTeamAgentCredential({
      ...credential.metadata,
      credentialClass: "local",
    } as TokenIdentity)!
    const offered = async () =>
      (await listThreadParticipants(owner, worktable)).some(
        (participant) => participant.name === "Scoped"
      )
    expect(await offered()).toBe(false)
    await expect(
      runWithTeamIdentity(scoped, () => findThread(posted.threadId, worktable))
    ).rejects.toThrow(TeamAccessError)
    await expect(
      runWithTeamIdentity(scoped, () => findThread(posted.threadId))
    ).rejects.toThrow()
    updateTeamAgent(agent.id, { worktableThreads: "edit" }, owner)
    expect(await offered()).toBe(true)
    expect(
      (await runWithTeamIdentity(scoped, () => findThread(posted.threadId))).id
    ).toBe(posted.threadId)
    // Personal agents follow their member unless narrowed to some Spaces.
    const personal = createTeamAgent(
      { name: "Bob Helper", platform: "codex", ownership: "personal" },
      member
    )
    approveTeamAgent(personal.id, owner)
    bindTeamAgentCredential(personal.id, "local-token:bob-helper", member)
    const helper = resolveTeamAgentCredential({
      ...owner,
      team: undefined,
      agent: "codex",
      principal: { id: "local-token:bob-helper", type: "agent", displayName: "Codex" },
    })!
    expect(
      (await runWithTeamIdentity(helper, () => findThread(posted.threadId))).id
    ).toBe(posted.threadId)
    updateTeamAgent(personal.id, { spaceIds: [] }, member)
    await expect(
      runWithTeamIdentity(helper, () => findThread(posted.threadId, worktable))
    ).rejects.toThrow(TeamAccessError)
  })

  test("local activation preserves the owner and restricts existing Spaces; new Spaces share and grant management separately", async () => {
    const linkPath = join(root, "app", "linked", `${workspaceCacheKey()}.json`)
    await mkdir(join(root, "app", "linked"), { recursive: true })
    await writeFile(
      linkPath,
      JSON.stringify({
        version: 1,
        cloudOrigin: "https://cloud.example.test",
        controlSecret: "a".repeat(64),
        workspaceEpoch: await (
          await import("./collaboration-epoch.ts")
        ).getWorkspaceCollaborationEpoch(),
        label: "Existing installation",
        bootSequence: 1,
        disabled: false,
        billingWorkspaceId: "first_subscription",
      })
    )
    setLocalTeamInitializationHookForTests(() => {
      throw new Error("Interrupted local setup")
    })
    try {
      await expect(
        activateLocalTeams(
          origin,
          { name: "Alice", email: "alice@example.test", password },
          {
            user: "owner",
            workspace: join(root, "workspace"),
            credentialClass: "local",
            scopes: ["*"],
            agent: null,
            principal: {
              id: "local:owner",
              type: "human",
              displayName: "Owner",
            },
          }
        )
      ).rejects.toThrow("Interrupted local setup")
    } finally {
      setLocalTeamInitializationHookForTests(null)
    }
    const { writeTeamMarker, currentWorktableId } =
      await import("./team-database.ts")
    writeTeamMarker(currentWorktableId())
    clearTeamAuthInstances()
    closeTeamDatabases()
    ;(await import("./team-initialization.ts")).recoverTeamInitialization()
    const { owner, member } = await setup()
    expect((await import("./linked-runtime.ts")).linkedStatus()).toMatchObject({
      state: "paused",
      enabled: false,
      teamAuthorizationRequired: true,
      billingWorkspaceId: "first_subscription",
    })
    expect(
      JSON.parse(await readFile(linkPath, "utf8")).teamAuthorizationRequired
    ).toBe(true)

    expect(teamsEnabled()).toBe(true)
    expect(
      requireTeamDatabase()
        .query<
          { count: number },
          []
        >("SELECT COUNT(*) AS count FROM organization")
        .get()!.count
    ).toBe(1)
    expect(owner.principal.id).toBe("local:owner")
    expect(canAccessSpace("original", "edit", owner)).toBe(true)
    expect(canAccessSpace("original", "read", member)).toBe(false)
    runWithTeamIdentity(member, () => registerTeamSpace("shared"))
    expect(canAccessSpace("shared", "edit", owner)).toBe(true)
    expect(canAccessSpace("shared", "manage", member)).toBe(true)
    runWithTeamIdentity(member, () =>
      setSpaceAccessPolicy(
        {
          spaceId: "shared",
          visibility: "restricted",
          grants: [
            {
              subjectType: "member",
              subjectId: member.team!.memberId!,
              access: "manage",
            },
          ],
        },
        member
      )
    )
    expect(canAccessSpace("shared", "read", owner)).toBe(true)
    expect(
      runWithTeamIdentity(member, () => getSpaceAccessPolicy("shared"))
        .visibility
    ).toBe("restricted")

    // A shared Space lets every member edit its content, but only managers
    // change how the Space itself appears to everyone.
    setSpaceAccessPolicy(
      { spaceId: "original", visibility: "shared", grants: [] },
      owner
    )
    await expect(
      runWithTeamIdentity(member, () => setSpaceArchived("original", true))
    ).rejects.toThrow(TeamAccessError)
    await expect(
      runWithTeamIdentity(member, () =>
        dispatchOperation("spaces.update", {
          spaceId: "original",
          name: "Renamed by a member",
        })
      )
    ).rejects.toThrow(TeamAccessError)
    const sorted = await runWithTeamIdentity(member, () =>
      mutateSpace("original", (space) => ({
        ...space,
        settings: { ...space.settings, docSort: "updated" },
      }))
    )
    expect(sorted.data?.settings["docSort"]).toBe("updated")
    expect(sorted.data?.name).toBe("Original")
    const archived = await runWithTeamIdentity(owner, () =>
      setSpaceArchived("original", true)
    )
    expect(archived.space?.settings["archive"]).toBeDefined()
  })

  test("personal agents remain distinct, follow current member access, and never inherit administrative authority", async () => {
    const { owner, member, auth, ownerHeaders, bobHeaders } = await setup()
    const aliceAgent = createTeamAgent(
      { name: "Alice Codex", platform: "codex", ownership: "personal" },
      owner
    )
    const bobAgent = createTeamAgent(
      { name: "Bob Codex", platform: "codex", ownership: "personal" },
      member
    )
    approveTeamAgent(bobAgent.id, owner)
    bindTeamAgentCredential(aliceAgent.id, "local-token:alice", owner)
    bindTeamAgentCredential(bobAgent.id, "local-token:bob", member)
    const credential = (id: string): TokenIdentity => ({
      ...owner,
      team: undefined,
      agent: "codex",
      principal: { id, type: "agent", displayName: "Codex" },
    })
    const alice = resolveTeamAgentCredential(credential("local-token:alice"))!
    const bob = resolveTeamAgentCredential(credential("local-token:bob"))!
    const { resolveParticipant } = await import("./participant-store.ts")
    const aliceParticipant = await resolveParticipant(alice)
    const bobParticipant = await resolveParticipant(bob)
    const presentations = (identity: TokenIdentity) =>
      runWithTeamIdentity(identity, () =>
        cachedParticipantPresentations(participantKey(identity))
      )
    expect(
      (await presentations(owner))[aliceParticipant.participant.id]?.name
    ).toBe("Alice Codex")
    expect(
      (await presentations(member))[aliceParticipant.participant.id]
    ).toBeUndefined()
    expect(
      (await presentations(member))[bobParticipant.participant.id]?.name
    ).toBe("Bob Codex")
    expect(
      (await presentations(owner))[aliceParticipant.participant.id]?.name
    ).toBe("Alice Codex")
    expect(participantKey(alice)).not.toBe(participantKey(bob))
    expect(canAccessSpace("original", "edit", alice)).toBe(true)
    expect(canAccessSpace("original", "read", bob)).toBe(false)
    setSpaceAccessPolicy(
      { spaceId: "original", visibility: "shared", grants: [] },
      owner
    )
    expect(canAccessSpace("original", "edit", bob)).toBe(true)
    expect(canAccessSpace("original", "manage", alice)).toBe(false)
    expect(() => requireTeamHuman(alice)).toThrow()
    // A member changes only their own agent's access, and removes only it.
    const accessPatches: Array<{ scopeCeiling?: string[]; active?: false }> = [
      { scopeCeiling: ["docs:read"] },
      { active: false },
    ]
    for (const patch of accessPatches)
      expect(() => updateTeamAgent(aliceAgent.id, patch, member)).toThrow(
        "You cannot administer this agent"
      )
    updateTeamAgent(bobAgent.id, { spaceIds: [] }, member)
    expect(canAccessSpace("original", "read", bob)).toBe(false)
    expect(canCreateTeamSpace(bob)).toBe(false)
    const now = new Date().toISOString()
    await expect(
      runWithTeamIdentity(bob, () =>
        writeSpace({
          type: "worktable.space",
          version: 1,
          id: "refused",
          name: "Refused",
          createdAt: now,
          updatedAt: now,
          createdBy: "agent",
          settings: {},
        })
      )
    ).rejects.toThrow(TeamAccessError)
    // A refused creation leaves nothing that reserves the name.
    expect(existsSync(join(root, "workspace", "spaces", "refused"))).toBe(false)
    const beforeInvalid = await runWithTeamIdentity(
      member,
      listTeamAgentConnections
    )
    await expect(
      runWithTeamIdentity(member, () =>
        createTeamAgentConnection({
          label: "chatgpt-desktop",
          scopes: [],
        })
      )
    ).rejects.toThrow("at least one")
    expect(await runWithTeamIdentity(member, listTeamAgentConnections)).toEqual(
      beforeInvalid
    )
    const first = await runWithTeamIdentity(member, () =>
      createTeamAgentConnection({
        label: "chatgpt-desktop",
        displayName: "Bob Assistant",
        scopes: scopesForLevel("read-reply"),
      })
    )
    approveTeamAgent(first.connection.id, owner)
    const content = new Hono()
    content.use("/api/*", trustedLocalIdentity())
    content.route("/api/spaces/:spaceId/documents", documentsRouter)
    const write = () =>
      content.request(`${origin}/api/spaces/original/documents`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${first.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          path: "agent-edit",
          format: { id: "worktable.markdown", sourceVersion: 1 },
          source: "Written after a human granted edit access",
        }),
      })
    expect((await write()).status).toBe(403)
    await expect(
      runWithTeamIdentity(member, () =>
        updateAgentConnection(first.connection.id, {
          groups: [],
        })
      )
    ).rejects.toThrow("at least one")
    const edited = await runWithTeamIdentity(member, () =>
      updateTeamAgentConnection(first.connection.id, {
        displayName: "Bob Research",
        groups: permissionGroupsForLevel(DEFAULT_ACCESS_LEVEL),
      })
    )
    expect((await write()).status).toBe(201)
    expect(edited?.participant?.name).toBe("Bob Research")
    updateTeamAgent(first.connection.id, { spaceIds: [] }, member)
    const reconnect = await runWithTeamIdentity(member, () =>
      createTeamAgentConnection({
        label: "chatgpt-desktop",
        scopes: scopesForLevel(DEFAULT_ACCESS_LEVEL),
      })
    )
    expect(reconnect.connection.id).toBe(first.connection.id)
    // The new sign-in is unused, yet the agent counts as used: the first was.
    expect(reconnect.connection.lastSeenAt).not.toBeNull()
    expect(reconnect.connection.displayName).toBe("Bob Research")
    expect(reconnect.connection.spaceIds).toEqual([])
    const otherMember = await runWithTeamIdentity(owner, () =>
      createTeamAgentConnection({
        label: "chatgpt-desktop",
        scopes: scopesForLevel(DEFAULT_ACCESS_LEVEL),
      })
    )
    expect(otherMember.connection.id).not.toBe(first.connection.id)
    expect(() =>
      createTeamAgent(
        { name: "Team Codex", platform: "codex", ownership: "team" },
        member
      )
    ).toThrow()
    const resident = createTeamAgent(
      { name: "Team Assistant", platform: "codex", ownership: "team" },
      owner
    )
    bindTeamAgentCredential(resident.id, "local-token:team-assistant", owner)
    setSpaceAccessPolicy(
      {
        spaceId: "original",
        visibility: "restricted",
        grants: [
          { subjectType: "agent", subjectId: resident.id, access: "read" },
        ],
      },
      owner
    )
    const teamIdentity = resolveTeamAgentCredential(
      credential("local-token:team-assistant")
    )!
    expect(canAccessSpace("original", "read", teamIdentity)).toBe(true)
    expect(canAccessSpace("original", "edit", teamIdentity)).toBe(false)
    await runWithTeamIdentity(owner, () =>
      dispatchOperation("html.create", {
        lifetime: "durable",
        spaceId: "original",
        id: "status",
        name: "Status",
        html: "<main><h1>Readable by read grants</h1></main>",
      })
    )
    const readable = (await runWithTeamIdentity(teamIdentity, () =>
      dispatchOperation("html.read", { spaceId: "original", widgetId: "status" })
    )) as { html: string }
    expect(readable.html).toContain("Readable by read grants")
    await expect(
      runWithTeamIdentity(teamIdentity, () =>
        dispatchOperation("html.update", {
          spaceId: "original",
          widgetId: "status",
          html: "<main>Changed without edit access</main>",
        })
      )
    ).rejects.toThrow(TeamAccessError)
    await auth.api.updateMemberRole({
      headers: ownerHeaders,
      body: {
        organizationId: currentTeamWorktable()!.organizationId,
        memberId: member.team!.memberId!,
        role: "owner",
      },
    })
    await auth.api.removeMember({
      headers: bobHeaders,
      body: {
        organizationId: currentTeamWorktable()!.organizationId,
        memberIdOrEmail: owner.team!.memberId!,
      },
    })
    expect(
      resolveTeamAgentCredential(credential("local-token:team-assistant"))
        ?.principal.id
    ).toBe(teamIdentity.principal.id)
    expect(canAccessSpace("original", "read", teamIdentity)).toBe(true)
    updateTeamAgent(resident.id, { active: false }, member)
    const policy = runWithTeamIdentity(member, () =>
      getSpaceAccessPolicy("original")
    )
    expect(policy.grants).toEqual([])
    expect(() => setSpaceAccessPolicy(policy, member)).not.toThrow()
  })

  test("share links are overseen by owners and by members who manage a Space", async () => {
    const { owner, member } = await setup()
    const shareLinks = async (identity: TokenIdentity) => {
      const app = new Hono()
      app.use("*", async (c, next) => {
        c.set("identity", identity)
        await next()
      })
      app.route("/api/system", systemRouter)
      const response = await app.request("/api/system/deployment")
      return ((await response.json()) as DeploymentInfo).capabilities.shareLinks
    }
    const grantBob = (access: "edit" | "manage") =>
      setSpaceAccessPolicy(
        {
          spaceId: "original",
          visibility: "restricted",
          grants: [
            {
              subjectType: "member",
              subjectId: member.team!.memberId!,
              access,
            },
          ],
        },
        owner
      )
    expect(await shareLinks(owner)).toBe(false)
    setLinkedSharing({
      workspaceId: "ws_synthetic",
      shareOrigin: "https://share.example.test",
      htmlShareOrigin: "https://html.example.test",
    })
    try {
      expect(await shareLinks(owner)).toBe(true)
      expect(await shareLinks(member)).toBe(false)
      grantBob("edit")
      expect(await shareLinks(member)).toBe(false)
      grantBob("manage")
      expect(await shareLinks(member)).toBe(true)
    } finally {
      setLinkedSharing(null)
    }
  })

  test("in Cloud every signed-in person chooses analytics, while only owners see billing", async () => {
    const { owner, member } = await setup()
    const capabilities = async (identity: TokenIdentity) => {
      const app = new Hono()
      app.use("*", async (c, next) => {
        c.set("identity", identity)
        await next()
      })
      app.route("/api/system", systemRouter)
      const response = await app.request("/api/system/deployment")
      const { analyticsChoice, cloudAccount } = (
        (await response.json()) as DeploymentInfo
      ).capabilities
      return { analyticsChoice, cloudAccount }
    }
    const agent: TokenIdentity = {
      ...member,
      agent: "codex",
      principal: { id: "agent:codex", type: "agent", displayName: "Codex" },
    }
    expect(await capabilities(member)).toEqual({
      analyticsChoice: false,
      cloudAccount: false,
    })
    const hosted = process.env["WORKTABLE_HOSTED"]
    process.env["WORKTABLE_HOSTED"] = "1"
    try {
      expect(await capabilities(owner)).toEqual({
        analyticsChoice: true,
        cloudAccount: true,
      })
      expect(await capabilities(member)).toEqual({
        analyticsChoice: true,
        cloudAccount: false,
      })
      expect(await capabilities(agent)).toEqual({
        analyticsChoice: false,
        cloudAccount: false,
      })
    } finally {
      if (hosted === undefined) delete process.env["WORKTABLE_HOSTED"]
      else process.env["WORKTABLE_HOSTED"] = hosted
    }
  })

  test("an admin manages people, agents and every Space, but never billing, replacing the Worktable or its owners", async () => {
    const { auth, owner, ownerHeaders, member: bob, bobHeaders } = await setup()
    const invitation = await auth.api.createInvitation({
      headers: ownerHeaders,
      body: {
        organizationId: currentTeamWorktable()!.organizationId,
        email: "carol@example.test",
        role: "member",
      },
    })
    const carol = await auth.api.signUpEmail({
      body: { name: "Carol", email: "carol@example.test", password },
      returnHeaders: true,
    })
    await auth.api.acceptInvitation({
      headers: sessionHeaders(carol.headers),
      body: { invitationId: invitation.id },
    })
    const carolId = findTeamMember(carol.response.user.id)!.id
    const aliceId = owner.team!.memberId!
    const bobId = bob.team!.memberId!
    const app = new Hono()
    app.onError(
      (error) =>
        new Response(error.message, {
          status: error instanceof TeamAccessError ? 403 : 500,
        })
    )
    app.use("/api/*", trustedLocalIdentity())
    app.route("/api/team", teamRouter)
    app.route("/api/workspace", workspaceRouter)
    app.route("/api/system", systemRouter)
    const as = (session: Headers, init: RequestInit = {}) => ({
      ...init,
      headers: new Headers({
        Cookie: session.get("Cookie")!,
        "Content-Type": "application/json",
      }),
    })
    const setRole = async (session: Headers, id: string, role: string | null) =>
      (
        await app.request(
          `${origin}/api/team/members/${id}`,
          as(session, {
            method: role ? "PATCH" : "DELETE",
            ...(role ? { body: JSON.stringify({ role }) } : {}),
          })
        )
      ).status
    const roleOf = (id: string) => findTeamMemberById(id)?.role

    // Only an owner makes an admin, and the last owner stays one.
    expect(await setRole(bobHeaders, bobId, "admin")).toBe(403)
    expect(await setRole(ownerHeaders, aliceId, "admin")).toBe(403)
    expect(roleOf(aliceId)).toBe("owner")
    expect(await setRole(ownerHeaders, bobId, "admin")).toBe(200)
    expect(roleOf(bobId)).toBe("admin")

    // An admin manages the other people, but not the owners.
    expect(await setRole(bobHeaders, carolId, "admin")).toBe(200)
    expect(await setRole(bobHeaders, carolId, "member")).toBe(200)
    expect(await setRole(bobHeaders, carolId, "owner")).toBe(403)
    expect(await setRole(bobHeaders, aliceId, "member")).toBe(403)
    expect(await setRole(bobHeaders, aliceId, null)).toBe(403)
    expect(roleOf(aliceId)).toBe("owner")
    expect(roleOf(carolId)).toBe("member")

    // Every Space, and every agent, as an owner has them.
    expect(canAccessSpace("original", "manage", bob)).toBe(true)
    const ownersAgent = createTeamAgent(
      { name: "Shared Codex", platform: "codex", ownership: "team" },
      owner
    )
    expect(
      updateTeamAgent(ownersAgent.id, { worktableThreads: "read" }, bob)
        .worktableThreads
    ).toBe("read")
    createTeamAgent(
      { name: "Admin Codex", platform: "codex", ownership: "team" },
      bob
    )
    // Someone's own agent too, for its access and removal. Its name, icon
    // and Spaces stay with the person whose agent it is.
    const alicesOwn = createTeamAgent(
      { name: "Alice Claude", platform: "claude-code", ownership: "personal" },
      owner
    )
    const listed = async () =>
      (await runWithTeamIdentity(bob, listTeamAgentConnections)).find(
        (connection) => connection.id === alicesOwn.id
      )
    expect(await listed()).toMatchObject({
      ownerName: "Alice",
      canManage: false,
      canManageAccess: true,
    })
    expect(
      updateTeamAgent(alicesOwn.id, { scopeCeiling: ["docs:read"] }, bob)
        .scopeCeiling
    ).toEqual(["docs:read"])
    expect(() =>
      updateTeamAgent(alicesOwn.id, { name: "Bob's now" }, bob)
    ).toThrow("You cannot administer this agent")
    updateTeamAgent(alicesOwn.id, { active: false }, bob)
    expect(await listed()).toBeUndefined()

    // Billing, clearing and replacing the Worktable stay with the owners.
    const capabilities = async (session: Headers) =>
      (
        (await (
          await app.request(`${origin}/api/system/deployment`, as(session))
        ).json()) as DeploymentInfo
      ).capabilities
    const carolHeaders = sessionHeaders(carol.headers)
    expect(await capabilities(carolHeaders)).toMatchObject({
      manageAgentPreviews: false,
    })
    // Running the host does not grant control of the Worktable's agents.
    const { setTeamOperator } = await import("./team-recovery.ts")
    setTeamOperator({ memberId: carolId }, true, owner)
    expect(await capabilities(carolHeaders)).toMatchObject({
      softwareUpdates: true,
      manageAgentPreviews: false,
    })
    setTeamOperator({ memberId: carolId }, false, owner)
    expect(await capabilities(bobHeaders)).toMatchObject({
      manageAgentPreviews: true,
      workspacePortability: true,
      workspaceImport: false,
      workspaceClear: false,
    })
    expect(await capabilities(ownerHeaders)).toMatchObject({
      manageAgentPreviews: true,
      workspaceImport: true,
      workspaceClear: true,
    })
    expect(
      (
        await app.request(
          `${origin}/api/workspace/clear`,
          as(bobHeaders, { method: "POST" })
        )
      ).status
    ).toBe(403)
    const cloud = new Hono()
    cloud.use("*", async (c, next) => {
      c.set("identity", bob)
      await next()
    })
    cloud.route("/api/system", systemRouter)
    const hosted = process.env["WORKTABLE_HOSTED"]
    process.env["WORKTABLE_HOSTED"] = "1"
    try {
      const response = await cloud.request("/api/system/deployment")
      expect(((await response.json()) as DeploymentInfo).capabilities).toMatchObject({
        cloudAccount: false,
        manageAgentPreviews: false,
      })
    } finally {
      if (hosted === undefined) delete process.env["WORKTABLE_HOSTED"]
      else process.env["WORKTABLE_HOSTED"] = hosted
    }

    expect(await setRole(bobHeaders, carolId, null)).toBe(200)
    expect(roleOf(carolId)).toBeUndefined()
  })

  test("the owner policy decides who makes and keeps share links, and agents reach neither links nor policy", async () => {
    const { owner, member, auth, ownerHeaders } = await setup()
    await writeDoc("original", "brief", "# Brief")
    const request = (
      identity: TokenIdentity,
      method: string,
      path: string,
      body?: unknown,
      headers: Record<string, string> = {}
    ) => {
      const app = new Hono()
      app.onError((error, c) =>
        error instanceof TeamAccessError
          ? c.json({ code: error.code }, 403)
          : c.json({ error: String(error) }, 500)
      )
      app.use("*", async (c, next) => {
        c.set("identity", identity)
        await runWithTeamIdentity(identity, next)
      })
      app.route("/api/shares", sharesRouter)
      app.route("/api/spaces/:spaceId/documents", documentsRouter)
      app.route(
        "/public/share",
        createPublicSharesRouter(() => "https://share.example.test")
      )
      return app.request(path, {
        method,
        headers: {
          ...headers,
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
    }
    const view = async (token: string) =>
      (
        await request(owner, "GET", "/public/share", undefined, {
          "x-worktable-share-capability": token,
        })
      ).status
    const target = { kind: "doc", spaceId: "original", path: "brief" }
    const create = (identity: TokenIdentity) =>
      request(identity, "POST", "/api/shares/links", { target })
    const setPolicy = async (change: Partial<SharingPolicy>) => {
      const { policy } = (await (
        await request(owner, "GET", "/api/shares/policy")
      ).json()) as { policy: SharingPolicy }
      const saved = await request(owner, "PUT", "/api/shares/policy", {
        ...policy,
        ...change,
      })
      expect(saved.status).toBe(200)
    }
    const grantBob = (access: "read" | "edit" | "manage") =>
      setSpaceAccessPolicy(
        {
          spaceId: "original",
          visibility: "restricted",
          grants: [
            {
              subjectType: "member",
              subjectId: member.team!.memberId!,
              access,
            },
          ],
        },
        owner
      )
    const agent: TokenIdentity = {
      ...owner,
      agent: "codex",
      principal: { id: "agent:codex", type: "agent", displayName: "Codex" },
    }
    setLinkedSharing({
      workspaceId: "ws_synthetic",
      shareOrigin: "https://share.example.test",
      htmlShareOrigin: "https://html.example.test",
    })
    try {
      // Owners always share; a member as Who Can Share allows for their access.
      const created: Record<SharingPolicy["whoMayShare"], number[]> = {
        owners: [403, 403, 403],
        "space-managers": [403, 403, 201],
        editors: [403, 201, 201],
      }
      for (const [whoMayShare, statuses] of Object.entries(created)) {
        await setPolicy({
          whoMayShare: whoMayShare as SharingPolicy["whoMayShare"],
        })
        expect((await create(owner)).status).toBe(201)
        const accesses = ["read", "edit", "manage"] as const
        for (const [index, access] of accesses.entries()) {
          grantBob(access)
          expect((await create(member)).status).toBe(statuses[index]!)
        }
      }

      // Managers can check an existing link under an owners-only policy,
      // without gaining permission to prepare a new one or another tool.
      await setPolicy({ whoMayShare: "owners", liveLinks: true })
      for (const name of ["Board", "Other board"])
        await createHtmlDocument({ spaceId: "original", name, html: "<h1>Board</h1>", permissions: { network: false, records: {}, state: { read: true, write: true } }, versionSource: "test", versionUpdatedBy: "test" })
      const liveTarget = { kind: "html", spaceId: "original", path: "board" }
      const grant = { version: 1, collections: {}, limits: { rowsPerQuery: 200, queriesPerMinute: 120, rowsPerHour: 10_000 }, state: "visitor" }
      const liveResponse = await request(owner, "POST", "/api/shares/links", { target: liveTarget, grant })
      expect(liveResponse.status).toBe(201)
      const live = await liveResponse.json() as { link: { id: string } }
      const check = (linkId?: string, path = "board") => request(member, "POST", "/api/shares/links/access", {
        target: { ...liveTarget, path }, grant, observe: false, ...(linkId ? { linkId } : {}),
      })
      for (const access of ["read", "edit"] as const) {
        grantBob(access)
        expect((await check(live.link.id)).status).toBe(403)
      }
      grantBob("manage")
      expect((await check()).status).toBe(403)
      expect((await check(live.link.id)).status).toBe(200)
      expect((await check(live.link.id, "other-board")).status).toBe(404)
      expect((await request(member, "PATCH", `/api/shares/links/${live.link.id}`, { grant })).status).toBe(200)
      expect((await request(member, "DELETE", `/api/shares/links/${live.link.id}`)).status).toBe(200)
      expect((await check(live.link.id)).status).toBe(404)

      // Only owners read or change the policy. Agents reach no sharing route.
      expect(
        (await request(member, "GET", "/api/shares/policy")).status
      ).toBe(403)
      expect(
        (await request(member, "PUT", "/api/shares/policy", {})).status
      ).toBe(403)
      for (const [method, path] of [
        ["GET", "/api/shares/policy"],
        ["PUT", "/api/shares/policy"],
        ["GET", "/api/shares/links/all"],
        ["GET", "/api/shares/links?kind=doc&spaceId=original&path=brief"],
        ["POST", "/api/shares/links"],
      ] as const) {
        expect((await request(agent, method, path, { target })).status).toBe(
          403
        )
      }

      // An editor sees links but can't make, revoke or oversee them.
      await setPolicy({ whoMayShare: "space-managers" })
      const owners = (await (await create(owner)).json()) as {
        link: { id: string }
        url: string
      }
      for (const access of ["read", "edit"] as const) {
        grantBob(access)
        const page = await request(member, "GET", "/api/spaces/original/documents/page?path=brief")
        expect(page.status).toBe(200)
        expect(await page.json()).toMatchObject({ page: { sharing: { canCreate: false } } })
      }
      grantBob("edit")
      const seen = await request(
        member,
        "GET",
        "/api/shares/links?kind=doc&spaceId=original&path=brief"
      )
      const seenLinks = (await seen.json()) as {
        links: Array<{ id: string; canManage: boolean; url?: string }>
      }
      expect(seenLinks).toMatchObject({
        canCreate: false,
        createBlockedBy: "sharer",
      })
      // Only people who may manage a link can copy its URL again.
      expect(seenLinks.links.length).toBeGreaterThan(0)
      for (const link of seenLinks.links) {
        expect(link.canManage).toBe(false)
        expect(link).not.toHaveProperty("url")
      }
      const managed = (await (
        await request(owner, "GET", "/api/shares/links/all")
      ).json()) as { links: Array<{ id: string; url?: string }> }
      expect(
        managed.links.find((link) => link.id === owners.link.id)?.url
      ).toBe(owners.url)
      expect(
        (await request(member, "DELETE", `/api/shares/links/${owners.link.id}`))
          .status
      ).toBe(403)
      expect(
        (await request(member, "GET", "/api/shares/links/all")).status
      ).toBe(403)

      // A sharer who loses the right to share stops their links at the next
      // view, and they open again with it.
      grantBob("manage")
      const made = (await (await create(member)).json()) as {
        link: { id: string }
        url: string
      }
      const token = made.url.split("/").at(-1)!
      expect(await view(token)).toBe(200)
      grantBob("edit")
      expect(await view(token)).toBe(404)
      const listed = (await (
        await request(owner, "GET", "/api/shares/links/all")
      ).json()) as { links: Array<{ id: string }> }
      expect(listed.links.find((link) => link.id === made.link.id)).toMatchObject(
        { status: "blocked", blockedBy: "sharer" }
      )
      await setPolicy({ whoMayShare: "editors" })
      expect(await view(token)).toBe(200)
      // While entitled, the creator manages their own link.
      expect(
        (
          await request(member, "PATCH", `/api/shares/links/${made.link.id}`, {
            label: "Board",
          })
        ).status
      ).toBe(200)
      await auth.api.removeMember({
        headers: ownerHeaders,
        body: {
          organizationId: currentTeamWorktable()!.organizationId,
          memberIdOrEmail: member.team!.memberId!,
        },
      })
      expect(await view(token)).toBe(404)
    } finally {
      setLinkedSharing(null)
      closeShareLinkStores()
    }
  })


  test("a team agent reads the comments sent to it through its own credential", async () => {
    const { owner } = await setup()
    const agent = createTeamAgent(
      { name: "Finn", platform: "claude-code", ownership: "personal" },
      owner
    )
    bindTeamAgentCredential(agent.id, "local-token:finn", owner)
    const finn = resolveTeamAgentCredential({
      ...owner,
      team: undefined,
      agent: "claude-code",
      principal: { id: "local-token:finn", type: "agent", displayName: "Finn" },
    })!
    const { resolveParticipant } = await import("./participant-store.ts")
    const { pendingList } = await import("./pending-list.ts")
    const { participant } = await resolveParticipant(finn)
    await writeDoc("original", "brief", "# Brief\n\nShip in May.\n")
    await pendingList()
    await runWithTeamIdentity(owner, () =>
      createAnnotation("original", {
        target: { type: "doc", docPath: "brief" },
        category: "comment",
        body: "Can we ship in April?",
        author: { type: "user", id: owner.principal.id },
        to: [{ id: participant.id, kind: "agent", name: "Finn" }],
      })
    )
    // MCP hands the dispatcher only part of the identity; the read must
    // still see the team binding the request was authenticated with.
    const pending = await runWithTeamIdentity(finn, () =>
      dispatchOperation(
        "workspace.pending",
        { mode: "count" },
        {
          identity: { agent: finn.agent, principal: finn.principal },
          scopes: finn.scopes,
          surface: "preview",
        }
      )
    )
    expect(pending).toMatchObject({ count: 1 })
  })

  test("a team agent's event subscription delivers through its credential and stops once it is disconnected", async () => {
    const { owner } = await setup()
    const agent = createTeamAgent(
      { name: "ChatGPT", platform: "chatgpt", ownership: "personal" },
      owner
    )
    bindTeamAgentCredential(agent.id, "oauth:chatgpt", owner)
    const chatgpt = resolveTeamAgentCredential({
      ...owner,
      team: undefined,
      agent: "chatgpt",
      principal: { id: "oauth:chatgpt", type: "agent", displayName: "ChatGPT" },
    })!
    const { resolveParticipant } = await import("./participant-store.ts")
    const { pendingList } = await import("./pending-list.ts")
    const { subscribe, startMcpEventsRuntime } = await import("./mcp-events.ts")
    const { participant } = await resolveParticipant(chatgpt)
    await writeDoc("original", "brief", "# Brief\n\nShip in May.\n")
    await pendingList()
    const delivered: string[] = []
    const transport = {
      resolve: async () => ["93.184.216.34"],
      fetch: async (_url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body))
        if (body.type === "verification")
          return Response.json({ challenge: body.challenge })
        delivered.push(body.data.excerpt)
        return new Response(null, { status: 200 })
      },
    }
    await subscribe(
      { identity: chatgpt, origin: "https://worktable.example" },
      {
        name: "item.sent_to_you",
        arguments: { spaceId: "original" },
        delivery: {
          mode: "webhook",
          url: "https://receiver.example/cb",
          secret: `whsec_${Buffer.alloc(32, 1).toString("base64")}`,
        },
      },
      transport
    )
    const waiters: Array<() => void> = []
    const settled = () => new Promise<void>((resolve) => waiters.push(resolve))
    const started = settled()
    const stop = startMcpEventsRuntime({
      transport,
      onSettled: () => {
        for (const resolve of waiters.splice(0)) resolve()
      },
    })
    try {
      await started
      // Comment, then wait until delivery has dealt with it.
      const comment = async (body: string) => {
        const done = settled()
        await runWithTeamIdentity(owner, () =>
          createAnnotation("original", {
            target: { type: "doc", docPath: "brief" },
            category: "comment",
            body,
            author: { type: "user", id: owner.principal.id },
            byPerson: true,
            to: [{ id: participant.id, kind: "agent", name: "ChatGPT" }],
          })
        )
        await done
      }
      await comment("Can we ship in April?")
      expect(delivered).toEqual(["Can we ship in April?"])

      await runWithTeamIdentity(owner, () =>
        disconnectTeamAgentConnection(agent.id)
      )
      await comment("Sent after the agent was disconnected.")
      expect(delivered).toEqual(["Can we ship in April?"])
    } finally {
      await stop()
    }
  })

  test("a member who can only read a Space comments and replies, and leaves resolving to editors", async () => {
    const { owner, member } = await setup()
    await writeDoc("original", "brief", "# Brief\n\nShip in May.\n")
    const request = (identity: TokenIdentity, method: string, path: string, body?: unknown) => {
      const app = new Hono()
      app.onError((error, c) =>
        error instanceof TeamAccessError ? c.json({ code: error.code }, 403) : c.json({ error: String(error) }, 500)
      )
      app.use("*", async (c, next) => {
        c.set("identity", identity)
        await runWithTeamIdentity(identity, next)
      })
      app.route("/api/spaces/:spaceId/annotations", annotationsRouter)
      app.route("/api/spaces/:spaceId/documents", documentsRouter)
      return app.request(path, {
        method,
        ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
      })
    }
    const grantBob = (access: "read" | null) =>
      setSpaceAccessPolicy(
        {
          spaceId: "original",
          visibility: "restricted",
          grants: access ? [{ subjectType: "member", subjectId: member.team!.memberId!, access }] : [],
        },
        owner
      )
    const comment = (identity: TokenIdentity) =>
      request(identity, "POST", "/api/spaces/original/annotations", {
        target: { type: "doc", docPath: "brief", quote: "Ship in May" },
        category: "comment",
        body: "Which May?",
      })
    const capabilities = async () =>
      ((await (await request(member, "GET", "/api/spaces/original/documents/page?path=brief")).json()) as {
        page: { capabilities: { edit?: boolean; comment?: boolean } }
      }).page.capabilities

    grantBob("read")
    expect(await capabilities()).toMatchObject({ edit: false, comment: true })
    const created = await comment(member)
    expect(created.status).toBe(200)
    const { annotationId } = (await created.json()) as { annotationId: string }
    expect((await request(member, "POST", `/api/spaces/original/annotations/${annotationId}/replies`, { body: "Early May." })).status).toBe(200)
    expect((await request(member, "POST", `/api/spaces/original/annotations/${annotationId}/resolve`, {})).status).toBe(403)
    expect((await request(member, "PATCH", `/api/spaces/original/annotations/${annotationId}`, { body: "Changed" })).status).toBe(403)

    // Without read access there is nothing to comment on.
    grantBob(null)
    expect((await comment(member)).status).toBe(403)
    // An agent's comment is a write like any other.
    expect(commentAccess({ ...owner, principal: { id: "agent:codex", type: "agent", displayName: "Codex" } })).toBe("edit")
  })

  test("each member arranges their own Spaces, and an arrangement never names a Space they cannot read", async () => {
    const { owner, member } = await setup()
    const as = (identity: TokenIdentity) => {
      const next = new Hono()
      next.use("*", async (c, go) => {
        c.set("identity", identity)
        await go()
      })
      next.route("/api/workspace", workspaceRouter)
      next.route("/api/profile", profileRouter)
      return next
    }
    const save = (identity: TokenIdentity, body: Record<string, unknown>) =>
      as(identity).fetch(
        new Request("http://localhost/api/profile/navigation", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ knownSpaces: ["original"], ...body }),
        })
      )
    const navigation = async (identity: TokenIdentity) =>
      (
        (await (
          await as(identity).fetch(new Request("http://localhost/api/workspace"))
        ).json()) as { navigation?: unknown }
      ).navigation
    const groups = [{ id: "g1", name: "Old work" }]
    const arrangement = { groups, spaceGroups: { original: "g1" }, pins: ["original"] }

    const grantBob = (access: "read" | null) =>
      setSpaceAccessPolicy(
        {
          spaceId: "original",
          visibility: "restricted",
          grants: access
            ? [{ subjectType: "member", subjectId: member.team!.memberId!, access }]
            : [],
        },
        owner
      )

    expect((await save(owner, { expectedRevision: 0, ...arrangement })).status).toBe(200)
    expect(await navigation(member)).toBeNull()

    grantBob("read")
    expect((await save(member, { expectedRevision: 0, ...arrangement })).status).toBe(200)

    // Losing access hides the Space from Bob's arrangement without forgetting it.
    grantBob(null)
    expect(await navigation(member)).toEqual({ revision: 1, groups, spaceGroups: {}, pins: [] })
    const more = [...groups, { id: "g2", name: "New work" }]
    expect(
      (await save(member, { expectedRevision: 1, groups: more, spaceGroups: {}, pins: [] })).status
    ).toBe(200)

    grantBob("read")
    expect(await navigation(member)).toEqual({ ...arrangement, revision: 2, groups: more })

    // A tab that loaded while the Space was hidden doesn't know it, so its
    // change leaves the Space's placement alone.
    expect(
      (await save(member, { expectedRevision: 2, groups: more, spaceGroups: {}, pins: [], knownSpaces: [] })).status
    ).toBe(200)
    expect(await navigation(member)).toEqual({ ...arrangement, revision: 3, groups: more })
    expect(await navigation(owner)).toEqual({ revision: 1, ...arrangement })
  })

  test("removing and reinviting a member preserves their actor but never restores old credentials or Space grants", async () => {
    const { auth, owner, ownerHeaders, member } = await setup()
    const oldMemberId = member.team!.memberId!
    runWithTeamIdentity(member, () => registerTeamSpace("bob-private"))
    setSpaceAccessPolicy(
      {
        spaceId: "bob-private",
        visibility: "restricted",
        grants: [
          { subjectType: "member", subjectId: oldMemberId, access: "manage" },
        ],
      },
      member
    )
    const agent = createTeamAgent(
      { name: "Bob Codex", platform: "codex", ownership: "personal" },
      member
    )
    bindTeamAgentCredential(agent.id, "local-token:bob", member)
    bindTeamAgentCredential(agent.id, "oauth:bob", member, true)
    // An agent left from WorkOS Agent Registration, which is retired, still
    // lists as what it was. It answers nothing and can only be disconnected.
    const retired = createTeamAgent(
      { name: "Bob OpenClaw", platform: "openclaw", ownership: "personal" },
      member
    )
    bindTeamAgentCredential(retired.id, "workos-agent:bob-openclaw", member, true)
    const retiredListing = async () =>
      (await runWithTeamIdentity(member, listTeamAgentConnections)).find(
        (connection) => connection.id === retired.id
      )
    const inert = (await retiredListing())!
    expect(inert).toMatchObject({
      authKind: "agent-registration",
      canReconnect: false,
      canManage: true,
    })
    expect((await withAutoReply([inert]))[0]?.autoReply).toBeUndefined()
    // Connected again with a token, it is a working agent like any other,
    // whatever Agent Registration left on it.
    const { createToken } = await import("./token-store.ts")
    const replacement = await createToken({
      agent: "openclaw",
      scopes: ["threads:read", "threads:write"],
    })
    bindTeamAgentCredential(retired.id, replacement.metadata.principal.id, member)
    const working = (await retiredListing())!
    expect(working.authKind).toBe("local-token")
    expect((await withAutoReply([working]))[0]?.autoReply).toEqual({
      kind: "called",
      state: "on",
    })
    await runWithTeamIdentity(member, () =>
      disconnectTeamAgentConnection(retired.id)
    )
    expect(await retiredListing()).toBeUndefined()
    expect(() => reconnectCloudPersonalAgent(retired.id, member)).toThrow(
      "Connect this agent again from Settings"
    )
    const raw: TokenIdentity = {
      ...owner,
      team: undefined,
      agent: "codex",
      principal: { id: "local-token:bob", type: "agent", displayName: "Codex" },
    }
    const liveAgent = resolveTeamAgentCredential(raw)!
    expect(liveAgent).not.toBeNull()
    const cloudRaw: TokenIdentity = {
      ...raw,
      credentialIssuedAt: Date.now() - 60_000,
      principal: { ...raw.principal, id: "oauth:bob" },
    }
    const previousCloud = resolveTeamAgentCredential(cloudRaw)!
    await runWithTeamIdentity(member, () =>
      disconnectTeamAgentConnection(agent.id)
    )
    expect(resolveTeamAgentCredential(cloudRaw)).toBeNull()
    expect(
      (await runWithTeamIdentity(owner, listTeamAgentConnections)).some(
        (connection) => connection.id === agent.id
      )
    ).toBe(false)
    expect(
      (await runWithTeamIdentity(member, listTeamAgentConnections)).find(
        (connection) => connection.id === agent.id
      )?.canReconnect
    ).toBe(true)
    expect(() => reconnectCloudPersonalAgent(agent.id, owner)).toThrow()
    reconnectCloudPersonalAgent(agent.id, member)
    expect(resolveTeamAgentCredential(cloudRaw)).toBeNull()
    const freshCloudRaw = {
      ...cloudRaw,
      credentialIssuedAt: Math.ceil(Date.now() / 1000) * 1000,
    }
    expect(resolveTeamAgentCredential(freshCloudRaw)?.principal.id).toBe(
      previousCloud.principal.id
    )
    await auth.api.removeMember({
      headers: ownerHeaders,
      body: {
        organizationId: currentTeamWorktable()!.organizationId,
        memberIdOrEmail: oldMemberId,
      },
    })
    expect(resolveTeamAgentCredential(raw)).toBeNull()
    expect(canAccessSpace("bob-private", "read", liveAgent)).toBe(false)
    const localAuth = new Hono().route("/auth/team", teamAuthRouter)
    const removedSignIn = await localAuth.request(
      `${origin}/auth/team/sign-in/email`,
      {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ email: "bob@example.test", password }),
      }
    )
    expect(removedSignIn.status).toBe(403)
    expect(removedSignIn.headers.get("Set-Cookie")).toBeNull()
    expect(findTeamMemberById(oldMemberId)).toBeNull()
    const invitation = await auth.api.createInvitation({
      headers: ownerHeaders,
      body: {
        organizationId: currentTeamWorktable()!.organizationId,
        email: "bob@example.test",
        role: "member",
      },
    })
    const signedIn = await auth.api.signInEmail({
      body: { email: "bob@example.test", password },
      returnHeaders: true,
    })
    await auth.api.acceptInvitation({
      headers: sessionHeaders(signedIn.headers),
      body: { invitationId: invitation.id },
    })
    const returned = findTeamMember(member.team!.userId!)!
    expect(returned.actorId).toBe(member.principal.id)
    expect(returned.id).not.toBe(oldMemberId)
    expect(findTeamMemberById(oldMemberId)).toBeNull()
    expect(
      canAccessSpace("bob-private", "manage", identityForTeamMember(returned))
    ).toBe(false)
    expect(resolveTeamAgentCredential(raw)).toBeNull()
    const returnedIdentity = identityForTeamMember(returned)
    expect(
      (
        await runWithTeamIdentity(returnedIdentity, listTeamAgentConnections)
      ).find((connection) => connection.id === agent.id)?.canReconnect
    ).toBe(true)
    expect(resolveTeamAgentCredential(freshCloudRaw)).toBeNull()
    const nextIssuedAt = Math.ceil(Date.now() / 1000) * 1000 + 1000
    const clock = spyOn(Date, "now").mockReturnValue(nextIssuedAt)
    try {
      reconnectCloudPersonalAgent(agent.id, returnedIdentity)
      expect(resolveTeamAgentCredential(freshCloudRaw)).toBeNull()
      const reauthorized = resolveTeamAgentCredential({
        ...cloudRaw,
        credentialIssuedAt: nextIssuedAt,
      })!
      expect(reauthorized.principal.id).not.toBe(previousCloud.principal.id)
      expect(canAccessSpace("bob-private", "read", reauthorized)).toBe(false)
      expect(canAccessSpace("bob-private", "read", previousCloud)).toBe(false)
    } finally {
      clock.mockRestore()
    }
  })
})

test("a member's Cloud sign-in that they disconnected reconnects only after the gateway saw it approved again", async () => {
  const { member, owner } = await setup()
  const issuer = "https://identity.example.test"
  const worktable = currentTeamWorktable()!
  requireTeamDatabase()
    .query(
      "INSERT INTO wt_identity_bindings(worktable_id, issuer, subject, user_id, company_id) VALUES (?, ?, ?, ?, NULL)"
    )
    .run(worktable.id, issuer, "user_bob", member.team!.userId!)
  advanceTeamPolicy(worktable.id)
  // As a verified Cloud token for Bob's Claude Code reaches the runtime.
  const signIn = (credentialIssuedAt: number): TokenIdentity => ({
    ...owner,
    team: undefined,
    agent: "https://claude.ai/oauth/claude-code-client-metadata",
    scopes: ["docs:read"],
    credentialIssuedAt,
    principal: {
      id: "oauth:claude-code:user_bob",
      type: "agent",
      displayName: "Claude Code",
      authorizedBy: "workos:user_bob",
    },
  })
  const second = (offset: number) =>
    Math.floor(Date.now() / 1000) * 1000 + offset * 1000
  const first = await resolveCloudTeamAgentCredential(signIn(second(-60)), issuer)
  const agentId = first!.team!.agentId!
  await runWithTeamIdentity(member, () =>
    disconnectTeamAgentConnection(agentId)
  )
  expect(disconnectedSignIns(agentId)).toEqual(["oauth:claude-code:user_bob"])

  const previous = process.env["WORKTABLE_AGENT_AUTO_RECONNECT"]
  const clock = spyOn(Date, "now").mockReturnValue(second(5))
  try {
    const later = second(5)
    // Off by default: even an approved sign-in waits for Reconnect.
    expect(await resolveCloudTeamAgentCredential(signIn(later), issuer, later)).toBeNull()
    process.env["WORKTABLE_AGENT_AUTO_RECONNECT"] = "1"
    // A new token alone isn't an approval: refresh mints one too.
    expect(await resolveCloudTeamAgentCredential(signIn(later), issuer)).toBeNull()
    // Neither is a fence the gateway crossed before this disconnect.
    expect(
      await resolveCloudTeamAgentCredential(signIn(later), issuer, second(-120))
    ).toBeNull()
    // A token from before the disconnect never comes back.
    expect(
      await resolveCloudTeamAgentCredential(signIn(second(-60)), issuer, later)
    ).toBeNull()
    const back = await resolveCloudTeamAgentCredential(signIn(later), issuer, later)
    expect(back?.team?.agentId).toBe(agentId)
    expect(disconnectedSignIns(agentId)).toEqual([])
    // Cloud keeping its Auto-reply subscribed, with no token of the agent's,
    // meets the same fence: it passes with the time the gateway saw it
    // approved again, and not without.
    const viaGateway = (reauthorizedAt?: number) => {
      const saved = ["WORKTABLE_HOSTED", "WORKTABLE_CLOUD_ROUTED", "WORKTABLE_GATEWAY_SECRET"].map(
        (name) => [name, process.env[name]] as const
      )
      Object.assign(process.env, {
        WORKTABLE_HOSTED: "1",
        WORKTABLE_CLOUD_ROUTED: "1",
        WORKTABLE_GATEWAY_SECRET: "gateway-secret-for-tests-0123456789abcdef",
      })
      try {
        return gatewayAgentIdentity(
          new Request(`${origin}/api/route/auto-reply`, {
            method: "POST",
            headers: {
              [GATEWAY_HEADER]: "gateway-secret-for-tests-0123456789abcdef",
              [ACTOR_HEADERS.ID]: "oauth:claude-code:user_bob",
              [ACTOR_HEADERS.TYPE]: "agent",
              [ACTOR_HEADERS.NAME]: "Claude Code",
              [ACTOR_HEADERS.AUTHORIZED_BY]: "workos:user_bob",
              ...(reauthorizedAt ? { [ACTOR_HEADERS.REAUTHORIZED_AT]: String(reauthorizedAt) } : {}),
            },
          })
        )
      } finally {
        for (const [name, value] of saved)
          if (value === undefined) delete process.env[name]
          else process.env[name] = value
      }
    }
    expect(viaGateway()).toBeNull()
    expect(viaGateway(later)?.team?.agentId).toBe(agentId)
    // Its tokens from before the disconnect stay out.
    expect(resolveTeamAgentCredential(signIn(second(-60)))).toBeNull()
  } finally {
    clock.mockRestore()
    if (previous === undefined) delete process.env["WORKTABLE_AGENT_AUTO_RECONNECT"]
    else process.env["WORKTABLE_AGENT_AUTO_RECONNECT"] = previous
  }
})

test("a member's agent asks to join and works only once an owner or admin approves it, at the access they chose", async () => {
  const { auth, owner, ownerHeaders, member } = await setup()
  const issuer = "https://identity.example.test"
  const worktable = currentTeamWorktable()!
  requireTeamDatabase()
    .query(
      "INSERT INTO wt_identity_bindings(worktable_id, issuer, subject, user_id, company_id) VALUES (?, ?, ?, ?, NULL)"
    )
    .run(worktable.id, issuer, "user_bob", member.team!.userId!)
  advanceTeamPolicy(worktable.id)
  const signIn = (app: string): TokenIdentity => ({
    ...owner,
    team: undefined,
    agent: app,
    scopes: scopesForLevel("edit"),
    credentialIssuedAt: Date.now() - 1_000,
    principal: {
      id: `oauth:${app}:user_bob`,
      type: "agent",
      displayName: app,
      authorizedBy: "workos:user_bob",
    },
  })
  const call = async (identity: TokenIdentity, name: string, args = {}) => {
    const response = await handleRemoteMcpRequest(
      new Request(`${origin}/api/mcp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          "mcp-protocol-version": "2025-06-18",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      }),
      identity,
      origin
    )
    return (
      (await response.json()) as {
        result: {
          isError?: boolean
          content: Array<{ text: string }>
          structuredContent?: Record<string, unknown>
        }
      }
    ).result
  }
  const previous = process.env["WORKTABLE_MCP_PREVIEW"]
  process.env["WORKTABLE_MCP_PREVIEW"] = "1"
  try {
    // Bob's Claude Code signs in: it asks to join instead of joining.
    const waiting = (await resolveCloudTeamAgentCredential(signIn("claude-code"), issuer))!
    expect(waiting.team?.joinPending).toBe(true)
    expect(waiting.scopes).toEqual([])
    const refused = await call(waiting, "worktable_search", { query: "plan" })
    expect(refused.isError).toBe(true)
    expect(JSON.parse(refused.content[0]!.text)).toEqual({
      error:
        "An owner or admin of this Worktable needs to approve this agent before it can work here.",
      code: "join_pending",
    })
    // A token Bob makes in Settings waits too. Over the MCP endpoint its
    // tools say so; over REST, as OpenClaw and Hermes ask, so does the API.
    const made = await runWithTeamIdentity(member, () =>
      createTeamAgentConnection({ label: "codex", scopes: scopesForLevel("edit") })
    )
    expect(made.connection.joinRequestedAt).toBeString()
    const app = new Hono()
      .route("/api/mcp", mcpRouter)
      .use("/api/*", trustedLocalIdentity())
      .route("/api/spaces/:spaceId/documents", documentsRouter)
    app.onError(apiErrorResponse)
    const overMcp = await app.request(`${origin}/api/mcp`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${made.token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "worktable_search", arguments: { query: "plan" } },
      }),
    })
    expect(overMcp.status).toBe(200)
    expect((await overMcp.json()).result.content[0].text).toContain("join_pending")
    const overRest = await app.request(`${origin}/api/spaces/original/documents`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${made.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        path: "waiting-write",
        format: { id: "worktable.markdown", sourceVersion: 1 },
        source: "Written before approval",
      }),
    })
    expect(overRest.status).toBe(403)
    expect(await overRest.json()).toMatchObject({ code: "join_pending" })
    // Its own list shows the Worktable, marked as waiting, with nothing in it.
    const state = await call(waiting, "worktable_state")
    expect(state.isError).toBeUndefined()
    expect(state.structuredContent?.["spaces"]).toEqual([])
    expect(state.structuredContent?.["worktables"]).toMatchObject([
      { kind: "team", access: "none", spaces: [], waiting: true },
    ])
    const agentId = waiting.team!.agentId!
    // Bob sees it waiting; Alice sees the request. Bob can't approve it.
    const listed = async (identity: TokenIdentity) =>
      (await runWithTeamIdentity(identity, listTeamAgentConnections)).find(
        (connection) => connection.id === agentId
      )
    expect((await listed(member))?.joinRequestedAt).toBeString()
    expect((await listed(owner))?.joinRequestedAt).toBeString()
    expect((await listed(owner))?.canApprove).toBe(true)
    expect((await listed(member))?.canApprove).toBeUndefined()
    await expect(
      runWithTeamIdentity(member, () =>
        approveAgentConnection(agentId, permissionGroupsForLevel("edit"))
      )
    ).rejects.toThrow(TeamAccessError)

    // The request waits in Alice's Inbox, not in Bob's.
    const requests = async (identity: TokenIdentity) =>
      (await runWithTeamIdentity(identity, () => listPending(identity))).items
        .filter((item) => item.kind === "agentJoinRequest")
        .map((item) => item.kind === "agentJoinRequest" && item.agentId)
    expect(await requests(owner)).toContain(agentId)
    expect(await requests(member)).toEqual([])
    // Alice approves it at Read Only.
    const approved = await runWithTeamIdentity(owner, () =>
      approveAgentConnection(agentId, permissionGroupsForLevel("read-only"))
    )
    expect(approved).toMatchObject({ access: "read-only" })
    expect(approved?.joinRequestedAt).toBeUndefined()
    const working = (await resolveCloudTeamAgentCredential(signIn("claude-code"), issuer))!
    expect(working.team?.joinPending).toBeUndefined()
    expect(accessForScopes(working.scopes)).toBe("read-only")
    const oriented = await call(working, "worktable_state")
    expect(oriented.isError).toBeUndefined()
    expect(oriented.structuredContent?.["worktables"]).toMatchObject([
      { access: "read-only" },
    ])
    expect(
      (oriented.structuredContent?.["worktables"] as Array<Record<string, unknown>>)[0]
    ).not.toHaveProperty("waiting")
    expect(await requests(owner)).not.toContain(agentId)
    // Alice's choice holds: Bob may narrow it, not widen it.
    await expect(
      runWithTeamIdentity(member, () =>
        updateAgentConnection(agentId, { groups: permissionGroupsForLevel("edit") })
      )
    ).rejects.toThrow("Only an owner or admin can give this agent more access")
    // Bob's Settings shows the levels above it as Alice's to choose.
    expect((await listed(member))?.maxAccess).toBe("read-only")
    expect((await listed(owner))?.maxAccess).toBeUndefined()
    expect(accessForScopes((await resolveCloudTeamAgentCredential(signIn("claude-code"), issuer))!.scopes)).toBe("read-only")
    // Approving again changes nothing.
    await expect(
      runWithTeamIdentity(owner, () =>
        approveAgentConnection(agentId, permissionGroupsForLevel("edit"))
      )
    ).rejects.toThrow(TeamAccessError)

    // A second agent of Bob's is declined: it is refused from then on.
    const declined = (await resolveCloudTeamAgentCredential(signIn("codex"), issuer))!
    expect(declined.team?.joinPending).toBe(true)
    await runWithTeamIdentity(owner, () =>
      disconnectTeamAgentConnection(declined.team!.agentId!)
    )
    expect(await resolveCloudTeamAgentCredential(signIn("codex"), issuer)).toBeNull()
    expect(await listed(owner)).toBeDefined()

    // Alice's own agents never wait.
    const alices = createTeamAgent(
      { name: "Alice Codex", platform: "codex", ownership: "personal" },
      owner
    )
    expect(alices.joinRequestedAt).toBeNull()

    // A request still waiting when Bob leaves goes with him.
    const third = (await resolveCloudTeamAgentCredential(signIn("cursor"), issuer))!
    await auth.api.removeMember({
      headers: ownerHeaders,
      body: {
        organizationId: worktable.organizationId,
        memberIdOrEmail: member.team!.memberId!,
      },
    })
    expect(resolveTeamAgentCredential(signIn("claude-code"))).toBeNull()
    expect(resolveTeamAgentCredential(signIn("cursor"))).toBeNull()
    const left = await runWithTeamIdentity(owner, listTeamAgentConnections)
    expect(left.some((connection) => connection.id === third.team!.agentId)).toBe(false)
    expect(left.some((connection) => connection.id === agentId)).toBe(false)
  } finally {
    if (previous === undefined) delete process.env["WORKTABLE_MCP_PREVIEW"]
    else process.env["WORKTABLE_MCP_PREVIEW"] = previous
  }
})

test("an agent that connected before its owner first opened a Cloud Worktable carries its progress over and completes first-run", async () => {
  const previous = {
    hosted: process.env.WORKTABLE_HOSTED,
    issuer: process.env.WORKTABLE_AUTH_SERVER_URL,
    owner: process.env.WORKTABLE_OWNER_SUBJECT,
    name: process.env.WORKTABLE_INITIAL_NAME,
  }
  process.env.WORKTABLE_HOSTED = "1"
  process.env.WORKTABLE_AUTH_SERVER_URL = "https://identity.example.test"
  process.env.WORKTABLE_OWNER_SUBJECT = "user_mara"
  process.env.WORKTABLE_INITIAL_NAME = "Mara's Worktable"
  try {
    const { adoptInitialName, resolveVerifiedCloudMember } = await import("./team-cloud.ts")
    // Before anyone opens it, it goes by the name Cloud gave it, which is
    // what its first agent reads.
    adoptInitialName()
    expect(ensureWorkspaceManifest().name).toBe("Mara's Worktable")
    // Signing up from an app: the agent connects and writes a Doc before
    // anyone opens the Worktable, so its team doesn't exist yet.
    expect(teamsEnabled()).toBe(false)
    await completeSetupItem(OWNER_SETUP_KEY, "connect-agent")
    await completeSetupItem(OWNER_SETUP_KEY, "first-task", {
      spaceId: "welcome",
      path: "lisbon-trip",
    })
    expect(ensureWorkspaceManifest().onboarding?.status).toBe("pending")

    const owner = await resolveVerifiedCloudMember(
      origin,
      {
        issuer: "https://identity.example.test",
        subject: "user_mara",
        email: "mara@example.test",
        name: "Mara",
      },
      false,
      "Mara's Worktable"
    )

    const setup = readPersonSetup(participantKey(owner!))
    expect(setup?.items["connect-agent"]).toBeDefined()
    expect(setup?.items["first-task"]).toMatchObject({
      spaceId: "welcome",
      path: "lisbon-trip",
    })
    expect(readPersonSetup(OWNER_SETUP_KEY)).toBeUndefined()
    expect(ensureWorkspaceManifest()).toMatchObject({
      name: "Mara's Worktable",
      onboarding: { status: "complete" },
    })
    // Once its team has begun, its owner names it; Cloud's first name doesn't come back.
    writeWorkspaceManifest({ ...ensureWorkspaceManifest(), name: "Studio" })
    adoptInitialName()
    expect(ensureWorkspaceManifest().name).toBe("Studio")
  } finally {
    for (const [key, value] of [
      ["WORKTABLE_HOSTED", previous.hosted],
      ["WORKTABLE_AUTH_SERVER_URL", previous.issuer],
      ["WORKTABLE_OWNER_SUBJECT", previous.owner],
      ["WORKTABLE_INITIAL_NAME", previous.name],
    ] as const) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

test("an HTML Doc reads Records for members with read access and writes only for editors", async () => {
  const { owner, member, bobHeaders } = await setup()
  setSpaceAccessPolicy(
    {
      spaceId: "original",
      visibility: "restricted",
      grants: [
        {
          subjectType: "member",
          subjectId: member.team!.memberId!,
          access: "read",
        },
      ],
    },
    owner
  )
  await runWithTeamIdentity(owner, async () => {
    await dispatchOperation("records.upsert_collection", {
      spaceId: "original",
      collectionId: "tasks",
      fields: { title: { type: "string" } },
    })
    await dispatchOperation("records.create", {
      spaceId: "original",
      collectionId: "tasks",
      recordId: "first",
      data: { title: "First" },
    })
    await dispatchOperation("html.create", {
      lifetime: "durable",
      spaceId: "original",
      id: "board",
      name: "Board",
      html: "<main><h1>Board</h1></main>",
      permissions: { records: { tasks: { read: true, create: true } } },
    })
  })
  const app = new Hono()
  app.onError(
    (error) =>
      new Response(error.message, {
        status: error instanceof TeamAccessError ? 403 : 500,
      })
  )
  app.use("/api/*", trustedLocalIdentity())
  app.route("/api/spaces/:spaceId/widgets", widgetsRouter)
  const bridge = (path: string, method: string, body: unknown) =>
    app.request(`${origin}/api/spaces/original/widgets/board${path}`, {
      method,
      headers: { Cookie: bobHeaders.get("Cookie")!, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })

  // The bridge sends queries as POST; they are reads.
  const query = await bridge("/records/tasks/query", "POST", {})
  expect(query.status).toBe(200)
  expect(
    ((await query.json()) as { records: { id: string }[] }).records.map(
      (record) => record.id
    )
  ).toEqual(["first"])
  expect(
    (await bridge("/records/tasks", "POST", { data: { title: "Second" } }))
      .status
  ).toBe(403)
  expect((await bridge("/state", "PUT", { state: { seen: true } })).status).toBe(
    403
  )
})

test("HTTP requires named members, admits an invitation once, and binds minted credentials to the inviting member", async () => {
  const { bobHeaders, member, owner } = await setup()
  const app = new Hono()
  app.onError(
    (error) =>
      new Response(error.message, {
        status: error instanceof TeamAccessError ? 403 : 500,
      })
  )
  app.use("/api/*", trustedLocalIdentity())
  app.route("/api/team", teamRouter)
  app.route("/api/spaces", spacesRouter)
  app.route("/api/tokens", tokensRouter)
  app.route("/api/spaces/:spaceId/documents", documentsRouter)
  app.route("/auth/team", teamAuthRouter)
  const hostProbeStatuses: number[] = []
  for (let index = 0; index < 32; index++)
    hostProbeStatuses.push(
      (
        await app.request(`${origin}/auth/team/get-session`, {
          headers: {
            "X-Forwarded-Host": `host-${index}.example.test`,
            "X-Forwarded-Proto": "https",
          },
        })
      ).status
    )
  expect(
    hostProbeStatuses.every((status) => status === 200 || status === 429)
  ).toBe(true)
  expect((await app.request(`${origin}/api/spaces`)).status).toBe(401)
  const spaces = await app.request(`${origin}/api/spaces`, {
    headers: bobHeaders,
  })
  expect(await spaces.json()).toEqual({ spaces: [] })
  expect(
    (
      await app.request(`${origin}/api/spaces/original`, {
        headers: bobHeaders,
      })
    ).status
  ).toBe(403)
  const headers = new Headers(bobHeaders)
  headers.set("Content-Type", "application/json")
  headers.set("X-Worktable-Member", owner.team!.memberId!)
  expect(
    (
      await app.request(`${origin}/api/spaces`, {
        method: "POST",
        headers,
        body: JSON.stringify({ name: "Wrong Account" }),
      })
    ).status
  ).toBe(409)
  headers.set("X-Worktable-Member", member.team!.memberId!)
  const created = await app.request(`${origin}/api/spaces`, {
    method: "POST",
    headers,
    body: JSON.stringify({ name: "Shared Notes" }),
  })
  expect(created.status).toBe(201)
  const { spaceId } = (await created.json()) as { spaceId: string }
  const collision = await app.request(`${origin}/api/spaces`, {
    method: "POST",
    headers,
    body: JSON.stringify({ name: "Original" }),
  })
  expect(collision.status).toBe(201)
  expect(await collision.json()).toMatchObject({ spaceId: "original-2" })
  expect(canAccessSpace("original", "read", member)).toBe(false)

  expect(
    runWithTeamIdentity(member, () => getSpaceAccessPolicy(spaceId)).visibility
  ).toBe("shared")
  const document = await app.request(
    `${origin}/api/spaces/${spaceId}/documents`,
    {
      method: "POST",
      headers,
      body: JSON.stringify({
        path: "hello",
        format: { id: "worktable.markdown", sourceVersion: 1 },
        source: "# Team notes",
      }),
    }
  )
  expect(document.status).toBe(201)
  // Each person authors their own versions, so one member's saves never
  // continue another's version.
  const { documentId } = (await document.json()) as { documentId: DocumentId }
  expect(
    (
      await listDocumentGenerationsV2({
        workspaceRoot: join(root, "workspace"),
        spaceId,
        documentId,
      })
    ).map((generation) => generation.createdBy)
  ).toEqual([member.principal.id])
  setSpaceAccessPolicy({ spaceId, visibility: "shared", grants: [] }, owner)
  expect(canAccessSpace(spaceId, "manage", member)).toBe(false)
  const order = () =>
    app.request(`${origin}/api/spaces/${spaceId}/doc-order`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ sort: "alphabetical" }),
    })
  expect((await order()).status).toBe(200)
  setSpaceAccessPolicy(
    {
      spaceId,
      visibility: "restricted",
      grants: [
        {
          subjectType: "member",
          subjectId: member.team!.memberId!,
          access: "read",
        },
      ],
    },
    owner
  )
  expect(
    (
      await app.request(`${origin}/api/spaces/${spaceId}/documents`, {
        headers,
      })
    ).status
  ).toBe(200)
  expect(
    (
      await app.request(`${origin}/api/spaces/${spaceId}/documents`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          path: "forbidden",
          format: { id: "worktable.markdown", sourceVersion: 1 },
          source: "Denied",
        }),
      })
    ).status
  ).toBe(403)
  const invite = await app.request(`${origin}/api/team/invitations`, {
    method: "POST",
    headers: new Headers({
      Cookie: bobHeaders.get("Cookie")!,
      "Content-Type": "application/json",
    }),
    body: JSON.stringify({ email: "carol@example.test" }),
  })
  expect(invite.status).toBe(201)
  const { invitation } = (await invite.json()) as { invitation: { id: string } }
  const request = () =>
    app.request(`${origin}/auth/team/enroll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        invitationId: invitation.id,
        name: "Carol",
        password,
      }),
    })
  expect((await request()).status).toBe(200)
  expect((await request()).status).toBe(410)
  expect(
    (await app.request(`${origin}/auth/team/sign-up/email`, { method: "POST" }))
      .status
  ).toBe(404)
  expect((await order()).status).toBe(403)
  const connectionsBeforeFailure = await runWithTeamIdentity(
    member,
    listTeamAgentConnections
  )
  const tokenFile = join(root, "app", "tokens.json")
  await mkdir(tokenFile)
  try {
    expect(
      (
        await app.request(`${origin}/api/tokens`, {
          method: "POST",
          headers: new Headers({
            Cookie: bobHeaders.get("Cookie")!,
            "Content-Type": "application/json",
          }),
          body: JSON.stringify({ agent: "codex", scopes: ["docs:read"] }),
        })
      ).status
    ).toBe(500)
  } finally {
    await rm(tokenFile, { recursive: true, force: true })
  }
  expect(await runWithTeamIdentity(member, listTeamAgentConnections)).toEqual(
    connectionsBeforeFailure
  )
  const tokenResponse = await app.request(`${origin}/api/tokens`, {
    method: "POST",
    headers: new Headers({
      Cookie: bobHeaders.get("Cookie")!,
      "Content-Type": "application/json",
    }),
    body: JSON.stringify({ agent: "codex", scopes: ["docs:read"] }),
  })
  expect(tokenResponse.status).toBe(201)
  const { token } = (await tokenResponse.json()) as { token: string }
  const target = (await resolveParticipant(owner)).participant
  const posted = await runWithTeamIdentity(member, () =>
    postThreadMessage(member, {
      to: target.id,
      body: "Shared Worktable thread",
      idempotencyKey: "team-global-lookup",
    })
  )
  expect(
    (await runWithTeamIdentity(member, () => findThread(posted.threadId))).id
  ).toBe(posted.threadId)
  const identity = await verifyBearer(token)
  expect(identity?.principal.type).toBe("agent")
  expect(identity?.team?.memberId).toBe(member.team!.memberId)
  expect(canAccessSpace("original", "read", identity!)).toBe(false)
})

test("a Cloud plan holds members and pending invitations, never more, and keeps the person who pays an owner", async () => {
  const { auth, ownerHeaders, owner, member } = await setup()
  const {
    assertPayerKeepsOwnership,
    assertRoomForInvitation,
    inviteWithinPlan,
    peopleInWorktable,
    PlanFullError,
  } = await import("./hosted-billing.ts")
  const team = (limit: number | null) => ({
    plan: "team" as const,
    peopleLimit: limit,
    access: "active" as const,
  })
  // Alice and Bob are members.
  expect(peopleInWorktable()).toBe(2)
  const pending = await auth.api.createInvitation({
    headers: ownerHeaders,
    body: {
      organizationId: currentTeamWorktable()!.organizationId,
      email: "carol@example.test",
      role: "member",
    },
  })
  expect(peopleInWorktable()).toBe(3)
  expect(() => assertRoomForInvitation(team(4))).not.toThrow()
  expect(() => assertRoomForInvitation(team(null))).not.toThrow()
  let full: unknown
  try {
    assertRoomForInvitation(team(3))
  } catch (error) {
    full = error
  }
  expect(full).toBeInstanceOf(PlanFullError)
  expect((full as InstanceType<typeof PlanFullError>).room).toMatchObject({
    plan: "team",
    limit: 3,
    used: 3,
    nextPlan: "business",
  })
  // An expired invitation frees its place.
  requireTeamDatabase()
    .query("UPDATE invitation SET expiresAt = ? WHERE id = ?")
    .run(Date.now() - 1000, pending.id)
  expect(peopleInWorktable()).toBe(2)
  // Two invitations sent at once for the last place: only one gets it.
  const racing = await Promise.allSettled(
    ["dan@example.test", "erin@example.test"].map((email) =>
      inviteWithinPlan(team(3), () =>
        auth.api.createInvitation({
          headers: ownerHeaders,
          body: {
            organizationId: currentTeamWorktable()!.organizationId,
            email,
            role: "member",
          },
        })
      )
    )
  )
  expect(racing.map((result) => result.status).sort()).toEqual([
    "fulfilled",
    "rejected",
  ])
  expect(
    racing.find((result) => result.status === "rejected")?.reason
  ).toBeInstanceOf(PlanFullError)
  expect(peopleInWorktable()).toBe(3)

  // The payer can't be removed or made a member until billing moves.
  const worktable = currentTeamWorktable()!
  requireTeamDatabase()
    .query(
      "INSERT INTO wt_identity_bindings(worktable_id, issuer, subject, user_id, company_id) VALUES (?, ?, ?, ?, NULL)"
    )
    .run(worktable.id, "https://identity.example.test", "user_payer", owner.team!.userId!)
  advanceTeamPolicy(worktable.id)
  const paidBy = {
    ...team(10),
    payer: { subject: "user_payer", name: "Alice" },
  }
  expect(() =>
    assertPayerKeepsOwnership(owner.team!.userId!, null, paidBy)
  ).toThrow(TeamAccessError)
  expect(() =>
    assertPayerKeepsOwnership(owner.team!.userId!, "member", paidBy)
  ).toThrow(TeamAccessError)
  expect(() =>
    assertPayerKeepsOwnership(owner.team!.userId!, "owner", paidBy)
  ).not.toThrow()
  expect(() =>
    assertPayerKeepsOwnership(member.team!.userId!, null, paidBy)
  ).not.toThrow()
})

test("invitations carry a starting Space, report their email, and grant a restricted Space only while the inviter manages it", async () => {
  const { bobHeaders, member, owner, ownerHeaders } = await setup()
  const app = new Hono()
  app.onError(
    (error) =>
      new Response(error.message, {
        status: error instanceof TeamAccessError ? 403 : 500,
      })
  )
  app.use("/api/*", trustedLocalIdentity())
  app.route("/api/team", teamRouter)
  app.route("/auth/team", teamAuthRouter)
  const asOwner = new Headers({
    Cookie: ownerHeaders.get("Cookie")!,
    "Content-Type": "application/json",
  })
  const asBob = new Headers({
    Cookie: bobHeaders.get("Cookie")!,
    "Content-Type": "application/json",
  })
  const invite = (headers: Headers, body: object) =>
    app.request(`${origin}/api/team/invitations`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    })
  const enroll = (invitationId: string, name: string) =>
    app.request(`${origin}/auth/team/enroll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ invitationId, name, password }),
    })
  const identityFor = (email: string) => {
    const userId = requireTeamDatabase()
      .query<{ id: string }, [string]>('SELECT id FROM "user" WHERE email = ?')
      .get(email)!.id
    return identityForTeamMember(findTeamMember(userId)!)
  }

  // "original" existed before Teams, so it is restricted and Bob can't see
  // it: naming it reads exactly like naming a Space that doesn't exist.
  expect(
    (await invite(asBob, { email: "nobody@example.test", spaceId: "original" }))
      .status
  ).toBe(404)

  const variables = {
    WORKTABLE_INVITATION_MAIL_URL: "https://control.example.test/runtime/invitations/email",
    WORKTABLE_INVITATION_MAIL_RUNTIME_ID: "runtime_test",
    WORKTABLE_GATEWAY_SECRET: "synthetic-gateway-secret-for-invitation-email",
  } as const
  const saved = Object.keys(variables).map((key) => process.env[key])
  Object.assign(process.env, variables)
  const sent: Array<{ headers: Headers; body: Record<string, unknown> }> = []
  const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (
    input: RequestInfo | URL,
    init?: RequestInit
  ) => {
    expect(String(input)).toBe(variables.WORKTABLE_INVITATION_MAIL_URL)
    sent.push({
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)),
    })
    return Response.json({ status: "sent" })
  }) as typeof fetch)
  try {
    writeWorkspaceManifest({ ...ensureWorkspaceManifest(), name: "Northwind" })
    const created = await invite(asOwner, {
      email: "carol@example.test",
      spaceId: "original",
    })
    expect(created.status).toBe(201)
    const carolInvite = (await created.json()) as {
      invitation: { id: string }
      email: string
    }
    expect(carolInvite.email).toBe("sent")
    expect(sent).toHaveLength(1)
    expect(sent[0]!.headers.get("Authorization")).toBe(
      `Bearer ${variables.WORKTABLE_GATEWAY_SECRET}`
    )
    expect(sent[0]!.headers.get("X-Worktable-Runtime")).toBe("runtime_test")
    expect(sent[0]!.body).toMatchObject({
      invitationId: carolInvite.invitation.id,
      email: "carol@example.test",
      inviterName: "Alice",
      worktableName: "Northwind",
      spaceName: "Original",
    })
    // A just-emailed invitation can't be emailed again straight away.
    const again = await app.request(
      `${origin}/api/team/invitations/${carolInvite.invitation.id}/email`,
      { method: "POST", headers: asOwner }
    )
    expect(again.status).toBe(429)
    expect(sent).toHaveLength(1)
    const listed = (await (
      await app.request(`${origin}/api/team/invitations`, { headers: asOwner })
    ).json()) as {
      email: boolean
      invitations: Array<{
        id: string
        startSpaceId: string | null
        emailed: boolean
        emailStatus: string | null
        url: string
      }>
    }
    expect(listed.email).toBe(true)
    expect(
      listed.invitations.find((item) => item.id === carolInvite.invitation.id)
    ).toMatchObject({
      startSpaceId: "original",
      emailed: true,
      emailStatus: "sent",
      url: `${origin}/login?invite=${carolInvite.invitation.id}`,
    })

    // An expired invitation is never emailed again.
    requireTeamDatabase()
      .query("UPDATE invitation SET expiresAt = ? WHERE id = ?")
      .run(Date.now() - 1000, carolInvite.invitation.id)
    expect(
      (
        await app.request(
          `${origin}/api/team/invitations/${carolInvite.invitation.id}/email`,
          { method: "POST", headers: asOwner }
        )
      ).status
    ).toBe(410)
    expect(sent).toHaveLength(1)

    // A provider failure is reported, and the invitation still exists.
    fetchSpy.mockImplementation((async () =>
      new Response("unavailable", { status: 502 })) as unknown as typeof fetch)
    const failed = await invite(asOwner, { email: "erin@example.test" })
    expect(failed.status).toBe(201)
    expect(((await failed.json()) as { email: string }).email).toBe("failed")
  } finally {
    fetchSpy.mockRestore()
    for (const [index, key] of Object.keys(variables).entries()) {
      const value = saved[index]
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }

  const { invitation: carolInvitation } = (await (
    await invite(asOwner, { email: "carol2@example.test", spaceId: "original" })
  ).json()) as { invitation: { id: string } }
  const joined = await enroll(carolInvitation.id, "Carol")
  expect(joined.status).toBe(200)
  expect(await joined.json()).toEqual({ ok: true, spaceId: "original" })
  expect(canAccessSpace("original", "edit", identityFor("carol2@example.test"))).toBe(
    true
  )
  // Joining has ticked off the new member's first step, and the inviter's,
  // by the time acceptance answers, so the member's first page shows it.
  const stepDone = (identity: TokenIdentity, item: SetupItemId) =>
    readPersonSetup(participantKey(identity))?.items[item]
  expect(stepDone(identityFor("carol2@example.test"), "join-space")).toMatchObject(
    { spaceId: "original" }
  )
  expect(stepDone(owner, "invite-team")).toBeDefined()

  // A Space archived since the invitation is not where the member lands.
  const { invitation: hankInvitation } = (await (
    await invite(asOwner, { email: "hank@example.test", spaceId: "original" })
  ).json()) as { invitation: { id: string } }
  await runWithTeamIdentity(owner, () => setSpaceArchived("original", true))
  expect(await (await enroll(hankInvitation.id, "Hank")).json()).toEqual({
    ok: true,
  })
  await runWithTeamIdentity(owner, () => setSpaceArchived("original", false))

  // Retiring a Space's policy clears it from pending invitations, so a Space
  // that later takes the same id is never granted through them.
  const { invitation: ginaInvitation } = (await (
    await invite(asOwner, { email: "gina@example.test", spaceId: "original" })
  ).json()) as { invitation: { id: string } }
  const { retireTeamSpacePolicy } = await import("./team-policy.ts")
  retireTeamSpacePolicy("original")
  const afterRetire = (await (
    await app.request(`${origin}/api/team/invitations`, { headers: asOwner })
  ).json()) as { invitations: Array<{ id: string; startSpaceId: string | null }> }
  expect(
    afterRetire.invitations.find((item) => item.id === ginaInvitation.id)
      ?.startSpaceId
  ).toBeNull()

  // Bob manages a restricted Space, invites Dave into it, then loses that
  // authority before Dave accepts: Dave joins without access to it.
  setSpaceAccessPolicy(
    {
      spaceId: "original",
      visibility: "restricted",
      grants: [
        { subjectType: "member", subjectId: member.team!.memberId!, access: "manage" },
      ],
    },
    owner
  )
  const daveInvite = await invite(asBob, {
    email: "dave@example.test",
    spaceId: "original",
  })
  expect(daveInvite.status).toBe(201)
  const { invitation: daveInvitation } = (await daveInvite.json()) as {
    invitation: { id: string }
  }
  setSpaceAccessPolicy(
    {
      spaceId: "original",
      visibility: "restricted",
      grants: [
        { subjectType: "member", subjectId: member.team!.memberId!, access: "read" },
      ],
    },
    owner
  )
  // Reading a restricted Space is not enough to invite someone into it.
  expect(
    (await invite(asBob, { email: "frank@example.test", spaceId: "original" }))
      .status
  ).toBe(403)
  const daveJoined = await enroll(daveInvitation.id, "Dave")
  expect(await daveJoined.json()).toEqual({ ok: true })
  expect(canAccessSpace("original", "read", identityFor("dave@example.test"))).toBe(
    false
  )
})

test("content replacement retires old Space grants and lets a reused Space acquire its new creator", async () => {
  const { owner, member } = await setup()
  const agent = createTeamAgent(
    { name: "Shared agent", platform: "codex", ownership: "team" },
    owner
  )
  bindTeamAgentCredential(agent.id, "local-token:replaced-space", owner)
  const raw = {
    ...owner,
    team: undefined,
    agent: "codex",
    principal: {
      id: "local-token:replaced-space",
      type: "agent" as const,
      displayName: "Shared agent",
    },
  }
  const agentIdentity = resolveTeamAgentCredential(raw)!
  setSpaceAccessPolicy(
    {
      spaceId: "original",
      visibility: "shared",
      grants: [
        {
          subjectType: "member",
          subjectId: member.team!.memberId!,
          access: "manage",
        },
        { subjectType: "agent", subjectId: agent.id, access: "edit" },
      ],
    },
    owner
  )
  expect(canAccessSpace("original", "manage", member)).toBe(true)
  expect(canAccessSpace("original", "edit", agentIdentity)).toBe(true)
  const { operatorSnapshotDirectory } = await import("./operator-snapshot.ts")
  const { writeWorkspaceSnapshot } = await import("./workspace-snapshot.ts")
  const operationId = "content_only_recovery"
  const download = join(
    await operatorSnapshotDirectory(operationId),
    "download"
  )
  const snapshot = await writeWorkspaceSnapshot(download)
  expect(snapshot.teamState).toBeUndefined()
  await rename(join(root, "workspace"), join(root, "missing-workspace"))
  const {
    recoverMissingWorkspaceSnapshot,
    setMissingRootRecoveryHookForTests,
  } = await import("./workspace-snapshot-restore.ts")
  setMissingRootRecoveryHookForTests(() => {
    throw new Error("Interrupted offline restore")
  })
  try {
    await expect(
      recoverMissingWorkspaceSnapshot(
        operationId,
        snapshot.workspaceId,
        snapshot.sourceCheckpoint
      )
    ).rejects.toThrow("Interrupted offline restore")
  } finally {
    setMissingRootRecoveryHookForTests(null)
  }
  // A replacement process completes the durable reset before serving any member.
  const { startServer, stopActiveServer } = await import("./index.ts")
  startServer(0, "127.0.0.1")
  try {
    expect(canAccessSpace("original", "read", member)).toBe(false)
  } finally {
    await stopActiveServer()
  }
  expect(findTeamMemberById(member.team!.memberId!)?.actorId).toBe(
    member.principal.id
  )
  expect(canAccessSpace("original", "read", member)).toBe(false)
  expect(canAccessSpace("original", "read", agentIdentity)).toBe(false)
  expect(canAccessSpace("original", "manage", owner)).toBe(true)
  const recreated = (await readSpace("original")).data!
  await rm(join(root, "workspace", "spaces", "original"), {
    recursive: true,
    force: true,
  })
  await runWithTeamIdentity(member, () =>
    writeSpace({ ...recreated, name: "Recreated" })
  )
  expect(canAccessSpace("original", "manage", member)).toBe(true)
  expect(canAccessSpace("original", "read", agentIdentity)).toBe(false)
})

test("pending pairings create no agent until authorized redemption and expire without a connection", async () => {
  const { owner, member } = await setup()
  const {
    registerTeamPairing,
    bindTeamPairingCredential,
    retireFailedTeamPairingCredential,
    requireTeamPairingAdministrator,
  } = await import("./team-pairing.ts")
  const input = {
    name: "Bob remote",
    platform: "codex",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  }
  const inventory = () => runWithTeamIdentity(member, listTeamAgentConnections)
  registerTeamPairing(
    "abandoned",
    { ...input, expiresAt: new Date(Date.now() - 1).toISOString() },
    member
  )
  registerTeamPairing("ready", input, member)
  expect(await inventory()).toEqual([])
  expect(() =>
    bindTeamPairingCredential("abandoned", "local-token:never-minted")
  ).toThrow()
  expect(() => requireTeamPairingAdministrator("ready", owner)).not.toThrow()
  const binding = bindTeamPairingCredential(
    "ready",
    "local-token:redeemed-pairing"
  )
  expect(await inventory()).toMatchObject([{ displayName: "Bob remote" }])
  bindTeamPairingCredential("ready", "local-token:redeemed-pairing")
  expect(await inventory()).toHaveLength(1)
  retireFailedTeamPairingCredential(binding, "local-token:redeemed-pairing")
  expect(await inventory()).toEqual([])
  expect(() => requireTeamPairingAdministrator("ready", member)).not.toThrow()
  const resident = createTeamAgent(
    { name: "Existing team agent", platform: "codex", ownership: "team" },
    owner
  )
  bindTeamAgentCredential(resident.id, "local-token:existing-team-agent", owner)
  registerTeamPairing(
    "failed-reconnect",
    { ...input, agentId: resident.id },
    owner
  )
  const reconnect = bindTeamPairingCredential(
    "failed-reconnect",
    "local-token:failed-reconnect"
  )
  retireFailedTeamPairingCredential(reconnect, "local-token:failed-reconnect")
  const raw = (key: string): TokenIdentity => ({
    ...owner,
    team: undefined,
    agent: "codex",
    principal: { id: key, type: "agent", displayName: "Existing team agent" },
  })
  expect(
    resolveTeamAgentCredential(raw("local-token:failed-reconnect"))
  ).toBeNull()
  expect(
    resolveTeamAgentCredential(raw("local-token:existing-team-agent"))?.team
      ?.agentId
  ).toBe(resident.id)
})

test("connector rollback retires its Team credential without removing other agent credentials", async () => {
  const { member } = await setup()
  const { pairingRouter } = await import("./routes/pairing.ts")
  const { createPairingSession } = await import("./pairing-store.ts")
  const { registerTeamPairing } = await import("./team-pairing.ts")
  const { verifyToken } = await import("./token-store.ts")
  const app = new Hono().route("/api/pairing", pairingRouter)
  const post = (path: string, body: unknown) => app.request(`${origin}/api/pairing/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  const existing = createTeamAgent({ name: "Existing", platform: "codex", ownership: "personal" }, member)
  bindTeamAgentCredential(existing.id, "local-token:prior-pairing", member)
  for (const [event, agentId, keepAnother] of [
    ["rolled_back", undefined, false],
    ["failed_no_config", undefined, true],
    ["rolled_back", existing.id, false],
  ] as const) {
    const name = `Rollback ${event} ${agentId ?? keepAnother}`
    const pairing = await createPairingSession({ client: "codex", scopes: ["docs:read"], mcpUrl: `${origin}/mcp` })
    registerTeamPairing(pairing.session.id, { name, platform: "codex", agentId, expiresAt: pairing.session.expiresAt }, member)
    const response = await post("redeem", { code: pairing.code, hostname: name.replaceAll(" ", "-") })
    expect(response.status).toBe(200)
    const { token } = await response.json() as { token: string }
    const raw = (await verifyToken(token))!
    const identity = resolveTeamAgentCredential(raw)!
    expect(identity.team?.agentId).toBeDefined()
    if (keepAnother) bindTeamAgentCredential(identity.team!.agentId!, "local-token:another-pairing", member)
    expect((await runWithTeamIdentity(member, listTeamAgentConnections)).some(item => item.id === identity.team!.agentId)).toBe(true)
    expect((await post("progress", { code: pairing.code, event })).status).toBe(200)
    expect(await verifyToken(token)).toBeNull()
    expect(resolveTeamAgentCredential(raw)).toBeNull()
    expect((await runWithTeamIdentity(member, listTeamAgentConnections)).some(item => item.id === identity.team!.agentId)).toBe(Boolean(agentId || keepAnother))
    // Repeated rollback reports remain harmless.
    expect((await post("progress", { code: pairing.code, event })).status).toBe(200)
  }
  expect((await runWithTeamIdentity(member, listTeamAgentConnections)).some(item => item.id === existing.id)).toBe(true)
})

test("re-pairing an installation keeps its agent and retires the previous credential", async () => {
  const { member, owner } = await setup()
  const { pairingRouter } = await import("./routes/pairing.ts")
  const { createPairingSession, getPairingSession } = await import("./pairing-store.ts")
  const { registerTeamPairing } = await import("./team-pairing.ts")
  const { verifyToken } = await import("./token-store.ts")
  const app = new Hono().route("/api/pairing", pairingRouter)
  const request = (path: string, body: unknown, token?: string) =>
    app.request(`${origin}/api/pairing/${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    })
  const pair = async (identity: TokenIdentity) => {
    const pairing = await createPairingSession({
      client: "codex",
      target: { kind: "mcp-client", client: "codex", icon: "sparkles" },
      scopes: ["docs:read"],
      mcpUrl: `${origin}/mcp`,
    })
    registerTeamPairing(
      pairing.session.id,
      { name: "Laptop Codex", platform: "codex", expiresAt: pairing.session.expiresAt },
      identity
    )
    const redeemed = await request("redeem", { code: pairing.code, hostname: "laptop" })
    expect(redeemed.status).toBe(200)
    const { token } = (await redeemed.json()) as { token: string }
    expect((await request("complete", { code: pairing.code }, token)).status).toBe(200)
    // The pairing names the agent it connected, as the agent list does.
    const agentId = resolveTeamAgentCredential((await verifyToken(token))!)!.team!.agentId!
    expect((await getPairingSession(pairing.session.id))?.connectionId).toBe(agentId)
    return token
  }
  const first = await pair(member)
  const firstAgent = resolveTeamAgentCredential((await verifyToken(first))!)!
  const second = await pair(member)
  expect(await verifyToken(first)).toBeNull()
  const secondAgent = resolveTeamAgentCredential((await verifyToken(second))!)!
  expect(secondAgent.team?.agentId).toBe(firstAgent.team?.agentId)
  const agents = (await runWithTeamIdentity(member, listTeamAgentConnections))
    .filter((agent) => agent.id === secondAgent.team?.agentId)
  expect(agents).toHaveLength(1)
  expect(agents[0]!.icon).toBe("sparkles")
  // Another member pairing the same kind of installation gets their own agent.
  const ownerToken = await pair(owner)
  const ownerAgent = resolveTeamAgentCredential((await verifyToken(ownerToken))!)!
  expect(ownerAgent.team?.agentId).not.toBe(secondAgent.team?.agentId)
  expect(await verifyToken(second)).not.toBeNull()
})

test("access follows changes made through another database connection", async () => {
  const { owner, member } = await setup()
  const { Database } = await import("bun:sqlite")
  const { teamDatabasePath } = await import("./team-database.ts")
  setSpaceAccessPolicy(
    {
      spaceId: "original",
      visibility: "restricted",
      grants: [
        { subjectType: "member", subjectId: member.team!.memberId!, access: "edit" },
      ],
    },
    owner
  )
  const nextTurn = () => new Promise((resolve) => setTimeout(resolve, 0))
  await nextTurn()
  expect(canAccessSpace("original", "edit", member)).toBe(true)
  // Another process (the CLI, a second server) writes without our hooks.
  const other = new Database(teamDatabasePath())
  try {
    other.exec("PRAGMA busy_timeout = 5000")
    other
      .query("DELETE FROM wt_space_grants WHERE subject_id = ?")
      .run(member.team!.memberId!)
    await nextTurn()
    expect(canAccessSpace("original", "read", member)).toBe(false)
    // A demotion that bypasses Better Auth's after-hook still applies.
    other
      .query("UPDATE member SET role = 'member' WHERE id = ?")
      .run(owner.team!.memberId!)
    await nextTurn()
    expect(() => requireTeamOwner(owner)).toThrow(TeamAccessError)
    expect(canAccessSpace("original", "read", owner)).toBe(false)
  } finally {
    other.close()
  }
  // A database replaced underneath the running server is never trusted.
  const { copyFileSync, renameSync } = await import("node:fs")
  copyFileSync(teamDatabasePath(), `${teamDatabasePath()}.copy`)
  renameSync(`${teamDatabasePath()}.copy`, teamDatabasePath())
  await nextTurn()
  expect(() => currentTeamWorktable()).toThrow("restart after recovery")
})

test("an owner who already has a password keeps it for their account", async () => {
  const { setOwnerPassword } = await import("./session-store.ts")
  await setOwnerPassword(password)
  const activated = await activateLocalTeams(
    origin,
    { name: "Alice", email: "alice@example.test" },
    {
      user: "owner",
      workspace: join(root, "workspace"),
      credentialClass: "local",
      scopes: ["*"],
      agent: null,
      principal: { id: "local:owner", type: "human", displayName: "Owner" },
    }
  )
  expect(activated.member.role).toBe("owner")
  const signedIn = await (await getTeamAuth(origin)).api.signInEmail({
    body: { email: "alice@example.test", password },
  })
  expect(signedIn.user.email).toBe("alice@example.test")
})

test("an interrupted activation can be retried with another email or password", async () => {
  const bootstrap: TokenIdentity = {
    user: "owner",
    workspace: join(root, "workspace"),
    credentialClass: "local",
    scopes: ["*"],
    agent: null,
    principal: { id: "local:owner", type: "human", displayName: "Owner" },
  }
  setLocalTeamInitializationHookForTests(() => {
    throw new Error("Interrupted local setup")
  })
  try {
    await expect(
      activateLocalTeams(
        origin,
        { name: "Alice", email: "alice@example.test", password },
        bootstrap
      )
    ).rejects.toThrow("Interrupted local setup")
  } finally {
    setLocalTeamInitializationHookForTests(null)
  }
  // The same email with a new password, after the first attempt was lost.
  setLocalTeamInitializationHookForTests(() => {
    throw new Error("Interrupted again")
  })
  try {
    await expect(
      activateLocalTeams(
        origin,
        { name: "Alice", email: "alice@example.test", password: "Another-password-1" },
        bootstrap
      )
    ).rejects.toThrow("Interrupted again")
  } finally {
    setLocalTeamInitializationHookForTests(null)
  }
  // A different email replaces the unfinished attempt entirely.
  const activated = await activateLocalTeams(
    origin,
    { name: "Carol", email: "carol@example.test", password },
    bootstrap
  )
  expect(activated.member.email).toBe("carol@example.test")
  expect(activated.member.role).toBe("owner")
  expect(
    requireTeamDatabase()
      .query<{ count: number }, []>("SELECT COUNT(*) AS count FROM member")
      .get()!.count
  ).toBe(1)
})

test("self-hosted recovery issues single-use reset links and explicit operator grants", async () => {
  const { owner, member, auth, ownerHeaders, bobHeaders } = await setup()
  const { issueTeamPasswordReset, setTeamOperator } = await import(
    "./team-recovery.ts"
  )
  const { verifyTeamSession } = await import("./team-session.ts")
  const { hasTeamOperatorAuthority } = await import("./team-members.ts")
  const localAuth = new Hono().route("/auth/team", teamAuthRouter)
  const post = (path: string, body: unknown) =>
    localAuth.request(`${origin}/auth/team/${path}`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
  // Members cannot reset anyone; owners cannot reset another owner.
  await expect(
    issueTeamPasswordReset(origin, { memberId: owner.team!.memberId! }, member)
  ).rejects.toThrow(TeamAccessError)
  const link = await issueTeamPasswordReset(
    origin,
    { memberId: member.team!.memberId! },
    owner
  )
  const token = new URL(link.url).searchParams.get("reset")!
  // Stored hashed: a copied database holds no usable link.
  expect(
    requireTeamDatabase()
      .query<{ identifier: string }, []>("SELECT identifier FROM verification")
      .all()
      .some((row) => row.identifier.includes(token))
  ).toBe(false)
  const newPassword = "Chosen-after-reset-456"
  expect((await post("reset-password", { token, newPassword })).status).toBe(200)
  expect((await post("reset-password", { token, newPassword })).status).toBe(400)
  expect(
    await verifyTeamSession(new Request(origin, { headers: bobHeaders }))
  ).toBeNull()
  expect(
    (await post("sign-in/email", { email: "bob@example.test", password: newPassword }))
      .status
  ).toBe(200)
  // The machine can recover an owner's account.
  const ownerLink = await issueTeamPasswordReset(
    origin,
    { email: "alice@example.test" },
    "machine"
  )
  expect(ownerLink.url).toContain("/login?reset=")

  // Operator authority is granted explicitly and ends with membership.
  expect(hasTeamOperatorAuthority(member.team!.userId!)).toBe(false)
  expect(() =>
    setTeamOperator({ memberId: member.team!.memberId! }, true, member)
  ).toThrow(TeamAccessError)
  setTeamOperator({ memberId: member.team!.memberId! }, true, owner)
  expect(hasTeamOperatorAuthority(member.team!.userId!)).toBe(true)
  // An operator can control the machine, so only the machine resets them.
  await expect(
    issueTeamPasswordReset(origin, { memberId: member.team!.memberId! }, owner)
  ).rejects.toThrow("from the Worktable's machine")
  setTeamOperator({ memberId: owner.team!.memberId! }, false, owner)
  expect(() =>
    setTeamOperator({ memberId: member.team!.memberId! }, false, member)
  ).toThrow("keep an operator")
  await auth.api.removeMember({
    headers: ownerHeaders,
    body: {
      organizationId: currentTeamWorktable()!.organizationId,
      memberIdOrEmail: member.team!.memberId!,
    },
  })
  const invitation = await auth.api.createInvitation({
    headers: ownerHeaders,
    body: {
      organizationId: currentTeamWorktable()!.organizationId,
      email: "bob@example.test",
      role: "member",
    },
  })
  // Invited back with a forgotten password: the invitation names the account.
  const rejoin = await issueTeamPasswordReset(
    origin,
    { invitationId: invitation.id },
    owner
  )
  const rejoinPassword = "Rejoined-with-reset-789"
  expect(
    (
      await post("reset-password", {
        token: new URL(rejoin.url).searchParams.get("reset"),
        newPassword: rejoinPassword,
      })
    ).status
  ).toBe(200)
  expect(
    (await post("enroll", { invitationId: invitation.id, name: "Bob", password: rejoinPassword }))
      .status
  ).toBe(200)
  expect(hasTeamOperatorAuthority(member.team!.userId!)).toBe(false)
  // The machine restores an operator when none is left.
  setTeamOperator({ email: "alice@example.test" }, true, "machine")
  expect(hasTeamOperatorAuthority(owner.team!.userId!)).toBe(true)
})

test("Cloud maps provider subjects to the same membership model and keeps browser authentication separate from local sessions", async () => {
  const previous = {
    hosted: process.env.WORKTABLE_HOSTED,
    issuer: process.env.WORKTABLE_AUTH_SERVER_URL,
    resource: process.env.WORKTABLE_RESOURCE_URL,
    publicUrl: process.env.WORKTABLE_PUBLIC_URL,
    owner: process.env.WORKTABLE_OWNER_SUBJECT,
  }
  process.env.WORKTABLE_HOSTED = "1"
  process.env.WORKTABLE_AUTH_SERVER_URL = "https://identity.example.test"
  process.env.WORKTABLE_OWNER_SUBJECT = "user_alice"
  try {
    const {
      resolveVerifiedCloudMember,
      acceptCloudTeamInvitation,
      setCloudTeamInitializationHookForTests,
    } = await import("./team-cloud.ts")
    const { cloudTeamSessionHeaders } = await import("./team-auth.ts")
    const { verifyTeamSession } = await import("./team-session.ts")
    const alice = {
      issuer: process.env.WORKTABLE_AUTH_SERVER_URL,
      subject: "user_alice",
      email: "alice@example.test",
      name: "Alice",
      companyId: "org_company",
    }
    const bob = {
      ...alice,
      subject: "user_bob",
      email: "bob@gmail.test",
      name: "Bob",
      companyId: undefined,
    }
    const {
      stopWorkspaceRequestAdmissionAndDrain,
      resumeWorkspaceRequestAdmission,
    } = await import("./workspace-request-lifecycle.ts")
    await stopWorkspaceRequestAdmissionAndDrain()
    try {
      await expect(
        resolveVerifiedCloudMember(origin, alice, false, "First cloud team")
      ).rejects.toMatchObject({ status: "SERVICE_UNAVAILABLE" })
      expect(currentTeamWorktable()).toBeNull()
    } finally {
      resumeWorkspaceRequestAdmission()
    }
    setCloudTeamInitializationHookForTests(() => {
      throw new Error("Injected initialization interruption")
    })
    try {
      await expect(
        resolveVerifiedCloudMember(origin, alice, false, "First cloud team")
      ).rejects.toThrow("Injected initialization interruption")
    } finally {
      setCloudTeamInitializationHookForTests(null)
    }
    expect(currentTeamWorktable()).toBeNull()
    // Recreate the filesystem point left by a crash before SQLite commit.
    const { writeTeamMarker, currentWorktableId } =
      await import("./team-database.ts")
    writeTeamMarker(currentWorktableId())
    clearTeamAuthInstances()
    closeTeamDatabases()
    expect(() => currentTeamWorktable()).toThrow()
    const { recoverTeamInitialization } =
      await import("./team-initialization.ts")
    const db = requireTeamDatabase()
    const secret = db
      .query<
        { value: string },
        []
      >("SELECT value FROM wt_config WHERE key = 'auth-secret'")
      .get()!.value
    db.query("UPDATE wt_config SET value = ? WHERE key = 'auth-secret'").run(
      "synthetic-replacement-authentication-state"
    )
    expect(recoverTeamInitialization).toThrow("authentication state changed")
    expect(() => currentTeamWorktable()).toThrow()
    db.query("UPDATE wt_config SET value = ? WHERE key = 'auth-secret'").run(
      secret
    )
    recoverTeamInitialization()
    expect(currentTeamWorktable()).toBeNull()
    const owner = await resolveVerifiedCloudMember(
      origin,
      alice,
      false,
      "First cloud team"
    )
    expect(
      requireTeamDatabase()
        .query<
          { count: number },
          []
        >("SELECT COUNT(*) AS count FROM organization")
        .get()!.count
    ).toBe(1)
    expect(ensureWorkspaceManifest()).toMatchObject({
      name: "First cloud team",
      // No agent has connected yet, so first-run setup still opens.
      onboarding: { status: "pending" },
    })
    expect(owner?.principal.type).toBe("human")
    expect(owner?.principal.id).not.toBe("workos:user_alice")
    const { serveTeamDirectory } = await import("./team-directory.ts")
    const scopedVariables = [
      "WORKTABLE_CLOUD_WORKSPACE_ID",
      "WORKTABLE_RESOURCE_URL",
      "WORKTABLE_GATEWAY_SECRET",
      "WORKTABLE_BROWSER_ASSERTION_KEYRING",
    ] as const
    const saved = scopedVariables.map((key) => process.env[key])
    try {
      process.env.WORKTABLE_CLOUD_WORKSPACE_ID = "cloud_test_worktable"
      process.env.WORKTABLE_RESOURCE_URL =
        "https://cloud.example.test/api/mcp/w/cloud_test_worktable"
      process.env.WORKTABLE_GATEWAY_SECRET =
        "synthetic-gateway-secret-for-directory-check"
      const secret = new Uint8Array(32).fill(17)
      process.env.WORKTABLE_BROWSER_ASSERTION_KEYRING = JSON.stringify([
        { kid: "test", secret: base64url.encode(secret), state: "signing" },
      ])
      const proof = (typ: string, claims: Record<string, unknown> = {}) =>
        new SignJWT(claims)
          .setProtectedHeader({ alg: "HS256", kid: "test", typ })
          .setIssuer("https://cloud.example.test/_worktable/control")
          .setAudience("urn:worktable:team-directory:cloud_test_worktable")
          .setIssuedAt()
          .setExpirationTime("60s")
          .sign(secret)
      const request = async (
        typ: string,
        claims: Record<string, unknown> = {}
      ) =>
        new Request("https://cloud.example.test/_worktable/team-directory", {
          headers: {
            [GATEWAY_HEADER]: process.env.WORKTABLE_GATEWAY_SECRET!,
            Authorization: `Bearer ${await proof(typ, claims)}`,
          },
        })
      expect(
        (await serveTeamDirectory(await request("worktable-browser+jwt")))
          .status
      ).toBe(404)
      const directory = await serveTeamDirectory(
        await request("worktable-directory+jwt")
      )
      expect(directory.status).toBe(200)
      const snapshot = await directory.json()
      expect(snapshot.name).toBe("First cloud team")
      expect(
        snapshot.members.map((entry: { subject: string }) => entry.subject)
      ).toEqual(["user_alice"])
      // Cloud sees an admin only when it asks for them; an older reader
      // would refuse the role, so it is told "member".
      const db = requireTeamDatabase()
      db.query("UPDATE member SET role = 'admin'").run()
      try {
        for (const [claims, role] of [
          [{}, "member"],
          [{ admins: true }, "admin"],
        ] as const)
          expect(
            (
              await (
                await serveTeamDirectory(
                  await request("worktable-directory+jwt", claims)
                )
              ).json()
            ).members[0].role
          ).toBe(role)
      } finally {
        db.query("UPDATE member SET role = 'owner'").run()
      }
      writeWorkspaceManifest({
        ...ensureWorkspaceManifest(),
        name: "Renamed cloud team",
      })
      const renamed = await (
        await serveTeamDirectory(await request("worktable-directory+jwt"))
      ).json()
      expect(renamed.name).toBe("Renamed cloud team")
      expect(renamed.revision).toBeGreaterThan(snapshot.revision)
      const repeated = await (
        await serveTeamDirectory(await request("worktable-directory+jwt"))
      ).json()
      expect(repeated.revision).toBe(renamed.revision)
      expect(repeated).not.toHaveProperty("color")
      // A reader that asks for marks gets the color and logo, and Cloud keeps
      // them because the revision is newer.
      const marked = async () =>
        (
          await serveTeamDirectory(
            await request("worktable-directory+jwt", { marks: true })
          )
        ).json()
      writeWorkspaceManifest({
        ...ensureWorkspaceManifest(),
        color: "teal",
        logo: { kind: "icon", icon: "rocket" },
      })
      const first = await marked()
      expect(first).toMatchObject({
        color: "teal",
        logo: { kind: "icon", icon: "rocket" },
      })
      expect(first.revision).toBeGreaterThan(repeated.revision)
      expect((await marked()).revision).toBe(first.revision)
      const bytes = new Uint8Array([1, 2, 3])
      const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 32)
      writeFileSync(join(getWorkspaceRoot(), "worktable-logo.webp"), bytes)
      writeWorkspaceManifest({
        ...ensureWorkspaceManifest(),
        logo: { kind: "image", hash, type: "image/webp" },
      })
      const image = await marked()
      expect(image.logo).toEqual({
        kind: "image",
        data: "data:image/webp;base64,AQID",
      })
      expect(image.revision).toBeGreaterThan(first.revision)
    } finally {
      for (const [index, key] of scopedVariables.entries()) {
        const value = saved[index]
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
    await expect(resolveVerifiedCloudMember(origin, bob)).rejects.toThrow(
      "not a member"
    )
    const auth = await getTeamAuth(origin)
    const headers = await cloudTeamSessionHeaders(auth, owner!.team!.userId!)
    // The hosted relay rewrites the forwarded address. A browser invitation
    // still originates at the public Worktable named by its MCP resource.
    const publicOrigin = "https://worktable.example.test"
    delete process.env.WORKTABLE_PUBLIC_URL
    process.env.WORKTABLE_RESOURCE_URL = publicOrigin + "/api/mcp"
    const team = new Hono()
    team.use("*", async (c, next) => {
      c.set("identity", owner!)
      return next()
    })
    team.route("/api/team", teamRouter)
    const invite = (from: string) => team.request("http://relay.test/api/team/invitations", {
      method: "POST",
      headers: {
        Origin: from,
        "X-Forwarded-Host": "tenant.example.test",
        "X-Forwarded-Proto": "http",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ email: "bob@company.test" }),
    })
    expect((await invite("https://another.example.test")).status).toBe(403)
    const invited = await invite(publicOrigin)
    expect(invited.status).toBe(201)
    const { invitation } = await invited.json()
    // Before sign-in, the gateway learns who invited whom, and only with the
    // invitation id and its own secret.
    const { publicInvitationsRouter } = await import(
      "./routes/public-invitations.ts"
    )
    const savedSecret = process.env.WORKTABLE_GATEWAY_SECRET
    process.env.WORKTABLE_GATEWAY_SECRET =
      "synthetic-gateway-secret-for-invitation-check"
    const preview = (id: string, secret = true, billing?: string) =>
      publicInvitationsRouter.request("/", {
        headers: {
          [INVITATION_HEADER]: id,
          ...(secret
            ? { [GATEWAY_HEADER]: process.env.WORKTABLE_GATEWAY_SECRET! }
            : {}),
          ...(billing ? { [BILLING_HEADER]: billing } : {}),
        },
      })
    try {
      expect(await (await preview(invitation.id)).json()).toEqual({
        worktableName: "Renamed cloud team",
        email: "bob@company.test",
        inviterName: "Alice",
      })
      expect((await preview(invitation.id, false)).status).toBe(404)
      expect(await (await preview("inv_unknown")).json()).toMatchObject({
        code: "INVITATION_UNAVAILABLE",
      })
      // A plan with no room left refuses the join, so the preview says so.
      const full = await preview(
        invitation.id,
        true,
        encodeTenantBilling({ plan: "solo", peopleLimit: 1, access: "active" })
      )
      expect(full.status).toBe(409)
      expect(await full.json()).toEqual({
        error: "This Worktable's plan is full",
        code: "PLAN_FULL",
        worktableName: "Renamed cloud team",
        inviterName: "Alice",
      })
    } finally {
      if (savedSecret === undefined)
        delete process.env.WORKTABLE_GATEWAY_SECRET
      else process.env.WORKTABLE_GATEWAY_SECRET = savedSecret
    }
    // The invitation was emailed to one address; a forwarded link does not
    // admit a different account.
    await expect(
      acceptCloudTeamInvitation(origin, bob, invitation.id, null)
    ).rejects.toMatchObject({
      code: "INVITATION_EMAIL_MISMATCH",
      message:
        "This invitation is for b•••@company.test. Sign in with that address to join.",
    })
    // A refused attempt leaves no account behind, and the hosted request
    // path admits Bob to the acceptance route without binding him first.
    const bindings = () =>
      requireTeamDatabase()
        .query<{ count: number }, [string]>(
          "SELECT COUNT(*) AS count FROM wt_identity_bindings WHERE subject = ?"
        )
        .get(bob.subject)!.count
    expect(bindings()).toBe(0)
    expect(
      (await resolveVerifiedCloudMember(origin, bob, "deferred"))?.cloudIdentity
        ?.subject
    ).toBe(bob.subject)
    expect(bindings()).toBe(0)
    const invitedBob = { ...bob, email: "Bob@Company.test" }
    await acceptCloudTeamInvitation(origin, invitedBob, invitation.id, null)
    await expect(
      acceptCloudTeamInvitation(origin, invitedBob, invitation.id, null)
    ).rejects.toMatchObject({ code: "INVITATION_USED" })
    const member = await resolveVerifiedCloudMember(origin, bob)
    expect(member?.team?.memberId).toBeDefined()
    expect(findTeamMember(member!.team!.userId!)?.role).toBe("member")
    // An unchanged identity is a read: it keeps working while a backup holds writes.
    const { stopWorkspaceMutationsAndDrain } = await import(
      "./workspace-request-lifecycle.ts"
    )
    await stopWorkspaceMutationsAndDrain()
    try {
      expect(
        (await resolveVerifiedCloudMember(origin, bob))?.principal.id
      ).toBe(member?.principal.id)
    } finally {
      resumeWorkspaceRequestAdmission()
    }
    const updated = await resolveVerifiedCloudMember(origin, {
      ...bob,
      email: "bob.updated@example.test",
    })
    expect(updated?.principal.id).toBe(member?.principal.id)
    expect(findTeamMember(member!.team!.userId!)?.email).toBe(
      "bob.updated@example.test"
    )
    expect(await verifyTeamSession(new Request(origin, { headers }))).toBeNull()
    await auth.api.removeMember({
      headers,
      body: {
        organizationId: currentTeamWorktable()!.organizationId,
        memberIdOrEmail: member!.team!.memberId!,
      },
    })
    await expect(resolveVerifiedCloudMember(origin, bob)).rejects.toThrow(
      "no longer a member"
    )
  } finally {
    for (const [key, value] of [
      ["WORKTABLE_HOSTED", previous.hosted],
      ["WORKTABLE_AUTH_SERVER_URL", previous.issuer],
      ["WORKTABLE_RESOURCE_URL", previous.resource],
      ["WORKTABLE_PUBLIC_URL", previous.publicUrl],
      ["WORKTABLE_OWNER_SUBJECT", previous.owner],
    ] as const) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

test("a chat app's panel works as the member whose agent opened it, never past either's access", async () => {
  const { owner, member } = await setup()
  // Alice's Space stays hers; Bob can edit one everyone shares.
  runWithTeamIdentity(member, () => registerTeamSpace("shared"))
  await writeSpace({ ...(await readSpace("original")).data!, id: "shared", name: "Shared" })
  await writeDoc("shared", "plan", "# Plan")
  const panelOf = async (scopes: string[], ownership: "personal" | "team" = "personal", by = member) => {
    const agent = await connectTeamAgent(crypto.randomUUID(), ownership, by, owner)
    return panelPerson({ ...agent, scopes })
  }
  const ask = async (person: PanelPerson, method: string, path: string, body?: object) =>
    answerPanelRequest(person.identity, new URL(path, "http://panel.test"), {
      method,
      ...(body ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}),
    })
  const comment = { target: { type: "doc", docPath: "plan" }, category: "comment", body: "From the panel" }

  const panel = (await panelOf(["*"]))!
  expect(panel.identity.principal).toEqual(member.principal)
  const listed = await ask(panel, "GET", "/api/spaces")
  expect(listed.text).toContain("shared")
  expect(listed.text).not.toContain("original")
  expect((await ask(panel, "GET", "/api/spaces/original")).status).toBeGreaterThanOrEqual(403)
  const created = await ask(panel, "POST", "/api/spaces/shared/annotations", comment)
  expect(JSON.parse(created.text!).annotation.author.name).toBe("Bob")

  const reading = (await panelOf(["workspace:read", "annotations:read"]))!
  expect((await ask(reading, "POST", "/api/spaces/shared/annotations", comment)).status).toBe(403)
  // An owner's agent doesn't hand its panel what only owners do.
  const owners = (await panelOf(["*"], "personal", owner))!
  expect(owners.identity.principal).toEqual(owner.principal)
  expect(() => requireTeamOwner(owners.identity)).toThrow()
  // An agent the team owns answers to nobody in particular.
  expect(await panelOf(["*"], "team", owner)).toBeNull()
})

test("linked Cloud agents require an explicit local member binding and follow live Space permissions", async () => {
  const { auth, owner, member, ownerHeaders } = await setup()
  const key = new Uint8Array(32).fill(4)
  const ingress = await createLinkedIngress({
    key,
    binding: {
      installationId: "installation",
      destinationId: "a".repeat(32),
      ownerSubject: "workos_bob",
      generation: 1,
    },
    scopes: ["docs:read", "docs:write", "spaces:read"],
    publicOrigin: "https://cloud.example.test",
  })
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
      name: "worktable_docs_write",
      arguments: {
        request: {
          action: "write",
          lifetime: "durable",
          spaceId: "original",
          docPath: "linked-proof",
          content: "# Linked proof",
        },
      },
    },
  })
  const request = async () => {
    const assertion = await new SignJWT({
      request: {
        binding: ingress.binding,
        grant: {
          kind: "mcp",
          principalId: "oauth:linked:workos_bob",
          displayName: "Linked app",
          scopes: ["docs:read", "docs:write", "spaces:read"],
          credentialIssuedAt: Date.now() - 60_000,
        },
        method: "POST",
        path: "/api/mcp",
        bodyDigest: createHash("sha256").update(body).digest("hex"),
      },
    })
      .setProtectedHeader({ alg: "HS256", typ: LINKED_ASSERTION_TYPE })
      .setIssuer(LINKED_ASSERTION_ISSUER)
      .setAudience(ingress.binding.destinationId)
      .setIssuedAt()
      .setExpirationTime("60s")
      .setJti(crypto.randomUUID())
      .sign(key)
    return ingress.fetch(
      new Request("http://127.0.0.1/api/mcp", {
        method: "POST",
        headers: {
          [LINKED_ASSERTION_HEADER]: assertion,
          "Content-Type": "application/json",
        },
        body,
      })
    )
  }
  expect((await request()).status).toBe(403)
  requireTeamDatabase()
    .query(
      "INSERT INTO wt_identity_bindings(worktable_id, issuer, subject, user_id) VALUES (?, ?, ?, ?)"
    )
    .run(
      currentTeamWorktable()!.id,
      "https://cloud.example.test",
      "workos_bob",
      member.team!.userId!
    )
  // Through Worktable Link too, Bob's agent first asks to join.
  const asked = (await (await request()).json()).result
  expect(asked.isError).toBe(true)
  expect(asked.content[0].text).toContain("join_pending")
  expect((await readDoc("original", "linked-proof")).data).toBeNull()
  const waiting = (
    await runWithTeamIdentity(owner, listTeamAgentConnections)
  ).find((connection) => connection.joinRequestedAt)!
  approveTeamAgent(waiting.id, owner)
  expect((await (await request()).json()).result.isError).toBe(true)
  // Signing in is connecting: the member's setup shows it before the agent
  // has done anything.
  expect(
    readPersonSetup(participantKey(member))?.items["connect-agent"]
  ).toBeDefined()
  setSpaceAccessPolicy(
    {
      spaceId: "original",
      visibility: "restricted",
      grants: [
        {
          subjectType: "member",
          subjectId: member.team!.memberId!,
          access: "edit",
        },
      ],
    },
    owner
  )
  expect((await (await request()).json()).result.isError).not.toBe(true)
  expect((await readDoc("original", "linked-proof")).data).toContain(
    "Linked proof"
  )
  await auth.api.removeMember({
    headers: ownerHeaders,
    body: {
      organizationId: currentTeamWorktable()!.organizationId,
      memberIdOrEmail: member.team!.memberId!,
    },
  })
  expect((await request()).status).toBe(403)
  ingress.revoke()
})

test("operator snapshots drain admitted membership changes before capturing Team state", async () => {
  const { owner, member, ownerHeaders } = await setup()
  const { startServer, stopActiveServer } = await import("./index.ts")
  const { admitWorkspaceRequest, isWorkspaceRequestAdmissionOpen } = await import("./workspace-request-lifecycle.ts")
  const { changeTeamMembership } = await import("./team-administration.ts")
  const { writeLiveOperatorWorkspaceSnapshot } = await import("./operator-snapshot.ts")
  const { Database } = await import("bun:sqlite")
  startServer(0, "127.0.0.1")
  const releaseAdmission = admitWorkspaceRequest()!
  expect(releaseAdmission).not.toBeNull()
  let releaseMember!: () => void
  const held = new Promise<void>(resolve => { releaseMember = resolve })
  const change = held.then(() => changeTeamMembership(
    origin, new Request(origin, { headers: ownerHeaders }), owner, member.team!.memberId!, "owner"
  )).finally(releaseAdmission)
  const capture = writeLiveOperatorWorkspaceSnapshot("admitted-membership-test")
  try {
    const deadline = Date.now() + 2000
    while (isWorkspaceRequestAdmissionOpen() && Date.now() < deadline) {
      // test-policy: external-readiness-backoff (live snapshot admission barrier)
      await Bun.sleep(5)
    }
    expect(isWorkspaceRequestAdmissionOpen()).toBe(false)
    releaseMember()
    const [, snapshot] = await Promise.all([change, capture])
    const db = new Database(join(snapshot.destination, "team", "auth.sqlite"), { readonly: true })
    try {
      expect(db.query<{ role: string }, [string]>("SELECT role FROM member WHERE id = ?").get(member.team!.memberId!)?.role).toBe("owner")
    } finally { db.close() }
    expect(isWorkspaceRequestAdmissionOpen()).toBe(true)
  } finally {
    releaseMember()
    await Promise.allSettled([change, capture])
    await stopActiveServer()
  }
})

test("a rebuild on another machine keeps people signed in, agents connected and invitations open", async () => {
  const { owner, member, bobHeaders, auth: ownerAuth, ownerHeaders } =
    await setup()
  const pending = await ownerAuth.api.createInvitation({
    headers: ownerHeaders,
    body: {
      organizationId: currentTeamWorktable()!.organizationId,
      email: "carol@example.test",
      role: "member",
    },
  })
  const { restoreTeamBackupState } = await import("./team-backup.ts")
  const { verifyTeamSession } = await import("./team-session.ts")
  const { writeWorkspaceSnapshot } = await import("./workspace-snapshot.ts")
  const agent = createTeamAgent(
    { name: "Bob Codex", platform: "codex", ownership: "personal" },
    member
  )
  approveTeamAgent(agent.id, owner)
  bindTeamAgentCredential(agent.id, "local-token:rebuild-bob", member)
  const agentCredential: TokenIdentity = {
    ...owner,
    team: undefined,
    agent: "codex",
    principal: {
      id: "local-token:rebuild-bob",
      type: "agent",
      displayName: "Codex",
    },
  }
  expect(resolveTeamAgentCredential(agentCredential)).not.toBeNull()
  // Bob signs in on Cloud through his verified identity.
  requireTeamDatabase()
    .query(
      "INSERT INTO wt_identity_bindings(worktable_id, issuer, subject, user_id) VALUES (?, ?, ?, ?)"
    )
    .run(
      currentTeamWorktable()!.id,
      "https://auth.example.test",
      "user_bob",
      findTeamMemberById(member.team!.memberId!)!.userId
    )
  const directory = join(root, "rebuild-snapshot")
  const snapshot = await writeWorkspaceSnapshot(directory, {
    captureTeamState: true,
  })
  // The machine is gone: a new one has none of its app state.
  clearTeamAuthInstances()
  closeTeamDatabases()
  await rm(join(root, "app"), { recursive: true })
  await restoreTeamBackupState(directory, snapshot.teamState!, {
    keepConnections: true,
  })
  // The drill's check of the copy against its backup agrees.
  const { checkRestoredAgents, checkRestoredPeople, readBackupManifest } =
    await import("./restored-copy-check.ts")
  const manifest = await readBackupManifest(directory)
  expect(await checkRestoredAgents(directory, manifest)).toEqual({
    checked: 1,
    failed: null,
  })
  expect(await checkRestoredPeople(directory, manifest)).toEqual({
    checked: 1,
    failed: null,
  })
  // A backup an older release took, before credentials had an issuance
  // fence, reads as this release reads its own.
  const { Database } = await import("bun:sqlite")
  const older = join(root, "older-release-snapshot")
  await cp(directory, older, { recursive: true })
  const olderDb = new Database(join(older, "team", "auth.sqlite"))
  olderDb.exec(
    "ALTER TABLE wt_agent_credentials DROP COLUMN minimum_issued_at; ALTER TABLE wt_agent_credentials DROP COLUMN disconnected_at; PRAGMA user_version = 2"
  )
  olderDb.close()
  const olderBytes = await readFile(join(older, "team", "auth.sqlite"))
  const olderManifest = {
    ...manifest,
    teamState: {
      ...manifest.teamState!,
      authentication: {
        size: olderBytes.length,
        sha256: createHash("sha256").update(olderBytes).digest("hex"),
      },
    },
  }
  expect(await checkRestoredAgents(older, olderManifest)).toEqual({
    checked: 1,
    failed: null,
  })
  expect(
    (await verifyTeamSession(new Request(origin, { headers: bobHeaders })))
      ?.principal.id
  ).toBe(member.principal.id)
  expect(resolveTeamAgentCredential(agentCredential)).not.toBeNull()
  expect(
    requireTeamDatabase()
      .query<{ status: string }, [string]>(
        "SELECT status FROM invitation WHERE id = ?"
      )
      .get(pending.id)?.status
  ).toBe("pending")
  // A credential the copy fences off, where the backup didn't, fails it.
  requireTeamDatabase()
    .query(
      "UPDATE wt_agent_credentials SET minimum_issued_at = ? WHERE credential_key = ?"
    )
    .run(Date.now(), "local-token:rebuild-bob")
  expect(await checkRestoredAgents(directory, manifest)).toEqual({
    checked: 1,
    failed: "team:1",
  })
  // A copy that retired its agent connections, as an owner's restore does,
  // fails the check; people are still members.
  clearTeamAuthInstances()
  closeTeamDatabases()
  await restoreTeamBackupState(directory, snapshot.teamState!)
  expect(await checkRestoredAgents(directory, manifest)).toEqual({
    checked: 1,
    failed: "team:1",
  })
  expect((await checkRestoredPeople(directory, manifest)).failed).toBeNull()
})

test("operator recovery preserves members and grants while requiring fresh sessions and agent connections", async () => {
  const { owner, member, bobHeaders, auth: ownerAuth, ownerHeaders } =
    await setup()
  const pending = await ownerAuth.api.createInvitation({
    headers: ownerHeaders,
    body: {
      organizationId: currentTeamWorktable()!.organizationId,
      email: "carol@example.test",
      role: "member",
    },
  })
  const { restoreTeamBackupState, withTeamBackupBarrier } =
    await import("./team-backup.ts")
  const { verifyTeamSession } = await import("./team-session.ts")
  const { writeWorkspaceSnapshot } = await import("./workspace-snapshot.ts")
  const agent = createTeamAgent(
    { name: "Bob Codex", platform: "codex", ownership: "personal" },
    member
  )
  approveTeamAgent(agent.id, owner)
  bindTeamAgentCredential(agent.id, "local-token:backup-bob", member)
  bindTeamAgentCredential(agent.id, "oauth:backup-bob", member)
  const cloudCredential: TokenIdentity = {
    ...owner,
    team: undefined,
    agent: "codex",
    credentialIssuedAt: Date.now() - 60_000,
    principal: { id: "oauth:backup-bob", type: "agent", displayName: "Codex" },
  }
  const beforeRestore = resolveTeamAgentCredential(cloudCredential)!
  setSpaceAccessPolicy(
    {
      spaceId: "original",
      visibility: "restricted",
      grants: [
        {
          subjectType: "member",
          subjectId: member.team!.memberId!,
          access: "read",
        },
      ],
    },
    owner
  )
  await rm(join(root, "app", "participants", `${workspaceCacheKey()}.json`), {
    force: true,
  })
  const directory = join(root, "snapshot")
  const snapshot = await writeWorkspaceSnapshot(directory, {
    captureTeamState: true,
    withCaptureBarrier: async (work) =>
      withTeamBackupBarrier(async () => {
        const result = await work()
        // A permission change after capture must not alter the captured content's authorization.
        setSpaceAccessPolicy(
          { spaceId: "original", visibility: "restricted", grants: [] },
          owner
        )
        return result
      }),
  })
  const state = snapshot.teamState
  expect(canAccessSpace("original", "read", member)).toBe(false)
  expect(state).toBeDefined()
  const staleParticipant = (
    await resolveParticipant(owner, { name: "Post-snapshot name" })
  ).participant
  const staleParticipantBytes = await (
    await import("node:fs/promises")
  ).readFile(join(root, "app", "participants", `${workspaceCacheKey()}.json`))
  clearTeamAuthInstances()
  closeTeamDatabases()
  await rm(join(root, "app"), { recursive: true })
  expect(() => teamsEnabled()).toThrow(
    "Team authorization state is unavailable"
  )
  expect(() => currentTeamWorktable()).toThrow()
  expect(state!.participants).toBeUndefined()
  const participantPath = join(
    root,
    "app",
    "participants",
    `${workspaceCacheKey()}.json`
  )
  await (
    await import("node:fs/promises")
  ).mkdir(join(root, "app", "participants"), { recursive: true })
  await (
    await import("node:fs/promises")
  ).writeFile(participantPath, staleParticipantBytes)
  await restoreTeamBackupState(directory, state!)
  // Invitation links are joining capabilities; restore never revives one.
  expect(
    requireTeamDatabase()
      .query<{ status: string }, [string]>(
        "SELECT status FROM invitation WHERE id = ?"
      )
      .get(pending.id)?.status
  ).toBe("canceled")
  const restoredParticipant = (
    await resolveParticipant(owner, { initialName: "Alice" })
  ).participant
  expect(restoredParticipant.name).toBe("Alice")
  expect(restoredParticipant.id).not.toBe(staleParticipant.id)
  expect(teamsEnabled()).toBe(true)
  expect(findTeamMemberById(member.team!.memberId!)?.actorId).toBe(
    member.principal.id
  )
  expect(canAccessSpace("original", "read", member)).toBe(true)
  expect(canAccessSpace("original", "edit", member)).toBe(false)
  expect(
    await verifyTeamSession(new Request(origin, { headers: bobHeaders }))
  ).toBeNull()
  const raw: TokenIdentity = {
    ...owner,
    team: undefined,
    agent: "codex",
    principal: {
      id: "local-token:backup-bob",
      type: "agent",
      displayName: "Codex",
    },
  }
  expect(resolveTeamAgentCredential(raw)).toBeNull()
  expect(resolveTeamAgentCredential(cloudCredential)).toBeNull()
  expect(canAccessSpace("original", "read", beforeRestore)).toBe(false)
  reconnectCloudPersonalAgent(agent.id, member)
  expect(resolveTeamAgentCredential(cloudCredential)).toBeNull()
  expect(canAccessSpace("original", "read", beforeRestore)).toBe(false)
  const fresh = resolveTeamAgentCredential({
    ...cloudCredential,
    credentialIssuedAt: Math.ceil(Date.now() / 1000) * 1000,
  })!
  expect(fresh.principal.id).toBe(beforeRestore.principal.id)
  expect(canAccessSpace("original", "read", fresh)).toBe(true)
  const auth = await getTeamAuth(origin)
  const signedIn = await auth.api.signInEmail({
    body: { email: "bob@example.test", password },
    returnHeaders: true,
  })
  expect(
    (
      await verifyTeamSession(
        new Request(origin, { headers: sessionHeaders(signedIn.headers) })
      )
    )?.principal.id
  ).toBe(member.principal.id)
})
