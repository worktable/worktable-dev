import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Hono } from "hono"
import {
  threadFileHref,
  threadFileMarkdown,
  type SpaceFile,
} from "@worktable/types"
import { setAppDirOverride } from "./app-storage.ts"
import { resolveParticipant } from "./participant-store.ts"
import { threadsRouter } from "./routes/threads.ts"
import { writeSpace } from "./store.ts"
import type { TokenIdentity } from "./token-store.ts"
import { setWorkspaceRootOverride } from "./workspace.ts"

let workspaceDir: string
let appDir: string
let app: Hono

const finn: TokenIdentity = {
  user: "owner",
  workspace: "test",
  scopes: ["threads:read", "threads:write"],
  agent: "claude-code@work",
  principal: {
    id: "token:finn",
    type: "agent",
    displayName: "Finn",
    authorizedBy: "local:owner",
  },
}
const atlas: TokenIdentity = {
  user: "owner",
  workspace: "test",
  scopes: ["threads:*"],
  agent: "openclaw@personal",
  principal: {
    id: "token:atlas",
    type: "agent",
    displayName: "Atlas",
    authorizedBy: "local:owner",
  },
}

function space(id: string): SpaceFile {
  const now = new Date().toISOString()
  return {
    type: "worktable.space",
    version: 1,
    id,
    name: "Connected Agents",
    createdAt: now,
    updatedAt: now,
    createdBy: "test",
    settings: {},
  }
}

function buildApp(identity: TokenIdentity): Hono {
  const testApp = new Hono()
  testApp.use("*", async (c, next) => {
    c.set("identity", identity)
    await next()
  })
  testApp.route("/api/threads", threadsRouter)
  testApp.route("/api/spaces/:spaceId/threads", threadsRouter)
  return testApp
}

async function request(
  method: string,
  path: string,
  body?: unknown
): Promise<{ status: number; json: Record<string, unknown> }> {
  const response = await app.fetch(
    new Request(`http://localhost${path}`, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  )
  const json = await response.json().catch(() => ({}))
  return {
    status: response.status,
    json: json as Record<string, unknown>,
  }
}

beforeEach(async () => {
  workspaceDir = await mkdtemp(
    join(tmpdir(), "worktable-thread-route-workspace-")
  )
  appDir = await mkdtemp(join(tmpdir(), "worktable-thread-route-app-"))
  setWorkspaceRootOverride(workspaceDir)
  setAppDirOverride(appDir)
  await writeSpace(space("connected-agents"))
  await resolveParticipant(finn, {
    name: "Finn",
    defaultSpaceId: "connected-agents",
  })
  await resolveParticipant(atlas, {
    name: "Atlas",
    defaultSpaceId: "connected-agents",
  })
  app = buildApp(finn)
})

afterEach(async () => {
  setWorkspaceRootOverride(null)
  setAppDirOverride(null)
  await Promise.all([
    rm(workspaceDir, { recursive: true, force: true }),
    rm(appDir, { recursive: true, force: true }),
  ])
})

describe("thread REST routes", () => {

  it("keeps an upload its uploader's own until a message links it outside code", async () => {
    const upload = await app.request("/api/threads/uploads?name=sample%3A2026.png", {
      method: "PUT",
      body: "Sample",
    })
    const file = await upload.json()
    const link = threadFileMarkdown(file)
    const created = await request("POST", "/api/threads", {
      body: [
        "Inline `" + link + "`",
        "```md\n" + link + "\n```",
        "    " + link,
        "\\" + link,
        "[unused]: " + threadFileHref(file),
      ].join("\n\n"),
      idempotencyKey: "example",
    })
    expect(created.status).toBe(201)
    const path = `/api/threads/${created.json.threadId}`
    const url = `${path}/files/${file.id}`
    const reader = buildApp(atlas)
    expect((await reader.request(url)).status).toBe(404)
    const draft = "/api/threads/uploads/" + file.id
    expect((await reader.request(draft)).status).toBe(404)
    expect(await (await app.request(draft)).text()).toBe("Sample")

    expect(await (await reader.request(path + "/shared")).json()).toEqual([])

    const incomplete = await request("POST", path + "/messages", {
      body: "```md\n" + link,
      attachmentIds: [file.id],
      idempotencyKey: "publish",
    })
    expect(incomplete.status).toBe(400)
    expect(incomplete.json.error).toContain("code block")

    const reply = await request("POST", path + "/messages", {
      body: `[Photo][shot]\n\n[shot]: ${threadFileHref(file).replace("/", "&#47;")}`,
      attachmentIds: [file.id],
      idempotencyKey: "publish",
    })
    expect(reply.status).toBe(200)
    const doc = "[Launch notes](/spaces/launch/documents/notes?wtRef=doc_notes)"
    await request("POST", path + "/messages", {
      body: doc + "\n\n" + doc,
      idempotencyKey: "linked-doc",
    })
    expect(await (await reader.request(path + "/shared")).json()).toEqual([
      expect.objectContaining({ kind: "doc", title: "Launch notes", documentId: "doc_notes" }),
      expect.objectContaining({ kind: "file", file, messageId: reply.json.messageId }),
    ])
    const posted = await reader.request(url)
    expect(await posted.text()).toBe("Sample")
    expect(posted.headers.get("cache-control")).toBe(
      "private, max-age=31536000, immutable"
    )
    expect(posted.headers.get("vary")).toContain("Cookie")
    expect(posted.headers.get("vary")).toContain("Authorization")

    // A portable attachment name can still be invalid as a Space path.
    const writer = buildApp({ ...atlas, scopes: ["threads:*", "documents:write"] })
    const refused = await writer.request(url + "/save", {
      method: "POST",
      body: JSON.stringify({ spaceId: "connected-agents" }),
    })
    expect(refused.status).toBe(400)
    expect(await (await reader.request(url)).text()).toBe("Sample")

    // Reading threads isn't writing in them.
    app = buildApp({ ...finn, scopes: ["threads:read"] })
    const denied = await request("POST", path + "/messages", {
      body: "Denied",
      idempotencyKey: "denied",
    })
    expect(denied.status).toBe(403)
  })
})
