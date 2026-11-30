import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import {
  noteRecentRoute,
  openFromRecent,
  readRecentOpens,
  recordRecentOpen,
  RECENT_OPENS_LIMIT,
  withMovedOpens,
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

  it("keeps the newest first, each page once, under its latest name", () => {
    recordRecentOpen("wt", doc("plan", 1))
    recordRecentOpen("wt", doc("notes", 2))
    recordRecentOpen("wt", { ...doc("plan", 3), title: "The Plan" })
    expect(readRecentOpens("wt").map((open) => open.title)).toEqual([
      "The Plan",
      "notes",
    ])
    // A skill put in another library is the same skill at a new address.
    const skill = (library: string, at: number) => ({
      path: `/library/${library}/skl_release`,
      title: "Release checklist",
      role: "skill" as const,
      at,
    })
    recordRecentOpen("wt", skill("worktable", 4))
    recordRecentOpen("wt", skill("space:ops", 5))
    expect(readRecentOpens("wt").map((open) => open.path)).toEqual([
      "/library/space:ops/skl_release",
      "/spaces/hub/documents/plan",
      "/spaces/hub/documents/notes",
    ])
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

  it("forgets the oldest past its limit, and keeps each Worktable's own", () => {
    for (let at = 0; at < RECENT_OPENS_LIMIT + 3; at += 1) {
      recordRecentOpen("wt", doc(`doc-${at}`, at))
    }
    const opens = readRecentOpens("wt")
    expect(opens).toHaveLength(RECENT_OPENS_LIMIT)
    expect(opens[0]?.title).toBe(`doc-${RECENT_OPENS_LIMIT + 2}`)
    expect(readRecentOpens("other")).toEqual([])
  })

  it("reads nothing from storage it can't use", () => {
    stored.set("worktable-recent-opens:wt", "not json")
    expect(readRecentOpens("wt")).toEqual([])
    stored.set(
      "worktable-recent-opens:wt",
      JSON.stringify([
        { path: "/spaces/hub", title: 4 },
        { ...doc("elsewhere", 2), path: "//elsewhere.example" },
        doc("ok", 1),
      ])
    )
    expect(readRecentOpens("wt").map((open) => open.title)).toEqual(["ok"])
  })
})

describe("recent opens after a move", () => {
  it("lists what moved, and what was inside it, where it is now, once", () => {
    const opens: RecentOpen[] = [
      doc("plans/q4/budget", 4),
      doc("notes/q4", 3),
      { ...doc("x", 2), path: "/spaces/other/documents/plans/q4" },
      doc("plans/q40", 1),
      { ...doc("q4", 0), path: "/spaces/hub/folders/Plans/Q4" },
    ]
    expect(
      withMovedOpens(opens, "hub", "plans/q4", "notes/q4").map((open) => open.path)
    ).toEqual([
      "/spaces/hub/documents/notes/q4/budget",
      "/spaces/hub/documents/notes/q4",
      "/spaces/other/documents/plans/q4",
      "/spaces/hub/documents/plans/q40",
      "/spaces/hub/folders/notes/q4",
    ])
    // The moved part in another Unicode form: what's below keeps its own.
    expect(
      withMovedOpens(
        [doc("cafe\u0301/menu", 1)],
        "hub",
        "caf\u00e9",
        "notes/caf\u00e9"
      ).map((open) => open.path)
    ).toEqual([`/spaces/hub/documents/notes/${encodeURIComponent("caf\u00e9")}/menu`])
    // Moved to another Space, it's listed there.
    expect(
      withMovedOpens([doc("skills/desk", 1)], "hub", "skills/desk", "skills/desk", "work")
        .map((open) => open.path)
    ).toEqual(["/spaces/work/documents/skills/desk"])
    // Moving it back where an older entry already is keeps one, in its place.
    expect(
      withMovedOpens(
        [doc("notes/vision", 2), doc("vision", 1)],
        "hub",
        "notes/vision",
        "vision"
      ).map((open) => open.path)
    ).toEqual(["/spaces/hub/documents/vision"])
  })
})
