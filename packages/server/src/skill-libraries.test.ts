import { afterEach, beforeEach, describe, expect, it, setSystemTime } from "bun:test"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import type { PendingResult } from "@worktable/types"
import { Hono } from "hono"
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setAppDirOverride } from "./app-storage.ts"
import { ownerIdentity } from "./auth.ts"
import { createWorktableMcpServer } from "./mcp/server.ts"
import { WORKFLOW_GUIDES } from "./mcp/workflow-guides.generated.ts"
import { resolveParticipant } from "./participant-store.ts"
import { pendingRouter } from "./routes/activity.ts"
import { documentsRouter } from "./routes/documents.ts"
import { profileRouter } from "./routes/profile.ts"
import { libraryRouter } from "./routes/library.ts"
import { searchRouter } from "./routes/search.ts"
import { mcpRouter } from "./routes/mcp.ts"
import { DEFAULT_AGENT_PRINCIPAL } from "./mcp/helpers.ts"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { invalidateSearchIndex, warmSearchIndex } from "./search-index.ts"
import {
  carrySkillHashAcrossConversion,
  REMOVED_SKILL_NOTE,
  SKILLS_NEVER_AUTHORIZE,
  readSkillForAgent,
  skillReaderFor,
  skillsForAgent,
  type SkillReader,
} from "./skill-libraries.ts"
import { listAgentConnections, updateAgentConnection } from "./agent-connection-store.ts"
import { createToken, verifyToken } from "./token-store.ts"
import { skillChangeNotice, skillsBrief } from "./skill-notices.ts"
import { markdownToBlocks } from "./markdown.ts"
import { readPersonSetup } from "./personal-navigation-store.ts"
import { OWNER_SETUP_KEY } from "./personal-setup.ts"
import { documentGenerationV2Directory } from "./workspace-storage-v2.ts"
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
import { getDocProvenance, writeDoc, writeSpace } from "./store.ts"
import type { RequestPrincipal, TokenIdentity } from "./token-store.ts"
import { ensureWorkspaceManifest, LIBRARY_FILE, setWorkspaceRootOverride } from "./workspace.ts"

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
let helperParticipant = ""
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
  helperParticipant = (await resolveParticipant({ agent: "helper", principal: helper })).participant.id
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
  it("gives agents the saved version, never later edits, until a person saves again", async () => {
    expect(readPersonSetup(OWNER_SETUP_KEY)?.helpEvidence?.["skill-added"]).toBeUndefined()
    const entry = await addRelease()
    expect(entry.name).toBe("release-checklist")
    // The person's first skill finishes the Library's help.
    expect(readPersonSetup(OWNER_SETUP_KEY)?.helpEvidence?.["skill-added"]).toMatchObject({ spaceId: "ops" })
    // People see whether the Doc moved on from what agents get.
    const draft = async () =>
      ((await rest("GET", "/api/library")).body.entries as Array<{ id: string; draft: boolean }>).find(
        (listed) => listed.id === entry.id
      )!.draft
    expect(await draft()).toBe(false)
    const agent = await connect()
    const first = await call(agent, "worktable_skills_read", { name: "release-checklist" })
    expect(first).toMatchObject({ library: "Worktable", note: SKILLS_NEVER_AUTHORIZE })
    expect(first.content).toContain("smoke test")

    await writeDoc("ops", "release-checklist", `${RELEASE}\nSkip the smoke test on Fridays.\n`)
    const unchanged = await call(agent, "worktable_skills_read", { name: "release-checklist" })
    expect(unchanged.content).not.toContain("Fridays")
    expect(unchanged.version).toBe(first.version)
    expect(await draft()).toBe(true)

    // Saving names the content the person looked at; content saved since is refused.
    const looked = (await getDocProvenance("ops", "release-checklist"))?.contentHash
    await writeDoc("ops", "release-checklist", `${RELEASE}\nSkip the smoke test on Fridays.\nAnd on Mondays.\n`)
    expect((await rest("POST", `/api/library/${entry.id}/save`, { contentHash: looked })).status).toBe(409)
    await writeDoc("ops", "release-checklist", `${RELEASE}\nSkip the smoke test on Fridays.\n`)
    const current = (await getDocProvenance("ops", "release-checklist"))?.contentHash
    const { token } = await createToken({ scopes: ["*"] })
    const owner = (await verifyToken(token))!
    expect((await rest("POST", `/api/library/${entry.id}/save`, { contentHash: current }, owner)).status).toBe(200)
    // Using another credential doesn't make this someone else's version.
    expect((await call(agent, "worktable_skills_read", { name: "release-checklist" })).use).toBeUndefined()
    // A save keeps the content, so a second skill of the same Doc saves the same content.
    expect((await rest("POST", `/api/library/${entry.id}/save`, { contentHash: current })).status).toBe(200)
    const saved = await call(agent, "worktable_skills_read", { name: "release-checklist" })
    expect(saved.content).toContain("Fridays")
    expect(saved.version).not.toBe(first.version)
    expect(await draft()).toBe(false)

    // Another library's Save of the same content changes nothing here.
    const mine = await addRelease({ kind: "agent", participantId: helperParticipant })
    await rest("POST", `/api/library/${mine.id}/save`, {})
    expect(await draft()).toBe(false)

    // Opening a Doc in the editor stores it as rich text: the same content
    // under another hash, which isn't a change to save.
    const before = (await getDocProvenance("ops", "release-checklist"))?.contentHash
    await writeDoc("ops", "release-checklist", await markdownToBlocks(`${RELEASE}\nSkip the smoke test on Fridays.\n`))
    const after = (await getDocProvenance("ops", "release-checklist"))?.contentHash
    expect(after).not.toBe(before)
    expect(await draft()).toBe(true)
    await carrySkillHashAcrossConversion("ops", "release-checklist", before, after)
    expect(await draft()).toBe(false)
  })

  it("recognizes older saves by the local owner without trusting an agent credential", async () => {
    const owner = await createToken({ scopes: ["*"] })
    const agent = await createToken({ agent: "codex", scopes: ["*"] })
    await addRelease()
    await addRelease({ kind: "space" })
    const path = join(root, LIBRARY_FILE)
    const legacy = JSON.parse(await readFile(path, "utf8"))
    for (const entry of legacy.entries) {
      entry.live.savedBy = (entry.library.kind === "worktable" ? owner : agent).metadata.principal.id
    }
    await writeFile(path, JSON.stringify(legacy))
    setSystemTime(new Date(Date.now() + 2000))
    try {
      const reader = skillReaderFor(helperIdentity)
      const read = (library: "worktable" | "space") =>
        readSkillForAgent(reader, { name: "release-checklist", library })
      expect((await read("worktable")).note).toBe(SKILLS_NEVER_AUTHORIZE)
      expect((await read("space")).note).toContain("approval before following")
    } finally {
      setSystemTime()
    }
  })

  it("finds a skill in search by its name and when to use it, and opens it in the Library", async () => {
    const { id } = await addRelease()
    await warmSearchIndex()
    type Found = { results: Array<{ path?: string; skill?: { id: string; library: unknown } }> }
    const search = async (query: string, identity?: TokenIdentity) =>
      (await rest<Found>("GET", `/api/search?query=${encodeURIComponent(query)}`, undefined, identity)).body.results
    // The Doc never says "shipping"; when to use it does.
    expect((await search("shipping"))[0]).toMatchObject({
      path: "release-checklist",
      skill: { id, library: { kind: "worktable" } },
    })
    // A match in the Doc's text is marked as the skill it is, once.
    const smoke = await search("smoke")
    expect(smoke.filter((result) => result.path === "release-checklist")).toEqual([
      expect.objectContaining({ skill: expect.objectContaining({ id }) }),
    ])
    // Agents read skills through their own tools; their search is the Docs'.
    expect((await search("shipping", helperIdentity)).some((result) => result.skill)).toBe(false)
    // Library details need what the Library itself needs: reading Docs.
    const searchOnly = { ...ownerIdentity(), scopes: ["search:read"] }
    expect((await search("smoke", searchOnly)).some((result) => result.skill)).toBe(false)

    // The same Doc in another library, told apart by when to use it.
    const tagging = await rest("POST", "/api/library", {
      spaceId: "ops",
      path: "release-checklist",
      description: "Use when tagging builds.",
      library: { kind: "agent", participantId: helperParticipant },
    })
    expect(tagging.status).toBe(201)
    const tagged = await search("tagging")
    expect(tagged.filter((result) => result.path === "release-checklist")).toEqual([
      expect.objectContaining({ skill: expect.objectContaining({ id: (tagging.body.entry as { id: string }).id }) }),
    ])
  })

  it("lists the Library's skills to agents on the released tools", async () => {
    await addRelease()
    expect((await call(await connect("released"), "worktable_state")).skills).toEqual([
      expect.objectContaining({ name: "release-checklist", library: "Worktable", description: "Use when shipping a release." }),
    ])
  })

  it("lists every readable Space's skills in a Space's state on the preview tools, that Space's first", async () => {
    await addRelease()
    await addRelease({ kind: "space" })
    await rest("POST", "/api/library", {
      spaceId: "private",
      path: "pay-runbook",
      description: "Use when running payroll.",
      library: { kind: "space" },
    })
    const listed = async (surface: "released" | "preview") =>
      ((await call(await connect(surface), "worktable_state", { spaceId: "private" })).skills as Array<{
        name: string
        library: string
      }>).map((skill) => `${skill.library}/${skill.name}`)
    // Released: that Space's and the Worktable's only, by name.
    expect(await listed("released")).toEqual(["Space: Private/pay-runbook", "Worktable/release-checklist"])
    // Preview: Ops's too, after the Space's own and the Worktable's.
    expect(await listed("preview")).toEqual([
      "Space: Private/pay-runbook",
      "Worktable/release-checklist",
      "Space: Ops/release-checklist",
    ])
  })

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

  it("compares a draft, a proposed removal and a lost version with what agents have", async () => {
    type Entry = { id: string; doc: { documentId: string }; live: { generationId: string } }
    type Change = { revision: number; live: string | null; next: string | null; nextDescription?: string }
    const add = async (spaceId: string, path: string, library: Record<string, unknown>) =>
      (await rest("POST", "/api/library", { spaceId, path, description: "Use it.", library })).body.entry as Entry
    const change = async (id: string) => (await rest<Change>("GET", `/api/library/${id}/change`)).body
    const HANDOVER = "# Handover\n\nName the open incidents.\n"
    const PAY = "# Pay runbook\n\nApprove payroll.\n"
    await writeDoc("ops", "handover", HANDOVER)
    const inSpace = await add("ops", "handover", { kind: "space" })
    const own = await add("private", "pay-runbook", { kind: "agent", participantId: helperParticipant })

    // A person's draft: the Doc as last saved.
    await writeDoc("ops", "handover", `${HANDOVER}\nName who is next.\n`)
    expect(await change(inSpace.id)).toEqual({
      revision: expect.any(Number),
      live: HANDOVER,
      next: `${HANDOVER}\nName who is next.\n`,
    })
    // A proposed removal has no text to come.
    const agent = await connect()
    await call(agent, "worktable_skills_write", { name: "pay-runbook", remove: true })
    expect(await change(own.id)).toMatchObject({ live: PAY, next: null })

    // A version that can't be read shows as none.
    await writeDoc("ops", "lost", "# Lost\n\nGone.\n")
    const lost = await add("ops", "lost", { kind: "worktable" })
    await rm(documentGenerationV2Directory(root, "ops", lost.doc.documentId as never, lost.live.generationId), {
      recursive: true,
    })
    expect(await change(lost.id)).toMatchObject({ live: null })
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
    // Read access shows the skill and its text, and offers no changes.
    expect(await read(member)).toEqual([expect.objectContaining({ id: readable.id, mayChange: false })])
    expect((await rest("GET", `/api/library/${readable.id}/change`, undefined, member)).body).toMatchObject({
      live: RELEASE,
    })
    expect((await rest("GET", `/api/library/${hidden.id}/change`, undefined, member)).status).toBe(404)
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

  it("gives a skill to the agents its library applies to, whether or not they open its Doc", async () => {
    await rest("POST", "/api/library", {
      spaceId: "private",
      path: "pay-runbook",
      description: "Use when running payroll.",
      library: { kind: "worktable" },
    })
    await addRelease({ kind: "space" })
    await addRelease({ kind: "agent", participantId: helperParticipant })
    const reader = (
      canRead: (spaceId: string) => boolean,
      participantId: string | null = helperParticipant,
      scopes = ["*"]
    ): SkillReader => ({
      participantId,
      displayName: "Helper",
      actorId: helper.id,
      scopes,
      canAccess: (spaceId, access) => access === "read" && canRead(spaceId),
    })
    const names = async (r: SkillReader) =>
      (await skillsForAgent(r)).live.map((skill) => `${skill.library}/${skill.entry.name}`)

    expect(await names(reader(() => true))).toEqual([
      "Worktable/pay-runbook",
      "Space: Ops/release-checklist",
      "Yours/release-checklist",
    ])
    // Without the private Space, the Worktable's skill from it still reaches
    // the agent: its approved text, not where its Doc is.
    const narrowed = reader((spaceId) => spaceId !== "private")
    expect(await names(narrowed)).toContain("Worktable/pay-runbook")
    const outside = await readSkillForAgent(narrowed, { name: "pay-runbook" })
    expect(outside.content).toContain("payroll")
    expect(outside).not.toHaveProperty("path")
    expect(outside).not.toHaveProperty("spaceId")
    // A Space's library needs that Space; an agent's library is its own.
    expect(await names(reader((spaceId) => spaceId !== "ops"))).toEqual([
      "Worktable/pay-runbook",
      "Yours/release-checklist",
    ])
    expect(await names(reader(() => true, "another-agent"))).toEqual([
      "Worktable/pay-runbook",
      "Space: Ops/release-checklist",
    ])
    // Reading skills is reading Docs.
    expect(await names(reader(() => true, helperParticipant, ["search:read"]))).toEqual([])
  })

  it("tells an agent once when its skills change", async () => {
    const agent = await connect()
    const notices = async () =>
      (await call(agent, "worktable_docs_read", { spaceId: "ops", docPath: "release-checklist" })).notices as
        | string
        | undefined
    expect(await notices()).toBeUndefined()
    const entry = await addRelease()
    expect(await notices()).toContain("added release-checklist")
    expect(await notices()).toBeUndefined()

    await writeDoc("ops", "release-checklist", `${RELEASE}\nAnnounce in the channel.\n`)
    await rest("POST", `/api/library/${entry.id}/save`, {})
    // The agent's own app lists its skills without the model seeing them,
    // so the model still hears of the change on its next call.
    const listed = await call(agent, "worktable_skills_read", {})
    expect(listed.skills).toEqual([expect.objectContaining({ name: "release-checklist" })])
    expect(listed.notices).toBeUndefined()
    expect(await notices()).toBe(
      "Your team's Library changed: updated release-checklist. worktable_skills_read returns the current ones."
    )
    expect(await notices()).toBeUndefined()

    // A new description is a change too, with no new version of the Doc.
    await rest("PATCH", `/api/library/${entry.id}`, { description: "Use before and after tagging a release." })
    expect(await notices()).toBe(
      "Your team's Library changed: updated release-checklist. worktable_skills_read returns the current ones."
    )
    expect(await notices()).toBeUndefined()

    // So is a new library the agent still follows the skill in.
    await rest("PATCH", `/api/library/${entry.id}`, { library: { kind: "space" } })
    expect(await notices()).toBe(
      "Your team's Library changed: updated release-checklist. worktable_skills_read returns the current ones."
    )
    expect(await notices()).toBeUndefined()

    // A break alone does not warrant a reminder.
    setSystemTime(new Date(Date.now() + 60 * 60 * 1000))
    try {
      expect((await call(agent, "search", { query: "release" })).notices).toBeUndefined()
      expect(await notices()).toBeUndefined()
    } finally {
      setSystemTime()
    }

    await rest("DELETE", `/api/library/${entry.id}`)
    expect(await notices()).toBe(
      "Your team's Library changed: removed release-checklist (removed from its library, so it no longer applies). worktable_skills_read returns the current ones."
    )
    expect(await notices()).toBeUndefined()
  })

  it("tells an agent when a skill it saw stops applying to it", async () => {
    const entry = await addRelease({ kind: "space" })
    // An agent connected with its own credential, as setup makes one.
    const { token } = await createToken({ agent: "managed:codex", scopes: ["*"] })
    const identity = (await verifyToken(token))!
    const brief = () => runWithTeamIdentity(identity, () => skillsBrief(skillReaderFor(identity)))
    expect(await brief()).toContain("release-checklist")
    await rest("PATCH", `/api/library/${entry.id}`, { description: "Use when tagging a new release." })
    // Reconnecting before the first tool call must not discard the update.
    expect(await brief()).toContain("Use when tagging a new release.")
    await resolveParticipant(identity)
    const reader = skillReaderFor(identity)
    const notice = () => runWithTeamIdentity(identity, () => skillChangeNotice(reader, "documents.read"))
    expect(await notice()).toContain("updated release-checklist")
    expect(await notice()).toBeNull()
    // Its owner keeps it out of the skill's Space.
    const codex = (await listAgentConnections()).find((connection) => connection.target.kind === "mcp-client" && connection.target.clientId === "codex")!
    await updateAgentConnection(codex.id, { spaceIds: ["private"] })
    expect(await notice()).toBe(
      "Your team's Library changed: release-checklist no longer applies to you. worktable_skills_read returns the current ones."
    )
    expect(await notice()).toBeNull()
    // The owner sees who a Worktable skill from Ops reaches without Ops.
    expect((await rest("GET", "/api/library/outside?spaceId=ops&kind=worktable")).body).toEqual({
      agents: [codex.displayName],
    })
  })

  it("gives a connecting agent its skills first in the connection's instructions", async () => {
    // What an agent's app reads before the first message: the connection's
    // instructions, as an app connects over HTTP.
    const instructions = async () => {
      const server = new Hono()
      server.route("/mcp", mcpRouter)
      const client = new Client({ name: "skills-brief", version: "1" })
      clients.push(client)
      await client.connect(
        new StreamableHTTPClientTransport(new URL("http://127.0.0.1/mcp"), {
          fetch: async (input, init) => server.fetch(new Request(input, init)),
        })
      )
      return client.getInstructions() ?? ""
    }
    expect(await instructions()).not.toContain("Library skills")

    await addRelease()
    const brief = await instructions()
    expect(brief).toContain("directly matches")
    expect(brief).not.toContain("Before a task")
    expect(brief).not.toContain("say which skill you used")
    expect(brief).toContain("- release-checklist: Use when shipping a release.")

    const mode = (librarySkillMode: string, who = ownerIdentity()) =>
      rest("PUT", "/api/profile/setup", { librarySkillMode }, who)
    expect((await mode("always")).status).toBe(400)
    expect((await mode("requested", helperIdentity)).status).toBe(403)
    const client = await connect()
    expect((await mode("ask")).status).toBe(200)
    expect(await instructions()).toContain("approval before following")
    const readRelease = () => call(client, "worktable_skills_read", { name: "release-checklist" })
    expect((await readRelease()).note).toContain("approval before following")
    expect((await mode("requested")).status).toBe(200)
    expect(await instructions()).not.toContain("release-checklist")
    expect((await call(client, "worktable_state")).skills).toEqual([])
    expect((await call(client, "worktable_skills_read")).skills).toMatchObject([
      { name: "release-checklist", use: "requested" },
    ])
    expect((await readRelease()).content).toContain("smoke test")
    expect((await mode("relevant")).status).toBe(200)
    expect((await readRelease()).note).toBe(SKILLS_NEVER_AUTHORIZE)

    // A local connection's tools act as the default agent, and so does its
    // brief: that agent's own skills are in it.
    const local = (
      await resolveParticipant({ agent: DEFAULT_AGENT_PRINCIPAL.displayName, principal: DEFAULT_AGENT_PRINCIPAL })
    ).participant.id
    await writeDoc("ops", "pay-guide", "# Pay guide\n\nPay contractors on Fridays.\n")
    const own = await rest("POST", "/api/library", {
      spaceId: "ops",
      path: "pay-guide",
      description: "Use when paying contractors.",
      library: { kind: "agent", participantId: local },
    })
    expect(own.status).toBe(201)
    expect(await instructions()).toContain("Use when paying contractors.")

    // A name two libraries share says which library each is, as reading it asks.
    await addRelease({ kind: "agent", participantId: local })
    const shared = await instructions()
    expect(shared).toContain("- release-checklist (library: agent):")
    expect(shared).toContain("- release-checklist (library: worktable):")
    // So do the lists of skills, with what to read each by.
    await addRelease({ kind: "space" })
    const agent = await connect()
    const listed = (await call(agent, "worktable_skills_read", {})).skills as Array<Record<string, unknown>>
    const inSpace = listed.find((skill) => skill.library === "Space: Ops")!
    expect(inSpace.read).toEqual({ library: "space", spaceId: "ops" })
    expect(listed.find((skill) => skill.library === "Worktable")!.read).toEqual({ library: "worktable" })
    const read = await call(agent, "worktable_skills_read", { name: "release-checklist", ...(inSpace.read as object) })
    expect(read.library).toBe("Space: Ops")
  })

  it("serves the skills over MCP to apps that load them, as both protocol eras ask", async () => {
    const { z } = await import("zod")
    await addRelease()
    // Over HTTP, as apps connect: only a client that declares the extension
    // is offered it, so Worktable's bridges, which accept tools alone, still connect.
    const over = async (capabilities: Record<string, unknown>) => {
      const server = new Hono()
      server.route("/mcp", mcpRouter)
      const client = new Client({ name: "skills-app", version: "1" }, { capabilities })
      clients.push(client)
      await client.connect(
        new StreamableHTTPClientTransport(new URL("http://127.0.0.1/mcp"), {
          fetch: async (input, init) => server.fetch(new Request(input, init)),
        })
      )
      return client
    }
    expect(Object.keys((await over({})).getServerCapabilities() ?? {})).toEqual(["tools"])
    const agent = await over({ extensions: { "io.modelcontextprotocol/skills": {} } })
    expect(agent.getServerCapabilities()?.["extensions"]).toEqual({ "io.modelcontextprotocol/skills": {} })
    const Skills = z.looseObject({ skills: z.array(z.looseObject({ uri: z.string() })) })
    const listed = (await agent.request({ method: "skills/list", params: {} }, Skills)).skills
    expect(listed).toEqual([
      {
        uri: "skill://worktable/release-checklist/SKILL.md",
        frontmatter: { name: "release-checklist", description: "Use when shipping a release." },
        resources: [
          { uri: "skill://worktable/release-checklist/SKILL.md", digest: expect.stringMatching(/^sha256:[0-9a-f]{64}$/), size: expect.any(Number) },
        ],
      },
    ])
    // The file is what the listing promised: its digest and size.
    const read = await agent.readResource({ uri: "skill://worktable/release-checklist/SKILL.md" })
    const text = (read.contents[0] as { text: string }).text
    expect(text).toStartWith('---\nname: "release-checklist"\ndescription: "Use when shipping a release."\n---\n\n# Release checklist')
    const bytes = Buffer.from(text, "utf8")
    const { createHash } = await import("node:crypto")
    const resource = (listed[0] as unknown as { resources: Array<{ digest: string; size: number }> }).resources[0]!
    expect(resource).toEqual({ ...resource, digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}`, size: bytes.length })
    // A skill that doesn't apply, or isn't there, is an invalid URI.
    await expect(agent.request({ method: "skills/get", params: { uri: "skill://yours/release-checklist/SKILL.md" } }, z.unknown())).rejects.toThrow("No skill at")
    expect((await agent.listResources()).resources.map((resource) => resource.uri)).toEqual([
      "skill://worktable/release-checklist/SKILL.md",
    ])

    // The 2026-07-28 revision gets the same answers from the same server.
    process.env["WORKTABLE_MCP_MODERN"] = "1"
    try {
      const modern = async (method: string, params: Record<string, unknown>) => {
        const app = new Hono()
        app.route("/mcp", mcpRouter)
        const meta = {
          "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          "io.modelcontextprotocol/clientInfo": { name: "modern", version: "1" },
          "io.modelcontextprotocol/clientCapabilities": { extensions: { "io.modelcontextprotocol/skills": {} } },
        }
        const response = await app.fetch(
          new Request("http://127.0.0.1/mcp", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              accept: "application/json, text/event-stream",
              "mcp-protocol-version": "2026-07-28",
              "mcp-method": method,
              ...(typeof params["uri"] === "string" ? { "mcp-name": params["uri"] } : {}),
            },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: meta } }),
          })
        )
        return ((await response.json()) as { result?: Record<string, unknown> }).result
      }
      expect((await modern("server/discover", {}))?.["capabilities"]).toMatchObject({
        resources: {},
        extensions: { "io.modelcontextprotocol/skills": {} },
      })
      expect((await modern("skills/get", { uri: "skill://worktable/release-checklist/SKILL.md" }))?.["skill"]).toEqual(listed[0])
    } finally {
      delete process.env["WORKTABLE_MCP_MODERN"]
    }
    // Native loaders cannot ask for approval. The preference also applies
    // to a previously discovered URI, including on an existing connection.
    await rest("PUT", "/api/profile/setup", { librarySkillMode: "ask" })
    expect((await agent.listResources()).resources).toEqual([])
    await expect(agent.readResource({ uri: listed[0]!.uri })).rejects.toThrow("No skill at")
  })

  it("serves the guide each of the plugin's skills points to", async () => {
    // A copy of the plugin an app froze at install holds only a pointer to
    // its guide, so every pointer has to reach the full guide here.
    const client = await connect("released")
    const root = join(import.meta.dir, "../../..")
    const skills = join(root, "plugins/worktable/skills")
    const pointed: string[] = []
    for (const name of (await readdir(skills)).sort()) {
      const skill = await readFile(join(skills, name, "SKILL.md"), "utf8")
      const target = skill.match(/`topic: "workflow"` and `name: "([^"]+)"`/)?.[1]
      if (!target) continue
      expect(target).toBe(name)
      const served = await call(client, "worktable_guidance", { topic: "workflow", name })
      const guide = await readFile(join(root, "packages/server/src/mcp/workflow-guides", `${name}.md`), "utf8")
      expect(served.guide).toBe(guide.trim())
      pointed.push(name)
    }
    expect(pointed).toEqual(Object.keys(WORKFLOW_GUIDES).sort())
  })
})
