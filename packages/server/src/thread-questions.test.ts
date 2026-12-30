import { afterEach, beforeEach, expect, it, setSystemTime } from "bun:test"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import {
  DEFAULT_AGENT_TOKEN_SCOPES,
  choiceOf,
  type PendingResult,
  type ThreadMessage,
  type ThreadQuestion,
  type ThreadReadResult,
} from "@worktable/types"
import { Hono } from "hono"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setAppDirOverride } from "./app-storage.ts"
import { ownerIdentity } from "./auth.ts"
import { createWorktableMcpServer } from "./mcp/server.ts"
import { resolveParticipant } from "./participant-store.ts"
import { writeSpace } from "./store.ts"
import { pendingRouter } from "./routes/activity.ts"
import { threadsRouter } from "./routes/threads.ts"
import type { RequestPrincipal } from "./token-store.ts"
import {
  ensureWorkspaceManifest,
  setWorkspaceRootOverride,
} from "./workspace.ts"

const atlas: RequestPrincipal = {
  id: "local-token:atlas",
  type: "agent",
  displayName: "Atlas",
  authorizedBy: "local:owner",
}
const preview = process.env.WORKTABLE_MCP_PREVIEW
let root = ""
let appDir = ""
let client: Client
let person = ""

beforeEach(async () => {
  process.env.WORKTABLE_MCP_PREVIEW = "1"
  root = await mkdtemp(join(tmpdir(), "worktable-questions-"))
  appDir = await mkdtemp(join(tmpdir(), "worktable-questions-app-"))
  setWorkspaceRootOverride(root)
  setAppDirOverride(appDir)
  await ensureWorkspaceManifest()
  person = (await resolveParticipant(ownerIdentity())).participant.id
  const server = createWorktableMcpServer({
    version: "test",
    scopes: [...DEFAULT_AGENT_TOKEN_SCOPES],
    principal: atlas,
    surface: "preview",
    urlOrigin: "http://127.0.0.1:7480",
  })
  client = new Client({ name: "questions-test", version: "1" })
  const [near, far] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(far), client.connect(near)])
})

afterEach(async () => {
  setSystemTime()
  await client.close()
  if (preview === undefined) delete process.env.WORKTABLE_MCP_PREVIEW
  else process.env.WORKTABLE_MCP_PREVIEW = preview
  setWorkspaceRootOverride(null)
  setAppDirOverride(null)
  await Promise.all(
    [root, appDir].map((dir) => rm(dir, { recursive: true, force: true }))
  )
})

async function agent(name: string, args: Record<string, unknown>) {
  const result = await client.callTool({ name, arguments: args })
  if (result.isError) throw new Error(JSON.stringify(result.content))
  return result.structuredContent as { threadId: string; messageId: string }
}

const app = new Hono()
app.use("*", async (c, next) => {
  c.set("identity", ownerIdentity())
  return next()
})
app.route("/api/pending", pendingRouter)
app.route("/api/threads", threadsRouter)

async function http<T>(path: string, body?: unknown) {
  const response = await app.request(path, {
    ...(body
      ? {
          method: "POST",
          body: JSON.stringify(body),
          headers: { "Content-Type": "application/json" },
        }
      : {}),
  })
  return { status: response.status, body: (await response.json()) as T }
}

const waiting = async () =>
  (await http<PendingResult>("/api/pending")).body.items

let key = 0
const ask = (question: string, threadId?: string) =>
  agent("worktable_ask", {
    to: person,
    ...(threadId ? { threadId } : {}),
    questions: [
      {
        kind: "question",
        question,
        context: "The kiln is booked until Friday.",
        choices: [
          { label: "Wait", note: "Ships Monday." },
          { label: "Go Now" },
        ],
        recommended: "wait",
      },
    ],
    idempotencyKey: `ask-${++key}`,
  })
const answer = (
  { threadId, messageId }: { threadId: string; messageId: string },
  answers: unknown[],
  idempotencyKey = `answer-${++key}`
) =>
  http<{ message: ThreadMessage }>(
    `/api/threads/${threadId}/messages/${messageId}/answer`,
    { answers, idempotencyKey }
  )

it("takes a tapped choice for that question only, and words for all that waits", async () => {
  const first = await ask("Hold the batch?")
  const second = await ask("Tell the shop?", first.threadId)
  const third = await ask("Order more clay?", first.threadId)
  expect(await waiting()).toMatchObject([
    {
      messageId: first.messageId,
      count: 3,
      question: {
        questions: [{ question: "Hold the batch?", recommended: 0 }],
      },
    },
  ])

  const tapped = await answer(first, [{ choice: 0 }], "tap")
  expect(tapped.status).toBe(200)
  // It reaches the agent as an ordinary reply assigned to it.
  expect(tapped.body.message).toMatchObject({
    body: "> Hold the batch?\n\nWait",
    inReplyTo: first.messageId,
    responseRequest: { status: "open" },
  })
  expect(await waiting()).toMatchObject([
    { messageId: second.messageId, count: 2 },
  ])

  // The same tap sent again is the same answer; another device's is too late.
  const again = await answer(first, [{ choice: 0 }], "tap")
  expect(again.body.message.id).toBe(tapped.body.message.id)
  expect((await answer(first, [{ choice: 1 }])).status).toBe(409)
  expect((await answer(second, [{ choice: 7 }])).status).toBe(403)

  await answer(second, [{ text: "Hold off on all of it." }])
  expect(await waiting()).toEqual([])
  expect((await answer(third, [{ choice: 0 }])).status).toBe(409)

  const thread = await http<ThreadReadResult>(`/api/threads/${first.threadId}`)
  expect(JSON.stringify(thread.body)).toContain('"answers":[{"choice":0}]')
})

it("keeps what an agent only says out of the Inbox, and a question it takes back", async () => {
  const said = await agent("worktable_threads_post", {
    to: person,
    title: "Kiln",
    body: "Finished. What do you think?",
    idempotencyKey: "said",
  })
  expect(await waiting()).toEqual([])
  const asked = await ask("Hold the batch?", said.threadId)
  expect(await waiting()).toHaveLength(1)
  await agent("worktable_threads_update", {
    location: { kind: "worktable" },
    threadId: asked.threadId,
    withdraw: asked.messageId,
  })
  expect(await waiting()).toEqual([])
  expect((await answer(asked, [{ choice: 0 }])).status).toBe(409)
})

it("lets go of what was shown, not of what was asked since", async () => {
  const first = await ask("Hold the batch?")
  const [shown] = await waiting()
  setSystemTime(new Date(Date.now() + 1_000))
  const later = await ask("Fire the glaze?", first.threadId)
  await http("/api/pending/done", { id: shown!.id, at: shown!.at })
  expect(await waiting()).toMatchObject([
    { messageId: later.messageId, count: 1 },
  ])
})

it("shows a review however long its Doc's title is, and only this Worktable's Docs as Docs", async () => {
  const now = new Date().toISOString()
  await writeSpace({
    type: "worktable.space",
    version: 1,
    id: "studio",
    name: "Studio",
    createdAt: now,
    updatedAt: now,
    createdBy: "test",
    settings: {},
  })
  await agent("worktable_docs_write", {
    spaceId: "studio",
    docPath: "kiln",
    lifetime: "durable",
    content: `# ${"Glaze ".repeat(50)}`,
  })
  const path = "/spaces/studio/documents/kiln"
  const links = []
  for (const link of [
    `http://127.0.0.1:7480${path}`,
    path,
    `https://elsewhere.example${path}`,
  ]) {
    await agent("worktable_ask", {
      to: person,
      questions: [
        { kind: "review", question: "Right?", context: "The glaze log.", link },
      ],
      idempotencyKey: `review-${++key}`,
    })
    const item = (await waiting())[0]
    links.push(
      item?.kind === "threadRequest" && item.question?.questions[0]?.link?.href
    )
    await http("/api/pending/done", { id: item?.id })
  }
  expect(links).toEqual([path, path, `https://elsewhere.example${path}`])
})

it("sends a question's files along, wherever the agent put them", async () => {
  const upload = async (name: string) => {
    const { markdown } = (await agent("worktable_thread_file_upload", {
      name,
      source: name,
      encoding: "utf8",
    })) as unknown as { markdown: string }
    return markdown
  }
  const { threadId } = await agent("worktable_ask", {
    to: person,
    questions: [
      {
        kind: "review",
        question: "Which one goes on the poster?",
        context: `Both are from Tuesday.\n\n${await upload("mug.png")}`,
        files: [await upload("bowl [2].png")],
      },
      {
        question: "Which glaze?",
        context: "All three are dry.",
        choices: [
          { label: "Moss", file: await upload("moss.png") },
          { label: "Neither" },
        ],
      },
    ],
    idempotencyKey: "files",
  })
  const [item] = await waiting()
  const set = item?.kind === "threadRequest" && item.question?.questions
  if (!set) throw new Error("Nothing was asked")
  const [asked, choosing] = set as [ThreadQuestion, ThreadQuestion]
  expect(choosing.files?.map(({ title }) => title)).toEqual(["moss.png"])
  expect(choiceOf(choosing, choosing.files![0]!)).toBe(0)
  expect(asked.context).toBe("Both are from Tuesday.")
  expect(asked.files?.map(({ title }) => title)).toEqual([
    "bowl [2].png",
    "mug.png",
  ])
  for (const { href } of asked.files!) {
    const file = await app.request(
      `/api/threads/${threadId}/files/${href.split("/")[3]}`
    )
    expect(file.status).toBe(200)
  }
})
