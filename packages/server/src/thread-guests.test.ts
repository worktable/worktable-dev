import { Database } from "bun:sqlite"
import { visitorCommentNamespace } from "./visitor-comment-access.ts"
import { visitorCommentStoreFile } from "./visitor-comment-store.ts"
import { writeVisitorCommentCapture } from "./visitor-comment-backup.ts"
import { saveSharingPolicy } from "./share-links-store.ts"
import { defaultSharingPolicy } from "@worktable/types"
import { expect, it } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Hono } from "hono"
import { SHARE_CAPABILITY_HEADER } from "@worktable/hosted-contract"
import { ownerIdentity } from "./auth.ts"
import { setAppDirOverride } from "./app-storage.ts"
import {
  ensureWorkspaceManifest,
  setWorkspaceRootOverride,
} from "./workspace.ts"
import { resolveParticipant } from "./participant-store.ts"
import { pendingGuestReviews } from "./thread-guests.ts"
import {
  setThreadLifetimeChoice,
  postThreadMessage,
  readThreadMessages,
  claimNextDelivery,
} from "./thread-service.ts"
import { threadsRouter } from "./routes/threads.ts"
import { publicThreadRouter } from "./routes/thread-guests.ts"
import { closeVisitorCommentStores } from "./visitor-comment-store.ts"
import { secret } from "./thread-guest-store.ts"
import { createToken, verifyToken } from "./token-store.ts"

it("keeps two invitations independent through join, file review, agent delivery, publication and revocation", async () => {
  const root = await mkdtemp(join(tmpdir(), "thread-guests-"))
  const auth = process.env.WORKTABLE_REQUIRE_AUTH
  try {
    setAppDirOverride(join(root, "app"))
    setWorkspaceRootOverride(join(root, "workspace"))
    ensureWorkspaceManifest()
    process.env.WORKTABLE_REQUIRE_AUTH = "1"
    const owner = ownerIdentity()
    saveSharingPolicy(
      { ...defaultSharingPolicy(), levels: ["view", "comment"] },
      owner.principal.id
    )
    const { token } = await createToken({
      scopes: ["threads:*"],
      agent: "openclaw@atlas",
    })
    const agent = (await verifyToken(token))!
    const participant = (await resolveParticipant(agent, { name: "Atlas" }))
      .participant
    const location = { kind: "worktable" } as const
    const { threadId } = await postThreadMessage(owner, {
      location,
      to: participant.id,
      body: "private background",
      idempotencyKey: "private",
      expectsReply: false,
    })
    const app = new Hono()
    app.use("*", async (c, next) => {
      c.set("identity", owner)
      await next()
    })
    app.route("/api/threads", threadsRouter)
    app.route("/public/share/thread", publicThreadRouter())
    async function call(
      path: string,
      body: object,
      capability = "",
      status = 200
    ) {
      const res = await app.request(path, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [SHARE_CAPABILITY_HEADER]: capability,
        },
        body: JSON.stringify(body),
      })
      const json = await res.json()
      expect(res.status, JSON.stringify(json).slice(0, 300)).toBe(status)
      return json
    }
    const manage = (body: object, status = 200) =>
      call("/api/threads/" + threadId + "/guests", body, "", status)
    const list = await manage({ op: "list" })
    const id = list.agents[0].id
    const settings = {
      access: "ask",
      agents: [id],
      approveJoin: false,
      review: "both",
      expiresAt: Date.now() + 86400000,
    }
    const invite = async () => {
      const { fingerprint } = await manage({ op: "preview", settings })
      const { link } = await manage({ op: "create", fingerprint, settings })
      const cap = link.split("#")[1]
      const device = secret()
      return (body: object = {}, status = 200) =>
        call(
          "/public/share/thread",
          { device, op: "read", ...body },
          cap,
          status
        )
    }
    const a = await invite(),
      b = await invite()
    const joinGuest = { op: "join", name: "Cam" }
    expect(await a()).toMatchObject({ join: true })
    expect(JSON.stringify(await a(joinGuest))).not.toContain(
      "private background"
    )
    await a({ ...joinGuest, device: secret() }, 400)
    await b({ ...joinGuest, name: "Pat" })
    const post = {
      op: "post",
      id: crypto.randomUUID(),
      agent: id,
      body: "May I? @Someone",
      files: [{ name: "sample.txt", data: "YWJj" }],
    }
    const result = await a(post)
    expect((await a(post)).view.posts).toHaveLength(1)
    const file = { op: "file", id: result.view.posts[0].files[0].id }
    await b(file, 400)
    expect(
      JSON.stringify(await readThreadMessages(agent, threadId, { location }))
    ).not.toContain("May I?")
    expect(await pendingGuestReviews(agent)).toHaveLength(0)
    expect((await pendingGuestReviews(owner))[0]?.guestReviews).toBe(1)
    const original = (await manage({ op: "list" })).invitations.find(
      (i: { name: string }) => i.name === "Cam"
    )
    const send = {
      op: "send",
      id: original.id,
      version: original.version,
      ids: [post.id],
    }
    await manage(send)
    expect(await pendingGuestReviews(owner)).toHaveLength(0)
    await manage(send, 409)
    const delivered = await readThreadMessages(agent, threadId, { location })
    const message = delivered.messages.at(-1)!
    expect(message.guestDelivery?.name).toBe("Cam")
    expect(message.body).toContain("sample.txt")
    expect(message.notifyIdentityIds.filter((v) => v !== id)).toEqual([])
    const lease = await claimNextDelivery(agent, 0, 2, { guestMessages: true })
    expect(lease?.messageId).toBe(message.id)
    await postThreadMessage(agent, {
      location,
      threadId,
      idempotencyKey: "answer",
      body: "reviewed estimate",
      responseTo: message.id,
      deliveryLeaseId: lease!.leaseId,
    })
    expect(JSON.stringify(await a())).not.toContain("reviewed estimate")
    const pending = (await manage({ op: "list" })).invitations.find(
      (i: { name: string }) => i.name === "Cam"
    )
    expect((await pendingGuestReviews(owner))[0]?.messageId).toBe(
      pending.posts[0].reply.id
    )
    const reply = pending.posts[0].reply
    const release = {
      op: "release",
      id: pending.id,
      version: pending.version,
      ids: [reply.id],
      fingerprint: reply.version,
    }
    await manage({ ...release, fingerprint: "stale" }, 409)
    await manage(release)
    expect(JSON.stringify(await a())).toContain("reviewed estimate")
    expect((await b()).view.posts).toHaveLength(0)
    await manage({ op: "revoke", id: pending.id, version: pending.version + 1 })
    await a({}, 400)
    await a(file, 400)
    expect((await b()).view.posts).toHaveLength(0)
    const pat = async () =>
      (await manage({ op: "list" })).invitations.find(
        (i: { name: string }) => i.name === "Pat"
      )
    const change = async (op: string, extra: object = {}) => {
      const current = await pat()
      return manage({ op, id: current.id, version: current.version, ...extra })
    }
    await postThreadMessage(owner, {
      location,
      threadId,
      body: "new update",
      idempotencyKey: "more",
      expectsReply: false,
    })
    expect(JSON.stringify(await b())).not.toContain("new update")
    const { candidates } = await change("choices")
    expect(candidates.map((m: { body: string }) => m.body)).toEqual([
      "new update",
    ])
    await change("publish", {
      ids: [candidates[0].id],
      fingerprint: candidates[0].version,
    })
    expect(JSON.stringify(await b())).toContain("new update")
    await change("pause")
    await b({}, 400)
    await change("resume")
    const waiting = {
      ...post,
      files: [],
      id: crypto.randomUUID(),
      body: "Waiting for review",
    }
    await b(waiting)
    await change("update", { settings: { ...settings, review: "off" } })
    expect(
      JSON.stringify(await readThreadMessages(agent, threadId, { location }))
    ).not.toContain(waiting.body)
    await change("decline", { ids: [waiting.id] })
    for (const mode of ["off", "questions"]) {
      if (mode === "questions")
        await change("update", { settings: { ...settings, review: mode } })
      const question = {
        ...waiting,
        body: "Ask " + mode,
        id: crypto.randomUUID(),
      }
      await b(question)
      if (mode === "questions") await change("send", { ids: [question.id] })
      const turn = await claimNextDelivery(agent, 0, 2, { guestMessages: true })
      expect(
        turn && "message" in turn && turn.message.guestDelivery?.reviewer
      ).toBe(mode === "off" ? null : "Owner")
      const body = "Approved " + mode
      await postThreadMessage(agent, {
        location,
        threadId,
        idempotencyKey: mode,
        body,
        responseTo: turn!.messageId,
        deliveryLeaseId: turn!.leaseId,
      })
      expect(JSON.stringify(await b())).toContain(body)
      expect(await pendingGuestReviews(owner)).toHaveLength(0)
    }
    await change("update", { settings, password: "example-correct-secret" })
    expect(await b()).toMatchObject({ join: true, password: true })
    await b({ ...joinGuest, password: "incorrect" }, 400)
    expect(
      await b({ ...joinGuest, password: "example-correct-secret" })
    ).toMatchObject({ waiting: true })
    await change("approve")
    expect(
      (await b()).view.posts.some((p: { name: string }) => p.name === "Pat")
    ).toBe(true)
    const offline = {
      ...waiting,
      id: crypto.randomUUID(),
      body: "Queued guest question",
    }
    await b(offline)
    await change("send", { ids: [offline.id] })
    expect(await claimNextDelivery(agent, 0, 2)).toBeNull()
    const capture = join(root, "capture.db")
    await Bun.write(capture, "")
    await writeVisitorCommentCapture(
      visitorCommentStoreFile(),
      capture,
      (await visitorCommentNamespace()).worktableId
    )
    const db = new Database(capture, { readonly: true })
    try {
      const history = db
        .query<{ payload: string; capability: string }, []>(
          "SELECT payload,capability FROM guest_invites"
        )
        .all()
      expect(history).toHaveLength(2)
      for (const row of history) {
        expect(row.capability.startsWith("closed:")).toBe(true)
        const saved = JSON.parse(row.payload)
        expect(saved.closed).toBe(true)
        expect(saved.device).toBeUndefined()
        expect(saved.passwordHash).toBeUndefined()
      }
      expect(
        db.query("SELECT CAST(bytes AS TEXT) AS text FROM guest_files").get()
      ).toEqual({ text: "abc" })
      expect(db.query("SELECT * FROM guest_reviews").get()).toBeNull()
    } finally {
      db.close()
    }
    await setThreadLifetimeChoice({ threadId, location, state: "archived" })
    await setThreadLifetimeChoice({ threadId, location, state: "kept" })
    await b({}, 400)
  } finally {
    if (auth === undefined) delete process.env.WORKTABLE_REQUIRE_AUTH
    else process.env.WORKTABLE_REQUIRE_AUTH = auth
    closeVisitorCommentStores()
    setAppDirOverride(null)
    setWorkspaceRootOverride(null)
    await rm(root, { recursive: true, force: true })
  }
}, 45000)
