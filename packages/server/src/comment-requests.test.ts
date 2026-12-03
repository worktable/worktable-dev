import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Hono } from "hono"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import type { Annotation } from "@worktable/types"
import { apiErrorResponse } from "./api-error-response.ts"
import { setAppDirOverride } from "./app-storage.ts"
import { ownerIdentity } from "./auth.ts"
import { resolveParticipant } from "./participant-store.ts"
import { OWNER_SETUP_KEY, setupSummary } from "./personal-setup.ts"
import { createWorktableMcpServer } from "./mcp/server.ts"
import { listPending } from "./pending.ts"
import {
  onPendingChange,
  pendingFor,
  pendingList,
  savePendingList,
  type PendingChange,
} from "./pending-list.ts"
import { notifyWorkspaceChange } from "./workspace-events.ts"
import { markOpened, readPending } from "./pending-read.ts"
import { annotationsRouter } from "./routes/annotations.ts"
import { createAnnotation } from "./annotation-store.ts"
import { writeDoc, writeSpace } from "./store.ts"
import type { TokenIdentity } from "./token-store.ts"
import {
  ensureWorkspaceManifest,
  setWorkspaceRootOverride,
  writeWorkspaceManifest,
} from "./workspace.ts"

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

async function list() {
  const response = await app.fetch(
    new Request("http://localhost/api/spaces/pricing/annotations?docPath=explorer")
  )
  return ((await response.json()) as { annotations: Annotation[] }).annotations
}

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

function statuses(annotation: Annotation) {
  return (annotation.requests ?? []).map((request) => [
    request.to.name,
    request.status,
  ])
}

for (const layout of ["Storage V1", "Storage V2"] as const) {
  describe(`sending a comment (${layout})`, () => {
    beforeEach(async () => {
      preview = process.env.WORKTABLE_MCP_PREVIEW
      process.env.WORKTABLE_MCP_PREVIEW = "1"
      root = await mkdtemp(join(tmpdir(), "worktable-comment-requests-"))
      appDir = await mkdtemp(join(tmpdir(), "worktable-comment-requests-app-"))
      setWorkspaceRootOverride(root)
      setAppDirOverride(appDir)
      const manifest = ensureWorkspaceManifest()
      if (layout === "Storage V1") writeWorkspaceManifest({ ...manifest, version: 1 })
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

    it("offers an agent from its first call to Worktable", async () => {
      const atlas = {
        id: "token:atlas",
        type: "agent" as const,
        displayName: "Atlas",
        authorizedBy: "local:owner",
      }
      const server = createWorktableMcpServer({
        version: "test",
        surface: "released",
        scopes: ["*"],
        identity: { agent: "codex", principal: atlas },
        principal: atlas,
      })
      const client = new Client({ name: "codex", version: "1" })
      const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
      await Promise.all([server.connect(serverSide), client.connect(clientSide)])
      await client.callTool({
        name: "worktable_docs_read",
        arguments: { request: { action: "read", spaceId: "pricing", docPath: "explorer" } },
      })
      await client.close()

      const response = await app.fetch(
        new Request("http://localhost/api/spaces/pricing/annotations/recipients")
      )
      const { participants } = (await response.json()) as {
        participants: Array<{ name: string }>
      }
      expect(participants.map((participant) => participant.name)).toContain("Codex CLI")
    })

    it("waits on its recipient until they reply, and asks again when the commenter answers", async () => {
      const created = await post("", {
        target: { type: "block", docPath: "explorer", blockId: "tiers" },
        category: "comment",
        body: "Feels high for three people.",
        to: ["Finn"],
      })
      expect(created.status).toBe(200)
      expect(statuses(created.json.annotation)).toEqual([["Finn", "open"]])
      const id = created.json.annotation.id

      caller = finn
      const owner = (await resolveParticipant(ownerIdentity())).participant
      const answered = await post(`/${id}/replies`, {
        body: "I saw this. Should I lower it?",
        to: [owner.id],
      })
      // An agent's reply asks only whom it names, and the ask is Finn's.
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
      expect(answered.json.annotation.requests?.[0]?.replyId).toBe(
        answered.json.annotation.thread[0]?.id
      )

      // Another reply from Finn asks nobody: agents don't wake each other.
      const again = await post(`/${id}/replies`, { body: "Waiting on you." })
      expect(statuses(again.json.annotation)).toEqual([
        ["Finn", "replied"],
        [owner.name, "open"],
      ])

      caller = ownerIdentity()
      const followUp = await post(`/${id}/replies`, { body: "Yes, try $39." })
      expect(statuses(followUp.json.annotation)).toEqual([
        ["Finn", "replied"],
        [owner.name, "replied"],
        ["Finn", "open"],
      ])
    })

    it("takes reactions on a comment and its replies without asking anyone", async () => {
      const created = await post("", {
        target: { type: "block", docPath: "explorer", blockId: "tiers" },
        category: "comment",
        body: "Feels high for three people.",
        to: ["Finn"],
      })
      const id = created.json.annotation.id
      const finnId = (await resolveParticipant(finn)).participant.id
      caller = finn
      const reply = await post(`/${id}/replies`, { body: "Lowered it to $39." })
      const replyId = reply.json.annotation.thread[0]!.id
      const settled = reply.json.annotation

      caller = ownerIdentity()
      const owner = (await resolveParticipant(ownerIdentity())).participant
      const onReply = await post(`/${id}/reactions`, { emoji: "👍", messageId: replyId })
      expect(onReply.status).toBe(200)
      expect(onReply.json.annotation.thread[0]?.reactions).toMatchObject([
        { emoji: "👍", by: owner.id, kind: "human" },
      ])
      // Twice is still one, and the comment itself takes its own.
      await post(`/${id}/reactions`, { emoji: "👍", messageId: replyId })
      const onComment = await post(`/${id}/reactions`, { emoji: "✅" })
      expect(onComment.json.annotation.thread[0]?.reactions).toHaveLength(1)
      expect(onComment.json.annotation.reactions).toMatchObject([{ emoji: "✅", by: owner.id }])

      // A reaction is not a reply: Finn isn't asked again, and the comment
      // didn't change for anyone.
      expect(statuses(onComment.json.annotation)).toEqual(statuses(settled))
      expect(await pendingFor(finnId)).toEqual([])
      expect(onComment.json.annotation.updatedAt).toBe(settled.updatedAt)

      expect((await post(`/${id}/reactions`, { emoji: "yes" })).status).toBe(400)
      expect((await post(`/${id}/reactions`, { emoji: "👍", messageId: "msg_nothing_here" })).status).toBe(404)

      const removed = await post(`/${id}/reactions`, { emoji: "👍", messageId: replyId, remove: true })
      expect(removed.json.annotation.thread[0]).not.toHaveProperty("reactions")
      expect((await list())[0]?.reactions).toMatchObject([{ emoji: "✅" }])

      // An agent reacts through its tool on the preview surface; the released
      // surface doesn't show reactions.
      const agent = async (surface: "released" | "preview") => {
        const principal = finn.principal
        const server = createWorktableMcpServer({
          version: "test",
          surface,
          scopes: finn.scopes,
          identity: { agent: finn.agent, principal },
          principal,
        })
        const client = new Client({ name: "claude-code", version: "1" })
        const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
        await Promise.all([server.connect(serverSide), client.connect(clientSide)])
        return client
      }
      const preview = await agent("preview")
      const reacted = await preview.callTool({
        name: "worktable_annotations_write",
        arguments: { spaceId: "pricing", annotationId: id, emoji: "🎉" },
      })
      expect(reacted.isError ?? false).toBe(false)
      expect((reacted.structuredContent as { annotation: Annotation }).annotation.reactions).toMatchObject([
        { emoji: "✅" },
        { emoji: "🎉", by: finnId, kind: "agent" },
      ])
      await preview.close()
      const released = await agent("released")
      const read = await released.callTool({
        name: "worktable_annotations_read",
        arguments: { spaceId: "pricing", annotationId: id },
      })
      expect((read.structuredContent as { annotation: Annotation }).annotation).not.toHaveProperty("reactions")
      await released.close()
    })

    it("refuses an unavailable recipient and allows addressed comments on released tools", async () => {
      const refused = await post("", {
        target: { type: "doc", docPath: "explorer" },
        category: "comment",
        body: "For someone else.",
        to: ["Nobody"],
      })
      expect(refused.status).toBe(400)
      expect(refused.json.code).toBe("COMMENT_RECIPIENT")

      process.env.WORKTABLE_MCP_PREVIEW = "0"
      const released = await post("", {
        target: { type: "doc", docPath: "explorer" },
        category: "comment",
        body: "For Finn.",
        to: ["Finn"],
      })
      expect(released.status).toBe(200)
      process.env.WORKTABLE_MCP_PREVIEW = "1"

      const plain = await post("", {
        target: { type: "doc", docPath: "explorer" },
        category: "comment",
        body: "Just a note.",
      })
      expect(plain.status).toBe(200)
      expect(plain.json.annotation.requests).toBeUndefined()
    })

    it("finishes Leave a Note when a person sends a comment to an agent", async () => {
      const noted = () => setupSummary(OWNER_SETUP_KEY).helpEvidence?.["note-to-agent"]
      // A note left for nobody, and an agent writing to a person, don't count.
      await post("", { target: { type: "doc", docPath: "explorer" }, category: "comment", body: "Just a note." })
      caller = finn
      const owner = (await resolveParticipant(ownerIdentity())).participant
      await post("", { target: { type: "doc", docPath: "explorer" }, category: "comment", body: "For you.", to: [owner.id] })
      caller = ownerIdentity()
      expect(noted()).toBeUndefined()

      await post("", {
        target: { type: "block", docPath: "explorer", blockId: "tiers" },
        category: "comment",
        body: "What's missing here?",
        to: ["Finn"],
      })
      for (let attempt = 0; attempt < 200 && !noted(); attempt++) {
        // test-policy: external-readiness-backoff (help evidence saves off the write path)
        await Bun.sleep(5)
      }
      expect(noted()).toMatchObject({ spaceId: "pricing", path: "explorer" })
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

    it("shows a person the comments an agent sends them", async () => {
      caller = finn
      await post("", {
        target: { type: "doc", docPath: "explorer" },
        category: "comment",
        body: "Which price should I use?",
        to: [(await resolveParticipant(ownerIdentity())).participant.id],
      })
      const items = (await listPending(ownerIdentity())).items
      expect(items).toMatchObject([
        {
          kind: "commentRequest",
          spaceId: "pricing",
          docPath: "explorer",
          from: { kind: "agent", id: "token:finn" },
          excerpt: "Which price should I use?",
        },
      ])
      expect(items[0]).not.toHaveProperty("agent")
    })

    it("leaves a comment between two of a person's agents out of that person's Pending", async () => {
      const atlas: TokenIdentity = {
        ...finn,
        agent: "codex@work",
        principal: { ...finn.principal, id: "token:atlas", displayName: "Atlas" },
      }
      await resolveParticipant(atlas, { name: "Atlas" })
      caller = atlas
      const sent = await post("", {
        target: { type: "doc", docPath: "explorer" },
        category: "comment",
        body: "Can you check the Team price?",
        to: [(await resolveParticipant(finn)).participant.id],
      })
      expect(sent.status).toBe(200)
      expect(await pendingFor((await resolveParticipant(finn)).participant.id)).toHaveLength(1)
      expect(await listPending(ownerIdentity())).toEqual({ items: [], total: 0 })
    })

    it("lets the agent count, read and open what waits on it, and tells the commenter how far it got", async () => {
      await pendingList()
      const sent = await post("", {
        target: { type: "doc", docPath: "explorer" },
        category: "comment",
        body: "Feels high for three people.",
        to: ["Finn"],
      })
      const id = sent.json.annotation.id

      // Counting changes nothing.
      expect(await readPending(finn)).toEqual({ revision: 1, count: 1 })
      expect((await list())[0]?.requests?.[0]?.deliveredAt).toBeUndefined()

      const read = await readPending(finn, { mode: "notices", scope: { spaceId: "pricing", docPath: "explorer" } })
      expect(read.items).toMatchObject([
        {
          kind: "comment",
          annotationId: id,
          docPath: "explorer",
          excerpt: "Feels high for three people.",
          onTopic: true,
          open: { tool: "worktable_annotations_read", arguments: { annotationId: id } },
        },
      ])
      const delivered = (await list())[0]?.requests?.[0]
      expect(delivered?.deliveredAt).toBeString()
      expect(delivered?.readAt).toBeUndefined()

      await markOpened(finn, { kind: "comment", annotationId: id })
      expect((await list())[0]?.requests?.[0]?.readAt).toBeString()

      // Only newer items after a revision; an unknown revision reads as
      // everything not yet shown.
      await post("", {
        target: { type: "doc", docPath: "explorer" },
        category: "comment",
        body: "And the Business tier?",
        to: ["Finn"],
      })
      const newer = await readPending(finn, { mode: "notices", since: read.revision })
      expect(newer.items?.map((item) => item.excerpt)).toEqual(["And the Business tier?"])
      expect(await readPending(finn, { since: 999 })).toMatchObject({ count: 0 })
    })

    it("reads every waiting comment in pages, following the revision it returns", async () => {
      await pendingList()
      const finnId = (await resolveParticipant(finn)).participant.id
      for (let index = 1; index <= 22; index++) {
        await createAnnotation("pricing", {
          target: { type: "doc", docPath: "explorer" },
          category: "comment",
          body: `Point ${index}`,
          author: { type: "user", id: "user", name: "Karo" },
          to: [{ id: finnId, kind: "agent", name: "Finn" }],
        })
      }
      const first = await readPending(finn, { mode: "notices" })
      expect(first.items).toHaveLength(20)
      expect(first.more).toBe(2)
      const rest = await readPending(finn, { mode: "notices", since: first.revision })
      expect(rest.more).toBeUndefined()
      expect([...first.items!, ...rest.items!].map((item) => item.excerpt)).toEqual(
        Array.from({ length: 22 }, (_, index) => `Point ${index + 1}`)
      )
    })

    if (layout === "Storage V2") {
      it("says when a comment names a Doc or a comment that is not there", async () => {
        // The file is explorer.md; the Doc's path is explorer.
        const fileName = await post("", {
          target: { type: "doc", docPath: "explorer.md" },
          category: "comment",
          body: "Which tier is this?",
        })
        expect(fileName.status).toBe(404)
        expect(fileName.json.code).toBe("NOT_FOUND")
        expect(fileName.json.error).toBe(
          "Document not found: explorer.md. A Doc's path has no extension. Leave out the extension, such as .md."
        )
        const gone = await post("/ann_gone/replies", { body: "Still there?" })
        expect(gone.status).toBe(404)
        expect(gone.json.code).toBe("NOT_FOUND")
        expect(await list()).toEqual([])
      })
    }

    it("finds a comment by its Doc's full path, however long", async () => {
      await pendingList()
      const finnId = (await resolveParticipant(finn)).participant.id
      const docPath = `plans/${"quarterly-pricing-review-".repeat(8)}final`
      await writeDoc("pricing", docPath, "# Plan\n\nShip it.\n")
      await createAnnotation("pricing", {
        target: { type: "doc", docPath },
        category: "comment",
        body: "Which quarter?",
        author: { type: "user", id: "user", name: "Karo" },
        to: [{ id: finnId, kind: "agent", name: "Finn" }],
      })
      const read = await readPending(finn, { mode: "notices", scope: { spaceId: "pricing", docPath } })
      expect(read.items?.map((item) => item.docPath)).toEqual([docPath])
    })

    it("refuses body edits on comments while keeping title, labels, status, reply and resolve allowed", async () => {
      const created = await post("", {
        target: { type: "doc", docPath: "explorer" },
        category: "comment",
        body: "Original comment text.",
      })
      expect(created.status).toBe(200)
      const id = created.json.annotation.id

      // PATCH with body is refused (400) and leaves text untouched.
      const patchBody = await app.fetch(
        new Request(`http://localhost/api/spaces/pricing/annotations/${id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ body: "Rewritten text." }),
        })
      )
      expect(patchBody.status).toBe(400)
      expect(((await patchBody.json()) as { code?: string }).code).toBe("VALIDATION_ERROR")
      expect((await list())[0]?.body).toBe("Original comment text.")

      // Title, labels, and status updates still succeed.
      const patchMeta = await app.fetch(
        new Request(`http://localhost/api/spaces/pricing/annotations/${id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: "Pricing question", labels: ["review"], status: "open" }),
        })
      )
      expect(patchMeta.status).toBe(200)
      expect((await list())[0]).toMatchObject({
        body: "Original comment text.",
        title: "Pricing question",
        labels: ["review"],
        status: "open",
      })

      // Agent tool refuses body edits on both released and preview surfaces,
      // and still allows metadata updates, replies, and resolving.
      for (const surface of ["released", "preview"] as const) {
        const server = createWorktableMcpServer({
          version: "test",
          surface,
          scopes: ["*"],
          identity: finn,
          principal: finn.principal,
        })
        const client = new Client({ name: "agent", version: "1" })
        const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
        await Promise.all([server.connect(serverSide), client.connect(clientSide)])
        try {
          const denied = await client.callTool({
            name: "worktable_annotations_write",
            arguments: { spaceId: "pricing", annotationId: id, patch: { body: "Agent rewrite." } },
          })
          expect(denied.isError).toBe(true)
          expect((await list())[0]?.body).toBe("Original comment text.")

          const allowed = await client.callTool({
            name: "worktable_annotations_write",
            arguments: { spaceId: "pricing", annotationId: id, patch: { labels: ["checked"] } },
          })
          expect(allowed.isError).toBeFalsy()
        } finally {
          await client.close()
        }
      }

      const replied = await post(`/${id}/replies`, { body: "Correction in reply." })
      expect(replied.status).toBe(200)
      const resolved = await post(`/${id}/resolve`, { reason: "Done" })
      expect(resolved.status).toBe(200)
      expect(resolved.json.annotation).toMatchObject({
        body: "Original comment text.",
        status: "resolved",
      })
    })

    it("deduplicates retried comment replies by author and idempotencyKey without rerunning request bookkeeping", async () => {
      const finnId = (await resolveParticipant(finn)).participant.id
      const created = await post("", {
        target: { type: "doc", docPath: "explorer" },
        category: "comment",
        body: "Can we trim this tier?",
        to: [finnId],
      })
      expect(created.status).toBe(200)
      const id = created.json.annotation.id

      // Released surface still refuses idempotencyKey on replies rather than ignoring it.
      const releasedServer = createWorktableMcpServer({
        version: "test",
        surface: "released",
        scopes: ["*"],
        identity: finn,
        principal: finn.principal,
      })
      const releasedClient = new Client({ name: "agent", version: "1" })
      const [rc, rs] = InMemoryTransport.createLinkedPair()
      await Promise.all([releasedServer.connect(rs), releasedClient.connect(rc)])
      try {
        const refused = await releasedClient.callTool({
          name: "worktable_annotations_write",
          arguments: {
            spaceId: "pricing",
            replyTo: id,
            body: "Done.",
            idempotencyKey: "reply-key-1",
          },
        })
        expect(refused.isError).toBe(true)
        expect((await list())[0]?.thread).toHaveLength(0)
      } finally {
        await releasedClient.close()
      }

      // Preview surface honors idempotencyKey on replies.
      const previewServer = createWorktableMcpServer({
        version: "test",
        surface: "preview",
        scopes: ["*"],
        identity: finn,
        principal: finn.principal,
      })
      const previewClient = new Client({ name: "agent", version: "1" })
      const [pc, ps] = InMemoryTransport.createLinkedPair()
      await Promise.all([previewServer.connect(ps), previewClient.connect(pc)])
      try {
        const first = (await previewClient.callTool({
          name: "worktable_annotations_write",
          arguments: {
            spaceId: "pricing",
            replyTo: id,
            body: "Trimmed it.",
            idempotencyKey: "reply-key-1",
          },
        })) as { isError?: boolean; structuredContent?: { replyId?: string; annotation?: Annotation } }
        expect(first.isError).toBeFalsy()
        const firstReplyId = first.structuredContent?.replyId
        expect(firstReplyId).toBeString()
        expect(statuses(first.structuredContent!.annotation!)).toEqual([["Finn", "replied"]])

        // A person replies using the SAME idempotencyKey: different author, so it posts
        // and re-asks Finn.
        const followUp = await post(`/${id}/replies`, {
          body: "Also check the annual price.",
          idempotencyKey: "reply-key-1",
        })
        expect(followUp.status).toBe(200)
        expect(followUp.json.annotation.thread).toHaveLength(2)
        expect(statuses(followUp.json.annotation)).toEqual([
          ["Finn", "replied"],
          ["Finn", "open"],
        ])

        // Retrying Finn's original reply with the same key returns the first replyId,
        // does not append a duplicate, and does NOT close the new open request.
        const retry = (await previewClient.callTool({
          name: "worktable_annotations_write",
          arguments: {
            spaceId: "pricing",
            replyTo: id,
            body: "Trimmed it.",
            idempotencyKey: "reply-key-1",
          },
        })) as { isError?: boolean; structuredContent?: { replyId?: string; annotation?: Annotation } }
        expect(retry.isError).toBeFalsy()
        expect(retry.structuredContent?.replyId).toBe(firstReplyId)
        expect(retry.structuredContent?.annotation?.thread).toHaveLength(2)
        expect(statuses(retry.structuredContent!.annotation!)).toEqual([
          ["Finn", "replied"],
          ["Finn", "open"],
        ])

        // Retrying the person's REST reply with the same key is also idempotent.
        const restRetry = await post(`/${id}/replies`, {
          body: "Also check the annual price.",
          idempotencyKey: "reply-key-1",
        })
        expect(restRetry.status).toBe(200)
        expect(restRetry.json.annotation.thread).toHaveLength(2)
      } finally {
        await previewClient.close()
      }
    })
  })
}
