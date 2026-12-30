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
import {
  invalidateServerSettingsCache,
  updateServerSettings,
} from "./settings-store.ts"
import { setAppDirOverride } from "./app-storage.ts"
import {
  ensureWorkspaceManifest,
  setWorkspaceRootOverride,
} from "./workspace.ts"
import { resolveParticipant } from "./participant-store.ts"
import { guestMessageForReader } from "./thread-guest-message.ts"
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
    invalidateServerSettingsCache()
    await updateServerSettings({ labs: { sharedThreads: true } })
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
    // The link in another browser: it sees nothing, and changes nothing for
    // the one that joined, until the inviter lets it in.
    const second = { device: secret() }
    expect(await a(second)).toMatchObject({ join: true, approval: true })
    expect((await a({ ...second, ...joinGuest })).waiting).toBe(true)
    await a({ ...second, op: "post", id: crypto.randomUUID(), body: "x" })
    expect((await a(second)).view).toBeUndefined()
    expect((await a()).view.posts).toHaveLength(0)
    const [reviewed] = await pendingGuestReviews(owner)
    expect(reviewed?.excerpt).toBe("Wants to join from another browser")
    const asked = async () =>
      (await manage({ op: "list" })).invitations.find(
        (i: { asking?: string }) => i.asking
      )
    const answer = async (op: string) => {
      const { id, version } = await asked()
      await manage({ op, id, version })
    }
    await answer("refuse")
    expect(await a(second)).toMatchObject({ join: true })
    await a({ ...second, ...joinGuest })
    await answer("approve")
    expect((await a(second)).view.posts).toHaveLength(0)
    expect((await a()).view).toBeDefined()
    expect(await asked()).toBeUndefined()
    await b({ ...joinGuest, name: "Pat" })
    const post = {
      op: "post",
      id: crypto.randomUUID(),
      agent: id,
      body: "May I? @Someone",
      files: [{ name: "sample.txt", data: "YWJj" }],
    }
    const result = await a(post)
    expect(result.view.directAgentId).toBe(id)
    expect((await a(post)).view.posts).toHaveLength(1)
    const file = { op: "file", id: result.view.posts[0].files[0].id }
    await b(file, 400)
    expect(
      JSON.stringify(await readThreadMessages(agent, threadId, { location }))
    ).not.toContain("May I?")
    expect(await pendingGuestReviews(agent)).toHaveLength(0)
    expect((await pendingGuestReviews(owner))[0]?.guestReviews).toBe(1)
    // Turning the experiment off stops guests, and turning it back on returns
    // each of them to the same conversation.
    const offered = async () =>
      (await (await app.request("/api/threads/" + threadId)).json()).hasGuests
    expect(await offered()).toBe(true)
    await updateServerSettings({ labs: { sharedThreads: false } })
    expect((await a({}, 400)).view).toBeUndefined()
    await a({ ...post, id: crypto.randomUUID() }, 400)
    await manage({ op: "list" }, 403)
    expect(await offered()).toBeUndefined()
    expect(await pendingGuestReviews(owner)).toHaveLength(0)
    await updateServerSettings({ labs: { sharedThreads: true } })
    expect((await a()).view.posts).toHaveLength(1)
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
    // The thread has the file now, and the guest still opens it.
    expect((await a(file)).data).toBe(post.files[0]!.data)
    // A photo comes in pieces. One sent again after a dropped connection
    // counts once, and a message waits for all of it.
    const photo = Buffer.alloc(4_000_000, "photo")
    const large = { id: crypto.randomUUID(), body: "", agent: undefined }
    const uploads = [
      { name: "photo.jpg", size: photo.length },
      { name: "empty.txt", size: 0 },
    ]
    const { piece } = result.view.attach
    const sendPiece = async (from: number) =>
      (
        await a({
          op: "piece",
          id: large.id,
          index: 0,
          from,
          data: photo.subarray(from, from + piece).toString("base64"),
        })
      ).received
    expect(await sendPiece(0)).toBe(piece)
    expect(await sendPiece(0)).toBe(piece)
    await a({ op: "post", ...large, uploads }, 400)
    expect(await sendPiece(piece)).toBe(photo.length)
    const [shown, empty] = (
      await a({ op: "post", ...large, uploads })
    ).view.posts.at(-1).files
    expect((await a({ op: "file", id: empty.id })).data).toBe("")
    const pieces = [0, piece].map(async (from) =>
      Buffer.from((await a({ op: "file", id: shown.id, from })).data, "base64")
    )
    expect(Buffer.concat(await Promise.all(pieces)).equals(photo)).toBe(true)
    const delivered = await readThreadMessages(agent, threadId, { location })
    const message = delivered.messages.at(-1)!
    expect(message.guestDelivery?.name).toBe("Cam")
    expect(message.body).toContain("sample.txt")
    expect(message.body).toContain("External guest: Cam.")
    const displayed = (
      await readThreadMessages(owner, threadId, { location })
    ).messages.at(-1)!
    expect(displayed.body).toContain(post.body)
    expect(displayed.body).not.toContain("External guest:")
    expect(displayed.body).not.toContain("approved delivery only")
    // Already delivered messages still contain their original preamble.
    const legacy = {
      ...message,
      guestDelivery: { ...message.guestDelivery!, format: undefined },
    }
    expect(guestMessageForReader(legacy).body).toBe(displayed.body)
    expect(guestMessageForReader(legacy, true).body).toBe(message.body)
    expect(
      guestMessageForReader({ ...message, guestDelivery: undefined }).body
    ).toBe(message.body)
    expect(message.notifyIdentityIds.filter((v) => v !== id)).toEqual([])
    const lease = await claimNextDelivery(agent, 0, 2, { guestMessages: true })
    expect(lease?.messageId).toBe(message.id)
    expect(lease && "message" in lease && lease.message.body).toBe(message.body)
    await postThreadMessage(agent, {
      location,
      threadId,
      idempotencyKey: "answer",
      body: "reviewed estimate",
      responseTo: message.id,
      deliveryLeaseId: lease!.leaseId,
    })
    const beforeShare = await a()
    expect(JSON.stringify(beforeShare)).not.toContain("reviewed estimate")
    expect(beforeShare.view.posts[0].status).toBeUndefined()
    const pending = (await manage({ op: "list" })).invitations.find(
      (i: { name: string }) => i.name === "Cam"
    )
    expect(await pendingGuestReviews(owner)).toHaveLength(0)
    const reply = pending.posts[0].reply
    const release = {
      op: "release",
      id: pending.id,
      version: pending.version,
      ids: [reply.id],
      fingerprint: reply.version,
    }
    await manage({ ...release, fingerprint: "stale" }, 409)
    await manage({
      op: "reply",
      id: pending.id,
      version: pending.version,
      ids: [crypto.randomUUID()],
      inReplyTo: post.id,
      body: "I'll **meet** you there.",
    })
    const privateReply = (await a()).view.posts.at(-1)
    expect(privateReply.inReplyTo).toBe(post.id)
    expect(privateReply.content[0].children).toContainEqual({
      tag: "strong",
      children: ["meet"],
    })
    await b(
      {
        op: "post",
        id: crypto.randomUUID(),
        body: "Other invite",
        inReplyTo: post.id,
      },
      400
    )
    expect(JSON.stringify(await a())).not.toContain("reviewed estimate")
    const updated = (await manage({ op: "list" })).invitations.find(
      (i: { name: string }) => i.name === "Cam"
    )
    await manage({ ...release, version: updated.version })
    expect((await a()).view.posts.at(-1).body).toBe("reviewed estimate")
    expect((await b()).view.posts).toHaveLength(0)
    await manage({ op: "pause", id: pending.id, version: updated.version + 1 })
    await a(file, 400)
    const revoked = a({ op: "wait", cursor: (await a()).cursor }, 400)
    const afterRevoke = await manage({
      op: "revoke",
      id: pending.id,
      version: updated.version + 2,
    })
    await revoked
    await a({}, 400)
    await a(file, 400)
    const revokedInvite = afterRevoke.invitations.find(
      (i: { id: string }) => i.id === pending.id
    )
    const openFile = (invite: string, id: string) =>
      app.request(`/api/threads/${threadId}/guests/${invite}/files/${id}`)
    expect(await (await openFile(revokedInvite.id, file.id)).text()).toBe("abc")
    const opened = await openFile(revokedInvite.id, shown.id)
    expect(Buffer.from(await opened.arrayBuffer()).equals(photo)).toBe(true)
    expect((await b()).view.posts).toHaveLength(0)
    const pat = async () =>
      (await manage({ op: "list" })).invitations.find(
        (i: { name: string }) => i.name === "Pat"
      )
    const other = await pat()
    expect((await openFile(other.id, shown.id)).status).toBe(404)
    const change = async (op: string, extra: object = {}) => {
      const current = await pat()
      return manage({ op, id: current.id, version: current.version, ...extra })
    }
    const say = (body: string, extra: object = { expectsReply: false }) =>
      postThreadMessage(owner, {
        location,
        threadId,
        body,
        idempotencyKey: body,
        ...extra,
      })
    const seen = async () =>
      (await b()).view.posts.map((p: { body: string }) => p.body)
    await say("new update")
    const active = await b()
    expect(await seen()).toEqual(["new update"])
    await change("pause")
    const paused = await b({ op: "wait", cursor: active.cursor })
    expect(paused).toEqual({
      waiting: true,
      paused: true,
      cursor: expect.any(String),
    })
    expect(await b()).toEqual(paused)
    await b({ device: secret() }, 400)
    await b({ ...post, id: crypto.randomUUID() }, 400)
    await say("said while paused")
    const resumed = b({ op: "wait", cursor: paused.cursor })
    await change("resume")
    expect((await resumed).view).toEqual(active.view)
    // What a guest hasn't been shown stays the inviter's to share.
    const { candidates } = await change("choices")
    expect(candidates.map((m: { body: string }) => m.body)).toEqual([
      "said while paused",
      "private background",
    ])
    await change("publish", {
      ids: [candidates[0].id],
      fingerprint: candidates[0].version,
    })
    expect(await seen()).toEqual(["new update", "said while paused"])
    const waiting = {
      ...post,
      files: [],
      id: crypto.randomUUID(),
      body: "Waiting for review",
    }
    const dismissed = {
      ...waiting,
      id: crypto.randomUUID(),
      body: "No longer needed",
    }
    await b(dismissed)
    await b(waiting)
    await change("decline", { ids: [dismissed.id] })
    expect((await pendingGuestReviews(owner))[0]?.guestReviews).toBe(1)
    expect(
      JSON.stringify(await readThreadMessages(agent, threadId, { location }))
    ).not.toContain(dismissed.body)
    await change("update", { settings: { ...settings, review: "off" } })
    expect(
      JSON.stringify(await readThreadMessages(agent, threadId, { location }))
    ).not.toContain(waiting.body)
    const personal = {
      ids: [crypto.randomUUID()],
      reviewId: waiting.id,
      body: "I can help with this.",
    }
    await change("reply", personal)
    expect(await pendingGuestReviews(owner)).toHaveLength(0)
    expect(JSON.stringify(await b())).toContain(personal.body)
    expect(
      JSON.stringify(await readThreadMessages(agent, threadId, { location }))
    ).not.toContain(personal.body)
    const settled = await pat()
    await manage(
      {
        op: "send",
        id: settled.id,
        version: settled.version,
        ids: [waiting.id],
      },
      409
    )
    for (const mode of ["off", "questions"]) {
      if (mode === "questions")
        await change("update", { settings: { ...settings, review: mode } })
      const question = {
        ...waiting,
        body: "Ask " + mode,
        id: crypto.randomUUID(),
      }
      expect((await b(question)).view.directAgentId).toBe(id)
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
      const visible = (await b()).view.posts
      expect(visible.at(-1).body).toBe(body)
      expect(
        visible.find((item: { id: string }) => item.id === question.id).status
      ).toBeUndefined()
      expect(await pendingGuestReviews(owner)).toHaveLength(0)
    }
    // What the owner writes and what agents answer them reaches the guest.
    // Either can be kept private, and then so is what follows from it.
    await change("update", {
      settings: { ...settings, access: "participate", agents: [] },
    })
    await say("Hi Pat!")
    expect((await seen()).at(-1)).toBe("Hi Pat!")
    const exchange = async (key: string, body: string) => {
      const turn = await claimNextDelivery(agent, 0, 2, { guestMessages: true })
      expect(
        turn && "message" in turn && turn.message.guestDelivery
      ).toBeUndefined()
      await postThreadMessage(agent, {
        location,
        threadId,
        idempotencyKey: key,
        body,
        responseTo: turn!.messageId,
        deliveryLeaseId: turn!.leaseId,
      })
    }
    const followUp = (body: string) =>
      postThreadMessage(agent, {
        location,
        threadId,
        idempotencyKey: body,
        body,
        expectsReply: false,
      })
    await say("Shared question", { responseIdentityId: id })
    await exchange("shared-answer", "Shared answer")
    await followUp("One more thing")
    expect((await seen()).slice(-3)).toEqual([
      "Shared question",
      "Shared answer",
      "One more thing",
    ])
    expect((await pat()).held).toEqual([])
    // Reviewing replies holds the agents' half until the owner shares it.
    await change("update", { settings })
    await say("Reviewed question", { responseIdentityId: id })
    await exchange("reviewed-answer", "Reviewed answer")
    expect((await seen()).at(-1)).toBe("Reviewed question")
    const [held] = (await pat()).held
    await change("release", { ids: [held.id], fingerprint: held.version })
    expect((await seen()).at(-1)).toBe("Reviewed answer")
    await change("update", { settings: { ...settings, review: "off" } })
    const privateMessage = {
      body: "Hidden question",
      responseIdentityId: id,
      notifyIdentityIds: [],
      idempotencyKey: "private-message",
      privateToAgent: true,
    }
    const route = "/api/threads/" + threadId + "/messages"
    await call(route, privateMessage)
    await exchange("hidden-answer", "Hidden answer")
    await followUp("Private afterthought")
    // An answer to a private message stays private, whatever it is sent from.
    const hidden = (
      await readThreadMessages(owner, threadId, { location })
    ).messages.find((m) => m.body === "Hidden answer")!
    await say("Hidden thanks", { inReplyTo: hidden.id, expectsReply: false })
    expect(JSON.stringify(await b())).not.toMatch(/Hidden|afterthought/)
    // Unless the composer named the guests: then it is for them too.
    await call(route, {
      body: "Back to everyone",
      idempotencyKey: "back",
      inReplyTo: hidden.id,
      responseIdentityId: null,
      privateToAgent: false,
    })
    expect((await seen()).at(-1)).toBe("Back to everyone")
    expect(JSON.stringify(await change("choices"))).not.toContain("Hidden")
    expect(
      JSON.stringify(
        (await manage({ op: "preview", settings, history: true })).preview
      )
    ).not.toContain("Hidden")
    expect(
      JSON.stringify(await readThreadMessages(owner, threadId, { location }))
    ).toContain("Hidden answer")
    await change("update", { settings, password: "example-correct-secret" })
    expect(await b()).toMatchObject({ join: true, password: true })
    await say("Said before Pat joined")
    await b({ ...joinGuest, password: "incorrect" }, 400)
    expect(
      await b({ ...joinGuest, password: "example-correct-secret" })
    ).toMatchObject({ waiting: true })
    await change("approve")
    expect(
      (await b()).view.posts.some((p: { name: string }) => p.name === "Pat")
    ).toBe(true)
    expect((await seen()).at(-1)).toBe("Said before Pat joined")
    const offline = {
      ...waiting,
      id: crypto.randomUUID(),
      body: "Queued guest question",
    }
    await b(offline)
    await change("send", { ids: [offline.id] })
    // A connector that can't tell a guest from its owner is never handed a
    // guest's message, still gets everything else, and an updated one finds
    // what waited.
    await postThreadMessage(owner, {
      location,
      threadId,
      body: "After the guest",
      idempotencyKey: "after-guest",
      responseIdentityId: id,
    })
    const old = await claimNextDelivery(agent, 0, 2, { turns: true })
    expect(
      old && "turn" in old && old.turn?.messages.map((m) => m.body)
    ).toEqual(["After the guest"])
    expect(await claimNextDelivery(agent, 0, 2, { turns: true })).toBeNull()
    await postThreadMessage(agent, {
      location,
      threadId,
      idempotencyKey: "after-guest-answer",
      body: "Done",
      responseTo: old!.messageId,
      deliveryLeaseId: old!.leaseId,
    })
    const caughtUp = await claimNextDelivery(agent, 0, 2, {
      guestMessages: true,
    })
    expect(
      caughtUp && "message" in caughtUp && caughtUp.message.guestDelivery?.name
    ).toBe("Pat")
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
        expect(saved.browsers).toBeUndefined()
        expect(saved.passwordHash).toBeUndefined()
      }
      // Only what no agent was sent: the thread keeps the rest.
      expect(
        db.query("SELECT length(bytes) AS size FROM guest_files").all()
      ).toEqual([{ size: photo.length }, { size: 0 }])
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
