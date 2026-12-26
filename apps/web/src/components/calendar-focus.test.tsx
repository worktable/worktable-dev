import { expect, test } from "bun:test"
import { JSDOM } from "jsdom"
import { act } from "react"
import { createRoot } from "react-dom/client"
import { Calendar } from "@worktable/ui/components/calendar"

test("the day in focus keeps it when whatever shows the calendar renders again", async () => {
  const dom = new JSDOM("<div></div>", {
    url: "http://localhost",
    pretendToBeVisual: true,
  })
  const globals = {
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
    Element: dom.window.Element,
    Node: dom.window.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  }
  const previous = Object.keys(globals).map(
    (key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const
  )
  Object.assign(globalThis, globals)
  try {
    const selected = new Date(2026, 11, 19)
    const root = createRoot(document.querySelector("div")!)
    // As the archive date step does: its bounds are new objects each render.
    const show = () =>
      act(async () => {
        root.render(
          <Calendar
            mode="single"
            required
            autoFocus
            selected={selected}
            defaultMonth={selected}
            onSelect={() => {}}
            disabled={{ before: new Date(2026, 11, 14) }}
            startMonth={new Date(2026, 11, 14)}
          />
        )
      })
    await show()
    const day = document.activeElement
    expect(day?.getAttribute("aria-label")).toContain("selected")
    await show()
    expect(document.activeElement).toBe(day)
    expect(day?.isConnected).toBe(true)
    await act(async () => root.unmount())
  } finally {
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete (globalThis as Record<string, unknown>)[key]
    }
  }
})
