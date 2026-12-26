import { expect, it } from "bun:test"
import { TIPS, type Tip } from "./registry"
import { tipMayShow, type HelpContext } from "./rules"

const session = "2026-11-16T12:00:00.000Z"
const earlier = "2026-11-15T12:00:00.000Z"
const later = "2026-11-16T12:05:00.000Z"

function context(overrides: Partial<HelpContext> = {}): HelpContext {
  return {
    enabled: true,
    sessionStartedAt: session,
    conditions: { files: true, links: true, teams: false, library: true },
    evidence: {},
    ...overrides,
  }
}

// Version 1 throughout, so these test the rules rather than the copy's version.
const once: Tip = { ...TIPS.temporaryDoc, version: 1 }
const never: Tip = { ...TIPS.recordsMeet, version: 1 }
const always: Tip = { ...TIPS.recordsView, version: 1, comesBack: "always" }

it("shows a tip until it's closed, then once more in a later session at most", () => {
  expect(tipMayShow(once, undefined, context())).toBe(true)
  // Shown and still open: keeps showing.
  expect(tipMayShow(once, { shown: 1, version: 1 }, context())).toBe(true)
  // Closed this session: gone until a later one.
  expect(tipMayShow(once, { shown: 1, version: 1, closedAt: later }, context())).toBe(false)
  // Closed in an earlier session: back once.
  expect(tipMayShow(once, { shown: 1, version: 1, closedAt: earlier }, context())).toBe(true)
  expect(tipMayShow(once, { shown: 2, version: 1, closedAt: earlier }, context())).toBe(false)
  // Tips that never come back, and opted-out ones, stay closed.
  expect(tipMayShow(never, { shown: 1, version: 1, closedAt: earlier }, context())).toBe(false)
  expect(
    tipMayShow(always, { shown: 5, version: 1, closedAt: earlier, optedOut: true }, context())
  ).toBe(false)
  expect(tipMayShow(always, { shown: 5, version: 1, closedAt: earlier }, context())).toBe(true)
})
