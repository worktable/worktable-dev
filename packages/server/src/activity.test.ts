import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  setSystemTime,
} from "bun:test"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import {
  DEFAULT_AGENT_TOKEN_SCOPES,
  defaultConversationIdentityId,
  type ActivityActor,
  type ActivityPage,
  type HomeFeed,
  type PendingResult,
  type SpaceFile,
} from "@worktable/types"
import { Hono } from "hono"
import { appendFile, mkdtemp, readdir, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  drainActivity,
  peekDocActivity,
  recordActivity,
  runAsActivityActor,
} from "./activity-log.ts"
import { setAppDirOverride } from "./app-storage.ts"
import { pathMovesFor } from "./doc-aliases.ts"
import { createHtmlDocument } from "./html-document-create.ts"
import { ownerIdentity } from "./auth.ts"
import { createWorktableMcpServer } from "./mcp/server.ts"
import { resolveParticipant } from "./participant-store.ts"
import { readRecord, setRecordArchive } from "./record-store.ts"
import { activityRouter, pendingRouter } from "./routes/activity.ts"
import { annotationsRouter } from "./routes/annotations.ts"
import { homeRouter } from "./routes/home.ts"
import { invalidateSearchIndex } from "./search-index.ts"
import { settleLinkRewrites } from "./link-rewrite.ts"
import { setSpaceArchived, writeDoc, writeSpace } from "./store.ts"
import { postThreadMessage } from "./thread-service.ts"
import { readThread } from "./thread-store.ts"
import type { TokenIdentity } from "./token-store.ts"
import {
  ensureWorkspaceManifest,
  setWorkspaceRootOverride,
} from "./workspace.ts"

const codex: TokenIdentity = {
  user: "owner",
  workspace: "test",
  scopes: ["*"],
  agent: "codex",
  principal: {
    id: "local-token:codex",
    type: "agent",
    displayName: "Codex",
    authorizedBy: "local:owner",
  },
}

let root = ""
let appDir = ""
let client: Client | null = null

function space(id: string, name: string): SpaceFile {
  const now = new Date().toISOString()
  return {
    type: "worktable.space",
    version: 1,
    id,
    name,
    createdAt: now,
    updatedAt: now,
    createdBy: "test",
    settings: {},
  }
}

/** The production boundary: identity first, then attribution for the request. */
function app(identity: TokenIdentity = ownerIdentity()): Hono {
  const server = new Hono()
  server.use("*", async (c, next) => {
    c.set("identity", identity)
    return next()
  })
  server.use("*", (c, next) =>
    runAsActivityActor(c.get("identity").principal, next)
  )
  server.route("/api/activity", activityRouter)
  server.route("/api/pending", pendingRouter)
  server.route("/api/home", homeRouter)
  server.route("/api/spaces/:spaceId/annotations", annotationsRouter)
  return server
}

async function request<T>(
  path: string,
  init?: { method?: string; body?: unknown }
): Promise<T> {
  const response = await app().fetch(
    new Request(`http://localhost${path}`, {
      method: init?.method ?? "GET",
      ...(init?.body
        ? {
            body: JSON.stringify(init.body),
            headers: { "Content-Type": "application/json" },
          }
        : {}),
    })
  )
  expect(response.status).toBeLessThan(300)
  return (await response.json()) as T
}

async function agentTool(
  name: string,
  args: Record<string, unknown>
): Promise<Record<string, unknown>> {
  if (!client) {
    const server = createWorktableMcpServer({
      version: "test",
      scopes: [...DEFAULT_AGENT_TOKEN_SCOPES, "annotations:write"],
      principal: codex.principal,
    })
    client = new Client({ name: "activity-test", version: "1" })
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair()
    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ])
  }
  const result = await client.callTool({ name, arguments: { request: args } })
  if (result.isError) throw new Error(JSON.stringify(result.content))
  return (result.structuredContent ?? {}) as Record<string, unknown>
}

/** A Doc at `path` in the company Space, written by the agent. */
async function writeDocAt(path: string): Promise<void> {
  await agentTool("worktable_docs_write", {
    action: "write",
    spaceId: "company",
    docPath: path,
    content: "# Pulse\n",
    lifetime: "durable",
  })
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "worktable-activity-"))
  appDir = await mkdtemp(join(tmpdir(), "worktable-activity-app-"))
  setWorkspaceRootOverride(root)
  setAppDirOverride(appDir)
  ensureWorkspaceManifest()
  invalidateSearchIndex()
  await writeSpace(space("company", "Company"))
  await writeSpace(space("old", "Old"))
})

afterEach(async () => {
  // A test that moved the clock and failed leaves it moved.
  setSystemTime()
  await client?.close()
  client = null
  setWorkspaceRootOverride(null)
  setAppDirOverride(null)
  invalidateSearchIndex()
  await Promise.all([
    rm(root, { recursive: true, force: true }),
    rm(appDir, { recursive: true, force: true }),
  ])
})

describe("workspace activity", () => {
  it("tells people who did what, newest first, without repeating itself", async () => {
    // An agent writes a doc and revises it the same day.
    const written = await agentTool("worktable_docs_write", {
      action: "write",
      spaceId: "company",
      docPath: "pulse",
      content: "# Pulse\n",
      lifetime: "durable",
    })
    await agentTool("worktable_docs_write", {
      action: "write",
      spaceId: "company",
      docPath: "pulse",
      content: "# Pulse\n\nQ3 is on track.\n",
      expectedRevision: written["revision"],
      // Restating the lifetime is not a change worth an Activity line.
      lifetime: "durable",
    })
    // The person asks for a change; the agent does it and resolves the request.
    const { annotation } = await request<{ annotation: { id: string } }>(
      "/api/spaces/company/annotations",
      {
        method: "POST",
        body: {
          target: { type: "doc", docPath: "pulse" },
          category: "instruction",
          body: "Add the hiring risks.",
        },
      }
    )
    await agentTool("worktable_annotations_write", {
      action: "resolve",
      spaceId: "company",
      annotationId: annotation.id,
    })
    // Work in an archived Space stays out of the workspace view.
    await agentTool("worktable_docs_write", {
      action: "write",
      spaceId: "old",
      docPath: "notes",
      content: "# Notes\n",
      lifetime: "durable",
    })
    await setSpaceArchived("old", true)

    const page = await request<ActivityPage>("/api/activity")
    expect(
      page.entries.map((entry) => [
        entry.action,
        entry.actor.kind,
        entry.actor.name,
        entry.target.kind === "doc" ? entry.target.title : null,
        entry.quote ?? null,
      ])
    ).toEqual([
      ["comment.resolved", "agent", "Codex", "Pulse", "Add the hiring risks."],
      ["comment.created", "person", "Owner", "Pulse", "Add the hiring risks."],
      ["doc.created", "agent", "Codex", "Pulse", null],
    ])
    expect(page.entries[1]?.category).toBe("instruction")

    // Each agent can be followed on its own.
    const { agents } = await request<{ agents: ActivityActor[] }>(
      "/api/activity/agents"
    )
    expect(agents.map((agent) => agent.name)).toEqual(["Codex"])
    const codex = await request<ActivityPage>(
      `/api/activity?actorId=${encodeURIComponent(agents[0]!.id)}`
    )
    expect(codex.entries.map((entry) => entry.action)).toEqual([
      "comment.resolved",
      "doc.created",
    ])

    // A Space Home reads its own history, archived or not.
    const archived = await request<ActivityPage>("/api/activity?spaceId=old")
    expect(archived.entries.map((entry) => entry.action)).toEqual([
      "doc.created",
    ])

    // Pages continue where the previous one stopped.
    const first = await request<ActivityPage>("/api/activity?limit=2")
    expect(first.nextCursor).not.toBeNull()
    const rest = await request<ActivityPage>(
      `/api/activity?limit=2&before=${first.nextCursor}`
    )
    expect(rest.entries.map((entry) => entry.action)).toEqual(["doc.created"])
    expect(rest.nextCursor).toBeNull()

    // A comment names its Doc. Deleting the Doc erases what its comments
    // said, from the history kept on disk too, and keeps each line.
    const stored = async () => {
      await drainActivity()
      const dir = join(appDir, "activity")
      const [key] = await readdir(dir)
      return readFile(join(dir, key!, "company.jsonl"), "utf8")
    }
    const comment = page.entries.find((entry) => entry.action === "comment.created")
    expect(comment?.target).toMatchObject({ documentId: expect.any(String) })
    // A line written before comments named their Doc has only a path.
    recordActivity({
      spaceId: "company",
      action: "comment.created",
      actor: { kind: "person", id: "local:owner" },
      target: { kind: "doc", path: "pulse" },
      quote: "An older note on the plan.",
    })
    expect(await stored()).toContain("An older note on the plan.")
    await agentTool("worktable_delete", { action: "document", spaceId: "company", path: "pulse" })
    const kept = await stored()
    expect(kept).not.toContain("Add the hiring risks.")
    expect(kept).not.toContain("An older note on the plan.")
    expect(kept).toContain('"comment.created"')

    // A new Doc at the same path shows its own comments' words only.
    await writeDocAt("pulse")
    await request("/api/spaces/company/annotations", {
      method: "POST",
      body: { target: { type: "doc", docPath: "pulse" }, category: "comment", body: "A fresh start." },
    })
    const fresh = await request<ActivityPage>("/api/activity?spaceId=company")
    expect(
      fresh.entries
        .filter((entry) => entry.action.startsWith("comment."))
        .map((entry) => entry.quote ?? null)
    ).toEqual(["A fresh start.", null, null, null])
  })

  it("names moved docs and record collections as they are called now", async () => {
    await agentTool("worktable_docs_write", {
      action: "write",
      spaceId: "company",
      docPath: "pulse",
      content: "# Pulse\n",
      lifetime: "durable",
    })
    await agentTool("worktable_documents_write", {
      action: "move",
      spaceId: "company",
      path: "pulse",
      to: "reports/pulse",
    })
    for (const name of ["Hiring", "Hiring plan"]) {
      await agentTool("worktable_records_write", {
        action: "upsert_collection",
        spaceId: "company",
        collectionId: "hiring",
        name,
      })
      await agentTool("worktable_records_write", {
        action: "create",
        spaceId: "company",
        collectionId: "hiring",
        data: { title: name },
      })
    }

    const page = await request<ActivityPage>("/api/activity")
    expect(
      page.entries.find((entry) => entry.action === "doc.created")?.target
    ).toMatchObject({ kind: "doc", path: "reports/pulse", title: "Pulse" })
    const collections = page.entries.flatMap((entry) =>
      entry.target.kind === "collection" ? [entry.target] : []
    )
    expect(collections.length).toBeGreaterThan(0)
    expect(collections.every((target) => target.name === "Hiring plan")).toBe(
      true
    )

    // One doc's history includes what happened before it moved, and nothing else.
    await agentTool("worktable_docs_write", {
      action: "write",
      spaceId: "company",
      docPath: "other",
      content: "# Other\n",
      lifetime: "durable",
    })
    const docPage = await request<ActivityPage>(
      "/api/activity?spaceId=company&docPath=reports%2Fpulse"
    )
    expect(docPage.entries.map((entry) => entry.action)).toContain(
      "doc.created"
    )
    expect(
      docPage.entries.every(
        (entry) =>
          entry.target.kind === "doc" && entry.target.path === "reports/pulse"
      )
    ).toBe(true)
  })

  it("says when a doc moves or is deleted, and stops opening what is gone", async () => {
    const files = (action: string, args: Record<string, unknown>) =>
      agentTool("worktable_documents_write", {
        action,
        spaceId: "company",
        ...args,
      })
    // A Doc moves with the Doc under it; another is renamed where it is.
    await writeDocAt("notes/plan")
    await writeDocAt("notes/plan/risks")
    await writeDocAt("memo")
    // A person's Doc links to the plan; the move fixes its link.
    await runAsActivityActor(ownerIdentity().principal, () =>
      writeDoc("company", "index", "# Index\n\n[Plan](notes/plan)\n", { updatedBy: "user", source: "rest-api" })
    )
    await files("move", { path: "notes/plan", to: "plans/launch" })
    await settleLinkRewrites()
    await files("move", { path: "memo", to: "note" })
    // A path names a Doc whatever its letter case.
    await agentTool("worktable_delete", {
      action: "document",
      spaceId: "company",
      path: "Note",
    })

    const page = await request<ActivityPage>("/api/activity?spaceId=company")
    const moves = page.entries.filter((entry) => entry.action === "doc.moved")
    expect(
      moves.map((entry) => ({
        from: entry.from,
        to: entry.to,
        docs: entry.count ?? 1,
      }))
    ).toEqual([
      { from: "memo", to: "note", docs: 1 },
      { from: "notes/plan", to: "plans/launch", docs: 2 },
    ])
    expect(await readFile(join(root, "spaces/company/docs/index.md"), "utf8")).toContain("plans/launch")
    // Worktable fixed the link itself; nobody edited the Doc.
    expect(page.entries.filter((entry) => entry.action === "doc.edited")).toEqual([])

    // The delete names the Doc as it was called, and neither it nor the
    // Doc's earlier lines open anything.
    const gone = page.entries.filter(
      (entry) => entry.target.kind === "doc" && entry.target.missing
    )
    expect(gone.map((entry) => entry.action).sort()).toEqual([
      "doc.created",
      "doc.deleted",
      "doc.moved",
    ])
    expect(
      gone.find((entry) => entry.action === "doc.deleted")?.target
    ).toMatchObject({ path: "note", title: "Pulse" })
    // A Doc that moved still opens, where it is now.
    expect(
      page.entries.find(
        (entry) =>
          entry.action === "doc.created" &&
          entry.target.kind === "doc" &&
          entry.target.path === "plans/launch"
      )?.target
    ).toMatchObject({ title: "Pulse" })
    expect(
      page.entries.some(
        (entry) =>
          entry.target.kind === "doc" &&
          entry.target.path.startsWith("plans/") &&
          entry.target.missing
      )
    ).toBe(false)

    // Deleted with the Doc under it: one line, named for the Doc, not a
    // folder of Docs.
    await agentTool("worktable_delete", {
      action: "document",
      spaceId: "company",
      path: "Plans/Launch",
    })
    const after = await request<ActivityPage>("/api/activity?spaceId=company")
    expect(
      after.entries
        .filter((entry) => entry.action === "doc.deleted")
        .map((entry) => ({ ...entry.target, docs: entry.count ?? 1 }))[0]
    ).toMatchObject({ path: "plans/launch", title: "Pulse", docs: 2 })

    // The Doc tools rename and delete by another route, and say so too.
    await writeDocAt("draft")
    await agentTool("worktable_docs_write", {
      action: "rename",
      spaceId: "company",
      oldPath: "draft",
      newPath: "final",
    })
    await agentTool("worktable_delete", {
      action: "doc",
      spaceId: "company",
      docPath: "final",
    })
    const last = await request<ActivityPage>("/api/activity?spaceId=company")
    expect(
      last.entries
        .slice(0, 2)
        .map((entry) => [entry.action, entry.from ?? null, entry.target])
    ).toMatchObject([
      ["doc.deleted", null, { path: "final" }],
      ["doc.moved", "draft", { path: "final" }],
    ])
  })

  it("says when an agent changes an HTML Doc someone else made", async () => {
    const PAGE = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><h1>Board</h1></body></html>`
    // The agent's edits must be more than an edit session apart and on one
    // UTC day, so the clock starts at 10:00 UTC: the last one past, today's
    // or yesterday's.
    const start = new Date()
    start.setUTCHours(10, 0, 0, 0)
    if (start.getTime() > Date.now()) start.setUTCDate(start.getUTCDate() - 1)
    setSystemTime(start)
    await runAsActivityActor(ownerIdentity().principal, () =>
      createHtmlDocument({
        spaceId: "company",
        explicitId: "board",
        name: "Board",
        html: PAGE,
        createdBy: "local:owner",
        versionSource: "rest-api",
        versionUpdatedBy: "local:owner",
      })
    )
    const lines = async () =>
      (await request<ActivityPage>("/api/activity?spaceId=company")).entries.map(
        (entry) => [entry.action, entry.actor.kind, entry.actor.name ?? null]
      )
    // A minute on, a new name only goes another way than a change to the page.
    setSystemTime(new Date(start.getTime() + 60_000))
    await agentTool("worktable_html_write", { action: "rename", spaceId: "company", htmlId: "board", name: "Hiring board" })
    expect(await lines()).toEqual([
      ["doc.edited", "agent", "Codex"],
      ["doc.created", "person", "Owner"],
    ])
    const edit = async (from: string, to: string) => {
      const { revision } = await agentTool("worktable_html_read", { action: "read", spaceId: "company", htmlId: "board", includeHtml: false })
      await agentTool("worktable_html_write", {
        action: "update",
        spaceId: "company",
        htmlId: "board",
        expectedRevision: revision,
        edits: [{ oldText: from, newText: to }],
      })
    }
    // Half an hour later, the agent changes the page itself: within the
    // hour, the same agent and the same page stay one line.
    setSystemTime(new Date(start.getTime() + 31 * 60_000))
    await edit("<h1>Board</h1>", "<h1>Hiring board</h1>")
    // Past an hour from that, another change starts a line of its own.
    setSystemTime(new Date(start.getTime() + 95 * 60_000))
    await edit("<h1>Hiring board</h1>", "<h1>Hiring</h1>")
    setSystemTime()
    const page = await request<ActivityPage>("/api/activity?spaceId=company")
    expect(page.entries.map((entry) => [entry.action, entry.repeats])).toEqual([
      ["doc.edited", 1],
      ["doc.edited", 2],
      ["doc.created", 1],
    ])
  })

  it("says what happened to records: one line a call, and nothing when nothing changed", async () => {
    const queue = (action: string, args: Record<string, unknown>) =>
      agentTool("worktable_records_write", {
        action,
        spaceId: "company",
        collectionId: "queue",
        ...args,
      })
    await queue("upsert_collection", {
      name: "Queue",
      fields: { title: { type: "string" }, status: { type: "string" } },
    })
    await queue("create_many", {
      records: [1, 2, 3].map((n) => ({
        recordId: `reply-${n}`,
        data: { title: `Reply ${n}`, status: "pending" },
      })),
    })

    // Writing the value a record already holds changes nothing: it keeps who
    // last changed it and when, and Activity says nothing.
    const stored = await readRecord("company", "queue", "reply-1")
    const same = await queue("update", {
      recordId: "reply-1",
      data: { status: "pending" },
    })
    expect(same["record"]).toEqual(stored.data)
    expect((await readRecord("company", "queue", "reply-1")).data).toEqual(
      stored.data
    )

    await queue("update_many", {
      recordIds: ["reply-1", "reply-2", "reply-3"],
      data: { status: "approved" },
    })
    // New fields are news; a new name for the collection is not.
    await queue("upsert_collection", { fields: { why: { type: "string" } } })
    await queue("upsert_collection", { name: "Reply Queue" })
    // A person archives a record, twice, and brings it back.
    await runAsActivityActor(ownerIdentity().principal, async () => {
      await setRecordArchive("company", "queue", "reply-2", {})
      await setRecordArchive("company", "queue", "reply-2", {})
      await setRecordArchive("company", "queue", "reply-2", null)
    })

    const page = await request<ActivityPage>("/api/activity?spaceId=company")
    expect(
      Object.fromEntries(
        page.entries.map((entry) => [
          entry.action,
          { records: entry.count ?? null, lines: entry.repeats },
        ])
      )
    ).toEqual({
      "collection.added": { records: null, lines: 1 },
      "records.added": { records: 3, lines: 1 },
      "records.updated": { records: 3, lines: 1 },
      "collection.changed": { records: null, lines: 1 },
      "records.archived": { records: 1, lines: 1 },
      "records.restored": { records: 1, lines: 1 },
    })
  })

  it("summarizes who worked on each doc without the page waiting on history", async () => {
    const claude = { kind: "agent" as const, id: "local-token:claude", name: "Claude" }
    const maya = { kind: "person" as const, id: "local:owner" }
    const codexActor = { kind: "agent" as const, id: "local-token:codex", name: "Codex" }
    // Claude created it as a draft; it moved to "plan" before Maya edited it.
    recordActivity({ spaceId: "company", action: "doc.created", actor: claude, target: { kind: "doc", path: "drafts/plan" }, at: "2026-10-16T09:00:00.000Z" })
    recordActivity({ spaceId: "company", action: "doc.edited", actor: maya, target: { kind: "doc", path: "plan" }, at: "2026-10-16T09:05:00.000Z" })
    recordActivity({ spaceId: "company", action: "doc.edited", actor: claude, target: { kind: "doc", path: "plan" }, at: "2026-10-16T09:06:00.000Z" })
    // Inside Maya's edit session: never logged, but she edited last.
    recordActivity({ spaceId: "company", action: "doc.edited", actor: maya, target: { kind: "doc", path: "plan" }, at: "2026-10-16T09:07:00.000Z" })
    // Not every reader may see who commented, so comments do not count.
    recordActivity({ spaceId: "company", action: "comment.created", actor: codexActor, target: { kind: "doc", path: "plan" }, at: "2026-10-16T09:10:00.000Z" })
    const plan = pathMovesFor({ exact: { "drafts/plan": "plan" }, prefixes: {} })

    // A page never waits: a Space not summarized yet answers at once.
    expect(peekDocActivity("archive", "notes")).toBeNull()
    await drainActivity()
    expect(peekDocActivity("company", "plan", plan)).toEqual({
      lastEditor: maya,
      contributors: [maya, claude],
    })

    // Later saves count at once, even inside one edit session.
    recordActivity({ spaceId: "company", action: "doc.edited", actor: maya, target: { kind: "doc", path: "plan" } })
    recordActivity({ spaceId: "company", action: "doc.edited", actor: claude, target: { kind: "doc", path: "plan" } })
    recordActivity({ spaceId: "company", action: "doc.edited", actor: maya, target: { kind: "doc", path: "plan" } })
    expect(peekDocActivity("company", "plan", plan)).toEqual({
      lastEditor: maya,
      contributors: [maya, claude],
    })
    expect(peekDocActivity("company", "other")).toEqual({ contributors: [] })
    await drainActivity()
  })

  it("lists a thread that waits on the reader once, until they reply in it", async () => {
    const owner = ownerIdentity()
    const ownerParticipant = (
      await resolveParticipant(owner, { name: "Owner" })
    ).participant
    await resolveParticipant(codex, {
      name: "Codex",
      defaultSpaceId: "company",
    })
    const location = { kind: "space", spaceId: "company" } as const
    const asked = await postThreadMessage(codex, {
      location,
      to: "Owner",
      body: "Which invitation variant should we ship?",
      idempotencyKey: "ask-owner",
      responseIdentityId: defaultConversationIdentityId(ownerParticipant.id),
      waitSeconds: 0,
    })
    setSystemTime(new Date(Date.now() + 60_000))
    // A later message in the same thread asks too.
    const askedAgain = await postThreadMessage(codex, {
      threadId: asked.threadId,
      body: "And should it go out today?",
      idempotencyKey: "ask-owner-again",
      waitSeconds: 0,
    })

    const pending = await request<PendingResult>("/api/pending?spaceId=company")
    expect(pending.items).toMatchObject([
      {
        kind: "threadRequest",
        threadId: asked.threadId,
        // It opens at the oldest message still waiting, and shows the newest.
        messageId: asked.messageId,
        from: { kind: "agent", name: "Codex" },
        excerpt: "And should it go out today?",
      },
    ])
    expect(pending.total).toBe(1)

    // A reply typed into the thread names no message.
    const answer = {
      threadId: asked.threadId,
      body: "The shorter one, today.",
      idempotencyKey: "owner-answer",
      expectsReply: false,
    }
    const answered = await postThreadMessage(owner, answer)
    expect((await request<PendingResult>("/api/pending")).items).toEqual([])
    const stored = await readThread(location, asked.threadId)
    const request_ = (messageId: string) =>
      stored.messages.find((message) => message.id === messageId)
        ?.responseRequest
    // The newest ask is answered by the reply, so an agent waiting on it gets
    // the reply; the older one stops waiting.
    expect(request_(askedAgain.messageId)).toMatchObject({
      status: "responded",
      respondedBy: answered.messageId,
    })
    expect(request_(asked.messageId)?.status).toBe("withdrawn")
    // Sending the same reply again is the same reply.
    expect((await postThreadMessage(owner, answer)).messageId).toBe(
      answered.messageId
    )
  })

  it("lets the reader mark a request done without answering it", async () => {
    const owner = ownerIdentity()
    const ownerParticipant = (
      await resolveParticipant(owner, { name: "Owner" })
    ).participant
    await resolveParticipant(codex, { name: "Codex", defaultSpaceId: "company" })
    const location = { kind: "space", spaceId: "company" } as const
    const asked = await postThreadMessage(codex, {
      location,
      to: "Owner",
      body: "Which invitation variant should we ship?",
      idempotencyKey: "ask-owner",
      responseIdentityId: defaultConversationIdentityId(ownerParticipant.id),
      waitSeconds: 0,
    })
    await writeDocAt("notes/plan")
    await agentTool("worktable_annotations_write", {
      action: "create",
      spaceId: "company",
      target: { type: "doc", docPath: "notes/plan" },
      category: "comment",
      body: "Is this still the plan?",
      to: [ownerParticipant.id],
    })
    const waiting = (await request<PendingResult>("/api/pending")).items
    expect(waiting.map((item) => item.kind).sort()).toEqual([
      "commentRequest",
      "threadRequest",
    ])

    // An agent's own requests end with its reply, so it has nothing to mark.
    const refused = await app(codex).fetch(
      new Request("http://localhost/api/pending/done", {
        method: "POST",
        body: JSON.stringify({ id: waiting[0]!.id }),
        headers: { "Content-Type": "application/json" },
      })
    )
    expect(refused.status).toBe(403)

    // An archived Space lists what waits only on its own page, and that is
    // where it is marked done from.
    await setSpaceArchived("company", true)
    const elsewhere = await app().fetch(
      new Request("http://localhost/api/pending/done", {
        method: "POST",
        body: JSON.stringify({ id: waiting[0]!.id }),
        headers: { "Content-Type": "application/json" },
      })
    )
    expect(elsewhere.status).toBe(404)
    for (const item of waiting) {
      await request("/api/pending/done", {
        method: "POST",
        body: { id: item.id, spaceId: "company" },
      })
    }
    expect(
      (await request<PendingResult>("/api/pending?spaceId=company")).items
    ).toEqual([])
    // Whoever asked sees it was let go: nothing answered it.
    const stored = await readThread(location, asked.threadId)
    expect(stored.messages[0]?.responseRequest?.status).toBe("withdrawn")
    const comments = await request<{
      annotations: Array<{
        thread: unknown[]
        requests?: Array<{ status: string }>
      }>
    }>("/api/spaces/company/annotations")
    expect(comments.annotations).toMatchObject([
      { thread: [], requests: [{ status: "withdrawn" }] },
    ])
  })

  it("lists everything that waits on the reader, however much", async () => {
    const ownerParticipant = (
      await resolveParticipant(ownerIdentity(), { name: "Owner" })
    ).participant
    await resolveParticipant(codex, { name: "Codex", defaultSpaceId: "company" })
    for (let index = 0; index < 12; index += 1) {
      await postThreadMessage(codex, {
        location: { kind: "space", spaceId: "company" },
        to: "Owner",
        title: `Question ${index}`,
        body: `Question ${index}?`,
        idempotencyKey: `ask-${index}`,
        responseIdentityId: defaultConversationIdentityId(ownerParticipant.id),
        waitSeconds: 0,
      })
    }
    const pending = await request<PendingResult>("/api/pending")
    expect(pending.items).toHaveLength(12)
    expect(pending.total).toBe(12)
  })

  it("shows history another process wrote since Home last read it", async () => {
    await writeDocAt("plans/a")
    await drainActivity()
    // Past the window in which a just-written file can't be trusted, so
    // this read is kept.
    setSystemTime(new Date(Date.now() + 5_000))
    const before = await request<HomeFeed>("/api/home")
    expect(before.runs.map((run) => run.actor.kind)).toEqual(["agent"])

    // Another server on the same Worktable records the owner's edit.
    const files = await readdir(appDir, { recursive: true })
    const log = join(appDir, files.find((file) => file.endsWith("company.jsonl"))!)
    const [line] = (await readFile(log, "utf8")).split("\n")
    const edit = {
      ...JSON.parse(line!),
      id: "outside-edit",
      action: "doc.edited",
      actor: { kind: "person", id: "local:owner" },
      at: new Date().toISOString(),
    }
    await appendFile(log, `${JSON.stringify(edit)}\n`)

    const after = await request<HomeFeed>("/api/home")
    expect(after.runs.map((run) => run.actor.kind)).toEqual(["person"])
  })

  it("gives Home one row per sitting, and each place its two weeks", async () => {
    const owner: ActivityActor = { kind: "person", id: "local:owner" }
    const agent: ActivityActor = { kind: "agent", id: codex.principal.id, name: "Codex" }
    const ago = (minutes: number) =>
      new Date(Date.now() - minutes * 60_000).toISOString()
    // Three hours ago the agent wrote one doc; just now, three more.
    setSystemTime(new Date(Date.now() - 180 * 60_000))
    await writeDocAt("plans/old")
    setSystemTime()
    await writeDocAt("plans/a")
    await writeDocAt("plans/b")
    await writeDocAt("notes/c")
    // It had revised one of them earlier, and the owner has since edited another.
    recordActivity({ spaceId: "company", action: "doc.edited", actor: agent, target: { kind: "doc", path: "plans/a" }, at: ago(170) })
    recordActivity({ spaceId: "company", action: "doc.edited", actor: owner, target: { kind: "doc", path: "notes/c" } })
    // Work on a doc that is gone, and older work on a listed doc, list nothing.
    recordActivity({ spaceId: "company", action: "doc.edited", actor: agent, target: { kind: "doc", path: "gone" }, at: ago(1) })
    recordActivity({ spaceId: "company", action: "doc.edited", actor: agent, target: { kind: "doc", path: "plans/b" }, at: ago(60 * 24 * 20) })

    // Each doc is listed once, with whoever changed it last.
    const home = await request<HomeFeed>("/api/home")
    expect(
      home.runs.map((run) => [
        run.actor.kind,
        run.docs.map((doc) => [doc.path, doc.created]),
      ])
    ).toEqual([
      ["person", [["notes/c", false]]],
      ["agent", [["plans/b", true], ["plans/a", true]]],
      ["agent", [["plans/old", true]]],
    ])
    expect(home.runs[0]!.docs[0]!.title).toBe("Pulse")
    // Across Spaces a place is a Space: who worked there, most recent first.
    expect(home.places.map((place) => place.id)).toEqual(["company"])
    expect(home.places[0]!.days).toHaveLength(14)
    expect(home.places[0]!.who.at(-1)!.map((actor) => actor.kind)).toEqual(["person", "agent"])
    expect(home.places[0]!.days.at(-1)).toBeGreaterThanOrEqual(3)
    expect(home.places[0]!.actors.map((actor) => actor.kind)).toEqual(["person", "agent"])

    // In one Space the places are its top-level folders, and a folder narrows the runs.
    const inSpace = await request<HomeFeed>("/api/home?spaceId=company&folder=notes")
    expect(inSpace.places.map((place) => place.id).sort()).toEqual(["notes", "plans"])
    expect(inSpace.runs.map((run) => run.docs.map((doc) => doc.path))).toEqual([["notes/c"]])
    expect(inSpace.pins).toBeUndefined()
    // Rows are ordered by the work they list: the owner's sitting is the
    // newest, but what it did in this folder came before the agent's work.
    recordActivity({ spaceId: "company", action: "doc.edited", actor: owner, target: { kind: "doc", path: "plans/old" }, at: ago(60) })
    const plans = await request<HomeFeed>("/api/home?spaceId=company&folder=plans")
    expect(plans.runs.map((run) => [run.actor.kind, run.docs.map((doc) => doc.path)])).toEqual([
      ["agent", ["plans/b", "plans/a"]],
      ["person", ["plans/old"]],
    ])

    // A person's own pins come with Home; a pin whose doc is gone says so.
    await request("/api/home/pins", {
      method: "PUT",
      body: { pins: [{ spaceId: "company", path: "plans/a" }, { spaceId: "company", path: "gone" }] },
    })
    // One sitting that moves between folders stays one row in either folder.
    setSystemTime(new Date(Date.now() - 140 * 60_000))
    await writeDocAt("alpha/x")
    setSystemTime(new Date(Date.now() + 70 * 60_000))
    await writeDocAt("beta/y")
    setSystemTime()
    await writeDocAt("alpha/z")
    const alpha = await request<HomeFeed>("/api/home?spaceId=company&folder=alpha")
    expect(alpha.runs.map((run) => run.docs.map((doc) => doc.path))).toEqual([["alpha/z", "alpha/x"]])

    // Work older than two weeks still fills Latest, as whole sittings, and
    // counts for no place.
    const longAgo = Date.now() - 20 * 24 * 60 * 60_000
    for (const [index, name] of ["one", "two", "three"].entries()) {
      setSystemTime(new Date(longAgo + index * 60_000))
      await writeDocAt(`archive/${name}`)
    }
    setSystemTime()
    const quiet = await request<HomeFeed>("/api/home?spaceId=company&folder=archive&limit=1")
    expect(quiet.runs.map((run) => run.docs.map((doc) => doc.path))).toEqual([
      ["archive/three", "archive/two", "archive/one"],
    ])
    expect(quiet.places.map((place) => place.id)).not.toContain("archive")

    expect((await request<HomeFeed>("/api/home")).pins).toEqual([
      { spaceId: "company", path: "plans/a", status: "active", title: "Pulse", formatId: "worktable.markdown", revision: expect.any(String) },
      { spaceId: "company", path: "gone", status: "missing" },
    ])
  })
})
