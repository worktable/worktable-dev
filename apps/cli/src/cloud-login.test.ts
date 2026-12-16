import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setAppDirOverride } from "@worktable/server/app-storage"
import { fileKeyStore } from "./agent-keys.ts"
import { CLOUD_KEY, cloudAccessToken, cloudDirectory, forgetCloudDirectory, keptCloudDirectory, signInProgram } from "./cloud-login.ts"
import { updateRouterState } from "./router-state.ts"

// `worktable login` against a stand-in for Worktable Cloud: its discovery,
// client registration, sign-in and token endpoints as the MCP spec has them,
// and the directory Cloud's agent router answers at the shared install address.

const INSTALL = "abcdefghijklmnopqrstuvwx"
let root = ""
let cloud: ReturnType<typeof Bun.serve>
let origin = ""
/** What Cloud was asked, in order. */
let seen: string[] = []
let issued = 0
/** The person turns the sign-in down. */
let deny = false
/** Runs while a refresh is with Cloud, before it answers. */
let duringRefresh: (() => void) | undefined
/** The app Cloud names for `worktable login`, if any. */
let ownApp: string | undefined
/** Cloud turns the signed-in agent away, as without the agent router preview. */
let refused = false

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "worktable-cloud-login-"))
  setAppDirOverride(join(root, "app"))
  seen = []
  issued = 0
  deny = false
  duringRefresh = undefined
  ownApp = undefined
  refused = false
  cloud = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      seen.push(`${request.method} ${url.pathname}`)
      if (url.pathname === `/.well-known/oauth-protected-resource/api/mcp/i/${INSTALL}`)
        return Response.json({
          resource: `${origin}/api/mcp/i/${INSTALL}`,
          authorization_servers: [origin],
          ...(ownApp ? { worktable_cli_client_id: ownApp } : {}),
        })
      if (url.pathname === "/.well-known/oauth-authorization-server")
        return Response.json({
          issuer: origin,
          authorization_endpoint: `${origin}/authorize`,
          token_endpoint: `${origin}/token`,
          registration_endpoint: `${origin}/register`,
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["none"],
        })
      if (url.pathname === "/register") {
        const metadata = (await request.json()) as Record<string, unknown>
        expect(metadata["client_name"]).toBe("Worktable for Codex")
        return Response.json({ ...metadata, client_id: "client_worktable_cli" }, { status: 201 })
      }
      if (url.pathname === "/authorize") {
        // The person approves: back to the CLI with a code for this resource.
        expect(url.searchParams.get("resource")).toBe(`${origin}/api/mcp/i/${INSTALL}`)
        expect(url.searchParams.get("code_challenge_method")).toBe("S256")
        expect(url.searchParams.get("client_id")).toBe(ownApp ?? "client_worktable_cli")
        // Cloud's own app gives a refresh token only for offline access.
        expect(url.searchParams.get("scope")).toBe(ownApp ? "offline_access" : null)
        const back = new URL(url.searchParams.get("redirect_uri")!)
        if (deny) {
          back.searchParams.set("error", "access_denied")
          back.searchParams.set("error_description", "The person declined.")
          return Response.redirect(back.href, 302)
        }
        back.searchParams.set("code", "approved")
        back.searchParams.set("state", url.searchParams.get("state")!)
        return Response.redirect(back.href, 302)
      }
      if (url.pathname === "/token") {
        const form = new URLSearchParams(await request.text())
        if (form.get("grant_type") === "authorization_code") {
          expect(form.get("code")).toBe("approved")
          expect(form.get("code_verifier")).toBeTruthy()
        } else {
          expect(form.get("refresh_token")).toBe(`refresh-${issued}`)
          duringRefresh?.()
        }
        issued++
        // Runs out at once, so the next use refreshes it.
        return Response.json({ access_token: `access-${issued}`, refresh_token: `refresh-${issued}`, token_type: "Bearer", expires_in: 1 })
      }
      if (url.pathname === `/api/mcp/i/${INSTALL}/directory`) {
        if (request.headers.get("x-worktable-program") !== "codex") return new Response(null, { status: 404 })
        if (request.headers.get("Authorization") !== `Bearer access-${issued}`) return new Response(null, { status: 401 })
        if (refused)
          return Response.json({ error: "Turn on the agent router preview to sign in this way.", code: "AGENT_ROUTER_REQUIRED" }, { status: 403 })
        return Response.json({
          worktables: [
            { handle: "aaaaaaaa", name: "Ana's Worktable", kind: "personal", access: "edit", spaces: [], isDefault: true, available: true },
            { handle: "bbbbbbbb", name: "Acme", kind: "team", access: "edit", spaces: [], isDefault: false, available: true },
          ],
        })
      }
      return new Response(null, { status: 404 })
    },
  })
  origin = `http://127.0.0.1:${cloud.port}`
})

afterEach(async () => {
  cloud.stop(true)
  setAppDirOverride(null)
  await rm(root, { recursive: true, force: true })
})

test("signs a program in at its install's shared address, keeps the tokens in the key store, and refreshes them", async () => {
  const store = fileKeyStore(join(root, "agent-keys.json"))
  // The browser: open the sign-in address and follow it back to the CLI.
  const signedIn = await signInProgram("codex", origin, INSTALL, approve, store)
  expect(seen).toContain("POST /register")
  expect(signedIn.map((worktable) => worktable.handle)).toEqual(["aaaaaaaa", "bbbbbbbb"])
  expect(JSON.parse((await store.get("codex", CLOUD_KEY))!).tokens.access_token).toBe("access-1")

  updateRouterState((router) => {
    router.cloud = { origin, installs: { codex: INSTALL } }
  })
  // The token has run out: the directory read refreshes it first.
  const listed = await cloudDirectory("codex", store)
  expect(listed.map((worktable) => `${worktable.name}${worktable.isDefault ? " (Default)" : ""}`)).toEqual([
    "Ana's Worktable (Default)",
    "Acme",
  ])
  expect(issued).toBe(2)
  expect(JSON.parse((await store.get("codex", CLOUD_KEY))!).tokens.refresh_token).toBe("refresh-2")
  // Kept for the bridge's next start, for this sign-in only.
  expect(keptCloudDirectory("codex", { origin, install: INSTALL }).map((worktable) => worktable.handle)).toEqual(["aaaaaaaa", "bbbbbbbb"])
  expect(keptCloudDirectory("codex", { origin, install: "zyxwvutsrqponmlkjihgfedc" })).toEqual([])
  // A new sign-in, perhaps another account at the same install, starts from nothing.
  forgetCloudDirectory("codex")
  expect(keptCloudDirectory("codex", { origin, install: INSTALL })).toEqual([])
  // Calls at once share one refresh: a refresh token is used once.
  await Promise.all([cloudDirectory("codex", store), cloudDirectory("codex", store), cloudDirectory("codex", store)])
  expect(issued).toBe(3)
  // Another program isn't signed in.
  await expect(cloudDirectory("claude-code", store)).rejects.toThrow("worktable login")

  // Signing in again and declining keeps the sign-in that works.
  deny = true
  await expect(
    signInProgram("codex", origin, INSTALL, async (url) => {
      const declined = await fetch(url, { redirect: "manual" })
      await fetch(declined.headers.get("Location")!)
    }, store)
  ).rejects.toThrow("declined")
  expect(JSON.parse((await store.get("codex", CLOUD_KEY))!).tokens.refresh_token).toBe("refresh-3")

  // Signed in elsewhere meanwhile: this sign-in's token never goes out.
  const here = { origin, install: INSTALL }
  updateRouterState((router) => {
    router.cloud = { origin, installs: { codex: "zyxwvutsrqponmlkjihgfedc" } }
  })
  expect(await cloudAccessToken("codex", store, { at: here })).toBeNull()

  // Signed out while a refresh is with Cloud: its tokens aren't saved again.
  updateRouterState((router) => {
    router.cloud = { origin, installs: { codex: INSTALL } }
  })
  duringRefresh = () =>
    updateRouterState((router) => {
      delete router.cloud
    })
  expect(await cloudAccessToken("codex", store, { force: true })).toBeNull()
  expect(issued).toBe(4)
  expect(JSON.parse((await store.get("codex", CLOUD_KEY))!).tokens.refresh_token).toBe("refresh-3")
})

/** The browser: open the sign-in address and follow it back to the CLI. */
async function approve(url: URL) {
  const approved = await fetch(url, { redirect: "manual" })
  await fetch(approved.headers.get("Location")!)
}

test("signs in as the app Cloud names, and keeps a sign-in only once Cloud accepts it", async () => {
  const store = fileKeyStore(join(root, "agent-keys.json"))
  ownApp = "client_worktable_login"
  // Turned away after approving: nothing is kept, so it isn't signed in.
  refused = true
  await expect(signInProgram("codex", origin, INSTALL, approve, store)).rejects.toThrow("agent router preview")
  expect(await store.get("codex", CLOUD_KEY)).toBeNull()

  refused = false
  await signInProgram("codex", origin, INSTALL, approve, store)
  // Never registered: the sign-in page shows Cloud's own app, not an unverified one.
  expect(seen).not.toContain("POST /register")
  const kept = JSON.parse((await store.get("codex", CLOUD_KEY))!)
  expect(kept.client.client_id).toBe("client_worktable_login")
  expect(kept.tokens.refresh_token).toBe("refresh-2")
})
