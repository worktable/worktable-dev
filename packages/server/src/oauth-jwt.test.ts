import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test"
import {
  mkdtempSync,
  rmSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Hono } from "hono"
import { SignJWT, exportJWK, generateKeyPair } from "jose"
import { setAppDirOverride } from "./app-storage.ts"
import {
  getServerSettings,
  invalidateServerSettingsCache,
} from "./settings-store.ts"
import {
  ensureWorkspaceManifest,
  setWorkspaceRootOverride,
} from "./workspace.ts"
import {
  requireIdentity,
  requireMintAuth,
  trustedLocalIdentity,
  wsAuthRequired,
} from "./auth.ts"
import {
  resetAuthServerJwtState,
  verifyAuthServerJwt,
} from "./oauth-jwt.ts"
import { ACTOR_HEADERS, GATEWAY_HEADER } from "./hosted.ts"
import { systemRouter } from "./routes/system.ts"
import { workspaceRouter } from "./routes/workspace.ts"

// AS-issued JWT validation, exercised against a REAL authorization server:
// a local Bun server publishing RFC 8414 metadata and a JWKS, with tokens
// signed by a real RS256 keypair.

const OWNER_SUB = "user_01TESTOWNER0000000000000000"
const RESOURCE = "https://tenant.example.test/mcp"

let as: ReturnType<typeof Bun.serve>
let asUrl = ""
let signingKey: CryptoKey
let publicJwk: Record<string, unknown>
// A second key the AS does NOT publish — signatures from it must fail.
let rogueKey: CryptoKey

const ENV_KEYS = [
  "WORKTABLE_AUTH_SERVER_URL",
  "WORKTABLE_OWNER_SUBJECT",
  "WORKTABLE_RESOURCE_URL",
  "WORKTABLE_LEGACY_RESOURCE_URL",
  "WORKTABLE_MCP_TOKEN",
  "HOST",
  "WORKTABLE_REQUIRE_AUTH",
  "WORKTABLE_HOSTED",
  "WORKTABLE_GATEWAY_SECRET",
  "WORKTABLE_CLOUD_WORKSPACE_ID",
  "WORKTABLE_BROWSER_ASSERTION_KEYRING",
  "WORKTABLE_PUBLIC_URL",
  "WORKTABLE_CLOUD_ROUTED",
]
let savedEnv: Record<string, string | undefined>
let tempDir: string
let workspaceDir: string

beforeAll(async () => {
  const pair = await generateKeyPair("RS256")
  signingKey = pair.privateKey as CryptoKey
  publicJwk = {
    ...(await exportJWK(pair.publicKey)),
    kid: "test-key",
    alg: "RS256",
  }
  const roguePair = await generateKeyPair("RS256")
  rogueKey = roguePair.privateKey as CryptoKey

  as = Bun.serve({
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname
      if (path === "/.well-known/oauth-authorization-server") {
        return Response.json({
          issuer: asUrl,
          jwks_uri: `${asUrl}/oauth2/jwks`,
          scopes_supported: ["openid", "profile", "email", "offline_access"],
        })
      }
      if (path === "/oauth2/jwks") {
        return Response.json({ keys: [publicJwk] })
      }
      return new Response("not found", { status: 404 })
    },
  })
  asUrl = `http://127.0.0.1:${as.port}`
})

afterAll(() => {
  as.stop(true)
})

beforeEach(() => {
  savedEnv = {}
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key]
    delete process.env[key]
  }
  process.env["WORKTABLE_AUTH_SERVER_URL"] = asUrl
  process.env["WORKTABLE_OWNER_SUBJECT"] = OWNER_SUB
  process.env["WORKTABLE_RESOURCE_URL"] = RESOURCE
  tempDir = mkdtempSync(join(tmpdir(), "wt-oauth-app-"))
  workspaceDir = mkdtempSync(join(tmpdir(), "wt-oauth-ws-"))
  setAppDirOverride(tempDir)
  setWorkspaceRootOverride(workspaceDir)
  invalidateServerSettingsCache()
  resetAuthServerJwtState()
})

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = savedEnv[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  setAppDirOverride(null)
  setWorkspaceRootOverride(null)
  invalidateServerSettingsCache()
  resetAuthServerJwtState()
  rmSync(tempDir, { recursive: true, force: true })
  rmSync(workspaceDir, { recursive: true, force: true })
})

interface SignOptions {
  iss?: string
  aud?: string
  sub?: string
  exp?: string | number
  key?: CryptoKey
  act?: unknown
}

async function signJwt(options: SignOptions = {}): Promise<string> {
  return new SignJWT("act" in options ? { act: options.act } : {})
    .setProtectedHeader({ alg: "RS256", kid: "test-key" })
    .setIssuer(options.iss ?? asUrl)
    .setAudience(options.aud ?? RESOURCE)
    .setSubject(options.sub ?? OWNER_SUB)
    .setIssuedAt()
    .setExpirationTime(options.exp ?? "5m")
    .sign(options.key ?? signingKey)
}

const GATEWAY_SECRET = "g".repeat(43)

function cloudApp() {
  const app = new Hono()
  app.use("/api/*", trustedLocalIdentity())
  app.route("/api/system", systemRouter)
  app.route("/api/workspace", workspaceRouter)
  return app
}

function cloudHeaders(
  jwt: string,
  actor: "human" | "agent" = "human"
): Record<string, string> {
  return {
    Authorization: `Bearer ${jwt}`,
    "Content-Type": "application/json",
    [GATEWAY_HEADER]: GATEWAY_SECRET,
    [ACTOR_HEADERS.ID]:
      actor === "human" ? `workos:${OWNER_SUB}` : `oauth:test:${OWNER_SUB}`,
    [ACTOR_HEADERS.TYPE]: actor,
    [ACTOR_HEADERS.NAME]: actor === "human" ? "Test Owner" : "OAuth client",
    ...(actor === "agent"
      ? { [ACTOR_HEADERS.AUTHORIZED_BY]: `workos:${OWNER_SUB}` }
      : {}),
  }
}

describe("verifyAuthServerJwt", () => {
  it("rejects a token for another Worktable, an expired one and one signed by another key", async () => {
    expect(await verifyAuthServerJwt(await signJwt())).not.toBeNull()
    for (const wrong of [
      { aud: "https://other-tenant.example.test/mcp" },
      { exp: Math.floor(Date.now() / 1000) - 60 },
      { key: rogueKey },
    ])
      expect(await verifyAuthServerJwt(await signJwt(wrong))).toBeNull()
  })


  it("on a personal Cloud Worktable with routing on, takes the shared install address as the owner", async () => {
    const shared = "https://cloud.example.test/api/mcp"
    process.env["WORKTABLE_LEGACY_RESOURCE_URL"] = shared
    process.env["WORKTABLE_HOSTED"] = "1"
    const jwt = await signJwt({ aud: `${shared}/i/abcdefghijklmnopqrstuvwx` })
    expect(await verifyAuthServerJwt(jwt)).toBeNull()
    process.env["WORKTABLE_CLOUD_ROUTED"] = "1"
    expect((await verifyAuthServerJwt(jwt))?.principal).toEqual({
      id: `workos:${OWNER_SUB}`,
      type: "human",
      displayName: "Worktable user",
    })
    expect(await verifyAuthServerJwt(await signJwt({ aud: `${shared}/i/short` }))).toBeNull()
  })
})

describe("MCP surface with an authorization server configured", () => {
  function mcpApp(): Hono {
    const app = new Hono()
    app.use("/mcp", requireIdentity())
    app.get("/mcp", (c) => c.json({ user: c.get("identity").user }))
    return app
  }

  it("401s an invalid JWT with the RFC 9728 discovery hint", async () => {
    const res = await mcpApp().fetch(
      new Request("http://localhost/mcp", {
        headers: {
          Authorization: `Bearer ${await signJwt({ sub: "user_nope" })}`,
        },
      })
    )
    expect(res.status).toBe(401)
    // The hint must advertise the CONFIGURED resource origin, not the
    // request origin — behind the hosted proxy the request origin is the
    // internal bind, which OAuth clients cannot fetch.
    expect(res.headers.get("WWW-Authenticate")).toBe(
      `Bearer resource_metadata="https://tenant.example.test/.well-known/oauth-protected-resource"`
    )
    // Nor does a request without one count as the owner's, on MCP or realtime.
    const bare = await mcpApp().fetch(new Request("http://localhost/mcp"))
    expect(bare.status).toBe(401)
    expect(wsAuthRequired()).toBe(true)
  })

  it("mirrors the AS's scope vocabulary in the protected-resource metadata", async () => {
    const { wellKnownRouter } = await import("./routes/well-known.ts")
    const app = new Hono().route("/.well-known", wellKnownRouter)
    for (const path of [
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-protected-resource/mcp",
    ]) {
      const res = await app.fetch(new Request(`http://localhost${path}`))
      expect(res.status).toBe(200)
      const body = (await res.json()) as Record<string, unknown>
      expect(body["resource"]).toBe(RESOURCE)
      expect(body["authorization_servers"]).toEqual([asUrl])
      // The AS's scopes, NOT Worktable's internal token scopes — clients
      // echo this field into authorize requests and the AS rejects scopes
      // it doesn't know (invalid_scope, found live with Claude vs AuthKit).
      expect(body["scopes_supported"]).toEqual([
        "openid",
        "profile",
        "email",
        "offline_access",
      ])
    }
  })

  it("lets an AS bearer drive REST, but NEVER mint a permanent credential", async () => {
    // The hosted web app talks to /api/*, and its user authenticates with an
    // AS bearer — REST that rejected them would leave the cloud product with
    // no working UI. So the REST bridge accepts AS bearers.
    //
    // The escalation this must still prevent is narrower and is what actually
    // matters: an OAuth bearer minting a PERMANENT wt_ credential, which would
    // outlive the AS's revocation. The mint gate verifies independently with
    // local credentials only, so it stays closed.
    process.env["WORKTABLE_REQUIRE_AUTH"] = "1" // exposed posture
    const jwt = await signJwt()

    const rest = new Hono()
    rest.use("/api/probe", trustedLocalIdentity())
    rest.get("/api/probe", (c) => c.json({ user: c.get("identity").user }))
    const restRes = await rest.fetch(
      new Request("http://localhost/api/probe", {
        headers: { Authorization: `Bearer ${jwt}` },
      })
    )
    expect(restRes.status).toBe(200)
    expect(await restRes.json()).toEqual({ user: "owner" })

    // The mint gate: still local-only. This is the escalation boundary.
    const mint = new Hono()
    mint.use("/api/tokens", requireMintAuth())
    mint.post("/api/tokens", (c) => c.json({ minted: true }))
    const mintRes = await mint.fetch(
      new Request("http://localhost/api/tokens", {
        method: "POST",
        headers: { Authorization: `Bearer ${jwt}` },
      })
    )
    expect(mintRes.status).toBe(401)

    // And the MCP surface still accepts it.
    const mcp = new Hono()
    mcp.use("/mcp", requireIdentity())
    mcp.get("/mcp", (c) => c.json({ user: c.get("identity").user }))
    const mcpRes = await mcp.fetch(
      new Request("http://localhost/mcp", {
        headers: { Authorization: `Bearer ${jwt}` },
      })
    )
    expect(mcpRes.status).toBe(200)
  })
})

describe("Worktable Cloud human settings authority", () => {
  beforeEach(() => {
    process.env["WORKTABLE_HOSTED"] = "1"
    process.env["WORKTABLE_GATEWAY_SECRET"] = GATEWAY_SECRET
  })

  it("rejects agent resource tokens before browser REST authorization", async () => {
    const jwt = await signJwt()
    ensureWorkspaceManifest()
    const rename = await cloudApp().fetch(
      new Request("http://tenant.test/api/workspace", {
        method: "PUT",
        headers: cloudHeaders(jwt, "agent"),
        body: JSON.stringify({ name: "Agent Rename" }),
      })
    )
    const settings = await cloudApp().fetch(
      new Request("http://tenant.test/api/system/settings", {
        method: "PUT",
        headers: cloudHeaders(jwt, "agent"),
        body: JSON.stringify({
          editor: { spellcheck: true },
          history: { retention: { mode: "count", maxPerDoc: 1 } },
        }),
      })
    )
    expect(rename.status).toBe(401)
    expect(settings.status).toBe(401)
    expect(ensureWorkspaceManifest().name).not.toBe("Agent Rename")
    expect(getServerSettings().editor.spellcheck).toBe(false)
    expect(getServerSettings().history.retention).toEqual({ mode: "age", maxAgeDays: 180 })
  })
})
