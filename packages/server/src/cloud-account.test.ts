
import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtemp, rm, stat } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import fc from "fast-check"
import { setAppDirOverride } from "./app-storage.ts"
import {
  setWorkspaceRootOverride,
  workspaceCacheKey,
} from "./workspace.ts"
import {
  cloudAccountStatus,
  cloudWorktables,
  completeCloudSignIn,
  signOutCloudAccount,
  startCloudSignIn,
} from "./cloud-account.ts"

let root: string
const realFetch = globalThis.fetch
let exchanges = 0
let linkActions = 0
const origin = "http://127.0.0.1:49180"
const cloud = "https://app.worktable.cloud"
let state = ""
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "worktable-cloud-account-"))
  setAppDirOverride(join(root, "app"))
  setWorkspaceRootOverride(join(root, "workspace"))
  exchanges = linkActions = 0
  globalThis.fetch = (async (input, init) => {
    const url = String(input)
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
      return Response.json({
        accessToken: "private-access",
        refreshToken: "private-refresh",
        accessTokenExpiresAt: new Date(Date.now() + 300_000).toISOString(),
        user: { id: "owner", email: "owner@example.com" },
      })
    }
    if (url.endsWith("/link")) {
      linkActions++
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
