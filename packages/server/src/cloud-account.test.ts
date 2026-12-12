import {
  setLinkEnabled,
  disconnectLink,
  noteAppSetup,
  linkedAppChoices,
  startLinkedRuntime,
  linkedStatus,
  linkedOpenUrl,
  linkOwner,
} from "./linked-runtime.ts"
import { LinkedHeartbeat } from "@worktable/hosted-contract"
import { updateServerSettings } from "./settings-store.ts"
import { createDocumentShare, resolveDocumentShare } from "./share-store.ts"
import { grokBotInventory } from "./grok-bot-connections.ts"
import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtemp, readFile, rm, stat } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import fc from "fast-check"
import { setAppDirOverride } from "./app-storage.ts"
import {
  ensureWorkspaceManifest,
  setWorkspaceRootOverride,
  workspaceCacheKey,
} from "./workspace.ts"
import {
  cloudAccountStatus,
  cloudLinkRequest,
  cloudWorktables,
  completeCloudSignIn,
  signOutCloudAccount,
  startCloudSignIn,
} from "./cloud-account.ts"

let root: string
const realFetch = globalThis.fetch
let exchanges = 0
let refreshes = 0
let linkActions = 0
let linkRequests: {
  enrollment?: { localWorkspaceId?: string; controlHash?: string }
}[] = []
let intents: { app: string; enrollment: { controlHash: string } }[] = []
let intentStatus = 200
let appChoicesServed = true
let chosenHere: string | null = null
let namesWorktable = true
let expiry = new Date(Date.now() + 300_000).toISOString()
let refreshStatus = 200
let exchangeStatus = 200
const origin = "http://127.0.0.1:49180"
const cloud = "https://app.worktable.cloud"
let state = ""
let paused = false
let heartbeatAttempted: Promise<void>
let heartbeats: unknown[] = []
let resolveHeartbeatAttempted: () => void
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "worktable-cloud-account-"))
  setAppDirOverride(join(root, "app"))
  setWorkspaceRootOverride(join(root, "workspace"))
  exchanges = refreshes = linkActions = 0
  linkRequests = []
  intents = []
  intentStatus = 200
  appChoicesServed = true
  chosenHere = null
  namesWorktable = true
  expiry = new Date(Date.now() + 300_000).toISOString()
  refreshStatus = 200
  exchangeStatus = 200
  paused = false
  heartbeats = []
  heartbeatAttempted = new Promise((resolve) => {
    resolveHeartbeatAttempted = resolve
  })
  globalThis.fetch = (async (input, init) => {
    const url = String(input)
    if (url === `${cloud}/linked/heartbeat`) {
      heartbeats.push(JSON.parse(String(init?.body)))
      resolveHeartbeatAttempted()
      throw new Error("Cloud unavailable")
    }
    if (!url.startsWith(`${cloud}/gateway/local/`))
      throw new Error("Unexpected network request")
    const body = JSON.parse(String(init?.body))
    if (url.endsWith("auth/start")) {
      state = crypto.randomUUID()
      return Response.json({
        authorizationUrl: `https://api.workos.com/user_management/authorize?state=${state}&code_challenge_method=S256`,
        state,
        codeVerifier: "v".repeat(43),
        expiresAt: Date.now() + 600_000,
      })
    }
    if (url.endsWith("auth/exchange")) {
      exchanges++
      expect(body.state).toBe(state)
      expect(body.codeVerifier).toBe("v".repeat(43))
      if (exchangeStatus === 503)
        return Response.json(
          { refreshToken: "private-continuation", expectedUserId: "owner" },
          { status: 503 }
        )
      return Response.json({
        accessToken: "private-access",
        refreshToken: "private-refresh",
        accessTokenExpiresAt: expiry,
        user: { id: "owner", email: "owner@example.com" },
      })
    }
    if (url.endsWith("auth/refresh")) {
      refreshes++
      expect(body.expectedUserId).toBe("owner")
      return Response.json(
        refreshStatus === 200
          ? {
              accessToken: "private-refreshed",
              refreshToken: "private-rotated",
              accessTokenExpiresAt: new Date(
                Date.now() + 300_000
              ).toISOString(),
              user: { id: "owner", email: "owner@example.com" },
            }
          : refreshStatus === 503
            ? { refreshToken: "private-rotated" }
            : {},
        { status: refreshStatus }
      )
    }
    if (url.endsWith("/app-intent")) {
      expect(init?.headers).toMatchObject({
        Authorization: "Bearer private-access",
      })
      intents.push(body)
      return Response.json({}, { status: intentStatus })
    }
    if (url.endsWith("/link")) {
      linkActions++
      linkRequests.push(body)
      if (body.action === "enable" && body.workspaceId !== undefined)
        expect(body.workspaceId).toBe("subscription_one")
      if (body.action === "pause") paused = body.paused
      if (body.action === "apps" || body.action === "choose") {
        if (!appChoicesServed) return Response.json({}, { status: 400 })
        if (body.action === "choose") chosenHere = body.clientId
        return Response.json({
          apps: [
            {
              clientId: "chatgpt-app",
              name: "ChatGPT",
              family: "chatgpt",
              changeUrl: `${cloud}/gateway/worktables/app?app=chatgpt-app`,
              worktable:
                chosenHere === "chatgpt-app"
                  ? { id: `wl_${"b".repeat(32)}`, name: "Notes", here: true }
                  : { id: "hosted_one", name: "Studio", here: false },
              extra: "ignored",
            },
          ],
          appsUrl: `${cloud}/gateway/worktables/apps`,
        })
      }
      if (body.action === "worktables")
        return Response.json({
          worktables: [
            {
              id: "hosted_one",
              name: "Studio",
              role: "owner",
              color: "teal",
              logo: { kind: "image", data: "data:image/png;base64,iVBORw==" },
            },
          ],
          linked: [
            {
              id: `wl_${"c".repeat(32)}`,
              name: "Notes",
              device: "office-mac",
              state: "online",
              openUrl: "https://notes.example",
              localWorkspaceId: "ws_notes",
              extra: "ignored",
              // A mark the menu can't draw safely is left out.
              color: "cobalt",
              logo: { kind: "image", data: "https://tracker.example/x.png" },
            },
          ],
        })
      return Response.json({
        destinationId: "a".repeat(32),
        ...(namesWorktable ? { worktableId: `wl_${"b".repeat(32)}` } : {}),
        workspaceId: "subscription_one",
        ownerSubject: "owner",
        state: paused ? "paused" : "online",
      })
    }
    throw new Error("Unknown endpoint")
  }) as typeof fetch
})
afterEach(async () => {
  await signOutCloudAccount()
  globalThis.fetch = realFetch
  setWorkspaceRootOverride(null)
  setAppDirOverride(null)
  await rm(root, { recursive: true, force: true })
})
const callback = (s = state) =>
  new URL(`${origin}/api/linked/account/callback?state=${s}&code=one-use-code`)

test("local sign-in consumes only the matching callback and does not enable Link", async () => {
  // Signed out, the Worktable menu lists nothing from Cloud and asks it nothing.
  expect(await cloudWorktables()).toBeNull()
  await startCloudSignIn(origin)
  await fc.assert(
    fc.asyncProperty(
      fc.string().filter((value) => value !== state),
      async (value) => {
        expect(
          await completeCloudSignIn(callback(encodeURIComponent(value)))
        ).toBe(false)
      }
    ),
    { numRuns: 30 }
  )
  expect(exchanges).toBe(0)
  const wrongOrigin = callback()
  wrongOrigin.host = "other.example"
  expect(await completeCloudSignIn(wrongOrigin)).toBe(false)
  expect(
    await Promise.all([
      completeCloudSignIn(callback()),
      completeCloudSignIn(callback()),
    ])
  ).toEqual([true, false])
  expect(exchanges).toBe(1)
  expect(linkActions).toBe(0)
  expect(await cloudWorktables()).toEqual({
    cloudOrigin: cloud,
    worktables: [
      {
        id: "hosted_one",
        name: "Studio",
        color: "teal",
        logo: { kind: "image", data: "data:image/png;base64,iVBORw==" },
      },
    ],
    linked: [
      {
        id: `wl_${"c".repeat(32)}`,
        name: "Notes",
        device: "office-mac",
        state: "online",
        openUrl: "https://notes.example",
        localWorkspaceId: "ws_notes",
      },
    ],
  })
  linkActions = 0
  const visible = await cloudAccountStatus()
  expect(visible.user?.email).toBe("owner@example.com")
  expect(JSON.stringify(visible)).not.toContain("private-")
  const file = join(
    root,
    "app",
    "linked",
    `${workspaceCacheKey()}.account.json`
  )
  expect((await stat(file)).mode & 0o777).toBe(0o600)
  await startCloudSignIn("https://self-hosted.example")
  const proxied = new Request(
    `http://127.0.0.1:7480/api/linked/account/callback?state=${state}&code=one-use-code`,
    {
      headers: {
        "X-Forwarded-Host": "self-hosted.example",
        "X-Forwarded-Proto": "https",
      },
    }
  )
  expect(await completeCloudSignIn(proxied)).toBe(true)
})

test("cancellation and workspace changes invalidate callbacks, and concurrent actions serialize rotating refresh credentials", async () => {
  await startCloudSignIn(origin)
  const cancelledByBrowser = callback()
  cancelledByBrowser.searchParams.delete("code")
  cancelledByBrowser.searchParams.set("error", "sign_in_cancelled")
  expect(await completeCloudSignIn(cancelledByBrowser)).toBe(false)
  expect((await cloudAccountStatus()).signingIn).toBe(false)
  await startCloudSignIn(origin)
  const cancelled = callback()
  await signOutCloudAccount()
  expect(await completeCloudSignIn(cancelled)).toBe(false)
  await startCloudSignIn(origin)
  const previousWorkspace = callback()
  setWorkspaceRootOverride(join(root, "replacement"))
  expect(await completeCloudSignIn(previousWorkspace)).toBe(false)
  expect(exchanges).toBe(0)
  expiry = new Date(0).toISOString()
  await startCloudSignIn(origin)
  expect(await completeCloudSignIn(callback())).toBe(true)
  await Promise.all([
    cloudLinkRequest(cloud, { action: "pause" }),
    cloudLinkRequest(cloud, { action: "pause" }),
  ])
  expect(refreshes).toBe(1)
  const file = join(
    root,
    "app",
    "linked",
    `${workspaceCacheKey()}.account.json`
  )
  expect(JSON.parse(await readFile(file, "utf8")).refreshToken).toBe(
    "private-rotated"
  )
  await signOutCloudAccount()
  await expect(cloudLinkRequest(cloud, {})).rejects.toThrow("Sign in")
})

test("an expired account is cleared only on provider rejection, not a transient outage", async () => {
  exchangeStatus = refreshStatus = 503
  await startCloudSignIn(origin)
  expect(await completeCloudSignIn(callback())).toBe(false)
  expect((await cloudAccountStatus()).user).toBeNull()
  const file = join(
    root,
    "app",
    "linked",
    `${workspaceCacheKey()}.account.json`
  )
  expect(JSON.parse(await readFile(file, "utf8")).refreshToken).toBe(
    "private-rotated"
  )
  const failedRefreshes = refreshes
  refreshStatus = 200
  const recovered = await Promise.all([
    cloudAccountStatus(),
    cloudAccountStatus(),
  ])
  for (const status of recovered) {
    expect(status.user?.email).toBe("owner@example.com")
    expect(status.error).toBeUndefined()
    expect(JSON.stringify(status)).not.toContain("private-")
  }
  expect(refreshes).toBe(failedRefreshes + 1)
  expect(exchanges).toBe(1)
  // A Cloud request that recovers the account ends the outage message too.
  refreshStatus = 503
  await startCloudSignIn(origin)
  expect(await completeCloudSignIn(callback())).toBe(false)
  refreshStatus = 200
  await cloudLinkRequest(cloud, { action: "pause" })
  const recoveredByLink = await cloudAccountStatus()
  expect(recoveredByLink.user?.id).toBe("owner")
  expect(recoveredByLink.error).toBeUndefined()
  exchangeStatus = 200
  expiry = new Date(0).toISOString()
  await startCloudSignIn(origin)
  await completeCloudSignIn(callback())
  refreshStatus = 503
  await expect(cloudLinkRequest(cloud, {})).rejects.toThrow("unavailable")
  expect((await cloudAccountStatus()).user?.id).toBe("owner")
  refreshStatus = 401
  await expect(cloudLinkRequest(cloud, {})).rejects.toThrow("Sign in")
  expect((await cloudAccountStatus()).user).toBeNull()
})

test("the Settings toggle preserves the MCP URL and share capability, while Unlink invalidates it", async () => {
  await startCloudSignIn(origin)
  await completeCloudSignIn(callback())
  const first = await setLinkEnabled(true, "subscription_one")
  // The folder's id travels with the link, and its Worktable's address is shown.
  expect(linkRequests[0]?.enrollment?.localWorkspaceId).toBe(
    ensureWorkspaceManifest().id
  )
  expect(first.mcpUrl).toBe(`${cloud}/api/mcp/w/wl_${"b".repeat(32)}`)
  expect(first.billingWorkspaceId).toBe("subscription_one")
  // Link stays on after signing out, and still names its account.
  await signOutCloudAccount()
  expect(await linkOwner()).toEqual({ id: "owner", email: "owner@example.com" })
  await startCloudSignIn(origin)
  await completeCloudSignIn(callback())
  const share = await createDocumentShare({
    kind: "doc",
    spaceId: "notes",
    artifactKey: "plan",
  })
  const off = await setLinkEnabled(false)
  expect(off.enabled).toBe(false)
  expect(off.mcpUrl).toBe(first.mcpUrl)
  // A remembered address is not a working connector while the device is paused.
  expect((await grokBotInventory([])).grokBotMcpUrl).toBeNull()
  expect(await resolveDocumentShare(share.token)).not.toBeNull()
  // On a fresh runtime, a failed first heartbeat cannot claim that access is off.
  const stop = startLinkedRuntime()
  try {
    await heartbeatAttempted
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(linkedStatus()).toMatchObject({ state: "offline", enabled: null })
    // The heartbeat meets Cloud's strict contract and says where to open
    // this Worktable: the local address until a Workspace URL is set.
    expect(LinkedHeartbeat.parse(heartbeats[0]).openUrl).toMatch(
      /^http:\/\/127\.0\.0\.1:\d+$/
    )
    // A Cloud that hasn't said it takes marks never receives one.
    expect(heartbeats[0]).not.toHaveProperty("mark")
    await updateServerSettings({
      network: { publicUrl: "https://notes.example.com" },
    })
    expect(linkedOpenUrl()).toEqual({ openUrl: "https://notes.example.com" })
  } finally {
    await stop()
  }
  const on = await setLinkEnabled(true)
  expect(on.enabled).toBe(true)
  // Only a plan the person chose is sent; Cloud keeps the device on its own.
  expect(linkRequests.at(-1)).not.toHaveProperty("workspaceId")
  expect(on.mcpUrl).toBe(first.mcpUrl)
  // Re-enabling still needs a confirmed relay heartbeat before setup offers it.
  expect((await grokBotInventory([])).grokBotMcpUrl).toBeNull()
  expect(await resolveDocumentShare(share.token)).not.toBeNull()
  await disconnectLink()
  expect(await resolveDocumentShare(share.token)).toBeNull()
})

test("turning on Link from a chat app's steps tells Cloud once per action, and tolerates a Cloud without it", async () => {
  await startCloudSignIn(origin)
  await completeCloudSignIn(callback())
  // Before Link is on there is nothing to send the app to.
  await noteAppSetup("chatgpt")
  expect(intents).toEqual([])
  // A Cloud that names no Worktable still gets the device's /w/ address.
  namesWorktable = false
  expect((await setLinkEnabled(true, "subscription_one")).mcpUrl).toBe(
    `${cloud}/api/mcp/w/wl_${"a".repeat(32)}`
  )
  await noteAppSetup("chatgpt")
  // It names this device as enabling Link did.
  expect(intents).toMatchObject([
    {
      app: "chatgpt",
      enrollment: { controlHash: linkRequests[0]?.enrollment?.controlHash },
    },
  ])
  // A Cloud without it, or one that can't take it now, changes nothing
  // and fails nothing; each action is one attempt.
  for (const status of [404, 503]) {
    intentStatus = status
    await noteAppSetup("claude")
  }
  expect(intents.map((intent) => intent.app)).toEqual([
    "chatgpt",
    "claude",
    "claude",
  ])
})

test("Settings learns where the owner's apps work through Link, and moves one to this device", async () => {
  await startCloudSignIn(origin)
  await completeCloudSignIn(callback())
  // Before Link is on, Cloud can't say.
  expect(await linkedAppChoices()).toBeNull()
  await setLinkEnabled(true, "subscription_one")
  const enrollment = linkRequests[0]?.enrollment
  const listed = await linkedAppChoices()
  expect(linkRequests.at(-1) as unknown).toEqual({ action: "apps", enrollment })
  // Only the fields Settings reads, whatever Cloud adds.
  expect(listed).toEqual({
    apps: [
      {
        clientId: "chatgpt-app",
        name: "ChatGPT",
        family: "chatgpt",
        changeUrl: `${cloud}/gateway/worktables/app?app=chatgpt-app`,
        worktable: { id: "hosted_one", name: "Studio", here: false },
      },
    ],
    appsUrl: `${cloud}/gateway/worktables/apps`,
  })
  // Moving names the app and this device's link, never a Worktable.
  const moved = await linkedAppChoices("chatgpt-app")
  expect(linkRequests.at(-1) as unknown).toEqual({
    action: "choose",
    enrollment,
    clientId: "chatgpt-app",
  })
  expect(moved?.apps[0]?.worktable).toEqual({
    id: `wl_${"b".repeat(32)}`,
    name: "Notes",
    here: true,
  })
  // A Cloud without app choices refuses, and Settings falls back.
  appChoicesServed = false
  await expect(linkedAppChoices()).rejects.toMatchObject({
    code: "LINKED_UNAVAILABLE",
  })
})
