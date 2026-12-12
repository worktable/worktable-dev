import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  setSystemTime,
} from "bun:test"
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setAppDirOverride } from "./app-storage.ts"
import {
  claimThreadDelivery,
  failThreadDelivery,
  getThreadActivity,
  queueThreadDelivery,
  reconcileThreadDeliveries,
  declareServerStart,
  ensureSessionLapseTimer,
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
  it("loads a V1 Space record and rewrites it with locations and identities on mutation", async () => {
    const now = new Date().toISOString()
    await writeFile(
      deliveryFile,
      `${JSON.stringify({
        type: "worktable.thread-deliveries",
        version: 1,
        deliveries: [
          {
            messageId: "msg_legacydelivery",
            threadId: "thr_legacydelivery",
            spaceId: "legacy-space",
            authorId: "ptc_legacy_author",
            participantId: "ptc_legacy_agent",
            state: "queued",
            revision: 0,
            attempts: 0,
            createdAt: now,
            updatedAt: now,
          },
        ],
      })}\n`,
      "utf8"
    )

    expect(
      await getThreadActivity(
        { kind: "space", spaceId: "legacy-space" },
        "thr_legacydelivery",
        "msg_legacydelivery"
      )
    ).toMatchObject({ state: "queued" })

    await queueThreadDelivery({
      location: { kind: "worktable" },
      threadId: "thr_rootdelivery",
      messageId: "msg_rootdelivery",
      authorId: "ptc_root_author",
      participantId: "ptc_root_agent",
      threadRevision: 1,
    })

    const migrated = JSON.parse(await readFile(deliveryFile, "utf8")) as {
      version: number
      deliveries: Array<{
        location?: unknown
        spaceId?: unknown
      }>
    }
    expect(migrated.version).toBe(4)
    expect(migrated.deliveries).toHaveLength(2)
    expect(migrated.deliveries[0]).toMatchObject({
      location: { kind: "space", spaceId: "legacy-space" },
    })
    expect(migrated.deliveries[0]).not.toHaveProperty("spaceId")
    expect(migrated.deliveries[1]).toMatchObject({
      location: { kind: "worktable" },
    })
  })

  it("hands a turn given back out again as itself, without what came since", async () => {
    const location = { kind: "worktable" } as const
    const ask = (messageId: string) =>
      queueThreadDelivery({
        location,
        threadId: "thr_turn_retry",
        messageId,
        authorId: "ptc_author",
        participantId: "ptc_agent",
        identityId: "idt_agent",
        threadRevision: 1,
      })
    await ask("msg_turn_one")
    await ask("msg_turn_two")
    const options = { allowWorktable: true, turns: true }
    const first = await claimThreadDelivery("ptc_agent", options)
    expect(first?.messages?.map((item) => item.messageId)).toEqual([
      "msg_turn_one",
      "msg_turn_two",
    ])
    await ask("msg_turn_later")
    await failThreadDelivery({
      messageId: first!.messageId,
      leaseId: first!.leaseId,
      participantId: "ptc_agent",
      retryable: true,
      spendAttempt: false,
      code: "ACCESS_CHANGED",
      message: "Access changed while it was being delivered.",
    })

    const again = await claimThreadDelivery("ptc_agent", options)
    expect(again?.turnId).toBe(first!.turnId)
    expect(again?.messages?.map((item) => item.messageId)).toEqual([
      "msg_turn_one",
      "msg_turn_two",
    ])
  })

  it("does not let an older scan revive a retired assignment", async () => {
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
  })

  it("doesn't count Worktable's own downtime as an agent's silence", async () => {
    const start = Date.now()
    const at = (offset: number) => new Date(start + offset).toISOString()
    const hold = (id: string, leaseExpiresAt: string, managed = false) => ({
      messageId: `msg_${id}`,
      threadId: `thr_${id}`,
      location: { kind: "worktable" },
      authorId: "ptc_owner",
      participantId: managed ? "ptc_grok" : "ptc_agent",
      identityId: managed ? "idt_grok" : "idt_agent",
      state: "working",
      revision: 2,
      attempts: 1,
      leaseId: `lease_${id}`,
      leaseExpiresAt,
      ...(managed ? { managedBy: "grok-bot" } : {}),
      createdAt: at(-15 * 60_000),
      updatedAt: at(-10 * 60_000),
    })
    // Worktable was down for ten minutes while these were held.
    const downtime = () =>
      writeFile(
        deliveryFile,
        `${JSON.stringify({
          type: "worktable.thread-deliveries",
          version: 4,
          canonicalRevisions: {},
          deliveries: [
            hold("runtime", at(-5 * 60_000)),
            hold("grok_passed", at(-5 * 60_000), true),
            hold("grok_ahead", at(20 * 60_000), true),
          ],
        })}\n`,
        "utf8"
      )
    const leases = async () =>
      (
        JSON.parse(await readFile(deliveryFile, "utf8")) as {
          deliveries: Array<{ messageId: string; state: string; leaseExpiresAt?: string }>
        }
      ).deliveries.map((record) => [record.messageId, record.state, record.leaseExpiresAt])

    // A process that never declared itself the server gives no grace: the
    // lapsed turn is settled at once.
    declareServerStart(null)
    await downtime()
    expect(await claimThreadDelivery("ptc_agent")).toMatchObject({
      messageId: "msg_runtime",
      interrupted: true,
    })
    expect((await leases()).slice(1)).toEqual([
      ["msg_grok_passed", "working", at(-5 * 60_000)],
      ["msg_grok_ahead", "working", at(20 * 60_000)],
    ])

    await downtime()
    declareServerStart(start)
    try {
      // Nothing is settled in the first minute after the server started.
      expect(await claimThreadDelivery("ptc_agent")).toBeNull()
      expect(await leases()).toEqual([
        ["msg_runtime", "working", at(60_000)],
        ["msg_grok_passed", "working", at(60_000)],
        // A Grok deadline past the one-minute floor is never moved.
        ["msg_grok_ahead", "working", at(20 * 60_000)],
      ])
      // Still silent a minute after start-up, the runtime's turn is settled
      // as any other: handed back once.
      setSystemTime(new Date(start + 61_000))
      expect(await claimThreadDelivery("ptc_agent")).toMatchObject({
        messageId: "msg_runtime",
        interrupted: true,
      })
    } finally {
      setSystemTime()
      declareServerStart(null)
    }
  })

  it("settles a session's lapsed turn after a restart without waiting for a write", async () => {
    const start = Date.now()
    // A session held this before the restart; its lease ends just after.
    await writeFile(
      deliveryFile,
      `${JSON.stringify({
        type: "worktable.thread-deliveries",
        version: 4,
        canonicalRevisions: {},
        deliveries: [
          {
            messageId: "msg_session",
            threadId: "thr_session",
            location: { kind: "worktable" },
            authorId: "ptc_owner",
            participantId: "ptc_agent",
            identityId: "idt_agent",
            state: "accepted",
            revision: 1,
            attempts: 1,
            leaseId: "lease_session",
            leaseExpiresAt: new Date(start + 2 * 60_000).toISOString(),
            session: { holdId: "wait_a" },
            createdAt: new Date(start - 60_000).toISOString(),
            updatedAt: new Date(start - 30_000).toISOString(),
          },
        ],
      })}\n`,
      "utf8"
    )
    // The server starts; its first look at the store sets the lease timer.
    declareServerStart(start - 5 * 60_000)
    try {
      setSystemTime(new Date(start + 2 * 60_000 + 1))
      await ensureSessionLapseTimer()
      const settled = await new Promise<{ state: string; interrupted?: boolean }>(
        (resolve) => {
          const check = async () => {
            const record = (
              JSON.parse(await readFile(deliveryFile, "utf8")) as {
                deliveries: Array<{ state: string; interrupted?: boolean }>
              }
            ).deliveries[0]!
            if (record.state !== "accepted") resolve(record)
            else setTimeout(check, 10)
          }
          void check()
        }
      )
      // Handed back once to the agent, as interrupted.
      expect(settled).toMatchObject({ state: "queued", interrupted: true })
    } finally {
      setSystemTime()
      declareServerStart(null)
    }
  })

  it("waits out access changes without spending delivery attempts", async () => {
    const location = { kind: "worktable" } as const
    await queueThreadDelivery({
      location,
      threadId: "thr_access_change",
      messageId: "msg_access_change",
      authorId: "ptc_author",
      participantId: "ptc_agent",
      identityId: "idt_agent",
      threadRevision: 1,
    })
    // More releases than the three attempts a delivery gets.
    for (let release = 0; release < 4; release++) {
      const claim = await claimThreadDelivery("ptc_agent")
      expect(claim?.messageId).toBe("msg_access_change")
      await failThreadDelivery({
        messageId: claim!.messageId,
        leaseId: claim!.leaseId,
        participantId: "ptc_agent",
        retryable: true,
        spendAttempt: false,
        code: "ACCESS_CHANGED",
        message: "Access changed while it was being delivered.",
      })
    }
    expect(
      await getThreadActivity(location, "thr_access_change", "msg_access_change", "idt_agent")
    ).toMatchObject({ state: "queued" })
  })

  it("schedules separate conversation identities independently", async () => {
    const location = { kind: "worktable" } as const
    for (const [index, identityId] of [
      "idt_researcher001",
      "idt_reviewer00001",
    ].entries()) {
      await queueThreadDelivery({
        location,
        threadId: "thr_concurrent_identity",
        messageId: `msg_concurrent000${index}`,
        authorId: "ptc_author",
        participantId: "ptc_agent",
        identityId,
        threadRevision: index + 1,
      })
    }

    const first = await claimThreadDelivery("ptc_agent")
    const second = await claimThreadDelivery("ptc_agent")
    expect([first?.identityId, second?.identityId]).toEqual([
      "idt_researcher001",
      "idt_reviewer00001",
    ])
  })

  it("accepts restored revisions after a workspace reset", async () => {
    const location = { kind: "worktable" } as const
    const delivery = {
      location,
      threadId: "thr_restored_delivery",
      messageId: "msg_restored_delivery",
      authorId: "ptc_author",
      participantId: "ptc_agent",
      identityId: "idt_agent",
      replied: false,
      createdAt: new Date().toISOString(),
    }
    await reconcileThreadDeliveries(
      "ptc_agent",
      [{ ...delivery, threadRevision: 8 }],
      {
        threads: [{ location, threadId: delivery.threadId, revision: 8 }],
      }
    )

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

  it("stay unconverted when the session holds can't be read, and convert on the next try", async () => {
    await writeFile(
      deliveryFile,
      await readFile(join(import.meta.dir, "fixtures/deliveries-before-turns.json"), "utf8"),
      "utf8"
    )
    // The pending list can't be read: here, a folder where its file belongs.
    const pending = join(appDir, "pending", `${workspaceCacheKey()}.json`)
    await mkdir(pending, { recursive: true })
    const converted = async () =>
      (JSON.parse(await readFile(deliveryFile, "utf8")) as { convertedAt?: string }).convertedAt
    declareServerStart()
    try {
      await expect(claimThreadDelivery("ptc_reader", { allowWorktable: true })).rejects.toThrow()
      expect(await converted()).toBeUndefined()
      await rm(pending, { recursive: true })
      await claimThreadDelivery("ptc_reader", { allowWorktable: true })
      expect(await converted()).toBeString()
    } finally {
      declareServerStart(null)
    }
  })
})
