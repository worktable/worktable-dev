import { expect, test } from "bun:test"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { JSDOM } from "jsdom"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { SetupOrigin } from "@/hooks/setup-origin"
import { discardActivity, sendScreens } from "@/lib/screen-views"
import { OfficialAppSteps } from "./chat-app-ways"

test("Settings waits for the current app destination on every visit", async () => {
  const dom = new JSDOM("<ol></ol>", { url: "http://localhost", pretendToBeVisual: true })
  const globals = {
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const previous = Object.keys(globals).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const
  )
  const realFetch = globalThis.fetch
  Object.assign(globalThis, globals)
  const client = new QueryClient()
  client.setQueryData(["system", "deployment"], { capabilities: { analyticsChoice: true } })
  client.setQueryData(["app-choices"], {
    apps: [{ family: "claude", worktable: { here: false } }],
  })
  const root = createRoot(document.querySelector("ol")!)
  const show = (active: boolean) =>
    act(async () => {
      root.render(
        <QueryClientProvider client={client}>
          <SetupOrigin value="settings">
            <OfficialAppSteps app="claude" first={1} active={active} />
          </SetupOrigin>
        </QueryClientProvider>
      )
    })
  const steps: string[] = []
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
  let lookup = Promise.withResolvers<Response>()
  let requests = 0
  globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url).endsWith("/api/app-choices")) {
      requests++
      return lookup.promise
    }
    if (String(url).endsWith("/api/analytics/screens")) {
      for (const screen of JSON.parse(String(init!.body)).screens) steps.push(screen.setupStep)
      return new Response(null, { status: 204 })
    }
    throw Error(String(url))
  }) as typeof fetch
  async function finish(here: boolean | null) {
    await act(async () => {
      lookup.resolve(
        here === null
          ? new Response(null, { status: 500 })
          : Response.json({ apps: [{ family: "claude", worktable: { here } }] })
      )
      await client
        .getQueryCache()
        .find({ queryKey: ["app-choices"] })!
        .promise?.catch(() => {})
      await tick()
      lookup = Promise.withResolvers<Response>()
    })
  }
  try {
    await show(true)
    await finish(true)
    await show(false)
    await show(true)
    await finish(false)
    // A refresh while staying on the same panel is still one visit.
    await act(async () => {
      void client.invalidateQueries({ queryKey: ["app-choices"] })
      await tick()
    })
    await finish(false)
    // A later visit can legitimately report the same destination.
    await show(false)
    await show(true)
    await finish(false)
    await show(false)
    await show(true)
    await finish(null)
    sendScreens()
    await tick()
    expect(requests).toBe(5)
    expect(steps).toEqual([
      "grant_routed_here",
      "grant_routed_elsewhere",
      "grant_routed_elsewhere",
      "grant_lookup_unavailable",
    ])
  } finally {
    await act(async () => root.unmount())
    client.clear()
    discardActivity()
    globalThis.fetch = realFetch
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
    dom.window.close()
  }
})
