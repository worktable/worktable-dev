import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Hono } from "hono"
import { setAppDirOverride } from "./app-storage.ts"
import { upsertAgentConnection } from "./agent-connection-store.ts"
import { onWatchingChange, subscribe } from "./mcp-events.ts"
import { waitForPending } from "./pending-wait.ts"
import { resolveParticipant } from "./participant-store.ts"
import { agentConnectionsRouter } from "./routes/agent-connections.ts"
import { authSessionRouter } from "./routes/auth-session.ts"
import { SESSION_COOKIE_NAME, setOwnerPassword } from "./session-store.ts"
import { createToken, verifyToken } from "./token-store.ts"
import { setWorkspaceRootOverride } from "./workspace.ts"

let appDir: string
let workspaceDir: string
let savedRequireAuth: string | undefined
let savedHosted: string | undefined
let app: Hono

function buildApp(): Hono {
  const next = new Hono()
  next.route("/auth", authSessionRouter)
  next.route("/api/agent-connections", agentConnectionsRouter)
  return next
}

function request(
  method: string,
  path = "/api/agent-connections",
  cookie?: string,
  body?: unknown
): Request {
  return new Request(`http://localhost${path}`, {
    method,
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

async function loginCookie(password: string): Promise<string> {
  const response = await app.fetch(
    new Request("http://localhost/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    })
  )
  const setCookie = response.headers.get("Set-Cookie")
  const value = setCookie?.match(
    new RegExp(`${SESSION_COOKIE_NAME}=([^;]+)`)
  )?.[1]
  if (!value) throw new Error(`Login failed (${response.status})`)
  return `${SESSION_COOKIE_NAME}=${value}`
}

beforeEach(async () => {
  appDir = await mkdtemp(join(tmpdir(), "worktable-agent-routes-app-"))
  workspaceDir = await mkdtemp(join(tmpdir(), "worktable-agent-routes-work-"))
  setAppDirOverride(appDir)
  setWorkspaceRootOverride(workspaceDir)
  savedRequireAuth = process.env["WORKTABLE_REQUIRE_AUTH"]
  savedHosted = process.env["WORKTABLE_HOSTED"]
  delete process.env["WORKTABLE_REQUIRE_AUTH"]
  delete process.env["WORKTABLE_HOSTED"]
  app = buildApp()
})

afterEach(async () => {
  if (savedRequireAuth === undefined)
    delete process.env["WORKTABLE_REQUIRE_AUTH"]
  else process.env["WORKTABLE_REQUIRE_AUTH"] = savedRequireAuth
  if (savedHosted === undefined) delete process.env["WORKTABLE_HOSTED"]
  else process.env["WORKTABLE_HOSTED"] = savedHosted
  setAppDirOverride(null)
  setWorkspaceRootOverride(null)
  await Promise.all([
    rm(appDir, { recursive: true, force: true }),
    rm(workspaceDir, { recursive: true, force: true }),
  ])
})

describe("agent connection routes", () => {
  it("lets only the signed-in owner manage agents on Worktable Cloud", async () => {
    process.env["WORKTABLE_HOSTED"] = "1"
    const response = await app.fetch(request("GET"))
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ required: "owner" })
  })

  it("connects an app with the name and access its owner chose", async () => {
    const password = "correct-horse-battery"
    await setOwnerPassword(password)
    const cookie = await loginCookie(password)
    process.env["WORKTABLE_REQUIRE_AUTH"] = "1"

    const connect = (body: Record<string, unknown>) =>
      app.fetch(request("POST", "/api/agent-connections", cookie, body))
    expect(
      (
        await app.fetch(
          request("POST", "/api/agent-connections", undefined, {
            client: "chatgpt-desktop",
          })
        )
      ).status
    ).toBe(401)
    expect((await connect({ client: "skynet" })).status).toBe(400)

    const created = await connect({
      client: "chatgpt-desktop",
      displayName: "Research GPT",
      level: "read-reply",
    })
    expect(created.status).toBe(201)
    const first = (await created.json()) as {
      token: string
      connection: Record<string, unknown> & { id: string }
    }
    expect(first.connection).toMatchObject({
      displayName: "Research GPT",
      platform: "chatgpt-desktop",
      access: "read-reply",
    })
    const scopes = (await verifyToken(first.token))?.scopes ?? []
    expect(scopes).toContain("annotations:reply")
    expect(scopes).not.toContain("docs:write")

    // Connecting it again starts from the agent it already is.
    const known = (await (
      await app.fetch(
        request("GET", "/api/agent-connections/apps/chatgpt-desktop", cookie)
      )
    ).json()) as { connection: { id: string } | null }
    expect(known.connection?.id).toBe(first.connection.id)

    // Connecting the same app again with no level keeps its access.
    const kept = (await (
      await connect({ client: "chatgpt-desktop" })
    ).json()) as typeof first
    expect(kept.connection).toMatchObject({ access: "read-reply" })
    expect(new Set((await verifyToken(kept.token))?.scopes)).toEqual(
      new Set(scopes)
    )

    // Connecting it again is the same agent, with the new access: here
    // checkboxes, as a Cloud from before levels sends them.
    const again = (await (
      await connect({
        client: "chatgpt-desktop",
        access: { threads: true, read: false, edit: false },
      })
    ).json()) as typeof first
    expect(again.connection.id).toBe(first.connection.id)
    expect(again.connection).toMatchObject({
      displayName: "Research GPT",
      access: "custom",
    })
    for (const token of [first.token, kept.token, again.token]) {
      expect((await verifyToken(token))?.scopes).not.toContain("docs:read")
    }
  })

  it("shows which agents answer what's sent to them on their own", async () => {
    const password = "correct-horse-battery"
    await setOwnerPassword(password)
    const cookie = await loginCookie(password)
    process.env["WORKTABLE_REQUIRE_AUTH"] = "1"
    process.env["WORKTABLE_MCP_MODERN"] = "1"
    process.env["WORKTABLE_MCP_PREVIEW"] = "1"
    try {
      const connect = async (client: string | null, displayName?: string) => {
        const created = (await (
          await app.fetch(
            request("POST", "/api/agent-connections", cookie, {
              client,
              displayName,
            })
          )
        ).json()) as { token: string }
        const identity = (await verifyToken(created.token))!
        await resolveParticipant(identity)
        return identity
      }
      // Like sign-ins on Cloud: no recorded app, so their names say which.
      const chat = await connect(null, "ChatGPT")
      const named = await connect(null, "Claude")
      const session = await connect("claude-code")
      // Codex CLI and ChatGPT Desktop share settings and get no events: a
      // running chat waits, as a Claude Code session does.
      await connect("codex")
      const desktop = await connect("chatgpt-desktop", "ChatGPT Desktop")
      const autoReplies = async () => {
        const listed = (await (
          await app.fetch(request("GET", "/api/agent-connections", cookie))
        ).json()) as {
          connections: Array<{ displayName: string; autoReply?: unknown }>
        }
        return Object.fromEntries(
          listed.connections.map((c) => [c.displayName, c.autoReply])
        )
      }
      expect(await autoReplies()).toEqual({
        ChatGPT: { kind: "chat", state: "off" },
        "Claude Code": { kind: "session", state: "off" },
        Claude: { kind: "task", state: "off" },
        "Codex CLI": { kind: "session", state: "off" },
        "ChatGPT Desktop": { kind: "session", state: "off" },
      })

      // ChatGPT subscribes from a chat; Claude Code waits in its session.
      // Open screens hear of it once it's saved, so a refetch then sees it.
      const heard = new Promise<Record<string, unknown>>((resolve) => {
        const off = onWatchingChange(() => {
          off()
          resolve(autoReplies())
        })
      })
      await subscribe(
        { identity: chat, origin: "https://worktable.example" },
        {
          name: "item.sent_to_you",
          delivery: {
            mode: "webhook",
            url: "https://receiver.example/cb",
            secret: `whsec_${Buffer.alloc(32, 7).toString("base64")}`,
          },
        },
        {
          resolve: async () => ["93.184.216.34"],
          fetch: async (_url, init) =>
            Response.json({
              challenge: (
                JSON.parse(String(init.body)) as { challenge: string }
              ).challenge,
            }),
        }
      )
      expect((await heard)["ChatGPT"]).toEqual({ kind: "chat", state: "on" })
      await waitForPending(session, {}, { seconds: 0 })
      await waitForPending(desktop, {}, { seconds: 0 })
      expect(await autoReplies()).toEqual({
        ChatGPT: { kind: "chat", state: "on" },
        "Claude Code": { kind: "session", state: "on" },
        Claude: { kind: "task", state: "off" },
        "Codex CLI": { kind: "session", state: "off" },
        "ChatGPT Desktop": { kind: "session", state: "on" },
      })

      // What an agent does outweighs what its name suggests.
      await waitForPending(named, {}, { seconds: 0 })
      expect((await autoReplies())["Claude"]).toEqual({
        kind: "session",
        state: "on",
      })
    } finally {
      delete process.env["WORKTABLE_MCP_MODERN"]
      delete process.env["WORKTABLE_MCP_PREVIEW"]
    }
  })

  it("requires the owner and disconnects the verified credential", async () => {
    const password = "correct-horse-battery"
    await setOwnerPassword(password)
    const cookie = await loginCookie(password)
    process.env["WORKTABLE_REQUIRE_AUTH"] = "1"

    const credential = await createToken({
      scopes: ["threads:*"],
      agent: "openclaw@oci_route_test",
    })
    await upsertAgentConnection({
      target: {
        kind: "agent-adapter",
        adapter: "openclaw",
        installationId: "oci_route_test",
      },
      mode: "always-on",
      participant: {
        id: "ptc_route_test_123",
        kind: "agent",
        name: "Atlas",
      },
      machine: "studio",
      credentialId: credential.metadata.id,
    })

    expect((await app.fetch(request("GET"))).status).toBe(401)

    const listed = await app.fetch(
      request("GET", "/api/agent-connections", cookie)
    )
    expect(listed.status).toBe(200)
    const body = (await listed.json()) as {
      connections: Array<Record<string, unknown> & { id: string }>
    }
    expect(body.connections).toHaveLength(1)
    expect(body.connections[0]?.["credentialId"]).toBeUndefined()
    expect(body.connections[0]).toMatchObject({
      authKind: "local-token",
      displayName: "Atlas",
      platform: "openclaw",
      icon: null,
      access: "custom",
    })

    const path = `/api/agent-connections/${body.connections[0]!.id}`
    const updated = await app.fetch(
      request("PATCH", path, cookie, {
        displayName: "Research Claw",
        icon: "flask-conical",
        level: "read-reply",
      })
    )
    expect(updated.status).toBe(200)
    const afterUpdate = (await (
      await app.fetch(request("GET", "/api/agent-connections", cookie))
    ).json()) as { connections: Array<Record<string, unknown>> }
    expect(afterUpdate.connections[0]).toMatchObject({
      displayName: "Research Claw",
      participant: { name: "Research Claw" },
      icon: "flask-conical",
      access: "read-reply",
    })
    // The agent's own credential now carries exactly the chosen access.
    const scopes = (await verifyToken(credential.token))?.scopes ?? []
    expect(scopes).toContain("docs:read")
    expect(scopes).not.toContain("docs:write")

    // An always-on agent answers what's sent to it, so it can't be Read Only.
    const withoutThreads = await app.fetch(
      request("PATCH", path, cookie, { level: "read-only" })
    )
    expect(withoutThreads.status).toBe(400)
    expect((await verifyToken(credential.token))?.scopes).toEqual(scopes)

    // An agent may rename its own participant; Settings shows that name.
    const identity = (await verifyToken(credential.token))!
    await resolveParticipant(identity, { name: "Self Named Claw" })
    expect(
      (
        (await (
          await app.fetch(request("GET", "/api/agent-connections", cookie))
        ).json()) as { connections: Array<{ displayName: string }> }
      ).connections[0]?.displayName
    ).toBe("Self Named Claw")

    const platformLogo = await app.fetch(
      request("PATCH", path, cookie, { icon: null })
    )
    expect(platformLogo.status).toBe(200)
    expect(
      ((await platformLogo.json()) as { connection: { icon: unknown } })
        .connection.icon
    ).toBeNull()

    expect((await app.fetch(request("DELETE", path, cookie))).status).toBe(200)
    expect((await app.fetch(request("DELETE", path, cookie))).status).toBe(200)
    expect(await verifyToken(credential.token)).toBeNull()

    const after = await app.fetch(
      request("GET", "/api/agent-connections", cookie)
    )
    expect(await after.json()).toMatchObject({ connections: [] })
  })
})
