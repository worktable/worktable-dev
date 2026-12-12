import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Hono } from "hono"
import { ACTOR_HEADERS, GATEWAY_HEADER } from "@worktable/hosted-contract"
import { setAppDirOverride } from "./app-storage.ts"
import {
  cloudAutoReplies,
  watchingParticipants,
  type EventsTransport,
} from "./mcp-events.ts"
import { resolveParticipant } from "./participant-store.ts"
import {
  routeAutoReplyRouter,
  setAutoReplyTransportForTests,
} from "./routes/route-auto-reply.ts"
import { routeLocateRouter } from "./routes/route-locate.ts"
import { ensureWorkspaceManifest, setWorkspaceRootOverride } from "./workspace.ts"

// Cloud keeps a claude.ai agent's Auto-reply subscribed in each of its
// Worktables, with the gateway's secret and no credential of the agent's.
// The relay address is stood in for with a transport.

const ORIGIN = "https://app.example.test"
const SECRET = "gateway-secret-for-tests-0123456789abcdef"
const OWNER = "user_owner"
// claude.ai's client id is a URL, colons and all.
const AGENT = `oauth:https://claude.ai/oauth/mcp-oauth-client-metadata:${OWNER}`
const RELAY = `${ORIGIN}/api/mcp/events/relay/${"a".repeat(64)}/relay_0123456789abcdefghijkl`
const RELAY_SECRET = `whsec_${Buffer.alloc(32, 9).toString("base64")}`
const ENV: Record<string, string> = {
  WORKTABLE_HOSTED: "1",
  WORKTABLE_CLOUD_ROUTED: "1",
  WORKTABLE_GATEWAY_SECRET: SECRET,
  WORKTABLE_OWNER_SUBJECT: OWNER,
  WORKTABLE_RESOURCE_URL: `${ORIGIN}/api/mcp`,
}

let workspaceDir = ""
let appDir = ""
const saved: Record<string, string | undefined> = {}
// Mounted as the server mounts them: locate's credential check covers the rest of /api/route.
const app = new Hono()
app.route("/api/route", routeAutoReplyRouter)
app.route("/api/route", routeLocateRouter)

/** The relay address, answering the Worktable's challenge. */
const relay: EventsTransport = {
  resolve: async () => ["93.184.216.34"],
  fetch: async (_url, init) => {
    const body = JSON.parse(String(init.body)) as { type?: string; challenge?: string }
    return body.type === "verification"
      ? Response.json({ challenge: body.challenge })
      : new Response(null, { status: 200 })
  },
}

/** What the gateway sends for an agent: its secret and the agent it names. */
function ask(
  body: unknown,
  { secret = SECRET, agent = AGENT, authorizedBy = `workos:${OWNER}` } = {}
) {
  return app.fetch(
    new Request(`${ORIGIN}/api/route/auto-reply`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        [GATEWAY_HEADER]: secret,
        [ACTOR_HEADERS.ID]: agent,
        [ACTOR_HEADERS.TYPE]: "agent",
        [ACTOR_HEADERS.NAME]: "Claude",
        [ACTOR_HEADERS.AUTHORIZED_BY]: authorizedBy,
        [ACTOR_HEADERS.SCOPES]: JSON.stringify(["threads:read", "threads:write", "annotations:read"]),
      },
      body: JSON.stringify(body),
    })
  )
}

beforeEach(async () => {
  workspaceDir = await mkdtemp(join(tmpdir(), "worktable-auto-reply-ws-"))
  appDir = await mkdtemp(join(tmpdir(), "worktable-auto-reply-app-"))
  setWorkspaceRootOverride(workspaceDir)
  setAppDirOverride(appDir)
  ensureWorkspaceManifest()
  for (const [name, value] of Object.entries(ENV)) {
    saved[name] = process.env[name]
    process.env[name] = value
  }
  setAutoReplyTransportForTests(relay)
})

afterEach(async () => {
  setAutoReplyTransportForTests(undefined)
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  setWorkspaceRootOverride(null)
  setAppDirOverride(null)
  await Promise.all([
    rm(workspaceDir, { recursive: true, force: true }),
    rm(appDir, { recursive: true, force: true }),
  ])
})

describe("Cloud keeping an agent's Auto-reply subscribed", () => {
  it("subscribes the agent the gateway names, at its relay address, for an hour", async () => {
    const subscribed = await ask({ action: "subscribe", url: RELAY, secret: RELAY_SECRET })
    expect(subscribed.status).toBe(200)
    const { refreshBefore } = (await subscribed.json()) as { refreshBefore: string }
    // An hour, whatever the agent's own sign-in would have allowed.
    expect(Date.parse(refreshBefore) - Date.now()).toBeGreaterThan(59 * 60_000)

    // It is the participant the agent's own calls are, kept apart from what
    // the agent watches for itself.
    const { participant } = await resolveParticipant({
      agent: null,
      principal: { id: AGENT, type: "agent", displayName: "Claude", authorizedBy: `workos:${OWNER}` },
    })
    expect(await cloudAutoReplies()).toEqual(new Set([participant.id]))
    expect((await watchingParticipants()).has(participant.id)).toBe(false)

    expect((await ask({ action: "unsubscribe", url: RELAY })).status).toBe(200)
    expect(await cloudAutoReplies()).toEqual(new Set())
  })

  it("takes only the gateway, an agent this Worktable knows, and a relay address", async () => {
    const subscribe = { action: "subscribe", url: RELAY, secret: RELAY_SECRET }
    expect((await ask(subscribe, { secret: "not-the-gateway-secret-0123456789abc" })).status).toBe(404)
    // Someone else's agent, or one that claims another person authorized it.
    expect((await ask(subscribe, { agent: "oauth:https://claude.ai/oauth/mcp-oauth-client-metadata:user_other", authorizedBy: "workos:user_other" })).status).toBe(403)
    expect((await ask(subscribe, { authorizedBy: "workos:user_other" })).status).toBe(403)
    // Only Cloud's relay addresses get the longer life.
    const elsewhere = await ask({ ...subscribe, url: "https://receiver.example.test/hook" })
    expect(elsewhere.status).toBe(400)
    // Off a routed Cloud Worktable, there is no such route.
    delete process.env["WORKTABLE_CLOUD_ROUTED"]
    expect((await ask(subscribe)).status).toBe(404)
    expect(await cloudAutoReplies()).toEqual(new Set())
  })
})
