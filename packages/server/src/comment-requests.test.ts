import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Hono } from "hono"
import type { Annotation } from "@worktable/types"
import { apiErrorResponse } from "./api-error-response.ts"
import { setAppDirOverride } from "./app-storage.ts"
import { ownerIdentity } from "./auth.ts"
import { resolveParticipant } from "./participant-store.ts"
import {
  onPendingChange,
  pendingFor,
  pendingList,
  savePendingList,
  type PendingChange,
} from "./pending-list.ts"
import { notifyWorkspaceChange } from "./workspace-events.ts"
import { annotationsRouter } from "./routes/annotations.ts"
import { writeDoc, writeSpace } from "./store.ts"
import type { TokenIdentity } from "./token-store.ts"
import {
  ensureWorkspaceManifest,
  setWorkspaceRootOverride,
} from "./workspace.ts"
import { listPending } from "./pending.ts"

function statuses(annotation: Annotation) {
  return (annotation.requests ?? []).map((request) => [
    request.to.name,
    request.status,
  ])
}

const finn: TokenIdentity = {
  user: "owner",
  workspace: "test",
  scopes: ["threads:*", "annotations:read", "annotations:write"],
  agent: "claude-code@work",
  principal: {
    id: "token:finn",
    type: "agent",
    displayName: "Finn",
    authorizedBy: "local:owner",
  },
}

let root: string
let appDir: string
let caller: TokenIdentity
let preview: string | undefined

const app = new Hono()
app.use("*", async (c, next) => {
  c.set("identity", caller)
  await next()
})
app.route("/api/spaces/:spaceId/annotations", annotationsRouter)
app.onError(apiErrorResponse)

async function post(path: string, body: unknown) {
  const response = await app.fetch(
    new Request(`http://localhost/api/spaces/pricing/annotations${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
  )
  return {
    status: response.status,
    json: (await response.json()) as {
      annotation: Annotation
      code?: string
      error?: string
    },
  }
}

describe("sending a comment", () => {
  beforeEach(async () => {
    preview = process.env.WORKTABLE_MCP_PREVIEW
    process.env.WORKTABLE_MCP_PREVIEW = "1"
    root = await mkdtemp(join(tmpdir(), "worktable-comment-requests-"))
    appDir = await mkdtemp(join(tmpdir(), "worktable-comment-requests-app-"))
    setWorkspaceRootOverride(root)
    setAppDirOverride(appDir)
    ensureWorkspaceManifest()
    const now = new Date().toISOString()
    await writeSpace({
      type: "worktable.space",
      version: 1,
      id: "pricing",
      name: "Pricing",
      createdAt: now,
      updatedAt: now,
      createdBy: "test",
      settings: {},
    })
    await writeDoc("pricing", "explorer", [
      {
        id: "tiers",
        type: "paragraph",
        props: {},
        content: [{ type: "text", text: "Team is $49 a month", styles: {} }],
        children: [],
      },
    ])
    await resolveParticipant(finn, { name: "Finn" })
    caller = ownerIdentity()
  })

  afterEach(async () => {
    if (preview === undefined) delete process.env.WORKTABLE_MCP_PREVIEW
    else process.env.WORKTABLE_MCP_PREVIEW = preview
    setWorkspaceRootOverride(null)
    setAppDirOverride(null)
    await rm(root, { recursive: true, force: true })
    await rm(appDir, { recursive: true, force: true })
  })

  it("waits in the recipient's pending list, and keeps its place across a restart", async () => {
    // As at boot: the list is built before anything is sent.
    await pendingList()
    const changes: PendingChange[] = []
    // Finn's items: the owner is told of Finn's reply in a list of their own.
    const stop = onPendingChange((change) => {
      if (change.entry.kind === "comment") changes.push(change)
    })
    try {
      const finnId = (await resolveParticipant(finn)).participant.id
      const created = await post("", {
        target: { type: "block", docPath: "explorer", blockId: "tiers" },
        category: "comment",
        body: "Feels high for three people.",
        to: ["Finn"],
      })
      const id = created.json.annotation.id
      const first = await pendingFor(finnId)
      expect(first.map((entry) => [entry.kind, entry.revision])).toEqual([
        ["comment", 1],
      ])
      expect(first[0]?.source).toMatchObject({
        kind: "comment",
        annotationId: id,
        path: "explorer",
        excerpt: "Feels high for three people.",
      })

      caller = finn
      await post(`/${id}/replies`, { body: "Should I lower it?" })
      expect(await pendingFor(finnId)).toEqual([])
      caller = ownerIdentity()
      await post(`/${id}/replies`, { body: "Yes, try $39." })
      const second = await pendingFor(finnId)
      expect(second.map((entry) => entry.revision)).toEqual([2])
      expect(changes.map((change) => change.type === "closed" ? `closed:${change.reason}` : "added")).toEqual([
        "added",
        "closed:replied",
        "added",
      ])

      // A restart rebuilds the list from the comments; the open item keeps
      // its revision and is not announced again.
      await savePendingList()
      notifyWorkspaceChange({ type: "workspaceReset" })
      const rebuilt = await pendingFor(finnId)
      expect(rebuilt.map((entry) => [entry.itemId, entry.revision])).toEqual([
        [second[0]!.itemId, 2],
      ])
      expect(changes).toHaveLength(3)

      // A restart that can't read the comments forgets nothing: once they
      // read again, the item keeps its place and isn't announced again.
      const files = (await readdir(root, { recursive: true }))
        .map(String)
        .filter((file) => file.endsWith("annotations.json"))
      const saved = await Promise.all(files.map((file) => readFile(join(root, file), "utf8")))
      await Promise.all(files.map((file) => writeFile(join(root, file), "{")))
      notifyWorkspaceChange({ type: "workspaceReset" })
      expect(await pendingFor(finnId)).toEqual([])
      await savePendingList()
      await Promise.all(files.map((file, index) => writeFile(join(root, file), saved[index]!)))
      notifyWorkspaceChange({ type: "workspaceReset" })
      const recovered = await pendingFor(finnId)
      expect(recovered.map((entry) => [entry.itemId, entry.revision])).toEqual([
        [second[0]!.itemId, 2],
      ])
      expect(changes).toHaveLength(3)
    } finally {
      stop()
    }
  })

  it("asks only whom an agent's reply names, so agents don't wake each other", async () => {
    const created = await post("", {
      target: { type: "block", docPath: "explorer", blockId: "tiers" },
      category: "comment",
      body: "Feels high for three people.",
      to: ["Finn"],
    })
    expect(statuses(created.json.annotation)).toEqual([["Finn", "open"]])
    const id = created.json.annotation.id

    caller = finn
    const owner = (await resolveParticipant(ownerIdentity())).participant
    const answered = await post(`/${id}/replies`, {
      body: "I saw this. Should I lower it?",
      to: [owner.id],
    })
    expect(statuses(answered.json.annotation)).toEqual([
      ["Finn", "replied"],
      [owner.name, "open"],
    ])
    expect((await listPending(ownerIdentity())).items).toMatchObject([
      {
        kind: "commentRequest",
        from: { kind: "agent", id: "token:finn" },
        excerpt: "I saw this. Should I lower it?",
      },
    ])

    // Another reply from Finn asks nobody.
    const again = await post(`/${id}/replies`, { body: "Waiting on you." })
    expect(statuses(again.json.annotation)).toEqual([
      ["Finn", "replied"],
      [owner.name, "open"],
    ])
  })

  it("saves a retried reply once, and never closes an ask made since", async () => {
    const created = await post("", {
      target: { type: "doc", docPath: "explorer" },
      category: "comment",
      body: "Can we trim this tier?",
      to: ["Finn"],
    })
    const id = created.json.annotation.id
    caller = finn
    const reply = { body: "Trimmed it.", idempotencyKey: "reply-key-1" }
    const first = await post(`/${id}/replies`, reply)
    expect(statuses(first.json.annotation)).toEqual([["Finn", "replied"]])

    // The same key from someone else is another reply, and asks Finn again.
    caller = ownerIdentity()
    await post(`/${id}/replies`, {
      body: "Also check the annual price.",
      idempotencyKey: "reply-key-1",
    })

    caller = finn
    const retry = await post(`/${id}/replies`, reply)
    expect(retry.status).toBe(200)
    expect(retry.json.annotation.thread.map((message) => message.body)).toEqual([
      "Trimmed it.",
      "Also check the annual price.",
    ])
    expect(statuses(retry.json.annotation)).toEqual([
      ["Finn", "replied"],
      ["Finn", "open"],
    ])
  })
})
