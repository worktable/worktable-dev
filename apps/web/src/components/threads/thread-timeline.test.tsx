import { afterAll, beforeAll, describe, expect, it, mock } from "bun:test"
import { JSDOM } from "jsdom"
import { useLayoutEffect, type ComponentProps } from "react"

// Base UI decides at load whether layout effects run, by whether a document
// exists then. Another test file may load it first without one, so the
// popovers here would never open; they get the browser's behaviour back.
mock.module("@base-ui/utils/useIsoLayoutEffect", () => ({
  useIsoLayoutEffect: useLayoutEffect,
}))

// The timeline keeps its rows across renders, so what a row shows has to
// follow what changes while the thread stays open: mounted in a document.
const dom = new JSDOM('<!doctype html><div id="root"></div>', {
  url: "http://localhost/",
  pretendToBeVisual: true,
})
const globals = globalThis as Record<string, unknown>
const saved = new Map<string, unknown>()

beforeAll(() => {
  const view = dom.window as unknown as Record<string, unknown>
  class Unobserved {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return []
    }
  }
  view.matchMedia = () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  })
  const shared: Record<string, unknown> = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    ResizeObserver: Unobserved,
    IntersectionObserver: Unobserved,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  for (const key of [
    "HTMLElement",
    "Element",
    "Node",
    "Text",
    "DocumentFragment",
    "SVGElement",
    "MutationObserver",
    "Event",
    "KeyboardEvent",
    "MouseEvent",
    "PointerEvent",
    "getComputedStyle",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "matchMedia",
  ])
    shared[key] = view[key]
  for (const [key, value] of Object.entries(shared)) {
    saved.set(key, globals[key])
    globals[key] = value
  }
})

afterAll(() => {
  for (const [key, value] of saved) globals[key] = value
})

type TimelineProps = ComponentProps<
  typeof import("./thread-timeline").ThreadTimeline
>

const atlas = { id: "mem_atlas", kind: "agent", name: "Atlas" }
const ana = { id: "mem_ana", kind: "human", name: "Ana" }
const asked = {
  id: "msg_ask",
  sequence: 1,
  authorMemberId: ana.id,
  authorIdentityId: "idn_ana",
  body: "@Atlas check the launch link",
  createdAt: "2026-12-12T09:00:00.000Z",
  notifyIdentityIds: ["idn_atlas"],
  reactions: [],
}
const failed = {
  messageId: asked.id,
  participantId: atlas.id,
  identityId: "idn_atlas",
  state: "failed",
  attempts: 1,
  revision: 2,
  updatedAt: "2026-12-12T09:00:05.000Z",
  error: { code: "AGENT_STOPPED", message: "Atlas stopped." },
}

const base = {
  location: { kind: "worktable" },
  messages: [asked],
  members: [ana, atlas],
  identities: [
    { id: "idn_ana", memberId: ana.id, name: "Ana", default: true },
    { id: "idn_atlas", memberId: atlas.id, name: "Atlas", default: true },
  ],
  targetMembers: [],
  targetIdentities: [],
  activities: [failed],
  viewerMemberId: ana.id,
  viewerIdentityId: "idn_ana",
  onReply() {},
  onRespond() {},
  onAssign() {},
  places: [],
  turns: [],
  openAsks: [{ messageId: asked.id, identityId: "idn_atlas" }],
} as unknown as TimelineProps

async function mount() {
  const { act } = await import("react")
  const { createRoot } = await import("react-dom/client")
  const { QueryClient, QueryClientProvider } =
    await import("@tanstack/react-query")
  const { ThreadTimeline } = await import("./thread-timeline")
  const client = new QueryClient()
  const container = dom.window.document.createElement("div")
  dom.window.document.body.append(container)
  const root = createRoot(container)
  const render = (props: TimelineProps) =>
    act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <ThreadTimeline {...props} />
        </QueryClientProvider>
      )
    )
  const mark = () =>
    container.querySelector<HTMLButtonElement>(
      'button[aria-label="Atlas didn\'t finish"]'
    )
  const offered = async () => {
    await act(async () => mark()!.click())
    const retry = [...dom.window.document.querySelectorAll("button")].some(
      (button) => button.textContent === "Retry"
    )
    await act(async () => mark()!.click())
    return retry
  }
  return {
    render,
    mark,
    offered,
    unmount: () => act(async () => root.unmount()),
  }
}

describe("a failed ask in an open thread", () => {
  it("offers Retry only while the viewer can manage the thread", async () => {
    const view = await mount()
    await view.render({ ...base, onSettleFailed: async () => true })
    expect(await view.offered()).toBe(true)
    // Their access changes while the thread stays open.
    await view.render({ ...base, onSettleFailed: undefined })
    expect(view.mark()).not.toBeNull()
    expect(await view.offered()).toBe(false)
    await view.unmount()
  })

  it("goes once its ask no longer waits, answered while the thread is open", async () => {
    const view = await mount()
    await view.render(base)
    expect(view.mark()).not.toBeNull()
    await view.render({ ...base, openAsks: [] })
    expect(view.mark()).toBeNull()
    await view.unmount()
  })
})
