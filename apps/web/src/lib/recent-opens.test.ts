import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import {
  noteRecentRoute,
  openFromRecent,
  readRecentOpens,
  recordRecentOpen,
  type RecentOpen,
} from "./recent-opens"

const doc = (name: string, at: number): RecentOpen => ({
  path: `/spaces/hub/documents/${name}`,
  title: name,
  role: "document",
  at,
})

describe("recent opens", () => {
  const stored = new Map<string, string>()
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
  beforeEach(() => {
    stored.clear()
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      writable: true,
      value: {
        getItem: (key: string) => stored.get(key) ?? null,
        setItem: (key: string, value: string) => void stored.set(key, value),
      },
    })
  })
  afterEach(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original)
    else Reflect.deleteProperty(globalThis, "localStorage")
  })

  it("leaves a page opened from Recent where it was, until something else opens", () => {
    recordRecentOpen("wt", doc("plan", 1))
    recordRecentOpen("wt", doc("notes", 2))
    recordRecentOpen("wt", doc("brief", 3))
    openFromRecent("/spaces/hub/documents/plan")
    recordRecentOpen("wt", doc("plan", 4))
    // Its name can arrive after the page; it still holds its place.
    recordRecentOpen("wt", { ...doc("plan", 5), title: "The Plan" })
    expect(readRecentOpens("wt").map((open) => open.title)).toEqual([
      "brief",
      "notes",
      "The Plan",
    ])
    recordRecentOpen("wt", doc("other", 6))
    recordRecentOpen("wt", doc("plan", 7))
    expect(readRecentOpens("wt").map((open) => open.title)).toEqual([
      "plan",
      "other",
      "brief",
      "notes",
    ])
    // Leaving for a page Recent doesn't list ends the kept place too.
    openFromRecent("/spaces/hub/documents/brief")
    recordRecentOpen("wt", doc("brief", 8))
    noteRecentRoute("/")
    recordRecentOpen("wt", doc("brief", 9))
    expect(readRecentOpens("wt")[0]?.title).toBe("brief")
  })
})
