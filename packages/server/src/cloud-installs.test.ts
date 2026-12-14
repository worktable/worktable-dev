import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { SignJWT, exportJWK, generateKeyPair } from "jose"
import { setAppDirOverride } from "./app-storage.ts"
import {
  prepareWorkspaceTarget,
  setWorkspaceRootOverride,
} from "./workspace.ts"
import { activateLocalTeams } from "./team-activation.ts"
import { clearTeamAuthInstances, getTeamAuth } from "./team-auth.ts"
import {
  advanceTeamPolicy,
  closeTeamDatabases,
  currentTeamWorktable,
  requireTeamDatabase,
} from "./team-database.ts"
import { findTeamMember } from "./team-members.ts"
import { identityForTeamMember } from "./team-identity.ts"
import { runWithTeamIdentity } from "./team-policy.ts"
import {
  disconnectedSignIns,
  disconnectTeamAgentConnection,
  listTeamAgentConnections,
} from "./team-agent-connections.ts"
import { resetAuthServerJwtState } from "./oauth-jwt.ts"
import { verifyBearer } from "./auth.ts"
import { createCloudInstall, installAddressesOffered } from "./cloud-installs.ts"
import type { TokenIdentity } from "./token-store.ts"
import { agentConnectionPlatform } from "@worktable/types"

// Coding agents on Worktable Cloud at their own install addresses, with
// tokens signed by a real RS256 key that a local authorization server
// publishes, as WorkOS does for Cloud.

const RESOURCE = "https://cloud.example.test/api/mcp/w/wt_one"
const CODEX = "https://chatgpt.com/oauth/codex/client.json"
const CLAUDE_CODE = "https://claude.ai/oauth/claude-code-client-metadata"
const CHATGPT = "https://chatgpt.com/oauth/app_1/client.json"
const ENV_KEYS = [
  "WORKTABLE_AUTH_SERVER_URL",
  "WORKTABLE_OWNER_SUBJECT",
  "WORKTABLE_RESOURCE_URL",
  "WORKTABLE_LEGACY_RESOURCE_URL",
  "WORKTABLE_HOSTED",
  "WORKTABLE_CLOUD_INSTALL_MEMBERS",
  "WORKTABLE_CLOUD_ROUTED",
  "WORKTABLE_GATEWAY_SECRET",
]

let as: ReturnType<typeof Bun.serve>
let asUrl = ""
let signingKey: CryptoKey
let root: string
let saved: Record<string, string | undefined>
let bob: TokenIdentity
let alice: TokenIdentity

beforeAll(async () => {
  const pair = await generateKeyPair("RS256")
  signingKey = pair.privateKey as CryptoKey
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" }
  as = Bun.serve({
    port: 0,
    fetch(req) {
      const path = new URL(req.url).pathname
      if (path === "/.well-known/oauth-authorization-server")
        return Response.json({ issuer: asUrl, jwks_uri: `${asUrl}/jwks` })
      if (path === "/jwks") return Response.json({ keys: [jwk] })
      return new Response("not found", { status: 404 })
    },
  })
  asUrl = `http://127.0.0.1:${as.port}`
})

afterAll(() => {
  as.stop(true)
})

beforeEach(async () => {
  saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]))
  for (const key of ENV_KEYS) delete process.env[key]
  root = await mkdtemp(join(tmpdir(), "worktable-cloud-installs-"))
  setAppDirOverride(join(root, "app"))
  setWorkspaceRootOverride(join(root, "workspace"))
  prepareWorkspaceTarget(join(root, "workspace"), "create")
  resetAuthServerJwtState()
  ;({ bob, alice } = await teamWithBob())
  process.env["WORKTABLE_HOSTED"] = "1"
  process.env["WORKTABLE_AUTH_SERVER_URL"] = asUrl
  process.env["WORKTABLE_OWNER_SUBJECT"] = "user_alice"
  process.env["WORKTABLE_RESOURCE_URL"] = RESOURCE
  // Bob and Alice sign in to Cloud as user_bob and user_alice.
  const worktable = currentTeamWorktable()!
  for (const [subject, person] of [
    ["user_bob", bob],
    ["user_alice", alice],
  ] as const)
    requireTeamDatabase()
      .query(
        "INSERT INTO wt_identity_bindings(worktable_id, issuer, subject, user_id, company_id) VALUES (?, ?, ?, ?, NULL)"
      )
      .run(worktable.id, asUrl, subject, person.team!.userId!)
  advanceTeamPolicy(worktable.id)
})

afterEach(async () => {
  clearTeamAuthInstances()
  closeTeamDatabases()
  setWorkspaceRootOverride(null)
  setAppDirOverride(null)
  for (const key of ENV_KEYS)
    if (saved[key] === undefined) delete process.env[key]
    else process.env[key] = saved[key]
  await rm(root, { recursive: true, force: true })
})

async function teamWithBob(): Promise<{
  bob: TokenIdentity
  alice: TokenIdentity
}> {
  const origin = "http://localhost:7481"
  const password = "Synthetic-members-only-123"
  const activated = await activateLocalTeams(
    origin,
    { name: "Alice", email: "alice@example.test", password },
    {
      user: "owner",
      workspace: join(root, "workspace"),
      credentialClass: "local",
      scopes: ["*"],
      agent: null,
      principal: { id: "local:owner", type: "human", displayName: "Owner" },
    }
  )
  const auth = await getTeamAuth(origin)
  const ownerHeaders = new Headers({
    Cookie: activated.headers
      .getSetCookie()
      .map((cookie) => cookie.split(";", 1)[0])
      .join("; "),
  })
  const invitation = await auth.api.createInvitation({
    headers: ownerHeaders,
    body: {
      organizationId: currentTeamWorktable()!.organizationId,
      email: "bob@example.test",
      role: "member",
    },
  })
  const signedUp = await auth.api.signUpEmail({
    body: { name: "Bob", email: "bob@example.test", password },
    returnHeaders: true,
  })
  await auth.api.acceptInvitation({
    headers: new Headers({
      Cookie: signedUp.headers
        .getSetCookie()
        .map((cookie) => cookie.split(";", 1)[0])
        .join("; "),
    }),
    body: { invitationId: invitation.id },
  })
  return {
    bob: identityForTeamMember(findTeamMember(signedUp.response.user.id)!),
    alice: activated.identity,
  }
}

/** A WorkOS token for `client`, audience-bound to `audience`. */
function token(client: string, audience: string, subject = "user_bob") {
  return new SignJWT({ client_id: client, client_name: "Agent" })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(asUrl)
    .setAudience(audience)
    .setSubject(subject)
    .setIssuedAt()
    .setJti(crypto.randomUUID())
    .setExpirationTime("1h")
    .sign(signingKey)
}

/** Its request, from the computer the connector named. */
async function signIn(
  client: string,
  audience: string,
  machine?: string
): Promise<TokenIdentity | null> {
  const request = new Request(`${RESOURCE}`, {
    headers: machine ? { "X-Worktable-Machine": machine } : {},
  })
  return verifyBearer(await token(client, audience), request)
}

function agents() {
  return runWithTeamIdentity(bob, listTeamAgentConnections)
}

test("with the flag off, an install address is refused and the shared address is unchanged", async () => {
  expect(installAddressesOffered()).toBe(false)
  expect(() => createCloudInstall({ platform: "codex" }, bob)).toThrow()
  expect(await signIn(CODEX, `${RESOURCE}/i/abcdefghijklmnopqrstuvwx`)).toBeNull()
  const shared = await signIn(CODEX, RESOURCE, "laptop")
  expect(shared?.team?.credentialKey).toBe(`oauth:${CODEX}:user_bob`)
  expect((await agents()).map((agent) => agent.machine)).toEqual([null])
})

test("each install of a coding agent is its own member, named for its tool and machine", async () => {
  process.env["WORKTABLE_CLOUD_INSTALL_MEMBERS"] = "1"
  expect(installAddressesOffered()).toBe(true)
  const laptop = createCloudInstall({ platform: "codex", name: "Codex" }, bob)
  const server = createCloudInstall({ platform: "codex", name: "Codex" }, bob)
  const claude = createCloudInstall({ platform: "claude-code" }, bob)
  expect(laptop.mcpUrl).toBe(`${RESOURCE}/i/${laptop.id}`)

  // An address Worktable never made, and Bob's address in Alice's hands.
  await expect(
    signIn(CODEX, `${RESOURCE}/i/abcdefghijklmnopqrstuvwx`)
  ).rejects.toThrow("Add this agent in Worktable first")
  await expect(
    verifyBearer(await token(CODEX, laptop.mcpUrl, "user_alice"))
  ).rejects.toThrow("Add this agent in Worktable first")

  const onLaptop = await signIn(CODEX, laptop.mcpUrl, "laptop")
  const onServer = await signIn(CODEX, server.mcpUrl, "build-01")
  const claudeCode = await signIn(CLAUDE_CODE, claude.mcpUrl, "laptop")
  expect(onLaptop?.team?.credentialKey).toBe(
    `oauth:${CODEX}:user_bob:i:${laptop.id}`
  )
  const ids = [onLaptop, onServer, claudeCode].map((id) => id?.team?.agentId)
  expect(new Set(ids).size).toBe(3)
  expect(
    (await agents())
      // As the web app classifies them, from what the list reports.
      .map(
        (agent) =>
          `${agent.displayName}/${agentConnectionPlatform(agent)}/${agent.machine}`
      )
      .sort()
  ).toEqual([
    "Claude Code/claude-code/laptop",
    "Codex/codex/build-01",
    "Codex/codex/laptop",
  ])

  // A refreshed token names the same address, so it is the same member, and
  // the address belongs to the agent that first signed in there.
  expect((await signIn(CODEX, laptop.mcpUrl))?.team?.agentId).toBe(ids[0])
  await expect(signIn(CLAUDE_CODE, laptop.mcpUrl)).rejects.toThrow(
    "Add this agent in Worktable first"
  )

  // Disconnecting one install ends it alone, without revoking the app's
  // consent at the gateway.
  runWithTeamIdentity(bob, () => disconnectTeamAgentConnection(ids[0]!))
  expect(disconnectedSignIns(ids[0]!)).toEqual([])
  expect(await signIn(CODEX, laptop.mcpUrl)).toBeNull()
  expect((await signIn(CODEX, server.mcpUrl))?.team?.agentId).toBe(ids[1])
})

test("chat apps and the shared address keep one member per person", async () => {
  process.env["WORKTABLE_CLOUD_INSTALL_MEMBERS"] = "1"
  const install = createCloudInstall({ platform: "codex" }, bob)
  const chatgpt = await signIn(CHATGPT, RESOURCE)
  expect(chatgpt?.team?.credentialKey).toBe(`oauth:${CHATGPT}:user_bob`)
  expect((await signIn(CHATGPT, install.mcpUrl))?.team?.agentId).toBe(
    chatgpt?.team?.agentId
  )
  const shared = await signIn(CODEX, RESOURCE)
  expect(shared?.team?.credentialKey).toBe(`oauth:${CODEX}:user_bob`)
  // The address made for an install is still free for its agent.
  const own = await signIn(CODEX, install.mcpUrl)
  expect(own?.team?.agentId).not.toBe(shared?.team?.agentId)
})

test("at the shared install address, a sign-in is the agent the gateway names, with routing on", async () => {
  const SHARED = "https://cloud.example.test/api/mcp"
  const SECRET = "gateway-secret-for-tests-0123456789abcdef"
  const WORKTABLE_CLI = "https://cloud.example.test/oauth/worktable-cli"
  process.env["WORKTABLE_CLOUD_INSTALL_MEMBERS"] = "1"
  process.env["WORKTABLE_LEGACY_RESOURCE_URL"] = SHARED
  process.env["WORKTABLE_GATEWAY_SECRET"] = SECRET
  const install = createCloudInstall({ platform: "codex", name: "Codex" }, bob)
  const sharedInstall = `${SHARED}/i/${install.id}`
  const named = (key: string, secret = SECRET) =>
    new Request(SHARED, { headers: { "x-worktable-gateway": secret, "x-worktable-agent-key": key } })
  const codexHere = `oauth:${CODEX}:user_bob:i:${install.id}`

  // Codex signed in here at this Worktable's own install address before.
  const own = await signIn(CODEX, install.mcpUrl)
  expect(own?.team?.credentialKey).toBe(codexHere)

  // Without routing, the shared install address is no address here.
  expect(await verifyBearer(await token(WORKTABLE_CLI, sharedInstall), named(codexHere))).toBeNull()

  process.env["WORKTABLE_CLOUD_ROUTED"] = "1"
  // A Team without its own install addresses still takes `worktable login`.
  delete process.env["WORKTABLE_CLOUD_INSTALL_MEMBERS"]
  const claudeCodeElsewhere = `oauth:${CLAUDE_CODE}:user_bob:i:abcdefghijklmnopqrstuvwx`
  const routedWithoutFlag = await verifyBearer(
    await token(WORKTABLE_CLI, `${SHARED}/i/abcdefghijklmnopqrstuvwx`),
    named(claudeCodeElsewhere)
  )
  expect(routedWithoutFlag?.team?.credentialKey).toBe(claudeCodeElsewhere)
  process.env["WORKTABLE_CLOUD_INSTALL_MEMBERS"] = "1"
  // The `worktable` command's sign-in is Codex's own member here.
  const routed = await verifyBearer(await token(WORKTABLE_CLI, sharedInstall), named(codexHere))
  expect(routed?.team?.agentId).toBe(own?.team?.agentId)

  // Only the gateway names the agent, and only one of this account at this install.
  for (const request of [
    new Request(SHARED),
    named(codexHere, "not-the-secret-0123456789abcdef0123456"),
    named(`oauth:${CODEX}:user_alice:i:${install.id}`),
    named(`oauth:${CODEX}:user_bob:i:abcdefghijklmnopqrstuvwx`),
  ])
    expect(await verifyBearer(await token(WORKTABLE_CLI, sharedInstall), request)).toBeNull()

  // An install this Worktable never made joins as the agent Cloud put here.
  const elsewhere = "zyxwvutsrqponmlkjihgfedc"
  const fresh = await verifyBearer(
    await token(WORKTABLE_CLI, `${SHARED}/i/${elsewhere}`),
    named(`oauth:${CLAUDE_CODE}:user_bob:i:${elsewhere}`)
  )
  expect(fresh?.team?.credentialKey).toBe(`oauth:${CLAUDE_CODE}:user_bob:i:${elsewhere}`)
  expect(fresh?.principal.displayName).toBe("Claude Code")
  expect(fresh?.team?.agentId).not.toBe(own?.team?.agentId)
})
