import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test"
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setAppDirOverride } from "./app-storage.ts"
import {
  claimThreadDelivery,
  failThreadDelivery,
  getThreadActivity,
  reconcileThreadDeliveries,
  declareServerStart,
  takeSessionTurns,
} from "./thread-delivery-store.ts"
import { notifyWorkspaceChangeAndWaitOrThrow } from "./workspace-events.ts"
import { setWorkspaceRootOverride, workspaceCacheKey } from "./workspace.ts"

let appDir: string
let workspaceDir: string
let deliveryFile: string

beforeEach(async () => {
  appDir = await mkdtemp(join(tmpdir(), "worktable-delivery-v2-app-"))
  workspaceDir = await mkdtemp(join(tmpdir(), "worktable-delivery-v2-work-"))
  setAppDirOverride(appDir)
  setWorkspaceRootOverride(workspaceDir)
  const directory = join(appDir, "thread-deliveries")
  await mkdir(directory, { recursive: true })
  deliveryFile = join(directory, `${workspaceCacheKey()}.json`)
})

afterEach(async () => {
  setAppDirOverride(null)
  setWorkspaceRootOverride(null)
  await Promise.all([
    rm(appDir, { recursive: true, force: true }),
    rm(workspaceDir, { recursive: true, force: true }),
  ])
})

describe("thread delivery state versions", () => {

  it("does not let an older scan revive a retired assignment, and starts over once a workspace is restored", async () => {
    const location = { kind: "worktable" } as const
    const delivery = {
      location,
      threadId: "thr_ordered_delivery",
      messageId: "msg_ordered_delivery",
      authorId: "ptc_author",
      participantId: "ptc_agent",
      identityId: "idt_agent",
      replied: false,
      createdAt: new Date().toISOString(),
    }

    await reconcileThreadDeliveries(
      "ptc_agent",
      [{ ...delivery, threadRevision: 1 }],
      {
        threads: [{ location, threadId: delivery.threadId, revision: 1 }],
      }
    )
    await reconcileThreadDeliveries("ptc_agent", [], {
      threads: [{ location, threadId: delivery.threadId, revision: 2 }],
    })
    await reconcileThreadDeliveries(
      "ptc_agent",
      [{ ...delivery, threadRevision: 1 }],
      {
        threads: [{ location, threadId: delivery.threadId, revision: 1 }],
      }
    )

    expect(
      await getThreadActivity(
        location,
        delivery.threadId,
        delivery.messageId,
        delivery.identityId
      )
    ).toMatchObject({
      state: "failed",
      error: { code: "DELIVERY_RETIRED" },
    })

    await reconcileThreadDeliveries(
      "ptc_agent",
      [{ ...delivery, threadRevision: 3 }],
      {
        threads: [{ location, threadId: delivery.threadId, revision: 3 }],
      }
    )
    expect(
      await getThreadActivity(
        location,
        delivery.threadId,
        delivery.messageId,
        delivery.identityId
      )
    ).toMatchObject({ state: "queued" })

    const claim = await claimThreadDelivery("ptc_agent")
    expect(claim).not.toBeNull()
    await failThreadDelivery({
      messageId: delivery.messageId,
      leaseId: claim!.leaseId,
      participantId: delivery.participantId,
      canonicalThreadRevision: 4,
      retryable: false,
      code: "DELIVERY_RETIRED",
      message: "The assignment changed while the delivery was claimed.",
    })
    await reconcileThreadDeliveries(
      "ptc_agent",
      [{ ...delivery, threadRevision: 3 }],
      {
        threads: [{ location, threadId: delivery.threadId, revision: 3 }],
      }
    )
    expect(
      await getThreadActivity(
        location,
        delivery.threadId,
        delivery.messageId,
        delivery.identityId
      )
    ).toMatchObject({
      state: "failed",
      error: { code: "DELIVERY_RETIRED" },
    })

    await reconcileThreadDeliveries(
      "ptc_agent",
      [{ ...delivery, threadRevision: 5 }],
      {
        threads: [{ location, threadId: delivery.threadId, revision: 5 }],
      }
    )
    expect(
      await getThreadActivity(
        location,
        delivery.threadId,
        delivery.messageId,
        delivery.identityId
      )
    ).toMatchObject({ state: "queued" })

    // Restored from a backup, the thread's revisions begin lower again.
    await notifyWorkspaceChangeAndWaitOrThrow({ type: "workspaceReset" })
    await reconcileThreadDeliveries(
      "ptc_agent",
      [{ ...delivery, threadRevision: 1 }],
      {
        threads: [{ location, threadId: delivery.threadId, revision: 1 }],
      }
    )
    expect(
      await getThreadActivity(
        location,
        delivery.threadId,
        delivery.messageId,
        delivery.identityId
      )
    ).toMatchObject({ state: "queued" })
  })
})

describe("delivery records from before turns", () => {
  it("are converted once, keeping every open ask, and the old file until a later start", async () => {
    // A file a bench run wrote before turns: replied, failed and Grok's
    // records, and an ask still waiting for an agent that takes it in a
    // session (made-up ids; the bench kept the records alone).
    const fixture = JSON.parse(
      await readFile(join(import.meta.dir, "fixtures/deliveries-before-turns.json"), "utf8")
    ) as { deliveries: Array<Record<string, unknown>> }
    const waiting = fixture.deliveries.find((record) => record.state === "queued")!
    // A runtime of the other agent was answering one when Worktable upgraded.
    const inFlight = fixture.deliveries.find(
      (record) => record.state === "replied" && !record.managedBy
    )!
    Object.assign(inFlight, {
      state: "working",
      leaseId: "lease_before_turns",
      leaseExpiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
    })
    const original = `${JSON.stringify(fixture, null, 2)}\n`
    await writeFile(deliveryFile, original, "utf8")
    // An earlier start crashed after keeping the old file, before converting.
    const backup = `${deliveryFile}.before-turns`
    await writeFile(backup, original, "utf8")
    // The session was answering the waiting ask: the pending list held it.
    const holdExpiresAt = new Date(Date.now() + 10 * 60_000).toISOString()
    await mkdir(join(appDir, "pending"), { recursive: true })
    await writeFile(
      join(appDir, "pending", `${workspaceCacheKey()}.json`),
      JSON.stringify({
        type: "worktable.pending",
        version: 1,
        revisions: {},
        items: {
          [`thr:${waiting.threadId}:${waiting.messageId}:${waiting.identityId}`]: {
            participantId: waiting.participantId,
            revision: 1,
            heldBy: "hold_old_session",
            heldByNonce: "nonce_old_session",
            holdExpiresAt,
          },
        },
      }),
      "utf8"
    )
    const onFile = async () =>
      JSON.parse(await readFile(deliveryFile, "utf8")) as {
        convertedAt?: string
        deliveries: Array<Record<string, unknown>>
      }
    const participantId = waiting.participantId as string
    const ref = {
      key: "ask",
      location: waiting.location as { kind: "space"; spaceId: string },
      threadId: waiting.threadId as string,
      messageId: waiting.messageId as string,
    }

    declareServerStart()
    try {
      // Neither the agent's runtime nor another session takes the ask the
      // session is answering.
      expect(await claimThreadDelivery(participantId, { allowWorktable: true, turns: true })).toBeNull()
      expect(
        (await takeSessionTurns(participantId, [ref], { holdId: "hold_new_session" })).elsewhere
      ).toEqual(new Set(["ask"]))

      const converted = await onFile()
      expect(converted.convertedAt).toBeString()
      expect(await readFile(backup, "utf8")).toBe(original)
      const byMessage = new Map(converted.deliveries.map((record) => [record.messageId, record]))
      expect(byMessage.get(waiting.messageId as string)).toMatchObject({
        state: "accepted",
        session: { holdId: "hold_old_session", nonce: "nonce_old_session" },
        leaseExpiresAt: holdExpiresAt,
        attempts: 1,
      })
      expect(byMessage.get(waiting.messageId as string)!.batchId).toStartWith("trn_")
      expect(byMessage.get(inFlight.messageId as string)).toMatchObject({
        state: "working",
        leaseId: "lease_before_turns",
      })
      expect(byMessage.get(inFlight.messageId as string)!.batchId).toStartWith("trn_")
      // Every other record reads as it was.
      for (const record of fixture.deliveries)
        if (record !== waiting && record !== inFlight)
          expect(byMessage.get(record.messageId)).toMatchObject(record)

      // A later start reads the converted file whole: the old one goes, and
      // nothing is converted again.
      declareServerStart()
      await takeSessionTurns(participantId, [ref], { holdId: "hold_new_session" })
      await expect(access(backup)).rejects.toThrow()
      expect((await onFile()).convertedAt).toBe(converted.convertedAt)
      expect((await onFile()).deliveries.map((record) => record.batchId)).toEqual(
        converted.deliveries.map((record) => record.batchId)
      )
    } finally {
      declareServerStart(null)
    }
  })
})
