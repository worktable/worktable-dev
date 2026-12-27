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
  type PendingResult,
  type HomeFeed,
  type SpaceFile,
} from "@worktable/types"
import { Hono } from "hono"
import { appendFile, mkdtemp, readdir, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  drainActivity,
  recordActivity,
  runAsActivityActor,
} from "./activity-log.ts"
import { setAppDirOverride } from "./app-storage.ts"
import { ownerIdentity } from "./auth.ts"
import { createWorktableMcpServer } from "./mcp/server.ts"
import { resolveParticipant } from "./participant-store.ts"
import { activityRouter, pendingRouter } from "./routes/activity.ts"
import { homeRouter } from "./routes/home.ts"
import { annotationsRouter } from "./routes/annotations.ts"
import { invalidateSearchIndex } from "./search-index.ts"
import { setSpaceArchived, writeSpace } from "./store.ts"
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
  server.route("/api/home", homeRouter)
  server.route("/api/activity", activityRouter)
  server.route("/api/pending", pendingRouter)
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
        count: 2,
        from: { kind: "agent", name: "Codex" },
        excerpt: "And should it go out today?",
        excerptMessageId: askedAgain.messageId,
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
    const history = await request<PendingResult>("/api/pending/history")
    expect(history.items).toMatchObject([
      { threadId: asked.threadId, messageId: askedAgain.messageId, outcome: "answered" },
    ])
    expect((await request<PendingResult>("/api/pending/history?spaceId=other")).total).toBe(0)
    setSystemTime(new Date(Date.now() + 31 * 86_400_000))
    expect((await request<PendingResult>("/api/pending/history")).total).toBe(0)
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
    expect((await request<PendingResult>("/api/pending/history")).total).toBe(0)
    const history = await request<PendingResult>("/api/pending/history?spaceId=company")
    expect(history.items.map(item => item.kind).sort()).toEqual(["commentRequest", "threadRequest"])
    expect(history.items.every(item => "outcome" in item && item.outcome === "closed")).toBe(true)
    const agentHistory = await app(codex).fetch(new Request("http://localhost/api/pending/history?spaceId=company"))
    expect(await agentHistory.json()).toEqual({ items: [], total: 0 })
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
})
