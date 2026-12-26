import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import type { PendingResult } from "@worktable/types"
import { Hono } from "hono"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setAppDirOverride } from "./app-storage.ts"
import { ownerIdentity } from "./auth.ts"
import { createWorktableMcpServer } from "./mcp/server.ts"
import { pendingRouter } from "./routes/activity.ts"
import { documentsRouter } from "./routes/documents.ts"
import { profileRouter } from "./routes/profile.ts"
import { libraryRouter } from "./routes/library.ts"
import { searchRouter } from "./routes/search.ts"
import { invalidateSearchIndex, warmSearchIndex } from "./search-index.ts"
import {
  REMOVED_SKILL_NOTE,
  SKILLS_NEVER_AUTHORIZE,
  readSkillForAgent,
  skillReaderFor,
  skillsForAgent,
  type SkillReader,
} from "./skill-libraries.ts"
import { skillsBrief } from "./skill-notices.ts"
import { activateLocalTeams } from "./team-activation.ts"
import { clearTeamAuthInstances, getTeamAuth } from "./team-auth.ts"
import { closeTeamDatabases, currentTeamWorktable } from "./team-database.ts"
import { identityForTeamMember } from "./team-identity.ts"
import { findTeamMember } from "./team-members.ts"
import {
  approveTeamAgent,
  bindTeamAgentCredential,
  canAccessSpace,
  createTeamAgent,
  resolveTeamAgentCredential,
  runWithTeamIdentity,
  setSpaceAccessPolicy,
} from "./team-policy.ts"
import { writeDoc, writeSpace } from "./store.ts"
import type { RequestPrincipal, TokenIdentity } from "./token-store.ts"
import { ensureWorkspaceManifest, setWorkspaceRootOverride } from "./workspace.ts"

async function addRelease(library: Record<string, unknown> = { kind: "worktable" }) {
  const added = await rest("POST", "/api/library", {
    spaceId: "ops",
    path: "release-checklist",
    description: "Use when shipping a release.",
    library,
  })
  expect(added.status).toBe(201)
  return added.body.entry as { id: string; name: string }
}

const helper: RequestPrincipal = {
  id: "local-token:helper",
  type: "agent",
  displayName: "Helper",
  authorizedBy: "local:owner",
}
const helperIdentity: TokenIdentity = {
  user: "owner",
  workspace: "test",
  scopes: ["*"],
  agent: "helper",
  principal: helper,
}

let root = ""
let appDir = ""
const clients: Client[] = []

async function connect(surface: "released" | "preview" = "released"): Promise<Client> {
  const server = createWorktableMcpServer({
    version: "test",
    surface,
    scopes: ["*"],
    identity: { agent: "helper", principal: helper },
    principal: helper,
  })
  const client = new Client({ name: "skills-test", version: "1" })
  clients.push(client)
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(serverSide), client.connect(clientSide)])
  await client.listTools()
  return client
}

type ToolResult = {
  isError?: boolean
  content: Array<{ type: string; text?: string }>
  structuredContent?: Record<string, unknown>
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = (await client.callTool({ name, arguments: args })) as ToolResult
  if (result.isError) throw new Error(`${name} failed: ${result.content[0]?.text}`)
  return result.structuredContent!
}

async function refusal(client: Client, name: string, args: Record<string, unknown>) {
  const result = (await client.callTool({ name, arguments: args })) as ToolResult
  expect(result.isError).toBe(true)
  return result.content[0]?.text ?? ""
}

function app(identity: TokenIdentity): Hono {
  const server = new Hono()
  server.use("*", async (c, next) => {
    c.set("identity", identity)
    return next()
  })
  server.route("/api/profile", profileRouter)
  server.route("/api/library", libraryRouter)
  server.route("/api/pending", pendingRouter)
  server.route("/api/spaces/:spaceId/documents", documentsRouter)
  server.route("/api/search", searchRouter)
  return server
}

async function rest<T = Record<string, unknown>>(
  method: string,
  path: string,
  body?: unknown,
  identity: TokenIdentity = ownerIdentity()
): Promise<{ status: number; body: T }> {
  const response = await app(identity).request(path, {
    method,
    ...(body === undefined
      ? {}
      : { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }),
  })
  return { status: response.status, body: (await response.json()) as T }
}

async function space(id: string, name: string): Promise<void> {
  const now = new Date().toISOString()
  await writeSpace({
    type: "worktable.space",
    version: 1,
    id,
    name,
    createdAt: now,
    updatedAt: now,
    createdBy: "test",
    settings: {},
  })
}

/** The revision a person reviews before approving or discarding. */
async function reviewed(id: string): Promise<{ revision: number }> {
  const entries = (await rest("GET", "/api/library")).body.entries as Array<{ id: string; revision: number }>
  return { revision: entries.find((entry) => entry.id === id)!.revision }
}

const RELEASE = "# Release checklist\n\nTag the build, then run the smoke test.\n"

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "worktable-skills-"))
  appDir = await mkdtemp(join(tmpdir(), "worktable-skills-app-"))
  setWorkspaceRootOverride(root)
  setAppDirOverride(appDir)
  ensureWorkspaceManifest()
  invalidateSearchIndex()
  await space("ops", "Ops")
  await space("private", "Private")
  await writeDoc("ops", "release-checklist", RELEASE)
  await writeDoc("private", "pay-runbook", "# Pay runbook\n\nApprove payroll.\n")
})

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()))
  clearTeamAuthInstances()
  closeTeamDatabases()
  setWorkspaceRootOverride(null)
  setAppDirOverride(null)
  invalidateSearchIndex()
  await rm(root, { recursive: true, force: true })
  await rm(appDir, { recursive: true, force: true })
})

describe("skill libraries", () => {
  it("turns an agent's changes into proposals that do nothing until a person approves", async () => {
    const agent = await connect()
    const proposed = await call(agent, "worktable_skills_write", {
      spaceId: "ops",
      path: "release-checklist",
      library: "space",
      description: "Use when shipping a release.",
    })
    expect(proposed.message).toContain("goes live only when a person approves it")
    expect((await call(agent, "worktable_state")).skills).toEqual([])
    expect(await refusal(agent, "worktable_skills_read", { name: "release-checklist" })).toContain("No skill named")

    // A person who may approve sees it in Pending; the agent doesn't.
    const pending = (await rest<PendingResult>("GET", "/api/pending")).body
    expect(pending.items).toEqual([
      expect.objectContaining({
        kind: "skillProposal",
        skillName: "release-checklist",
        library: "space",
        libraryLabel: "Space: Ops",
        agentName: "Helper",
        change: "add",
      }),
    ])
    // The count is of everything that waits, a proposal included.
    expect(pending.total).toBe(1)
    const id = (pending.items[0] as { entryId: string }).entryId
    const forAgent = (await rest<PendingResult>("GET", "/api/pending", undefined, helperIdentity)).body
    expect(forAgent.items.filter((item) => item.kind === "skillProposal")).toEqual([])
    expect((await rest("POST", `/api/library/${id}/approve`, await reviewed(id), helperIdentity)).status).toBe(403)

    expect((await rest("POST", `/api/library/${id}/approve`, await reviewed(id))).status).toBe(200)
    expect((await call(agent, "worktable_skills_read", { name: "release-checklist" })).library).toBe("Space: Ops")

    // An update proposes the Doc's content as it is now; the live one stays until approved.
    await writeDoc("ops", "release-checklist", `${RELEASE}\nAnnounce in the channel.\n`)
    await call(agent, "worktable_skills_write", { name: "release-checklist" })
    expect((await call(agent, "worktable_skills_read", { name: "release-checklist" })).content).not.toContain("Announce")
    // Approval names the proposal reviewed: one replaced since is refused.
    const first = await reviewed(id)
    await writeDoc("ops", "release-checklist", `${RELEASE}\nAnnounce in the channel.\nThank the team.\n`)
    await call(agent, "worktable_skills_write", { name: "release-checklist" })
    expect((await rest("POST", `/api/library/${id}/approve`, first)).status).toBe(409)
    await rest("POST", `/api/library/${id}/approve`, await reviewed(id))
    expect((await call(agent, "worktable_skills_read", { name: "release-checklist" })).content).toContain("Thank the team")

    // A removal too, after which the skill is gone even by its exact name.
    await call(agent, "worktable_skills_write", { name: "release-checklist", remove: true })
    expect((await call(agent, "worktable_state")).skills).toHaveLength(1)
    await rest("POST", `/api/library/${id}/approve`, await reviewed(id))
    const state = await call(agent, "worktable_state")
    expect(state.skills).toEqual([])
    expect(state.removedSkills).toEqual([
      { name: "release-checklist", library: "Space: Ops", note: REMOVED_SKILL_NOTE },
    ])
    expect(await refusal(agent, "worktable_skills_read", { name: "release-checklist" })).toContain("No skill named")

    // Discarding a proposed addition leaves nothing behind.
    await call(agent, "worktable_skills_write", {
      spaceId: "ops",
      path: "release-checklist",
      library: "agent",
      name: "my-release",
      description: "How I ship.",
    })
    const waiting = (await rest<PendingResult>("GET", "/api/pending")).body.items
    const mine = waiting.find((item) => item.kind === "skillProposal") as { entryId: string; libraryLabel: string }
    expect(mine.libraryLabel).toBe("Agent: Helper")
    expect((await rest("POST", `/api/library/${mine.entryId}/discard`, await reviewed(mine.entryId))).status).toBe(200)
    const listed = (await rest("GET", "/api/library")).body.entries as Array<{ name: string }>
    expect(listed.map((entry) => entry.name)).toEqual(["release-checklist"])
  })

  it("shows a reviewer what would change, and lets a person redescribe, remove and restore a skill", async () => {
    const { id } = await addRelease()
    type Change = { live: string | null; next: string | null; nextDescription?: string }
    const change = async () => (await rest<Change>("GET", `/api/library/${id}/change`)).body

    // An agent's proposal: the text agents get now beside the proposed text.
    const agent = await connect()
    await writeDoc("ops", "release-checklist", `${RELEASE}\nAnnounce in the channel.\n`)
    await call(agent, "worktable_skills_write", {
      name: "release-checklist",
      description: "Use when shipping or announcing a release.",
    })
    expect(await change()).toMatchObject({
      live: RELEASE,
      next: `${RELEASE}\nAnnounce in the channel.\n`,
      nextDescription: "Use when shipping or announcing a release.",
    })
    expect((await rest("GET", `/api/library/${id}/change`, undefined, helperIdentity)).status).toBe(403)
    await rest("POST", `/api/library/${id}/discard`, await reviewed(id))

    // The Doc's own page names its skill, so opening it asks for nothing more.
    type Page = { page: { skills?: Array<{ id: string; proposed: boolean; live: unknown }> } }
    const page = async (path: string, identity?: TokenIdentity) =>
      (await rest<Page>("GET", `/api/spaces/ops/documents/page?path=${path}`, undefined, identity)).body.page
    expect((await page("release-checklist")).skills).toEqual([
      { id, proposed: false, live: expect.objectContaining({ generationId: expect.any(String) }) },
    ])
    expect((await page("release-checklist", helperIdentity)).skills).toBeUndefined()
    // Archived, it is the same Doc, and still the skill: agents keep its
    // approved version, and the Library says where to restore it.
    expect((await rest("POST", "/api/spaces/ops/documents/archive", { path: "release-checklist" })).status).toBe(200)
    expect((await page("release-checklist")).skills).toEqual([expect.objectContaining({ id })])
    expect((await call(agent, "worktable_skills_read", { name: "release-checklist" })).content).toBe(RELEASE)
    type Listed = { entries: Array<{ id: string; docPath?: string; docArchived?: { path: string } }> }
    const archivedEntry = (await rest<Listed>("GET", "/api/library")).body.entries.find((entry) => entry.id === id)
    expect(archivedEntry).toMatchObject({ docArchived: { path: "release-checklist" } })
    expect(archivedEntry).not.toHaveProperty("docPath")
    expect((await rest("POST", "/api/spaces/ops/documents/restore", { path: "release-checklist" })).status).toBe(200)

    // Without a proposal, the Doc as last saved is what Save would make live.
    expect((await change()).next).toContain("Announce in the channel.")

    // New details change what agents are told, not the text they get.
    const renamed = await rest("PATCH", `/api/library/${id}`, {
      name: "release-steps",
      description: "Use before tagging a release.",
    })
    expect(renamed.body.entry).toMatchObject({ name: "release-steps", draft: true, mayChange: true })
    const read = await call(agent, "worktable_skills_read", { name: "release-steps" })
    expect(read.description).toBe("Use before tagging a release.")
    expect(read.content).not.toContain("Announce")
    expect((await rest("PATCH", `/api/library/${id}`, { name: "Not A Name" })).status).toBe(400)
    expect((await rest("PATCH", `/api/library/${id}`, { name: "x" }, helperIdentity)).status).toBe(403)

    // Put in its Doc's Space's library, agents get the same approved text from there.
    const moved = await rest("PATCH", `/api/library/${id}`, { library: { kind: "space" } })
    expect(moved.body.entry).toMatchObject({ library: { kind: "space", spaceId: "ops" } })
    const fromSpace = await call(agent, "worktable_skills_read", { name: "release-steps" })
    expect(fromSpace).toMatchObject({ library: "Space: Ops", description: "Use before tagging a release." })
    expect(fromSpace.content).not.toContain("Announce")
    expect(
      (await rest("PATCH", `/api/library/${id}`, { library: { kind: "worktable" } }, helperIdentity)).status
    ).toBe(403)
    // A library that already has a skill by that name refuses it.
    await writeDoc("ops", "release-steps", RELEASE)
    const clash = await rest<{ entry: { id: string } }>("POST", "/api/library", {
      spaceId: "ops",
      path: "release-steps",
      description: "Use it.",
      library: { kind: "worktable" },
    })
    expect((await rest("PATCH", `/api/library/${id}`, { library: { kind: "worktable" } })).status).toBe(409)
    await rest("DELETE", `/api/library/${clash.body.entry.id}`)

    // A removed skill goes back as it was.
    await rest("DELETE", `/api/library/${id}`)
    expect((await call(agent, "worktable_state")).skills).toEqual([])
    expect((await rest("POST", `/api/library/${id}/restore`, {}, helperIdentity)).status).toBe(403)
    expect((await rest("POST", `/api/library/${id}/restore`, {})).status).toBe(200)
    expect((await call(agent, "worktable_state")).skills).toEqual([
      expect.objectContaining({ name: "release-steps" }),
    ])
    expect((await rest("POST", `/api/library/${id}/restore`, {})).status).toBe(409)
  })

  it("shows a person only the skills and texts of Spaces they can read", async () => {
    const origin = "http://localhost:7481"
    const password = "Synthetic-members-only-123"
    const cookies = (headers: Headers) =>
      new Headers({ Cookie: headers.getSetCookie().map((cookie) => cookie.split(";", 1)[0]).join("; ") })
    const activated = await activateLocalTeams(
      origin,
      { name: "Owner", email: "owner@example.test", password },
      { ...ownerIdentity(), credentialClass: "local" } as TokenIdentity
    )
    const owner = activated.identity
    const auth = await getTeamAuth(origin)
    const invitation = await auth.api.createInvitation({
      headers: cookies(activated.headers),
      body: {
        organizationId: currentTeamWorktable()!.organizationId,
        email: "member@example.test",
        role: "member",
      },
    })
    const joined = await auth.api.signUpEmail({
      body: { name: "Member", email: "member@example.test", password },
      returnHeaders: true,
    })
    await auth.api.acceptInvitation({ headers: cookies(joined.headers), body: { invitationId: invitation.id } })
    const member = identityForTeamMember(findTeamMember(joined.response.user.id)!)
    // A team agent that opens Ops only.
    const codex = createTeamAgent({ name: "Codex", platform: "codex", ownership: "team" }, owner)
    // And one that opens Private only.
    const payBot = createTeamAgent({ name: "Pay bot", platform: "other", ownership: "team" }, owner)
    setSpaceAccessPolicy(
      {
        spaceId: "ops",
        visibility: "restricted",
        grants: [
          { subjectType: "member", subjectId: member.team!.memberId!, access: "read" },
          { subjectType: "agent", subjectId: codex.id, access: "read" },
        ],
      },
      owner
    )
    setSpaceAccessPolicy(
      {
        spaceId: "private",
        visibility: "restricted",
        grants: [{ subjectType: "agent", subjectId: payBot.id, access: "read" }],
      },
      owner
    )

    const add = async (spaceId: string, path: string, library: Record<string, unknown>) =>
      (await rest("POST", "/api/library", { spaceId, path, description: "Use it.", library }, owner)).body
        .entry as { id: string }
    const readable = await add("ops", "release-checklist", { kind: "space" })
    // Everywhere, from a Doc in a Space the member can't read.
    const hidden = await add("private", "pay-runbook", { kind: "worktable" })

    type Listed = { entries: Array<{ id: string; mayChange: boolean; outsideAgents?: string[] }> }
    const read = async (identity: TokenIdentity) =>
      (await rest<Listed>("GET", "/api/library", undefined, identity)).body.entries
    expect((await read(owner)).map((entry) => entry.id).sort()).toEqual([readable.id, hidden.id].sort())
    // The owner sees which agents follow a skill without opening its Space,
    // before adding it and after.
    const byId = new Map((await read(owner)).map((entry) => [entry.id, entry]))
    expect(byId.get(hidden.id)?.outsideAgents).toEqual(["Codex"])
    expect(byId.get(readable.id)?.outsideAgents).toBeUndefined()
    expect(
      (await rest("GET", "/api/library/outside?spaceId=private&kind=worktable", undefined, owner)).body
    ).toEqual({ agents: ["Codex"] })
    expect((await rest("GET", "/api/library/outside?spaceId=ops&kind=worktable", undefined, owner)).body).toEqual({
      agents: ["Pay bot"],
    })
    // Private's library reaches Pay bot, which can't open Ops: the owner, who
    // may add to it, learns that; the member, who may not, learns nothing.
    const privateLibrary = "/api/library/outside?spaceId=ops&kind=space&librarySpaceId=private"
    expect((await rest("GET", privateLibrary, undefined, owner)).body).toEqual({ agents: ["Pay bot"] })
    expect((await rest("GET", privateLibrary, undefined, member)).body).toEqual({ agents: [] })
    // Under a request that can't open the private Space, as a team agent's
    // MCP calls run, the Worktable's skill from it still reaches the agent.
    const outsider: SkillReader = {
      participantId: null,
      displayName: "Outsider",
      actorId: "agent:outsider",
      scopes: ["*"],
      canAccess: (spaceId, access) => canAccessSpace(spaceId, access),
    }
    const asMember = <T,>(action: () => T) => runWithTeamIdentity(member, action)
    expect(asMember(() => canAccessSpace("private", "read"))).toBe(false)
    const reached = await asMember(() => skillsForAgent(outsider))
    expect(reached.live.map((skill) => skill.entry.name)).toContain("pay-runbook")
    const text = await asMember(() => readSkillForAgent(outsider, { name: "pay-runbook" }))
    expect(text.content).toContain("payroll")
    expect(text).not.toHaveProperty("path")
    // A Space's own library reaches only agents that can open that Space.
    const shutOut = await asMember(() => skillsForAgent({ ...outsider, canAccess: () => false }))
    expect(shutOut.live.map((skill) => skill.entry.name)).toEqual(["pay-runbook"])
    // Read access shows the skill and its text, and offers no changes.
    expect(await read(member)).toEqual([expect.objectContaining({ id: readable.id, mayChange: false })])
    expect((await rest("GET", `/api/library/${readable.id}/change`, undefined, member)).body).toMatchObject({
      live: RELEASE,
    })
    expect((await rest("GET", `/api/library/${hidden.id}/change`, undefined, member)).status).toBe(404)
    // Nor does search find that Space's Docs for them, though it does for the owner.
    await warmSearchIndex()
    const search = (identity: TokenIdentity) =>
      runWithTeamIdentity(identity, async () =>
        (await rest<{ results: Array<{ spaceId: string }> }>("GET", "/api/search?query=payroll", undefined, identity)).body.results
      )
    expect((await search(owner)).map((result) => result.spaceId)).toContain("private")
    expect(await search(member)).toEqual([])
    // Nor can they change it, and nothing about it comes back.
    expect((await rest("DELETE", `/api/library/${hidden.id}`, undefined, member)).status).toBe(404)
    expect((await rest("PATCH", `/api/library/${hidden.id}`, { description: "Mine now." }, member)).status).toBe(404)

    // The same version is the owner's own choice and a teammate's shared skill.
    const personalAgent = (person: TokenIdentity, name: string) => {
      const agent = createTeamAgent({ name, platform: "codex", ownership: "personal" }, person)
      if (agent.joinRequestedAt !== null) approveTeamAgent(agent.id, owner)
      const principal = { ...helper, id: `local-token:${agent.id}` }
      bindTeamAgentCredential(agent.id, principal.id, person)
      return resolveTeamAgentCredential({ ...helperIdentity, principal })!
    }
    const mine = personalAgent(owner, "Owner's Codex")
    const theirs = personalAgent(member, "Member's Codex")
    const readShared = (identity: TokenIdentity) => runWithTeamIdentity(identity, () =>
      readSkillForAgent(skillReaderFor(identity), { name: "pay-runbook" })
    )
    expect((await readShared(mine)).note).toBe(SKILLS_NEVER_AUTHORIZE)
    expect((await readShared(theirs)).note).toContain("approval before following")
    expect((await rest("PUT", "/api/profile/setup", { librarySkillMode: "requested" }, member)).status).toBe(200)
    const brief = (identity: TokenIdentity) => runWithTeamIdentity(identity, () => skillsBrief(skillReaderFor(identity)))
    expect(await brief(theirs)).toBeNull()
    expect(await brief(mine)).toContain("pay-runbook")
    expect((await readShared(theirs)).note).toContain("approval before following")
  })
})
