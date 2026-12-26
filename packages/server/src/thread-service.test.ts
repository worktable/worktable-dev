import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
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
import type { TokenIdentity } from "./token-store.ts"
import { setAppDirOverride } from "./app-storage.ts"
import { setWorkspaceRootOverride } from "./workspace.ts"
import {
  writeSpace,
} from "./store.ts"
import { resolveParticipant } from "./participant-store.ts"
import {
  getThreadActivity,
  nextThreadDeliveryEligibleAt,
} from "./thread-delivery-store.ts"
import {
  acceptDelivery,
  claimNextThreadDelivery,
  failDelivery,
  postThreadMessage,
  readThreadMessages,
  waitForThreadReply, listThreadSummaries,
  threadAskOpen,
} from "./thread-service.ts"
import { threadPath } from "./thread-store.ts"
import { pendingList } from "./pending-list.ts"
import { waitForPending } from "./pending-wait.ts"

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

  it("keeps a legacy thread's messages, and an idempotent reply retry, after upgrading it", async () => {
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
    const read = await readThreadMessages(finn, threadId, {
      location: { kind: "worktable" },
    })
    expect(read.messages.map((message) => message.body)).toEqual([
      "Please answer this once.",
      "This answer was already committed.",
    ])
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

  it("rebuilds missing machine-local delivery state from portable messages, without redelivering an answered one", async () => {
    const first = await postThreadMessage(finn, {
      to: "Atlas",
      body: "Recover this delivery after app data is lost.",
      idempotencyKey: "portable-delivery",
    })
    const answered = await postThreadMessage(finn, {
      to: "Atlas",
      body: "Remember that this was answered.",
      idempotencyKey: "portable-replied-delivery",
    })
    await postThreadMessage(atlas, {
      threadId: answered.threadId,
      body: "This durable reply is the recovery proof.",
      idempotencyKey: "portable-replied-response",
      inReplyTo: answered.messageId,
      responseTo: answered.messageId,
      expectsReply: false,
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
      expect(await claimNextThreadDelivery(atlas, 0)).toBeNull()
    } finally {
      setAppDirOverride(appDir)
      await rm(replacementAppDir, { recursive: true, force: true })
    }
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

  it("gives an ask to one of an agent's sessions or its runtime, never both (preview)", async () => {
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

  it("asks each member a person @mentions, and closes each ask by its own answer", async () => {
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

    // A person's @Name asks each member it names. Retried, it is the same
    // message.
    const mentions = {
      ...where,
      body: "@Atlas and @Finn, which room is the demo in?",
      idempotencyKey: "room-mentions",
    }
    const asked = await postThreadMessage(owner, mentions)
    expect((await postThreadMessage(owner, mentions)).messageId).toBe(asked.messageId)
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
  })
})
