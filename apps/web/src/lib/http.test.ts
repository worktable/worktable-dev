import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test"
import { authenticatedFetch, getFreshBrowserCsrfToken } from "./http.ts"
import { noAccess, setNoAccess } from "./no-access"
import { acceptWorkspaceContentEpoch } from "./workspace-content-epoch"

const realFetch = globalThis.fetch

// http.ts caches the Cloud CSRF token for the page's lifetime, and test files
// share one process. Start each test with no cached token through the public
// API: a session without a token clears it.
async function forgetCachedCsrfToken() {
  globalThis.fetch = (async () =>
    Response.json({ authenticated: false })) as unknown as typeof fetch
  await getFreshBrowserCsrfToken()
  globalThis.fetch = realFetch
}

beforeEach(forgetCachedCsrfToken)

async function settle(done: () => boolean) {
  for (let turn = 0; turn < 100 && !done(); turn++) await Promise.resolve()
}

afterEach(() => {
  globalThis.fetch = realFetch
})

describe("authenticatedFetch", () => {
  it("stops a non-member and reloads for a switched member on ordinary reads", async () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "window")
    const location = {pathname: "/spaces/private", replace: jest.fn()}
    Object.defineProperty(globalThis, "window", {configurable: true, value: {location, dispatchEvent: () => true}})
    try {
      // Loading the page again would be refused again.
      globalThis.fetch = (async () => Response.json({code: "MEMBERSHIP_REQUIRED", email: "bob@example.test"}, {status: 403})) as typeof fetch
      expect((await authenticatedFetch("https://app.worktable.cloud/api/spaces")).status).toBe(403)
      expect(noAccess()).toEqual({email: "bob@example.test"})
      await acceptWorkspaceContentEpoch("recovery-test", "same-content")

      globalThis.fetch = (async () => Response.json({code: "MEMBER_CHANGED"}, {status: 409})) as typeof fetch
      expect((await authenticatedFetch("https://app.worktable.cloud/api/spaces")).status).toBe(409)
      await settle(() => location.replace.mock.calls.length > 0)
      // Only the switched member's page was loaded again.
      expect(location.replace.mock.calls).toEqual([["/"]])
      await acceptWorkspaceContentEpoch("recovery-test", "same-content")
    } finally {
      setNoAccess(null)
      if (descriptor) Object.defineProperty(globalThis, "window", descriptor)
      else Reflect.deleteProperty(globalThis, "window")
    }
  })

  it("recovers Cloud CSRF when a backup's refusal comes first", async () => {
    const posts: Request[] = []
    globalThis.fetch = (async (input, init) => {
      const request = new Request(
        input instanceof Request
          ? input
          : new URL(String(input), "https://app.worktable.cloud"),
        init
      )
      if (new URL(request.url).pathname === "/gateway/session")
        return Response.json({ authenticated: true, csrfToken: "csrf-after-backup" })
      posts.push(request)
      if (posts.length === 1)
        return Response.json(
          { code: "WORKSPACE_REPLACING" },
          { status: 503, headers: { "Retry-After": "0" } }
        )
      return request.headers.get("X-Worktable-CSRF") === "csrf-after-backup"
        ? Response.json({ ok: true })
        : Response.json({ code: "CSRF_REQUIRED" }, { status: 403 })
    }) as typeof fetch

    const response = await authenticatedFetch(
      "https://app.worktable.cloud/api/spaces",
      { method: "POST", body: "{}" }
    )
    expect(response.status).toBe(200)
    expect(posts.map((post) => post.headers.get("X-Worktable-CSRF"))).toEqual([
      null,
      null,
      "csrf-after-backup",
    ])
  })
})
