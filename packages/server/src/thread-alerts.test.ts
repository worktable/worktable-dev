import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Hono } from "hono"
import { setAppDirOverride } from "./app-storage.ts"
import { ownerIdentity, trustedLocalIdentity } from "./auth.ts"
import { participantKey, resolveParticipant } from "./participant-store.ts"
import { listPhones } from "./phone-store.ts"
import { pushRouter } from "./routes/push.ts"
import { rotateSessionSecret, setOwnerPassword } from "./session-store.ts"
import { activateLocalTeams } from "./team-activation.ts"
import { clearTeamAuthInstances } from "./team-auth.ts"
import { closeTeamDatabases, requireTeamDatabase } from "./team-database.ts"
import {
  newestForMember,
  noteThreadRead,
  startThreadAlerts,
} from "./thread-alerts.ts"
import { postThreadMessage } from "./thread-service.ts"
import { readThread } from "./thread-store.ts"
import type { TokenIdentity } from "./token-store.ts"
import { createPushKeys } from "./web-push.ts"
import {
  prepareWorkspaceTarget,
  setWorkspaceRootOverride,
} from "./workspace.ts"

const location = { kind: "worktable" as const }
const origin = "http://localhost:7481"
const realFetch = globalThis.fetch
const savedRequireAuth = process.env["WORKTABLE_REQUIRE_AUTH"]
let root: string
let stop: () => void
/** The urgency of each message handed to Google: high alerts, low clears. */
let sent: string[]

function agent(name: string): TokenIdentity {
  return {
    user: "owner",
    workspace: "test",
    scopes: ["threads:*"],
    agent: `codex@${name}`,
    principal: {
      id: `local-token:${name}`,
      type: "agent",
      displayName: name,
      authorizedBy: "local:owner",
    },
  }
}
const atlas = agent("Atlas")
const finn = agent("Finn")

async function participantId(identity: TokenIdentity): Promise<string> {
  return (await resolveParticipant(identity)).participant.id
}

function post(
  author: TokenIdentity,
  body: string,
  more: Partial<Parameters<typeof postThreadMessage>[1]> = {}
) {
  return postThreadMessage(author, {
    location,
    body,
    idempotencyKey: crypto.randomUUID(),
    ...more,
  })
}

/** Sign this phone up the way the app does. */
async function addPhone(cookie = "", endpoint = "/fcm/send/phone") {
  const app = new Hono()
  app.use("/api/*", trustedLocalIdentity())
  app.route("/api/push", pushRouter)
  return app.request(`${origin}/api/push/phone`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({
      endpoint: new URL(endpoint, "https://fcm.googleapis.com").href,
      p256dh: createPushKeys().publicKey,
      auth: Buffer.alloc(16, 1).toString("base64url"),
    }),
  })
}

async function untilSent(count: number): Promise<void> {
  const deadline = Date.now() + 3_000
  // test-policy: external-readiness-backoff
  while (sent.length < count && Date.now() < deadline) await Bun.sleep(5)
  expect(sent).toHaveLength(count)
}

async function untilNoPhones(): Promise<void> {
  const deadline = Date.now() + 3_000
  while ((await listPhones()).length && Date.now() < deadline)
    // test-policy: external-readiness-backoff
    await Bun.sleep(5)
  expect(await listPhones()).toEqual([])
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "worktable-thread-alerts-"))
  setAppDirOverride(join(root, "app"))
  setWorkspaceRootOverride(join(root, "workspace"))
  prepareWorkspaceTarget(join(root, "workspace"), "create")
  delete process.env["WORKTABLE_REQUIRE_AUTH"]
  sent = []
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    sent.push(new Headers(init?.headers).get("Urgency") ?? "")
    return new Response(null, { status: 201 })
  }) as typeof fetch
  stop = startThreadAlerts()
})

afterEach(async () => {
  stop()
  globalThis.fetch = realFetch
  if (savedRequireAuth !== undefined)
    process.env["WORKTABLE_REQUIRE_AUTH"] = savedRequireAuth
  clearTeamAuthInstances()
  closeTeamDatabases()
  setWorkspaceRootOverride(null)
  setAppDirOverride(null)
  await rm(root, { recursive: true, force: true })
})

test("a message alerts the people it is for, and nobody it passes by", async () => {
  const owner = ownerIdentity()
  const me = await participantId(owner)
  await resolveParticipant(atlas, { name: "Atlas" })
  const kind = async (threadId: string, since = 0) =>
    newestForMember(await readThread(location, threadId), me, since)?.alert.kind

  const asked = await post(atlas, "Which one?", { to: me, expectsReply: true })
  const { threadId } = asked
  expect(await kind(threadId)).toBe("question")

  // Their own answer settles it.
  await post(owner, "The first.", { threadId, expectsReply: false })
  expect(await kind(threadId)).toBeUndefined()

  // Between agents: it asks another agent, so it isn't for them.
  const other = await post(finn, "@Atlas can you check the total?", {
    threadId,
    responseIdentityId: (await readThread(location, threadId)).identities.find(
      ({ name }) => name === "Atlas"
    )!.id,
  })
  expect(await kind(threadId)).toBeUndefined()
  await post(atlas, "It adds up.", {
    threadId,
    inReplyTo: other.messageId,
    expectsReply: false,
  })
  expect(await kind(threadId)).toBeUndefined()

  // An answer to them, and then one to everyone in a thread they are in.
  await post(owner, "Thanks both.", { threadId, expectsReply: false })
  await post(finn, "Any time.", { threadId, expectsReply: false })
  expect(await kind(threadId)).toBe("reply")
  const news = await post(finn, "The room is booked.", {
    to: me,
    expectsReply: false,
  })
  await post(finn, "And paid.", {
    threadId: news.threadId,
    expectsReply: false,
  })
  expect(await kind(news.threadId, 1)).toBe("message")
})

test("a phone is told once, cleared once, and never after signing out everywhere", async () => {
  await setOwnerPassword("synthetic-password")
  expect((await addPhone()).status).toBe(200)
  const owner = ownerIdentity()
  const me = await participantId(owner)

  const first = await post(atlas, "Which one?", { to: me, expectsReply: true })
  await untilSent(1)
  noteThreadRead(participantKey(owner), location, first.threadId, 1)
  noteThreadRead(participantKey(owner), location, first.threadId, 1)
  await untilSent(2)
  expect(sent).toEqual(["high", "low"])

  await rotateSessionSecret()
  await post(atlas, "And this?", { to: me, expectsReply: true })
  await untilNoPhones()

  expect((await addPhone()).status).toBe(200)
  await setOwnerPassword("another-synthetic-password")
  await post(atlas, "Or this?", { to: me, expectsReply: true })
  await untilNoPhones()
  expect(sent).toHaveLength(2)
})

test("with Teams a phone hears nothing once its member's sign-in is gone", async () => {
  const activated = await activateLocalTeams(
    origin,
    {
      name: "Alice",
      email: "alice@example.test",
      password: "Synthetic-members-only-123",
    },
    ownerIdentity()
  )
  const cookie = activated.headers
    .getSetCookie()
    .map((value) => value.split(";", 1)[0])
    .join("; ")
  expect((await addPhone(cookie)).status).toBe(200)
  // What removing a member and signing out both do.
  requireTeamDatabase().query("DELETE FROM session").run()
  const alice = await participantId(activated.identity)
  await post(atlas, "Which one?", { to: alice, expectsReply: true })
  await untilNoPhones()
  expect(sent).toEqual([])
})

test("only Google's push service can be given as a phone's address", async () => {
  for (const endpoint of [
    "http://fcm.googleapis.com/fcm/send/phone",
    "https://fcm.googleapis.com.example.test/fcm/send/phone",
    "https://fcm.googleapis.com@127.0.0.1/fcm/send/phone",
    "https://127.0.0.1/fcm/send/phone",
  ])
    expect((await addPhone("", endpoint)).status).toBe(400)
  expect(await listPhones()).toEqual([])
})
