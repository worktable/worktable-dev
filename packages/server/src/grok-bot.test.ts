import { WAKE_RETRIES } from "./agent-wake.ts"
import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test"
import { mkdtemp, rm, stat, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Hono } from "hono"
import { setAppDirOverride } from "./app-storage.ts"
import { setWorkspaceRootOverride, workspaceCacheKey } from "./workspace.ts"
import { resolveParticipant } from "./participant-store.ts"
import type { TokenIdentity } from "./token-store.ts"
import {
  acceptDelivery,
  claimNextThreadDelivery,
  listThreadParticipants,
  postThreadMessage,
} from "./thread-service.ts"
import { grokBotRouter } from "./routes/grok-bot.ts"
import { grokBotInventory } from "./grok-bot-connections.ts"
import {
  readGrokBots, updateGrokBot,
} from "./grok-bot-store.ts"
import {
  grokBotDeliveries, getThreadActivity, expireGrokBotDeliveries,
} from "./thread-delivery-store.ts"
import { startGrokBotRuntime } from "./grok-bot-runtime.ts"
import {
  drainWorkspaceChanges,
  onWorkspaceChange,
} from "./workspace-events.ts"
import { listPending } from "./pending.ts"

async function expire(messageId: string) {
  const path = join(appDir, "thread-deliveries", `${workspaceCacheKey()}.json`)
  const file = JSON.parse(await readFile(path, "utf8"))
  file.deliveries.find(
    (d: { messageId: string }) => d.messageId === messageId
  ).leaseExpiresAt = new Date(0).toISOString()
  await writeFile(path, JSON.stringify(file))
  await expireGrokBotDeliveries(participantId)
}

async function verified() {
  const connection = await configure()
  await updateGrokBot(connection, { verifiedAt: new Date().toISOString() })
  return connection
}

const grok: TokenIdentity = {
  user: "owner",
  workspace: "test",
  credentialClass: "resource",
  agent: null,
  scopes: ["threads:*"],
  principal: {
    id: "oauth:grok:owner",
    type: "agent",
    displayName: "Grok Bot",
    authorizedBy: "workos:owner",
  },
}
const owner: TokenIdentity = {
  user: "owner",
  workspace: "test",
  agent: null,
  scopes: ["*"],
  principal: { id: "local:owner", type: "human", displayName: "Owner" },
}
let appDir: string
let workspaceDir: string
let participantId: string
let stop: (() => Promise<void>) | undefined
let app: Hono
const url = "https://api2.cursor.sh/automations/webhook/test_routine"
const secret = "test-routine-secret-never-return"
const base = `/grok/${encodeURIComponent(grok.principal.id)}`

beforeEach(async () => {
  appDir = await mkdtemp(join(tmpdir(), "worktable-grok-app-"))
  workspaceDir = await mkdtemp(join(tmpdir(), "worktable-grok-workspace-"))
  setAppDirOverride(appDir)
  setWorkspaceRootOverride(workspaceDir)
  participantId = (await resolveParticipant(grok)).participant.id
  await claimNextThreadDelivery(grok, 0, 2)
  app = new Hono()
  app.use("*", async (c, next) => {
    c.set("identity", owner)
    await next()
  })
  app.route("/grok", grokBotRouter)
})
afterEach(async () => {
  await stop?.()
  stop = undefined
  await drainWorkspaceChanges()
  setAppDirOverride(null)
  setWorkspaceRootOverride(null)
  await Promise.all([
    rm(appDir, { recursive: true, force: true }),
    rm(workspaceDir, { recursive: true, force: true }),
  ])
})
async function configure() {
  const response = await app.request(`${base}/configuration`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ webhookUrl: url, webhookKey: secret }),
  })
  expect(response.status).toBe(200)
  return (await readGrokBots())[0]!
}
async function assign(body: string) {
  return postThreadMessage(owner, {
    location: { kind: "worktable" },
    to: participantId,
    body,
    idempotencyKey: body,
    expectsReply: true,
  })
}
function fakeFetch(
  onRequest: (input: string, init: RequestInit) => void,
  status = 200
): typeof fetch {
  return (async (input: string, init: RequestInit) => {
    onRequest(input, init)
    return new Response(null, { status })
  }) as unknown as typeof fetch
}

describe("Grok Bot", () => {

  it("verifies an authenticated reply round trip, then drains two threads sequentially", async () => {
    // The key goes only to Grok's own webhook, never to another host.
    for (const webhookUrl of [
      "https://api2.cursor.sh.evil.test/automations/webhook/a",
      "https://localhost/automations/webhook/a",
      "http://api2.cursor.sh/automations/webhook/a",
    ])
      expect(
        (
          await app.request(`${base}/configuration`, {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ webhookUrl, webhookKey: secret }),
          })
        ).status
      ).toBe(400)
    expect(await readGrokBots()).toEqual([])
    await configure()
    const request = await app.request(`${base}/check`, { method: "POST" })
    expect(request.status).toBe(200)
    const { probe } = await request.json()
    const woken = Promise.withResolvers<void>()
    const requests: RequestInit[] = []
    stop = startGrokBotRuntime({
      fetch: fakeFetch((input, init) => {
        expect(input).toBe(url)
        requests.push(init)
        woken.resolve()
      }),
    })
    await woken.promise
    expect((await grokBotInventory([])).grokBots[0]?.status).toBe("checking")
    expect(JSON.parse(String(requests[0]!.body))).toMatchObject({
      version: 1,
      event: "worktable.inbox.ready",
    })
    expect(Object.keys(JSON.parse(String(requests[0]!.body))).sort()).toEqual([
      "event",
      "version",
      "wakeId",
    ])
    const claim = (await claimNextThreadDelivery(grok, 0, 2))!
    expect(claim.messageId).toBe(probe.messageId)
    expect(Date.parse(claim.leaseExpiresAt) - Date.now()).toBeGreaterThan(
      29 * 60_000
    )
    const clock = jest.spyOn(Date, "now").mockReturnValue(Date.now() + 61_000)
    try {
      await acceptDelivery(grok, claim.messageId, claim.leaseId)
      expect(
        (await grokBotDeliveries(participantId)).find(
          (d) => d.messageId === claim.messageId
        )?.leaseExpiresAt
      ).toBe(claim.leaseExpiresAt)
    } finally {
      clock.mockRestore()
    }
    const ready = Promise.withResolvers<void>()
    const off = onWorkspaceChange((event) => {
      if (event.type === "participants") ready.resolve()
    })
    try {
      const reply = {
        location: claim.location,
        threadId: claim.threadId,
        body: "Grok Bot is connected.",
        authorIdentityId: claim.identityId,
        deliveryLeaseId: claim.leaseId,
        inReplyTo: claim.messageId,
        responseTo: claim.messageId,
        responseIdentityId: null,
        idempotencyKey: "probe-reply",
      }
      const [posted, duplicate] = await Promise.all([
        postThreadMessage(grok, reply),
        postThreadMessage(grok, reply),
      ])
      expect(duplicate.messageId).toBe(posted.messageId)
      // The first response can be lost: an identical retry succeeds after the lease was retired.
      expect((await postThreadMessage(grok, reply)).messageId).toBe(
        posted.messageId
      )
      await ready.promise
      expect((await readGrokBots())[0]?.verifiedAt).toBeDefined()
    } finally {
      off()
    }
    expect(
      (await listThreadParticipants(owner)).find((p) => p.id === participantId)
        ?.alwaysOn
    ).toBe(true)
    await assign("First task")
    await assign("Second task")
    const first = (await claimNextThreadDelivery(grok, 0, 2))!
    expect(await claimNextThreadDelivery(grok, 0, 2)).toBeNull()
    await acceptDelivery(grok, first.messageId, first.leaseId)
    const reply = {
      location: first.location,
      threadId: first.threadId,
      authorIdentityId: first.identityId,
      responseTo: first.messageId,
      responseIdentityId: null,
      body: "Done",
      idempotencyKey: "first-reply",
    }
    await expect(postThreadMessage(grok, reply)).rejects.toMatchObject({
      code: "LEASE_LOST",
    })
    await expect(
      postThreadMessage(grok, {
        ...reply,
        responseTo: undefined,
        inReplyTo: first.messageId,
      })
    ).rejects.toMatchObject({ code: "LEASE_LOST" })
    await postThreadMessage(grok, { ...reply, deliveryLeaseId: first.leaseId })
    const second = await claimNextThreadDelivery(grok, 0, 2)
    expect(second?.messageId).not.toBe(first.messageId)
    expect(second).not.toBeNull()
    const publicState = JSON.stringify(await grokBotInventory([]))
    expect(publicState).not.toContain(secret)
    expect(publicState).not.toContain(url)
    expect(
      (await stat(join(appDir, "grok-bots", `${workspaceCacheKey()}.json`)))
        .mode & 0o777
    ).toBe(0o600)
  })

  it("survives restart, keeps an uncertain run for an explicit retry and takes other work", async () => {
    const connection = await verified()
    const task = await assign("Potential external work")
    // Grok answers the last wake it would get; the claim spends that wake,
    // so a restart can't mistake it for one Grok never answered.
    await updateGrokBot(connection, {
      wake: { id: "wake_last", attempts: WAKE_RETRIES.length, nextAt: 0 },
    })
    const claim = (await claimNextThreadDelivery(grok, 0, 2))!
    await acceptDelivery(grok, claim.messageId, claim.leaseId)
    await expire(task.messageId)
    let wakes = 0
    stop = startGrokBotRuntime({
      fetch: fakeFetch(() => {
        wakes++
      }),
    })
    await stop()
    stop = undefined
    expect(wakes).toBe(0)
    expect(await claimNextThreadDelivery(grok, 0, 2)).toBeNull()
    expect((await grokBotInventory([])).grokBots[0]).toMatchObject({
      status: "needs-attention",
      uncertain: { messageId: task.messageId },
    })
    // The person who asked is told no reply came, not that it never arrived.
    expect((await listPending(owner)).items).toContainEqual(
      expect.objectContaining({ kind: "deliveryFailed", unconfirmed: true })
    )
    // A later request in the same thread wakes the Bot and is claimed; the
    // uncertain one is never handed out again on its own.
    const later = await postThreadMessage(owner, {
      location: claim.location,
      threadId: claim.threadId,
      to: participantId,
      body: "The next hourly search",
      idempotencyKey: "next-search",
      expectsReply: true,
    })
    const woken = Promise.withResolvers<void>()
    stop = startGrokBotRuntime({ fetch: fakeFetch(() => woken.resolve()) })
    await woken.promise
    await stop()
    stop = undefined
    const next = (await claimNextThreadDelivery(grok, 0, 2))!
    expect(next.messageId).toBe(later.messageId)
    await acceptDelivery(grok, next.messageId, next.leaseId)
    await postThreadMessage(grok, {
      location: next.location,
      threadId: next.threadId,
      authorIdentityId: next.identityId,
      responseTo: next.messageId,
      responseIdentityId: null,
      body: "Next search done",
      idempotencyKey: "next-search-reply",
      deliveryLeaseId: next.leaseId,
    })
    expect(await claimNextThreadDelivery(grok, 0, 2)).toBeNull()
    expect((await grokBotInventory([])).grokBots[0]).toMatchObject({
      uncertain: { messageId: task.messageId },
    })
    const reply = {
      location: claim.location,
      threadId: claim.threadId,
      authorIdentityId: claim.identityId,
      responseTo: claim.messageId,
      responseIdentityId: null,
      body: "Late reply",
      idempotencyKey: "late-reply",
    }
    await expect(postThreadMessage(grok, reply)).rejects.toMatchObject({
      code: "LEASE_LOST",
    })
    await expect(
      postThreadMessage(grok, { ...reply, deliveryLeaseId: claim.leaseId })
    ).rejects.toMatchObject({ code: "LEASE_LOST" })
    expect(
      (await app.request(`${base}/retry`, { method: "POST" })).status
    ).toBe(200)
    const retry = (await claimNextThreadDelivery(grok, 0, 2))!
    expect(retry.messageId).toBe(claim.messageId)
    expect(retry.leaseId).not.toBe(claim.leaseId)
    await acceptDelivery(grok, retry.messageId, retry.leaseId)
    await expect(
      postThreadMessage(grok, { ...reply, deliveryLeaseId: claim.leaseId })
    ).rejects.toMatchObject({ code: "LEASE_LOST" })
    await postThreadMessage(grok, { ...reply, deliveryLeaseId: retry.leaseId })
    expect(
      (await getThreadActivity(claim.location, claim.threadId, claim.messageId))
        ?.state
    ).toBe("replied")
  })
})
