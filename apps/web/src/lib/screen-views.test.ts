import { afterEach, expect, it } from "bun:test"
import { getFreshBrowserCsrfToken } from "./http.ts"
import { discardActivity, noteSetupStep, noteScreen, noteTabVisibility, noteWelcomeStep, screenOfRoute, sendScreens } from "./screen-views.ts"

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

it("sends the screens a person moved through in one request, kinds only, with the session's CSRF token", async () => {
  const sent: Array<{ url: string; csrf: string | null; keepalive: boolean | undefined; body: unknown }> = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.endsWith("/gateway/session")) return Response.json({ csrfToken: "csrf-1" })
    sent.push({ url, csrf: new Headers(init?.headers).get("X-Worktable-CSRF"), keepalive: init?.keepalive, body: JSON.parse(String(init?.body)) })
    return new Response(null, { status: 204 })
  }) as typeof fetch
  await getFreshBrowserCsrfToken()

  for (const routeId of ["/", "/spaces/$spaceId/docs/$", "/spaces/$spaceId/docs/$", "/login", "/spaces/$spaceId/docs/$"])
    noteScreen(screenOfRoute(routeId))
  noteScreen("settings")
  noteSetupStep("app_selected", "settings", "private label")
  noteSetupStep("task_copied", "checklist")
  // Moving around sends nothing; hiding the tab sends it all at once.
  expect(sent).toHaveLength(0)
  sendScreens()
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(sent).toHaveLength(1)
  expect(sent[0]).toMatchObject({ csrf: "csrf-1", keepalive: true })
  expect(sent[0]!.url.endsWith("/api/analytics/screens")).toBe(true)
  // A screen shown again after another counts again; staying on one doesn't.
  expect(sent[0]!.body).toEqual({ screens: [
    ...["home", "doc", "doc", "settings"].map((screen) => ({ screen, at: expect.any(Number) })),
    { setupStep: "app_selected", source: "settings", selectedClient: "other", at: expect.any(Number) },
    { setupStep: "task_copied", source: "checklist", at: expect.any(Number) },
  ] })
  sendScreens()
  expect(sent).toHaveLength(1)

  // Only count a return after this tab actually hid following the click.
  noteSetupStep("app_link_clicked", "checklist", "chatgpt")
  noteTabVisibility("hidden")
  noteTabVisibility("visible")
  noteTabVisibility("hidden")
  noteTabVisibility("visible")
  sendScreens()
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(sent.slice(1).map((request) => request.body)).toEqual(
    ["app_link_clicked", "app_tab_returned"].map((setupStep) => ({
      screens: [{ setupStep, source: "checklist", selectedClient: "chatgpt", at: expect.any(Number) }],
    }))
  )

  // A refused send keeps its screens for the next one.
  let refuse = true
  const realSend = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (refuse) return new Response(null, { status: 503 })
    return realSend(input, init)
  }) as typeof fetch
  noteScreen("home")
  sendScreens()
  await new Promise((resolve) => setTimeout(resolve, 0))
  refuse = false
  noteScreen("records")
  sendScreens()
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect((sent.at(-1)!.body as { screens: Array<{ screen: string }> }).screens.map((view) => view.screen)).toEqual(["home", "records"])

  // Changing consent retires an in-flight retry and its pending handoff.
  refuse = true
  const before = sent.length
  noteSetupStep("app_link_clicked", "settings", "claude")
  noteTabVisibility("hidden")
  discardActivity()
  await new Promise((resolve) => setTimeout(resolve, 0))
  refuse = false
  noteTabVisibility("visible")
  sendScreens()
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(sent).toHaveLength(before)

  // The owner's welcome precedes migration of a local browser refusal.
  const documentBefore = Object.getOwnPropertyDescriptor(globalThis, "document")
  const storageBefore = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  noteWelcomeStep("welcome_1_shown", "owner", false)
  try {
    Object.defineProperty(globalThis, "document", { configurable: true, value: { cookie: "" } })
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: { getItem: (key: string) => key === "worktable.public-analytics" ? "off" : null },
    })
    sendScreens()
  } finally {
    for (const [name, original] of [["document", documentBefore], ["localStorage", storageBefore]] as const) {
      if (original) Object.defineProperty(globalThis, name, original)
      else Reflect.deleteProperty(globalThis, name)
    }
  }
  noteWelcomeStep("welcome_2_shown", "owner", false)
  sendScreens()
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(sent.slice(before).map((request) => request.body)).toEqual([{ screens: [{
    setupStep: "welcome_2_shown", source: "onboarding", welcomeRole: "owner",
    welcomeVersion: 1, welcomeRevisit: false, at: expect.any(Number),
  }] }])
})
