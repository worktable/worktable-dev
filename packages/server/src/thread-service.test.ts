import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  setSystemTime,
  spyOn,
} from "bun:test"
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises"
import { existsSync, mkdirSync, rmdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { defaultConversationIdentityId } from "@worktable/types"
import { createToken, revokeToken, type TokenIdentity, verifyToken } from "./token-store.ts"
import { setAppDirOverride } from "./app-storage.ts"
import { setWorkspaceRootOverride } from "./workspace.ts"
import {
  writeSpace,
} from "./store.ts"
import { resolveParticipant } from "./participant-store.ts"
import { markPendingItemsReleased, pendingFor, pendingIfReady, pendingList, pendingRevision } from "./pending-list.ts"
import { onCheckIn, PENDING_READ_LIMIT, readPending } from "./pending-read.ts"
import { waitForPending } from "./pending-wait.ts"
import * as deliveryStore from "./thread-delivery-store.ts"
import {
  getThreadActivity,
  nextThreadDeliveryEligibleAt,
} from "./thread-delivery-store.ts"
import {
  acceptDelivery,
  assignResponseRequest,
  claimNextDelivery,
  claimNextThreadDelivery,
  dismissThreadRequests,
  failDelivery,
  withdrawAsk,
  listThreadParticipants,
  listThreadSummaries,
  postThreadMessage,
  progressDelivery,
  readThreadMessage,
  readThreadMessages,
  retryThreadAsk,
  threadAskOpen,
  waitForThreadReply,
} from "./thread-service.ts"
import { renameThreadMember, threadPath } from "./thread-store.ts"
import {
  drainWorkspaceChanges,
  onWorkspaceChange,
} from "./workspace-events.ts"

let workspaceDir: string
let appDir: string

async function waitForFiles(paths: string[]): Promise<void> {
  const deadline = Date.now() + 2_000
  while (paths.some((path) => !existsSync(path)) && Date.now() < deadline) {
    // test-policy: external-readiness-backoff
    await Bun.sleep(5)
  }
  expect(paths.filter((path) => !existsSync(path))).toEqual([])
}

const finn: TokenIdentity = {
  user: "owner",
  workspace: "test",
  scopes: ["threads:*"],
  agent: "claude-code@work",
  principal: {
    id: "local-token:finn-a",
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
    id: "local-token:atlas-a",
    type: "agent",
    displayName: "Atlas",
    authorizedBy: "local:owner",
  },
}

const mara: TokenIdentity = {
  user: "owner",
  workspace: "test",
  scopes: ["threads:*"],
  agent: "codex@elsewhere",
  principal: {
    id: "local-token:mara",
    type: "agent",
    displayName: "Mara",
    authorizedBy: "local:owner",
  },
}

const owner: TokenIdentity = {
  user: "owner",
  workspace: "test",
  scopes: ["*"],
  agent: null,
  principal: {
    id: "local:owner",
    type: "human",
    displayName: "Owner",
  },
}

async function deliveryStatePath(): Promise<string> {
  const directory = join(appDir, "thread-deliveries")
  const [name] = (await readdir(directory)).filter((entry) =>
    entry.endsWith(".json")
  )
  if (!name) throw new Error("Missing thread delivery state")
  return join(directory, name)
}

async function expireDeliveryLease(messageId: string): Promise<void> {
  const path = await deliveryStatePath()
  const file = JSON.parse(await readFile(path, "utf8"))
  const delivery = file.deliveries.find(
    (candidate: { messageId: string }) => candidate.messageId === messageId
  )
  if (!delivery) throw new Error(`Missing delivery ${messageId}`)
  delivery.leaseExpiresAt = new Date(0).toISOString()
  await writeFile(path, `${JSON.stringify(file, null, 2)}\n`, "utf8")
}

beforeEach(async () => {
  workspaceDir = await mkdtemp(join(tmpdir(), "worktable-threads-workspace-"))
  appDir = await mkdtemp(join(tmpdir(), "worktable-threads-app-"))
  setWorkspaceRootOverride(workspaceDir)
  setAppDirOverride(appDir)
  const now = new Date().toISOString()
  await writeSpace({
    type: "worktable.space",
    version: 1,
    id: "connected-agents",
    name: "Connected Agents",
    createdAt: now,
    updatedAt: now,
    createdBy: "test",
    settings: {},
  })
  await resolveParticipant(atlas, {
    name: "Atlas",
    defaultSpaceId: "connected-agents",
  })
  await resolveParticipant(finn, {
    name: "Finn",
    defaultSpaceId: "connected-agents",
  })
})

afterEach(async () => {
  setWorkspaceRootOverride(null)
  setAppDirOverride(null)
  await Promise.all([
    rm(workspaceDir, { recursive: true, force: true }),
    rm(appDir, { recursive: true, force: true }),
  ])
})

describe("thread service", () => {
  it("starts an unaddressed thread, preserves retries and lets others join later", async () => {
    const location = { kind: "worktable" } as const
    const input = {
      location,
      body: "Notes before choosing an agent",
      idempotencyKey: "unaddressed",
      waitSeconds: 25,
    }
    const created = await postThreadMessage(owner, input)
    expect(created).toMatchObject({ createdThread: true, timedOut: false, replies: [] })
    expect(created.activity).toBeUndefined()
    const page = await readThreadMessages(owner, created.threadId, { location })
    expect(page.thread.members.map((member) => member.kind)).toEqual(["human"])
    expect(page.messages[0]!.responseRequest).toBeUndefined()
    expect(page.messages[0]!.notifyIdentityIds).toEqual([])
    expect(await claimNextThreadDelivery(atlas, 0, 2)).toBeNull()

    const followup = { location, threadId: created.threadId, body: "More notes", idempotencyKey: "more" }
    const replied = await postThreadMessage(owner, followup)
    expect((await postThreadMessage(owner, followup)).messageId).toBe(replied.messageId)
    expect(replied.activity).toBeUndefined()

    // Another authorized participant can discover and join an unaddressed thread.
    expect((await listThreadSummaries(atlas, location)).some((thread) => thread.id === created.threadId)).toBe(true)
    await postThreadMessage(atlas, { ...followup, body: "Joining the conversation", idempotencyKey: "joined", notifyIdentityIds: [], responseIdentityId: null })
    expect((await postThreadMessage(owner, input)).messageId).toBe(created.messageId)
    expect((await postThreadMessage(owner, followup)).messageId).toBe(replied.messageId)
    await expect(postThreadMessage(owner, { ...input, body: "Changed notes" })).rejects.toThrow("Idempotency key")
    await expect(postThreadMessage(owner, { ...followup, body: "Changed follow-up" })).rejects.toThrow("Idempotency key")

    // Later addressing keeps the usual response and delivery behavior.
    const ask = { ...followup, body: "Now please help", idempotencyKey: "ask", waitSeconds: 0 }
    const addressed = await postThreadMessage(owner, ask)
    expect(addressed.activity?.state).toBe("queued")
    await postThreadMessage(mara, { ...followup, body: "Joining too", idempotencyKey: "joined-mara", notifyIdentityIds: [], responseIdentityId: null })
    expect((await postThreadMessage(owner, followup)).messageId).toBe(replied.messageId)
    expect((await postThreadMessage(owner, ask)).messageId).toBe(addressed.messageId)
    // Naming nobody in a thread of three is a message to the room: saved,
    // asking no one.
    const toRoom = await postThreadMessage(owner, { ...ask, idempotencyKey: "room" })
    expect(toRoom.activity).toBeUndefined()
    const roomMessage = (await readThreadMessages(owner, created.threadId)).messages.find((message) => message.id === toRoom.messageId)
    expect(roomMessage?.responseRequest).toBeUndefined()
  })

  it("lets anyone talk to the room, and asks each member a person @mentions", async () => {
    const kickoff = await postThreadMessage(owner, {
      to: "Atlas",
      body: "Kick-off for the launch.",
      idempotencyKey: "room-kickoff",
    })
    const where = { location: kickoff.location, threadId: kickoff.threadId }
    // Finn joins by talking to the room: three members now.
    await postThreadMessage(finn, {
      ...where,
      body: "Joining.",
      idempotencyKey: "room-finn-joins",
      notifyIdentityIds: [],
      responseIdentityId: null,
    })
    const first = (await claimNextThreadDelivery(atlas, 0, 2))!
    await postThreadMessage(atlas, {
      ...where,
      body: "On it.",
      idempotencyKey: "room-atlas-answers",
      responseTo: kickoff.messageId,
      deliveryLeaseId: first.leaseId,
      notifyIdentityIds: [],
      responseIdentityId: null,
    })

    // An agent's message naming nobody, as a runtime's own recovery post is:
    // saved for the room, asking no one.
    const recovery = await postThreadMessage(atlas, {
      ...where,
      body: "I'm continuing your interrupted request now.",
      idempotencyKey: "room-atlas-recovery",
    })
    expect(recovery.activity).toBeUndefined()

    // A person's @Name asks each member it names. Retried, it is the same
    // message, and a read shows the thread without the server's own record
    // of whom mentions asked.
    const mentions = {
      ...where,
      body: "@Atlas and @Finn, which room is the demo in?",
      idempotencyKey: "room-mentions",
    }
    const asked = await postThreadMessage(owner, mentions)
    expect((await postThreadMessage(owner, mentions)).messageId).toBe(asked.messageId)
    expect((await readThreadMessages(owner, kickoff.threadId)).thread).not.toHaveProperty("mentionAsks")
    const atlasTurn = (await claimNextThreadDelivery(atlas, 0, 2))!
    const finnTurn = (await claimNextThreadDelivery(finn, 0, 2))!
    expect([atlasTurn.messageId, finnTurn.messageId]).toEqual([
      asked.messageId,
      asked.messageId,
    ])
    // An agent's @mention only tells, and a message that answers nothing
    // leaves the agent's own ask waiting.
    await postThreadMessage(atlas, {
      ...where,
      body: "@Finn, you know the rooms best.",
      idempotencyKey: "room-atlas-mentions",
      notifyIdentityIds: [finnTurn.identityId],
      responseIdentityId: null,
    })
    expect(await claimNextThreadDelivery(finn, 0, 2)).toBeNull()
    const atlasAsk = { ...where, messageId: asked.messageId, identityId: atlasTurn.identityId }
    expect(await threadAskOpen(atlasAsk)).toBe(true)
    // Finn answers with responseTo: Finn's ask closes, Atlas's still waits.
    const answer = {
      ...where,
      body: "Cedar.",
      idempotencyKey: "room-finn-answers",
      responseTo: asked.messageId,
      deliveryLeaseId: finnTurn.leaseId,
    }
    const answered = await postThreadMessage(finn, answer)
    expect((await postThreadMessage(finn, answer)).messageId).toBe(answered.messageId)
    const waited = await waitForThreadReply(owner, {
      ...where,
      after: 0,
      messageId: asked.messageId,
      waitSeconds: 0,
    })
    expect(waited.messages.map((message) => message.id)).toEqual([answered.messageId])
    const activities = (await readThreadMessages(owner, kickoff.threadId)).activities
    const askedOf = (identityId: string) =>
      activities.find(
        (activity) =>
          activity.messageId === asked.messageId && activity.identityId === identityId
      )?.state
    expect(askedOf(finnTurn.identityId)).toBe("replied")
    expect(askedOf(atlasTurn.identityId)).toBe("queued")

    // Assigned to Atlas as well, one answer settles both.
    await assignResponseRequest(owner, { ...where, messageId: asked.messageId, identityId: atlasTurn.identityId })
    await postThreadMessage(atlas, {
      ...where,
      body: "Room 4.",
      idempotencyKey: "room-atlas-answers-mention",
      responseTo: asked.messageId,
    })
    expect(await threadAskOpen(atlasAsk)).toBe(false)

    // Named and mentioned at once, a retry is the same message.
    const review = { ...where, to: "Atlas", body: "@Atlas, please review.", idempotencyKey: "room-review" }
    expect((await postThreadMessage(owner, review)).messageId).toBe(
      (await postThreadMessage(owner, review)).messageId
    )

    // Renamed since, a body-only mention's retry is the same message; one
    // whose own fields changed is not.
    const slides = { ...where, body: "@Atlas, the slides?", idempotencyKey: "room-slides", responseIdentityId: null }
    const slidesPosted = await postThreadMessage(owner, slides)
    await renameThreadMember((await resolveParticipant(atlas)).participant.id, "Atlas Prime")
    expect((await postThreadMessage(owner, slides)).messageId).toBe(slidesPosted.messageId)
    await expect(
      postThreadMessage(owner, { ...slides, notifyIdentityIds: [finnTurn.identityId] })
    ).rejects.toThrow("Idempotency key")

    // Done lets go of a mention.
    const booking = await postThreadMessage(owner, { ...where, body: "@Atlas Prime, book it too.", idempotencyKey: "room-book" })
    const bookingAsk = { ...where, messageId: booking.messageId, identityId: atlasTurn.identityId }
    expect(await threadAskOpen(bookingAsk)).toBe(true)
    await dismissThreadRequests(atlas, where)
    expect(await threadAskOpen(bookingAsk)).toBe(false)
  })

  it("only tells an agent a person @mentions if it can't reply there", async () => {
    // An agent whose credential may read threads but not write in them.
    const credential = await createToken({ scopes: ["threads:read"], agent: "claude-code@reader" })
    const reader = (await verifyToken(credential.token))!
    const { participant } = await resolveParticipant(reader, { name: "Reader" })
    const kickoff = await postThreadMessage(owner, {
      to: "Atlas",
      body: "Kick-off.",
      idempotencyKey: "reader-kickoff",
    })
    const where = { location: kickoff.location, threadId: kickoff.threadId }
    await postThreadMessage(reader, {
      ...where,
      body: "Following along.",
      idempotencyKey: "reader-joins",
      notifyIdentityIds: [],
      responseIdentityId: null,
    })
    const asked = await postThreadMessage(owner, {
      ...where,
      body: "@Reader, have a look.",
      idempotencyKey: "reader-mention",
    })
    expect(
      await threadAskOpen({
        ...where,
        messageId: asked.messageId,
        identityId: defaultConversationIdentityId(participant.id),
      })
    ).toBe(false)
  })

  it("keeps Worktable deliveries from legacy adapters until they opt into V2 locations", async () => {
    const posted = await postThreadMessage(finn, {
      location: { kind: "worktable" },
      to: "Atlas",
      body: "This needs a location-aware adapter.",
      idempotencyKey: "legacy-root-gate",
      waitSeconds: 0,
    })
    expect(posted.location).toEqual({ kind: "worktable" })
    const spacePosted = await postThreadMessage(finn, {
      location: { kind: "space", spaceId: "connected-agents" },
      to: "Atlas",
      body: "Legacy adapters can still receive this Space delivery.",
      idempotencyKey: "legacy-space-delivery",
      waitSeconds: 0,
    })
    expect(await claimNextThreadDelivery(atlas, 0)).toMatchObject({
      messageId: spacePosted.messageId,
      location: { kind: "space", spaceId: "connected-agents" },
    })

    await resolveParticipant(atlas, { threadLocationVersion: 2 })
    expect(await claimNextThreadDelivery(atlas, 0)).toMatchObject({
      messageId: posted.messageId,
      location: { kind: "worktable" },
    })
  })

  it("persists a Finn-to-Atlas thread and continues it through delivery", async () => {
    const first = await postThreadMessage(finn, {
      to: "Atlas",
      body: "Research the connector shape.",
      idempotencyKey: "finn-first",
    })
    expect(first.createdThread).toBe(true)
    expect(first.activity?.state).toBe("queued")

    const claim = await claimNextThreadDelivery(atlas, 0)
    expect(claim?.message.body).toBe("Research the connector shape.")
    // A Worktable with one person says so: everyone it lists is that person,
    // under whichever credential they post, or one of their agents.
    expect(claim?.connectedBy).toEqual({
      onePerson: true,
      recipient: null,
      author: null,
    })
    await acceptDelivery(atlas, claim!.messageId, claim!.leaseId)
    const progress = await progressDelivery(atlas, {
      messageId: claim!.messageId,
      leaseId: claim!.leaseId,
      phase: "receiving",
      receivedCharacters: 42,
    })
    expect(progress.state).toBe("receiving")
    expect(progress.receivedCharacters).toBe(42)

    const reply = await postThreadMessage(atlas, {
      threadId: first.threadId,
      body: "The channel plugin is the clean seam.",
      idempotencyKey: "atlas-first",
      inReplyTo: first.messageId,
      responseTo: first.messageId,
      expectsReply: false,
    })
    expect(reply.threadId).toBe(first.threadId)

    const read = await readThreadMessages(finn, first.threadId)
    expect(read.messages.map((message) => message.body)).toEqual([
      "Research the connector shape.",
      "The channel plugin is the clean seam.",
    ])
    expect(read.activities).toHaveLength(1)
    expect(read.activities[0]).toMatchObject({
      messageId: first.messageId,
      state: "replied",
      attempts: 1,
    })
    expect(read.activity?.state).toBe("replied")

    const onDisk = JSON.parse(
      await readFile(threadPath("connected-agents", first.threadId), "utf8")
    )
    expect(onDisk.type).toBe("worktable.thread")
    expect(onDisk.messages).toHaveLength(2)
  })

  it("preserves an idempotent reply retry after upgrading a legacy thread", async () => {
    const finnParticipant = (await resolveParticipant(finn)).participant
    const atlasParticipant = (await resolveParticipant(atlas)).participant
    const threadId = "thr_legacy_retry"
    const sourceId = "msg_legacy_source"
    const replyId = "msg_legacy_reply"
    const createdAt = "2026-08-01T10:00:00.000Z"
    const path = threadPath({ kind: "worktable" }, threadId)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(
      path,
      `${JSON.stringify(
        {
          type: "worktable.thread",
          version: 2,
          id: threadId,
          location: { kind: "worktable" },
          title: "Legacy retry",
          participants: [finnParticipant, atlasParticipant],
          revision: 2,
          messages: [
            {
              id: sourceId,
              sequence: 1,
              authorId: finnParticipant.id,
              recipientIds: [atlasParticipant.id],
              body: "Please answer this once.",
              expectsReply: true,
              idempotencyKey: "legacy-source",
              createdAt,
            },
            {
              id: replyId,
              sequence: 2,
              authorId: atlasParticipant.id,
              recipientIds: [finnParticipant.id],
              body: "This answer was already committed.",
              inReplyTo: sourceId,
              expectsReply: false,
              idempotencyKey: "legacy-reply",
              createdAt: "2026-08-01T10:01:00.000Z",
            },
          ],
          createdAt,
          updatedAt: "2026-08-01T10:01:00.000Z",
        },
        null,
        2
      )}\n`,
      "utf8"
    )

    const retry = await postThreadMessage(atlas, {
      location: { kind: "worktable" },
      threadId,
      to: finnParticipant.id,
      body: "This answer was already committed.",
      inReplyTo: sourceId,
      expectsReply: false,
      idempotencyKey: "legacy-reply",
      waitSeconds: 0,
    })

    expect(retry).toMatchObject({
      threadId,
      messageId: replyId,
      createdThread: false,
    })
  })

  it("replays a committed create after its recipient credential disconnects", async () => {
    const credential = await createToken({
      scopes: ["threads:*"],
      agent: atlas.agent,
    })
    const input = {
      to: "Atlas",
      body: "The first response may be lost.",
      idempotencyKey: "disconnected-recipient-retry",
      waitSeconds: 0,
    }
    const first = await postThreadMessage(finn, input)
    await revokeToken(credential.metadata.id)
    expect(
      (await listThreadParticipants(finn)).some(
        (participant) => participant.name === "Atlas"
      )
    ).toBe(false)

    const retry = await postThreadMessage(finn, input)
    expect(retry).toMatchObject({
      threadId: first.threadId,
      messageId: first.messageId,
      createdThread: false,
    })
    await expect(
      postThreadMessage(finn, { ...input, body: "Different intent" })
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" })
  })

  it("names a thread from the first reply that brings a title, and keeps that name", async () => {
    const first = await postThreadMessage(owner, {
      to: "Atlas",
      body: "Can you look at the failing login page",
      idempotencyKey: "reply-topic",
    })
    const claimed = await claimNextThreadDelivery(atlas, 0, 2)
    expect(claimed).toMatchObject({ messageId: first.messageId, titleChosen: false })
    const reply = {
      location: first.location,
      threadId: first.threadId,
      inReplyTo: first.messageId,
      responseTo: first.messageId,
      deliveryLeaseId: claimed!.leaseId,
      body: "The session cookie expires too early.",
      title: "Login page failures",
      idempotencyKey: "reply-topic-answer",
    }
    await postThreadMessage(atlas, reply)
    // A retried reply is the same message, whatever title it brings.
    await postThreadMessage(atlas, { ...reply, title: "Another topic" })
    await postThreadMessage(owner, {
      location: first.location,
      threadId: first.threadId,
      body: "Thanks, what next?",
      idempotencyKey: "reply-topic-follow-up",
    })
    expect(await claimNextThreadDelivery(atlas, 0, 2)).toMatchObject({ titleChosen: true })
    await postThreadMessage(atlas, {
      location: first.location,
      threadId: first.threadId,
      body: "Lengthen the session.",
      title: "A later topic",
      idempotencyKey: "reply-topic-second",
    })
    const read = await readThreadMessages(owner, first.threadId, { location: first.location })
    expect(read.thread.title).toBe("Login page failures")
    expect(read.messages).toHaveLength(4)
  })

  it("serializes portable thread appends across Worktable processes", async () => {
    const first = await postThreadMessage(finn, {
      to: "Atlas",
      body: "Start across processes",
      idempotencyKey: "cross-process-append-start",
    })
    const thread = (await readThreadMessages(finn, first.threadId)).thread
    const author = thread.members.find(
      (participant) => participant.name === "Finn"
    )!
    const recipient = thread.members.find(
      (participant) => participant.name === "Atlas"
    )!
    const lockRoot = join(appDir, "thread-locks")
    const cacheDirs = await readdir(lockRoot)
    expect(cacheDirs).toHaveLength(1)
    const lockDir = join(
      lockRoot,
      cacheDirs[0]!,
      "connected-agents",
      `${first.threadId}.lock`
    )
    mkdirSync(lockDir, { recursive: true })

    const moduleUrl = new URL("./thread-store.ts", import.meta.url).href
    const spawnAppend = (body: string, idempotencyKey: string) => {
      const readyPath = join(appDir, `${idempotencyKey}.ready`)
      const source = `
        import { writeFileSync } from "node:fs";
        import { appendThreadMessage } from ${JSON.stringify(moduleUrl)};
        writeFileSync(process.env.READY_PATH, "ready");
        const result = await appendThreadMessage(
          "connected-agents",
          ${JSON.stringify(first.threadId)},
          {
            author: ${JSON.stringify(author)},
            recipient: ${JSON.stringify(recipient)},
            body: ${JSON.stringify(body)},
            idempotencyKey: ${JSON.stringify(idempotencyKey)},
            expectsReply: true
          }
        );
        console.log(result.message.id);
      `
      return {
        readyPath,
        child: Bun.spawn({
          cmd: [process.execPath, "-e", source],
          cwd: process.cwd(),
          env: {
            ...process.env,
            WORKTABLE_APP_DIR: appDir,
            WORKTABLE_WORKSPACE: workspaceDir,
            READY_PATH: readyPath,
          },
          stdout: "pipe",
          stderr: "pipe",
        }),
      }
    }
    const spawnedAppenders = [
      spawnAppend("Append from process A", "cross-process-append-a"),
      spawnAppend("Append from process B", "cross-process-append-b"),
    ]
    const appenders = spawnedAppenders.map(({ child }) => child)
    let exited = 0
    for (const appender of appenders) {
      void appender.exited.then(() => {
        exited += 1
      })
    }

    try {
      await waitForFiles(spawnedAppenders.map(({ readyPath }) => readyPath))
      expect(exited).toBe(0)
    } finally {
      if (existsSync(lockDir)) rmdirSync(lockDir)
    }

    expect(
      await Promise.all(appenders.map((appender) => appender.exited))
    ).toEqual([0, 0])
    expect(
      await Promise.all(
        appenders.map((appender) => new Response(appender.stderr).text())
      )
    ).toEqual(["", ""])
    const updated = (await readThreadMessages(finn, first.threadId)).thread
    expect(updated.messages.map((message) => message.sequence)).toEqual([
      1, 2, 3,
    ])
    expect(
      updated.messages
        .slice(1)
        .map((message) => message.body)
        .sort()
    ).toEqual(["Append from process A", "Append from process B"])
  })

  it("keeps copied thread and message IDs isolated across Spaces", async () => {
    const first = await postThreadMessage(finn, {
      to: "Atlas",
      body: "Portable thread copied across Spaces.",
      idempotencyKey: "cross-space-delivery-identity",
    })
    const now = new Date().toISOString()
    await writeSpace({
      type: "worktable.space",
      version: 1,
      id: "second-space",
      name: "Second Space",
      createdAt: now,
      updatedAt: now,
      createdBy: "test",
      settings: {},
    })
    const sourcePath = threadPath("connected-agents", first.threadId)
    const copied = JSON.parse(await readFile(sourcePath, "utf8"))
    if (copied.version === 1) {
      copied.spaceId = "second-space"
    } else {
      copied.location = { kind: "space", spaceId: "second-space" }
    }
    // Directories that are not Spaces are not locations, even with a copy of
    // the thread inside.
    for (const directory of [".staging", "prepared-space"]) {
      const threads = join(workspaceDir, "spaces", directory, "threads")
      await mkdir(threads, { recursive: true })
      await writeFile(join(threads, `${first.threadId}.json`), "{}", "utf8")
    }
    expect(
      (await readThreadMessages(finn, first.threadId)).thread.location
    ).toEqual({ kind: "space", spaceId: "connected-agents" })
    const copiedPath = threadPath("second-space", first.threadId)
    await mkdir(dirname(copiedPath), { recursive: true })
    await writeFile(copiedPath, `${JSON.stringify(copied, null, 2)}\n`, "utf8")

    await listThreadSummaries(atlas, "second-space")
    expect(
      await getThreadActivity(
        "connected-agents",
        first.threadId,
        first.messageId
      )
    ).toMatchObject({ state: "queued" })
    expect(
      await getThreadActivity("second-space", first.threadId, first.messageId)
    ).toMatchObject({ state: "queued" })

    const claims = [
      await claimNextThreadDelivery(atlas, 0),
      await claimNextThreadDelivery(atlas, 0),
    ]
    expect(claims.map((claim) => claim?.spaceId).sort()).toEqual([
      "connected-agents",
      "second-space",
    ])
    expect(claims.every((claim) => claim?.threadId === first.threadId)).toBe(
      true
    )
    expect(claims.every((claim) => claim?.messageId === first.messageId)).toBe(
      true
    )
    await expect(
      readThreadMessages(finn, first.threadId)
    ).rejects.toMatchObject({
      code: "AMBIGUOUS_THREAD_LOCATION",
    })
    expect(
      (
        await readThreadMessages(finn, first.threadId, {
          spaceId: "second-space",
        })
      ).thread
    ).toMatchObject({
      location: { kind: "space", spaceId: "second-space" },
    })
  })

  it("assigns an existing message to one identity and retires it when unassigned", async () => {
    const created = await postThreadMessage(finn, {
      to: "Atlas",
      body: "This can be assigned after it is sent.",
      idempotencyKey: "assign-existing-message",
      responseIdentityId: null,
      waitSeconds: 0,
    })
    const atlasIdentityId = defaultConversationIdentityId(
      (await resolveParticipant(atlas)).participant.id
    )

    const assigned = await assignResponseRequest(finn, {
      location: created.location,
      threadId: created.threadId,
      messageId: created.messageId,
      identityId: atlasIdentityId,
    })
    expect(assigned.messages[0]?.responseRequest).toEqual({
      identityId: atlasIdentityId,
      status: "open",
    })
    expect((await claimNextThreadDelivery(atlas, 0, 2))?.identityId).toBe(
      atlasIdentityId
    )

    const unassigned = await assignResponseRequest(finn, {
      location: created.location,
      threadId: created.threadId,
      messageId: created.messageId,
      identityId: null,
    })
    expect(unassigned.messages[0]?.responseRequest).toBeUndefined()
    expect(
      await getThreadActivity(
        created.location,
        created.threadId,
        created.messageId,
        atlasIdentityId
      )
    ).toMatchObject({ state: "failed", error: { code: "DELIVERY_RETIRED" } })
    const summary = (await listThreadSummaries(finn, created.location)).find(
      (thread) => thread.id === created.threadId
    )
    expect(summary).toBeDefined()
    expect(summary?.activity).toBeUndefined()
  })

  it("keeps waiting when the caller posts another message before the reply", async () => {
    const first = await postThreadMessage(finn, {
      to: "Atlas",
      body: "Wait for Atlas specifically.",
      idempotencyKey: "wait-other-participant",
    })
    const waiting = waitForThreadReply(finn, {
      threadId: first.threadId,
      after: first.cursor,
      messageId: first.messageId,
      waitSeconds: 2,
    })
    await postThreadMessage(finn, {
      threadId: first.threadId,
      body: "One more detail from Finn.",
      idempotencyKey: "wait-own-follow-up",
      waitSeconds: 0,
    })
    await postThreadMessage(atlas, {
      threadId: first.threadId,
      body: "Atlas has the answer.",
      idempotencyKey: "wait-other-reply",
      inReplyTo: first.messageId,
      responseTo: first.messageId,
      expectsReply: false,
    })

    const result = await waiting
    expect(result.timedOut).toBe(false)
    expect(result.messages.map((message) => message.body)).toEqual([
      "Atlas has the answer.",
    ])
    expect(result.cursor).toBe(result.messages.at(-1)!.sequence)
    expect(
      (
        await readThreadMessages(finn, first.threadId, {
          after: result.cursor,
        })
      ).messages
    ).toEqual([])

    const ownFollowUp = await postThreadMessage(finn, {
      threadId: first.threadId,
      body: "A concurrent update from Finn.",
      idempotencyKey: "wait-unscoped-own-follow-up",
      responseIdentityId: null,
      waitSeconds: 0,
    })
    const unscoped = await waitForThreadReply(finn, {
      threadId: first.threadId,
      after: result.cursor,
      waitSeconds: 0,
    })
    expect(unscoped.timedOut).toBe(true)
    expect(unscoped.messages).toEqual([])
    expect(unscoped.cursor).toBe(ownFollowUp.cursor)
  })

  it("waits for the addressed participant in a portable group thread", async () => {
    const first = await postThreadMessage(finn, {
      to: "Atlas",
      body: "Atlas should answer this.",
      idempotencyKey: "group-recipient-start",
    })
    const maraBinding = await resolveParticipant(mara, {
      name: "Mara",
      defaultSpaceId: "connected-agents",
    })
    const path = threadPath("connected-agents", first.threadId)
    const portable = JSON.parse(await readFile(path, "utf8"))
    const now = new Date().toISOString()
    portable.members.push({
      ...maraBinding.participant,
      status: "active",
      addedAt: now,
    })
    portable.identities.push({
      id: `idt_${maraBinding.participant.id.slice(4)}`,
      memberId: maraBinding.participant.id,
      name: maraBinding.participant.name,
      default: true,
      status: "active",
      createdAt: now,
      updatedAt: now,
    })
    portable.revision += 1
    await writeFile(path, `${JSON.stringify(portable, null, 2)}\n`, "utf8")

    await postThreadMessage(mara, {
      threadId: first.threadId,
      to: "Finn",
      body: "Mara commented first.",
      idempotencyKey: "group-recipient-mara",
      inReplyTo: first.messageId,
      expectsReply: false,
    })
    const beforeAtlas = await waitForThreadReply(finn, {
      threadId: first.threadId,
      after: first.cursor,
      messageId: first.messageId,
      waitSeconds: 0,
    })
    expect(beforeAtlas.timedOut).toBe(true)
    expect(beforeAtlas.messages).toEqual([])

    // Answered with responseTo alone, as worktable_pending says: in a thread
    // of three it is for the room, and asks nobody back.
    await postThreadMessage(atlas, {
      threadId: first.threadId,
      body: "Atlas supplied the addressed answer.",
      idempotencyKey: "group-recipient-atlas",
      responseTo: first.messageId,
    })
    const afterAtlas = await waitForThreadReply(finn, {
      threadId: first.threadId,
      after: first.cursor,
      messageId: first.messageId,
      waitSeconds: 0,
    })
    expect(afterAtlas.timedOut).toBe(false)
    expect(afterAtlas.messages.map((message) => message.body)).toEqual([
      "Atlas supplied the addressed answer.",
    ])
    expect(afterAtlas.cursor).toBe(first.cursor)
    expect(
      (
        await readThreadMessages(finn, first.threadId, {
          after: afterAtlas.cursor,
        })
      ).messages.map((message) => message.body)
    ).toEqual(["Mara commented first.", "Atlas supplied the addressed answer."])
  })

  it("keeps a participant stable when its credential principal rotates", async () => {
    const original = await resolveParticipant(finn)
    const rotated = await resolveParticipant({
      ...finn,
      principal: { ...finn.principal, id: "local-token:finn-b" },
    })
    expect(rotated.participant.id).toBe(original.participant.id)
  })

  it("fails closed when portable participant recovery cannot scan every thread", async () => {
    const first = await postThreadMessage(finn, {
      to: "Atlas",
      body: "Keep this identity recoverable.",
      idempotencyKey: "portable-participant-incomplete",
    })
    const original = await resolveParticipant(atlas)
    const path = threadPath("connected-agents", first.threadId)
    const portable = await readFile(path, "utf8")
    const replacementAppDir = await mkdtemp(
      join(tmpdir(), "worktable-threads-incomplete-participant-app-")
    )
    try {
      setAppDirOverride(replacementAppDir)
      await writeFile(path, '{"type":', "utf8")
      await expect(
        resolveParticipant(atlas, {
          name: "Atlas",
          defaultSpaceId: "connected-agents",
        })
      ).rejects.toMatchObject({ code: "THREAD_STORE_INCOMPLETE" })

      await writeFile(path, portable, "utf8")
      const recovered = await resolveParticipant(atlas, {
        name: "Atlas",
        defaultSpaceId: "connected-agents",
      })
      expect(recovered.participant.id).toBe(original.participant.id)
    } finally {
      await writeFile(path, portable, "utf8")
      setAppDirOverride(appDir)
      await rm(replacementAppDir, { recursive: true, force: true })
    }
  })

  it("does not merge distinct authenticated agents that share a display name", async () => {
    const firstSignedInAgent: TokenIdentity = {
      ...finn,
      agent: "client-one",
      principal: {
        ...finn.principal,
        id: "oauth:client-one:subject-one",
        displayName: "Connected agent",
      },
    }
    const secondSignedInAgent: TokenIdentity = {
      ...finn,
      agent: "client-two",
      principal: {
        ...finn.principal,
        id: "oauth:client-two:subject-two",
        displayName: "Connected agent",
      },
    }
    const firstBinding = await resolveParticipant(firstSignedInAgent, {
      defaultSpaceId: "connected-agents",
    })
    const secondBinding = await resolveParticipant(secondSignedInAgent, {
      defaultSpaceId: "connected-agents",
    })
    expect(secondBinding.participant.id).not.toBe(firstBinding.participant.id)
    const sameNameThread = await postThreadMessage(firstSignedInAgent, {
      to: secondBinding.participant.id,
      body: "Two distinct agents with one display name can still collaborate.",
      idempotencyKey: "same-display-name-thread",
    })
    expect(
      (
        await readThreadMessages(firstSignedInAgent, sameNameThread.threadId)
      ).thread.identities.map((identity) => identity.name)
    ).toEqual(["Connected agent", "Connected agent (2)"])
    const thread = await postThreadMessage(firstSignedInAgent, {
      to: "Atlas",
      body: "Only the first delegated agent owns this thread.",
      idempotencyKey: "same-display-name-owner",
    })
    await postThreadMessage(atlas, {
      threadId: thread.threadId,
      body: "@Connected agent (2), join this thread as the other same-named agent.",
      idempotencyKey: "same-display-name-add-member",
      notifyIdentityIds: [
        defaultConversationIdentityId(secondBinding.participant.id),
      ],
      responseIdentityId: null,
    })
    const expanded = (
      await readThreadMessages(firstSignedInAgent, thread.threadId)
    ).thread
    expect(expanded.identities.map((identity) => identity.name)).toEqual([
      "Connected agent",
      "Atlas",
      "Connected agent (2)",
    ])

    const replacementAppDir = await mkdtemp(
      join(tmpdir(), "worktable-threads-same-name-app-")
    )
    try {
      setAppDirOverride(replacementAppDir)
      const secondRecovered = await resolveParticipant(secondSignedInAgent)
      const firstRecovered = await resolveParticipant(firstSignedInAgent)
      expect(secondRecovered.participant.id).not.toBe(
        firstRecovered.participant.id
      )
      expect(firstRecovered.participant.id).toBe(firstBinding.participant.id)
      expect(
        (await readThreadMessages(secondSignedInAgent, thread.threadId)).thread.id
      ).toBe(thread.threadId)
      expect(
        (await readThreadMessages(firstSignedInAgent, thread.threadId)).thread.id
      ).toBe(thread.threadId)
    } finally {
      setAppDirOverride(appDir)
      await rm(replacementAppDir, { recursive: true, force: true })
    }
  })

  it("rebuilds missing machine-local delivery state from portable messages", async () => {
    const first = await postThreadMessage(finn, {
      to: "Atlas",
      body: "Recover this delivery after app data is lost.",
      idempotencyKey: "portable-delivery",
    })
    const replacementAppDir = await mkdtemp(
      join(tmpdir(), "worktable-threads-replacement-delivery-app-")
    )
    try {
      setAppDirOverride(replacementAppDir)
      const recovered = await claimNextThreadDelivery(atlas, 0)
      expect(recovered).toMatchObject({
        messageId: first.messageId,
        threadId: first.threadId,
        attempt: 1,
      })
    } finally {
      setAppDirOverride(appDir)
      await rm(replacementAppDir, { recursive: true, force: true })
    }
  })

  it("does not redeliver a portably replied message after app data is lost", async () => {
    const first = await postThreadMessage(finn, {
      to: "Atlas",
      body: "Remember that this was answered.",
      idempotencyKey: "portable-replied-delivery",
    })
    await postThreadMessage(atlas, {
      threadId: first.threadId,
      body: "This durable reply is the recovery proof.",
      idempotencyKey: "portable-replied-response",
      inReplyTo: first.messageId,
      responseTo: first.messageId,
      expectsReply: false,
    })
    const replacementAppDir = await mkdtemp(
      join(tmpdir(), "worktable-threads-replied-delivery-app-")
    )
    try {
      setAppDirOverride(replacementAppDir)
      expect(await claimNextThreadDelivery(atlas, 0)).toBeNull()
      expect(
        await getThreadActivity(
          "connected-agents",
          first.threadId,
          first.messageId
        )
      ).toMatchObject({
        state: "replied",
        attempts: 0,
      })
    } finally {
      setAppDirOverride(appDir)
      await rm(replacementAppDir, { recursive: true, force: true })
    }
  })

  it("lets a request to an agent lapse with its archived thread and keeps a person's", async () => {
    const ownerId = (await resolveParticipant(owner)).participant.id
    const atlasId = (await resolveParticipant(atlas)).participant.id
    // Both were asked nine days ago and nothing has been said since.
    setSystemTime(new Date(Date.now() - 9 * 86_400_000))
    let toAgent: Awaited<ReturnType<typeof postThreadMessage>>
    let toPerson: Awaited<ReturnType<typeof postThreadMessage>>
    try {
      toAgent = await postThreadMessage(finn, {
        to: "Atlas",
        body: "Can you look into this when you are next around?",
        idempotencyKey: "lapse-agent",
      })
      toPerson = await postThreadMessage(atlas, {
        to: ownerId,
        body: "Which of these should I go with?",
        idempotencyKey: "lapse-person",
      })
    } finally {
      setSystemTime()
    }
    const waitingOn = async (participantId: string) =>
      (await pendingFor(participantId)).map((entry) => entry.scope.threadId)

    expect(await waitingOn(atlasId)).toEqual([])
    expect(pendingIfReady(atlasId)).toEqual([])
    expect(await waitingOn(ownerId)).toEqual([toPerson.threadId])
    const seenByAtlas = await pendingRevision(atlasId)
    const archived = await listThreadSummaries(
      owner,
      undefined,
      undefined,
      undefined,
      "only"
    )
    expect(
      Object.fromEntries(
        archived.map((thread) => [thread.id, thread.activity?.state])
      )
    ).toEqual({
      [toAgent.threadId]: undefined,
      [toPerson.threadId]: "queued",
    })

    // A new message brings the thread back, and the request with it.
    await postThreadMessage(finn, {
      threadId: toAgent.threadId,
      body: "This is still needed.",
      idempotencyKey: "lapse-revive",
      expectsReply: false,
    })
    const revived = await pendingFor(atlasId)
    expect(revived.map((entry) => entry.scope.threadId)).toEqual([
      toAgent.threadId,
    ])
    // It arrives as new, so an agent waiting on later revisions is told.
    expect(revived[0]!.revision).toBeGreaterThan(seenByAtlas)
  })

  it("rejects thread creation for a Space that does not exist", async () => {
    await expect(
      postThreadMessage(finn, {
        spaceId: "missing-space",
        to: "Atlas",
        body: "Do not orphan this thread.",
        idempotencyKey: "missing-space",
      })
    ).rejects.toMatchObject({ code: "THREAD_SPACE_MISMATCH" })
    expect(
      existsSync(join(workspaceDir, "spaces", "missing-space"))
    ).toBeFalse()
  })

  it("isolates delivery claims and propagates a terminal failure", async () => {
    const first = await postThreadMessage(finn, {
      to: "Atlas",
      body: "Only Atlas can claim this.",
      idempotencyKey: "isolated-claim",
    })
    expect(await claimNextThreadDelivery(finn, 0)).toBeNull()

    const claim = await claimNextThreadDelivery(atlas, 0)
    expect(claim?.messageId).toBe(first.messageId)
    await expect(
      acceptDelivery(finn, claim!.messageId, claim!.leaseId)
    ).rejects.toMatchObject({ code: "LEASE_LOST" })

    const failed = await failDelivery(atlas, {
      messageId: claim!.messageId,
      leaseId: claim!.leaseId,
      retryable: false,
      code: "AGENT_UNAVAILABLE",
      message: "Atlas is unavailable.",
    })
    expect(failed).toMatchObject({
      state: "failed",
      error: {
        code: "AGENT_UNAVAILABLE",
        retryable: false,
      },
    })

    const waited = await waitForThreadReply(finn, {
      threadId: first.threadId,
      after: first.cursor,
      messageId: first.messageId,
      activityRevision: first.activity!.revision,
      waitSeconds: 1,
    })
    expect(waited.timedOut).toBe(false)
    expect(waited.activity?.state).toBe("failed")
  })

  it("keeps same-thread deliveries ordered while another thread proceeds", async () => {
    const first = await postThreadMessage(finn, {
      to: "Atlas",
      body: "First turn in the shared session.",
      idempotencyKey: "ordered-thread-first",
    })
    const followUp = await postThreadMessage(finn, {
      threadId: first.threadId,
      body: "Second turn must wait for the first.",
      idempotencyKey: "ordered-thread-second",
    })
    const firstClaim = await claimNextThreadDelivery(atlas, 0)
    expect(firstClaim?.messageId).toBe(first.messageId)
    const atlasParticipant = (await resolveParticipant(atlas)).participant
    expect(
      await nextThreadDeliveryEligibleAt(atlasParticipant.id)
    ).toBeGreaterThan(Date.now() + 50_000)

    const independent = await postThreadMessage(finn, {
      to: "Atlas",
      body: "This other thread can run concurrently.",
      idempotencyKey: "ordered-thread-independent",
    })
    const concurrentClaim = await claimNextThreadDelivery(atlas, 0)
    expect(concurrentClaim?.messageId).toBe(independent.messageId)
    expect(concurrentClaim?.threadId).not.toBe(first.threadId)

    await postThreadMessage(atlas, {
      threadId: first.threadId,
      body: "First turn complete.",
      idempotencyKey: "ordered-thread-first-reply",
      inReplyTo: first.messageId,
      responseTo: first.messageId,
      expectsReply: false,
    })
    const followUpClaim = await claimNextThreadDelivery(atlas, 0)
    expect(followUpClaim?.messageId).toBe(followUp.messageId)
  })

  it("hands a message said during a turn in the next turn, only to a runtime that takes turns", async () => {
    const turns = { turns: true }
    const say = (threadId: string, body: string) =>
      postThreadMessage(finn, {
        threadId,
        body,
        idempotencyKey: `turn-${body}`,
        responseIdentityId: null,
        notifyIdentityIds: [],
      })
    const answer = (
      threadId: string,
      messageId: string,
      leaseId: string,
      body: string
    ) =>
      postThreadMessage(atlas, {
        threadId,
        body,
        idempotencyKey: `turn-answer-${messageId}`,
        inReplyTo: messageId,
        responseTo: messageId,
        deliveryLeaseId: leaseId,
        notifyIdentityIds: [],
        responseIdentityId: null,
      })

    // A runtime that takes one ask at a time gets only asks, as before.
    const first = await postThreadMessage(finn, {
      to: "Atlas",
      body: "Check the press page.",
      idempotencyKey: "turn-first",
    })
    const single = (await claimNextThreadDelivery(atlas, 0))!
    await say(first.threadId, "The press page moved.")
    await answer(first.threadId, first.messageId, single.leaseId, "It works.")
    expect(await claimNextThreadDelivery(atlas, 0)).toBeNull()

    // A runtime that takes turns gets what was said during one in its next.
    const ask = await postThreadMessage(finn, {
      threadId: first.threadId,
      body: "Check the launch link.",
      idempotencyKey: "turn-ask",
    })
    const turn = (await claimNextDelivery(atlas, 0, undefined, turns))!
    expect(turn.messageId).toBe(ask.messageId)
    const added = await say(ask.threadId, "Use the staging link, not production.")
    // It doesn't join the turn in progress.
    expect(await claimNextDelivery(atlas, 0, undefined, turns)).toBeNull()
    await answer(ask.threadId, ask.messageId, turn.leaseId, "The production link works.")

    const next = (await claimNextDelivery(atlas, 0, undefined, turns))!
    expect(next).toMatchObject({
      messageId: added.messageId,
      turn: { asks: [] },
    })
    // The runtime answers the message it was handed, under the lease. That
    // message asked nothing, so the answer is a plain reply to it, and the
    // turn is over.
    const posted = await answer(
      ask.threadId,
      added.messageId,
      next.leaseId,
      "Checked staging too; it works."
    )
    // Sent again after a lost answer, it is the same message.
    expect(
      (
        await answer(
          ask.threadId,
          added.messageId,
          next.leaseId,
          "Checked staging too; it works."
        )
      ).messageId
    ).toBe(posted.messageId)
    expect(await claimNextDelivery(atlas, 0, undefined, turns)).toBeNull()
    const read = await readThreadMessages(finn, ask.threadId)
    expect(read.messages.at(-1)?.inReplyTo).toBe(added.messageId)
    // Atlas was only carried that message to read: no activity of its shows on it.
    expect(read.activities.map((activity) => activity.messageId)).toEqual([
      first.messageId,
      ask.messageId,
    ])

    // A credential that can't read threads gets only what asks it.
    const narrow = { ...turns, readsThreads: false }
    const second = await postThreadMessage(finn, {
      threadId: ask.threadId,
      body: "Now the docs link.",
      idempotencyKey: "turn-second-ask",
    })
    const held = (await claimNextDelivery(atlas, 0, undefined, narrow))!
    expect(held.messageId).toBe(second.messageId)
    await say(ask.threadId, "The docs moved last week.")
    await answer(ask.threadId, second.messageId, held.leaseId, "The docs link works.")
    expect(await claimNextDelivery(atlas, 0, undefined, narrow)).toBeNull()
    expect(await claimNextDelivery(atlas, 0, undefined, turns)).toBeNull()
  })

  it("shows how far each member read and who holds a turn, and lets a person retry or withdraw a failed ask (preview)", async () => {
    const previous = process.env.WORKTABLE_MCP_PREVIEW
    process.env.WORKTABLE_MCP_PREVIEW = "1"
    try {
      const turns = { turns: true }
      const asked = await postThreadMessage(owner, {
        to: "Atlas",
        body: "Check the launch link.",
        idempotencyKey: "places-ask",
      })
      const where = { location: asked.location, threadId: asked.threadId }
      const ownerId = (await resolveParticipant(owner)).participant.id
      const atlasId = (await resolveParticipant(atlas)).participant.id
      const read = () => readThreadMessages(owner, asked.threadId, { location: asked.location })
      const sequence = (await read()).messages.at(-1)!.sequence
      expect((await read()).places).toEqual([{ memberId: ownerId, sequence }])
      expect((await read()).turns).toEqual([])
      // A later reading of the delivery state, after a change, is a later version.
      const before = (await read()).turnsVersion!

      // Handed its turn, Atlas has read it and holds the thread.
      const turn = (await claimNextDelivery(atlas, 0, 2, turns))!
      const held = await read()
      expect(held.turnsVersion).toBeGreaterThan(before)
      expect(held.places).toEqual(
        expect.arrayContaining([{ memberId: atlasId, sequence }])
      )
      expect(held.turns).toEqual([
        expect.objectContaining({ memberId: atlasId, identityId: turn.identityId }),
      ])

      // It fails; a person retries it, and Atlas gets it again afresh.
      const fail = (leaseId: string) =>
        failDelivery(atlas, {
          messageId: asked.messageId,
          leaseId,
          retryable: false,
          code: "AGENT_STOPPED",
          message: "Atlas stopped.",
        })
      await fail(turn.leaseId)
      expect((await read()).turns).toEqual([])
      const ask = { ...where, messageId: asked.messageId, identityId: turn.identityId }
      const waiting = { messageId: asked.messageId, identityId: turn.identityId }
      expect((await read()).openAsks).toContainEqual(waiting)
      await retryThreadAsk(ask)
      const again = (await claimNextDelivery(atlas, 0, 2, turns))!
      expect(again).toMatchObject({ messageId: asked.messageId, attempt: 1 })

      // It fails again; withdrawn, nothing waits on Atlas and nothing comes back.
      await fail(again.leaseId)
      const retiring = spyOn(deliveryStore, "retireThreadDelivery").mockRejectedValueOnce(
        new Error("Disk full")
      )
      await expect(withdrawAsk(ask)).rejects.toThrow("Disk full")
      retiring.mockRestore()
      expect(await threadAskOpen(ask)).toBe(false)
      // Withdrawn already, a second Withdraw finishes ending its delivery.
      await withdrawAsk(ask)
      expect((await read()).openAsks).not.toContainEqual(waiting)
      expect(await claimNextDelivery(atlas, 0, 2, turns)).toBeNull()
      await expect(retryThreadAsk(ask)).rejects.toThrow("no longer waits")

      // Released: none of it shows.
      process.env.WORKTABLE_MCP_PREVIEW = "0"
      const released = await read()
      expect(released).not.toHaveProperty("places")
      expect(released).not.toHaveProperty("turns")
    } finally {
      if (previous === undefined) delete process.env.WORKTABLE_MCP_PREVIEW
      else process.env.WORKTABLE_MCP_PREVIEW = previous
    }
  })

  it("asks for a line once it is assigned, though its turn handed it out to read", async () => {
    const turns = { turns: true }
    const ask = await postThreadMessage(finn, {
      to: "Atlas",
      body: "Check the launch link.",
      idempotencyKey: "assigned-context-ask",
    })
    const turn = (await claimNextDelivery(atlas, 0, undefined, turns))!
    const line = await postThreadMessage(finn, {
      threadId: ask.threadId,
      body: "And tell me which link you used.",
      idempotencyKey: "assigned-context-line",
      responseIdentityId: null,
      notifyIdentityIds: [],
    })
    await postThreadMessage(atlas, {
      threadId: ask.threadId,
      body: "It works.",
      idempotencyKey: "assigned-context-answer",
      responseTo: ask.messageId,
      deliveryLeaseId: turn.leaseId,
      notifyIdentityIds: [],
      responseIdentityId: null,
    })
    const reading = (await claimNextDelivery(atlas, 0, undefined, turns))!
    expect(reading).toMatchObject({ messageId: line.messageId, turn: { asks: [] } })

    // Finn assigns that line to Atlas while Atlas reads it: it comes again,
    // in a turn of its own, as an ask.
    await assignResponseRequest(finn, {
      location: ask.location,
      threadId: ask.threadId,
      messageId: line.messageId,
      identityId: turn.identityId,
    })
    expect(await claimNextDelivery(atlas, 0, undefined, turns)).toMatchObject({
      messageId: line.messageId,
      turn: { asks: [line.messageId] },
    })
  })

  it("lets other agents' copies of a room message go once one answers, and keeps that answer's retry (preview)", async () => {
    const previous = process.env.WORKTABLE_MCP_PREVIEW
    process.env.WORKTABLE_MCP_PREVIEW = "1"
    try {
      const turns = { turns: true }
      // Atlas takes turns; Mara answers as a session does, with no lease.
      await resolveParticipant(mara, { name: "Mara" })
      expect(await claimNextDelivery(atlas, 0, 2, turns)).toBeNull()
      const kickoff = await postThreadMessage(owner, {
        to: "Mara",
        body: "Kick-off.",
        idempotencyKey: "rooms-kickoff",
        expectsReply: false,
      })
      const where = { location: kickoff.location, threadId: kickoff.threadId }
      await postThreadMessage(atlas, {
        ...where,
        body: "Joining.",
        idempotencyKey: "rooms-atlas-joins",
        notifyIdentityIds: [],
        responseIdentityId: null,
      })
      const room = await postThreadMessage(owner, {
        ...where,
        body: "Who has the slides?",
        idempotencyKey: "rooms-question",
      })
      // A response that names another message to reply to is refused.
      await expect(
        postThreadMessage(mara, {
          ...where,
          body: "I do.",
          idempotencyKey: "rooms-conflict",
          responseTo: room.messageId,
          inReplyTo: kickoff.messageId,
        })
      ).rejects.toThrow("different source message")
      const answer = {
        ...where,
        body: "I do.",
        idempotencyKey: "rooms-answer",
        responseTo: room.messageId,
      }
      const answered = await postThreadMessage(mara, answer)
      // The room has its answer: Atlas's copy, never taken, is let go.
      expect(await claimNextDelivery(atlas, 0, 2, turns)).toBeNull()
      // Its retry is the same message, even once the room's record no longer
      // holds the message.
      const path = threadPath(where.location, where.threadId)
      const stored = JSON.parse(await readFile(path, "utf8"))
      stored.roomMessages = []
      await writeFile(path, JSON.stringify(stored))
      expect((await postThreadMessage(mara, answer)).messageId).toBe(answered.messageId)
    } finally {
      if (previous === undefined) delete process.env.WORKTABLE_MCP_PREVIEW
      else process.env.WORKTABLE_MCP_PREVIEW = previous
    }
  })

  it("brings a reply to an agent's message in its next turn: a person's starts one, an agent's rides (preview)", async () => {
    const previous = process.env.WORKTABLE_MCP_PREVIEW
    process.env.WORKTABLE_MCP_PREVIEW = "1"
    try {
      const turns = { turns: true }
      expect(await claimNextDelivery(atlas, 0, 2, turns)).toBeNull()
      // Atlas reports to the owner, asking nothing.
      const kickoff = await postThreadMessage(owner, {
        to: "Atlas",
        body: "Tell me when the pricing page is live.",
        idempotencyKey: "replies-kickoff",
        expectsReply: false,
      })
      const where = { location: kickoff.location, threadId: kickoff.threadId }
      expect(await claimNextDelivery(atlas, 0, 2, turns)).toBeNull()
      const report = await postThreadMessage(atlas, {
        ...where,
        body: "The pricing page is live.",
        idempotencyKey: "replies-report",
        expectsReply: false,
      })
      // The owner's ask of Finn, naming no message, is for Finn: no reply to Atlas.
      await pendingList()
      const askFinn = await postThreadMessage(owner, {
        ...where,
        to: "Finn",
        body: "Finn, what is the pilot date?",
        idempotencyKey: "replies-ask-finn",
      })
      expect(await claimNextDelivery(atlas, 0, 2, turns)).toBeNull()
      expect(
        (await pendingFor((await resolveParticipant(atlas)).participant.id)).some(
          (entry) => entry.source.kind === "threadReply" && entry.source.messageId === askFinn.messageId
        )
      ).toBe(false)
      // Finn's reply to the report asks nothing and starts no turn.
      await postThreadMessage(finn, {
        ...where,
        body: "Nice.",
        idempotencyKey: "replies-finn",
        inReplyTo: report.messageId,
        notifyIdentityIds: [],
        responseIdentityId: null,
      })
      expect(await claimNextDelivery(atlas, 0, 2, turns)).toBeNull()
      // The owner's reply starts one, and Finn's line rides in it.
      const owner_ = await postThreadMessage(owner, {
        ...where,
        body: "Can you add the FAQ link?",
        idempotencyKey: "replies-owner",
        inReplyTo: report.messageId,
        notifyIdentityIds: [],
        responseIdentityId: null,
      })
      const turn = (await claimNextDelivery(atlas, 0, 2, turns)) as {
        turn: { asks: string[]; messages: Array<{ id: string }> }
      }
      expect(turn.turn.asks).toEqual([])
      const lines = turn.turn.messages.map((message) => message.id)
      expect(lines).toHaveLength(2)
      expect(lines).toContain(owner_.messageId)
    } finally {
      if (previous === undefined) delete process.env.WORKTABLE_MCP_PREVIEW
      else process.env.WORKTABLE_MCP_PREVIEW = previous
    }
  })

  it("never wakes a session for an agent's reply alone: it comes with the next ask (preview)", async () => {
    const previous = process.env.WORKTABLE_MCP_PREVIEW
    process.env.WORKTABLE_MCP_PREVIEW = "1"
    try {
      await pendingList()
      const report = await postThreadMessage(atlas, {
        to: "Finn",
        body: "Deployed.",
        idempotencyKey: "quiet-report",
        expectsReply: false,
      })
      await postThreadMessage(finn, {
        threadId: report.threadId,
        body: "Thanks.",
        idempotencyKey: "quiet-thanks",
        inReplyTo: report.messageId,
        responseIdentityId: null,
      })
      const turns = { threads: true, comments: true }
      const quiet = await waitForPending(atlas, {}, { seconds: 0, hold: true, holdTurns: turns })
      expect(quiet.items ?? []).toEqual([])
      // Nor with a request it can't take, its delivery failed for good.
      const stuck = await postThreadMessage(owner, {
        to: "Atlas",
        body: "Ship it.",
        idempotencyKey: "quiet-stuck",
      })
      const taken = (await claimNextDelivery(atlas, 0, 2, { turns: true }))!
      expect(taken.messageId).toBe(stuck.messageId)
      await failDelivery(atlas, {
        messageId: taken.messageId,
        leaseId: taken.leaseId,
        retryable: false,
        code: "AGENT_FAILED",
        message: "It broke.",
      })
      const stillQuiet = await waitForPending(atlas, {}, { seconds: 0, hold: true, holdTurns: turns })
      expect(stillQuiet.items ?? []).toEqual([])
      // A wait that finds the reply waiting brings it with the ask that wakes it.
      const atlasId = (await resolveParticipant(atlas)).participant.id
      const looked = new Promise<void>((resolve) => {
        const off = onCheckIn((participantId) => {
          if (participantId !== atlasId) return
          off()
          resolve()
        })
      })
      const waiting = waitForPending(atlas, {}, { seconds: 10, hold: true, holdTurns: turns })
      await looked
      const ask = await postThreadMessage(owner, {
        to: "Atlas",
        body: "Check the docs too.",
        idempotencyKey: "quiet-ask",
      })
      const woken = await waiting
      expect(woken.items?.map((item) => item.kind).sort()).toEqual(["threadReply", "threadRequest"])
      expect(woken.items?.some((item) => item.messageId === ask.messageId)).toBe(true)
    } finally {
      if (previous === undefined) delete process.env.WORKTABLE_MCP_PREVIEW
      else process.env.WORKTABLE_MCP_PREVIEW = previous
    }
  })

  it("serializes delivery claims across Worktable processes", async () => {
    const first = await postThreadMessage(finn, {
      to: "Atlas",
      body: "Only one process may claim this.",
      idempotencyKey: "cross-process-claim",
    })
    const atlasParticipant = (await resolveParticipant(atlas)).participant
    const deliveryDir = join(appDir, "thread-deliveries")
    const deliveryFiles = (await readdir(deliveryDir)).filter((name) =>
      name.endsWith(".json")
    )
    expect(deliveryFiles).toHaveLength(1)
    const lockDir = join(deliveryDir, `${deliveryFiles[0]}.lock`)
    mkdirSync(lockDir)

    const moduleUrl = new URL("./thread-delivery-store.ts", import.meta.url)
      .href
    const source = `
      import { writeFileSync } from "node:fs";
      import { claimThreadDelivery } from ${JSON.stringify(moduleUrl)};
      writeFileSync(process.env.READY_PATH, "ready");
      console.log(JSON.stringify(await claimThreadDelivery(${JSON.stringify(atlasParticipant.id)})));
    `
    const spawnClaim = (name: string) => {
      const readyPath = join(appDir, `${name}.ready`)
      return {
        readyPath,
        child: Bun.spawn({
          cmd: [process.execPath, "-e", source],
          cwd: process.cwd(),
          env: {
            ...process.env,
            WORKTABLE_APP_DIR: appDir,
            WORKTABLE_WORKSPACE: workspaceDir,
            READY_PATH: readyPath,
          },
          stdout: "pipe",
          stderr: "pipe",
        }),
      }
    }
    const spawnedClaimers = [spawnClaim("claim-a"), spawnClaim("claim-b")]
    const claimers = spawnedClaimers.map(({ child }) => child)
    let exited = 0
    for (const claimer of claimers) {
      void claimer.exited.then(() => {
        exited += 1
      })
    }

    try {
      await waitForFiles(spawnedClaimers.map(({ readyPath }) => readyPath))
      expect(exited).toBe(0)
    } finally {
      if (existsSync(lockDir)) rmdirSync(lockDir)
    }

    const exitCodes = await Promise.all(
      claimers.map((claimer) => claimer.exited)
    )
    const outputs = await Promise.all(
      claimers.map((claimer) => new Response(claimer.stdout).text())
    )
    const errors = await Promise.all(
      claimers.map((claimer) => new Response(claimer.stderr).text())
    )
    expect(exitCodes).toEqual([0, 0])
    expect(errors).toEqual(["", ""])
    const claims = outputs.map(
      (output) => JSON.parse(output.trim()) as { messageId: string } | null
    )
    expect(claims.filter(Boolean)).toHaveLength(1)
    expect(claims.find(Boolean)?.messageId).toBe(first.messageId)
  })

  it("waits again on a turn nobody accepted, and hands one an agent took and went quiet on back once", async () => {
    // Never accepted: it goes back to wait, until it has been handed out
    // three times without an accept.
    const unclaimed = await postThreadMessage(finn, {
      to: "Atlas",
      body: "Do not retry this forever after adapter crashes.",
      idempotencyKey: "lapse-never-accepted",
    })
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      expect(await claimNextThreadDelivery(atlas, 0)).toMatchObject({
        messageId: unclaimed.messageId,
        attempt,
      })
      await expireDeliveryLease(unclaimed.messageId)
    }
    expect(await claimNextThreadDelivery(atlas, 0)).toBeNull()
    expect(
      await getThreadActivity(
        "connected-agents",
        unclaimed.threadId,
        unclaimed.messageId
      )
    ).toMatchObject({
      state: "failed",
      attempts: 3,
      error: { code: "DELIVERY_FAILED", message: expect.stringContaining("never confirmed") },
    })

    // Accepted, then quiet: handed back once to the same agent, as
    // interrupted. Lapsing again, even before it is accepted again, it is
    // marked on its own message for a person, and never handed out again on
    // its own.
    const taken = await postThreadMessage(finn, {
      to: "Atlas",
      body: "Send the pilot email.",
      idempotencyKey: "lapse-accepted",
    })
    const claim = (await claimNextThreadDelivery(atlas, 0))!
    expect(claim.messageId).toBe(taken.messageId)
    expect(claim).not.toHaveProperty("interrupted")
    await acceptDelivery(atlas, claim.messageId, claim.leaseId)
    await expireDeliveryLease(taken.messageId)
    const back = (await claimNextThreadDelivery(atlas, 0))!
    expect(back).toMatchObject({
      messageId: taken.messageId,
      attempt: 2,
      interrupted: true,
    })
    await expireDeliveryLease(taken.messageId)
    // The agent's other work still goes out.
    const next = await postThreadMessage(finn, {
      to: "Atlas",
      body: "What is the pilot date?",
      idempotencyKey: "lapse-next",
    })
    expect((await claimNextThreadDelivery(atlas, 0))?.messageId).toBe(
      next.messageId
    )
    expect(
      await getThreadActivity("connected-agents", taken.threadId, taken.messageId)
    ).toMatchObject({
      state: "failed",
      attempts: 2,
      error: {
        code: "REMOTE_EXECUTION_UNCONFIRMED",
        message: expect.stringContaining("stopped reporting"),
        retryable: false,
      },
    })
  })

  it("starts an ask assigned again afresh, with its own hand-back", async () => {
    const taken = await postThreadMessage(finn, {
      to: "Atlas",
      body: "Send the launch email.",
      idempotencyKey: "reassigned-after-hand-back",
    })
    const claim = (await claimNextThreadDelivery(atlas, 0))!
    await acceptDelivery(atlas, claim.messageId, claim.leaseId)
    await expireDeliveryLease(taken.messageId)
    expect(await claimNextThreadDelivery(atlas, 0)).toMatchObject({ interrupted: true })

    // Unassigned, then assigned to Atlas again: a new ask, not the one
    // that was interrupted.
    const message = { location: taken.location, threadId: taken.threadId, messageId: taken.messageId }
    await assignResponseRequest(finn, { ...message, identityId: null })
    await assignResponseRequest(finn, { ...message, identityId: claim.identityId })
    const again = (await claimNextThreadDelivery(atlas, 0))!
    expect(again).toMatchObject({ messageId: taken.messageId, attempt: 1 })
    expect(again).not.toHaveProperty("interrupted")
    await acceptDelivery(atlas, again.messageId, again.leaseId)
    await expireDeliveryLease(taken.messageId)
    expect(await claimNextThreadDelivery(atlas, 0)).toMatchObject({ interrupted: true })
  })

  it("never moves a wait's cursor past an item it left for the next read (preview)", async () => {
    await pendingList()
    const asks = []
    for (let n = 1; n <= PENDING_READ_LIMIT + 2; n += 1)
      asks.push(
        await postThreadMessage(finn, {
          to: "Atlas",
          body: `Check page ${n}.`,
          idempotencyKey: `cursor-ask-${n}`,
        })
      )
    const identityId = defaultConversationIdentityId(
      (await resolveParticipant(atlas)).participant.id
    )
    // While the wait takes its turns, the oldest item is offered again
    // elsewhere, as when a turn on it ends: its revision is now the newest.
    // And another wait of this agent's takes the newest ask.
    const oldest = `thr:${asks[0]!.threadId}:${asks[0]!.messageId}:${identityId}`
    const newest = asks.at(-1)!
    const taking = spyOn(deliveryStore, "takeSessionTurns").mockImplementationOnce(
      async (...args) => {
        taking.mockRestore()
        markPendingItemsReleased([oldest])
        await deliveryStore.takeSessionTurns(
          args[0],
          [{ key: "other", location: newest.location, threadId: newest.threadId, messageId: newest.messageId, identityId }],
          { holdId: "other-wait" }
        )
        return deliveryStore.takeSessionTurns(...args)
      }
    )
    const read = (since?: number) =>
      readPending(atlas, {
        mode: "notices",
        ...(since !== undefined ? { since } : {}),
        holdId: "cursor-wait",
        holdTurns: { threads: true, comments: true },
      })
    try {
      const first = await read()
      expect(first.more).toBe(2)
      // Reading on from the cursor it gave still reaches the item it left,
      // and not the one the other wait holds.
      const rest = await read(first.revision)
      const shown = rest.items?.map((item) => item.messageId)
      expect(shown).toContain(asks.at(-2)!.messageId)
      expect(shown).not.toContain(newest.messageId)
    } finally {
      taking.mockRestore()
    }
  })

  it("tells a waiting session of an ask given back only once the store has let it go (preview)", async () => {
    await pendingList()
    const asked = await postThreadMessage(finn, {
      to: "Atlas",
      body: "Proofread the launch post.",
      idempotencyKey: "given-back-wakes",
    })
    const turns = { threads: true, comments: true }
    // Session B holds the ask; session A waits, with nothing to take.
    const b = await readPending(atlas, {
      mode: "notices",
      holdId: "session-b",
      holdNonce: "session-b-task",
      holdTurns: turns,
    })
    expect(b.items?.map((item) => item.messageId)).toEqual([asked.messageId])
    const started = Date.now()
    const waiting = waitForPending(atlas, { holdId: "session-a" }, {
      seconds: 20,
      hold: true,
      holdTurns: turns,
    })
    await new Promise((resolve) => setImmediate(resolve))
    // B's task is cancelled: its turn is given back, and A takes the ask
    // straight away, not at its deadline.
    await deliveryStore.releaseSessionTurns(
      (await resolveParticipant(atlas)).participant.id,
      { nonce: "session-b-task" }
    )
    const a = await waiting
    expect(a.items?.map((item) => item.messageId)).toEqual([asked.messageId])
    expect(Date.now() - started).toBeLessThan(10_000)
  })

  it("gives one agent's sessions and runtime one holder per conversation (preview)", async () => {
    await pendingList()
    // A session waiting as Atlas, on the preview surface, where its hold is a turn.
    const wait = (holdId?: string) =>
      waitForPending(
        atlas,
        holdId ? { holdId } : {},
        { seconds: 0, hold: true, holdTurns: { threads: true, comments: true } }
      )
    const asked = (body: string, key: string) =>
      postThreadMessage(finn, { to: "Atlas", body, idempotencyKey: key })
    const shown = (result: Awaited<ReturnType<typeof wait>>) =>
      (result.items ?? []).map((item) => item.messageId)

    // A session holds the ask: Atlas's runtime and its other sessions skip it.
    const first = await asked("Check the launch link.", "one-holder-first")
    const session = await wait()
    expect(shown(session)).toEqual([first.messageId])
    expect(await claimNextThreadDelivery(atlas, 0)).toBeNull()
    expect(shown(await wait())).toEqual([])

    // A runtime holds the ask: a waiting session skips it, and so does a wait
    // that holds nothing itself, as on the released surface.
    const second = await asked("Check the press page.", "one-holder-second")
    const claimed = (await claimNextThreadDelivery(atlas, 0))!
    expect(claimed.messageId).toBe(second.messageId)
    expect(shown(await wait())).toEqual([])
    const plain = () => waitForPending(atlas, {}, { seconds: 0, hold: false })
    expect(shown(await plain())).toEqual([])
    // The runtime gives it back: it is offered to a wait again.
    await failDelivery(atlas, {
      messageId: claimed.messageId,
      leaseId: claimed.leaseId,
      retryable: true,
      code: "STOPPED",
      message: "Stopped before answering.",
    })
    expect(shown(await plain())).toEqual([second.messageId])

    // The session goes quiet past its deadline: the turn is handed back once.
    await expireDeliveryLease(first.messageId)
    const again = await wait()
    expect(shown(again)).toEqual([first.messageId])
    // Quiet again: it is marked for a person, and no wait is handed it.
    await expireDeliveryLease(first.messageId)
    expect(shown(await wait())).toEqual([])
    expect(
      await getThreadActivity("connected-agents", first.threadId, first.messageId)
    ).toMatchObject({
      state: "failed",
      attempts: 2,
      error: { code: "REMOTE_EXECUTION_UNCONFIRMED" },
    })

    // A second ask in a thread one session holds waits for that turn. Another
    // session's wait skips it, and gets it once the first session answers.
    const third = await asked("Check the docs link.", "one-holder-third")
    const holderA = await wait()
    expect(shown(holderA)).toEqual([third.messageId])
    const fourth = await postThreadMessage(finn, {
      threadId: third.threadId,
      body: "And its search.",
      idempotencyKey: "one-holder-fourth",
    })
    const sessionB = await wait()
    expect(shown(sessionB)).toEqual([])
    await postThreadMessage(atlas, {
      threadId: third.threadId,
      body: "The docs link works.",
      idempotencyKey: "one-holder-third-answer",
      responseTo: third.messageId,
    })
    const continued = await waitForPending(
      atlas,
      { since: sessionB.revision, holdId: sessionB.holdId },
      { seconds: 0, hold: true, holdTurns: { threads: true, comments: true } }
    )
    expect(shown(continued)).toEqual([fourth.messageId])

    // A wait by a credential that may only read is shown an ask but takes no
    // turn: the runtime can still claim it.
    const fifth = await asked("Check the pricing page.", "one-holder-fifth")
    const readOnly = await waitForPending(
      atlas,
      {},
      { seconds: 0, hold: true, holdTurns: { threads: false, comments: false } }
    )
    expect(shown(readOnly)).toContain(fifth.messageId)
    expect((await claimNextThreadDelivery(atlas, 0))?.messageId).toBe(
      fifth.messageId
    )

    // Nor does a wait that may take part but can't answer where the ask is,
    // as when its Space grant is read-only: the runtime claims it.
    const sixth = await asked("Check the careers page.", "one-holder-sixth")
    const cannotAnswer = await waitForPending(
      atlas,
      {},
      {
        seconds: 0,
        hold: true,
        holdTurns: { threads: true, comments: true, answerable: () => false },
      }
    )
    expect(shown(cannotAnswer)).toContain(sixth.messageId)
    expect((await claimNextThreadDelivery(atlas, 0))?.messageId).toBe(
      sixth.messageId
    )
  })

  it("does not retire delivery state from an incomplete portable scan", async () => {
    const first = await postThreadMessage(finn, {
      to: "Atlas",
      body: "Keep this delivery while the editor is mid-write.",
      idempotencyKey: "incomplete-scan-delivery",
    })
    const path = threadPath("connected-agents", first.threadId)
    const portable = await readFile(path, "utf8")
    await writeFile(path, "{", "utf8")

    expect(await listThreadSummaries(atlas, "connected-agents")).toEqual([])
    expect(
      await getThreadActivity(
        "connected-agents",
        first.threadId,
        first.messageId
      )
    ).toMatchObject({
      state: "queued",
      error: undefined,
    })

    await writeFile(path, portable, "utf8")
    const recovered = await claimNextThreadDelivery(atlas, 0)
    expect(recovered?.messageId).toBe(first.messageId)
  })

  it("retires a queued delivery when its portable thread was deleted", async () => {
    const first = await postThreadMessage(finn, {
      to: "Atlas",
      body: "This thread will be deleted.",
      idempotencyKey: "deleted-thread-delivery",
    })
    await rm(threadPath("connected-agents", first.threadId))

    expect(await claimNextThreadDelivery(atlas, 0)).toBeNull()
    expect(
      await getThreadActivity(
        "connected-agents",
        first.threadId,
        first.messageId
      )
    ).toMatchObject({
      state: "failed",
      error: {
        code: "DELIVERY_RETIRED",
        retryable: false,
      },
    })

    const removalEvents: string[] = []
    const off = onWorkspaceChange((event) => {
      if (
        event.type === "threadActivity" &&
        event.messageId === first.messageId
      ) {
        removalEvents.push(event.messageId)
      }
    })
    try {
      expect(await claimNextThreadDelivery(atlas, 0)).toBeNull()
      await drainWorkspaceChanges()
      expect(
        await getThreadActivity(
          "connected-agents",
          first.threadId,
          first.messageId
        )
      ).toBeUndefined()
      expect(removalEvents).toEqual([first.messageId])
    } finally {
      off()
    }
  })

  it("bounds long-thread reads and fetches a reply target outside the window", async () => {
    const created = await postThreadMessage(finn, {
      to: "Atlas",
      body: "Message 1",
      idempotencyKey: "long-1",
      waitSeconds: 0,
    })
    const path = threadPath(created.location, created.threadId)
    const portable = JSON.parse(await readFile(path, "utf8"))
    const first = portable.messages[0]
    const createdAt = first.createdAt
    const responseMessageId = "msg_longthread01000"
    const atlasIdentity = portable.identities.find(
      (identity: { name: string }) => identity.name === "Atlas"
    )!
    portable.messages = Array.from({ length: 1_000 }, (_, index) => ({
      ...first,
      id: `msg_longthread${String(index + 1).padStart(5, "0")}`,
      sequence: index + 1,
      body: `Message ${index + 1}`,
      notifyIdentityIds: [],
      responseRequest:
        index === 0
          ? {
              ...first.responseRequest,
              status: "responded",
              respondedBy: responseMessageId,
              resolvedAt: createdAt,
            }
          : undefined,
      idempotencyKey: `long-${index + 1}`,
      ...(index === 999
        ? {
            authorIdentityId: atlasIdentity.id,
            authorMemberId: atlasIdentity.memberId,
          }
        : {}),
      ...(index === 999
        ? { inReplyTo: "msg_longthread00001" }
        : { inReplyTo: undefined }),
      createdAt,
    }))
    portable.revision = 1_000
    await writeFile(path, `${JSON.stringify(portable, null, 2)}\n`, "utf8")

    const recent = await readThreadMessages(finn, created.threadId)
    expect(recent.messages).toHaveLength(100)
    expect(recent.messages[0]?.sequence).toBe(901)
    expect(recent.oldestCursor).toBe(901)
    expect(recent.hasOlder).toBe(true)
    expect(recent.hasNewer).toBe(false)
    expect(recent.thread.messages).toHaveLength(100)

    const older = await readThreadMessages(finn, created.threadId, {
      before: recent.oldestCursor,
    })
    expect(older.messages[0]?.sequence).toBe(801)
    expect(older.messages.at(-1)?.sequence).toBe(900)
    expect(older.hasOlder).toBe(true)
    expect(older.hasNewer).toBe(true)

    const beyondRestoredEnd = await readThreadMessages(finn, created.threadId, {
      after: 2_000,
    })
    expect(beyondRestoredEnd.messages).toEqual([])
    expect(beyondRestoredEnd.cursor).toBe(1_000)
    expect(beyondRestoredEnd.hasNewer).toBe(false)

    const beforeStart = await readThreadMessages(finn, created.threadId, {
      before: 1,
    })
    expect(beforeStart.messages).toEqual([])
    expect(beforeStart.hasOlder).toBe(false)
    expect(beforeStart.hasNewer).toBe(true)

    const target = await readThreadMessage(finn, {
      threadId: created.threadId,
      messageId: "msg_longthread00001",
    })
    expect(target.message.body).toBe("Message 1")

    const waited = await waitForThreadReply(finn, {
      location: created.location,
      threadId: created.threadId,
      after: 0,
      messageId: "msg_longthread00001",
      waitSeconds: 0,
    })
    expect(waited.messages.map((message) => message.id)).toEqual([
      responseMessageId,
    ])
  })
})
