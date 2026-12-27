import { describe, expect, test } from "bun:test"
import { addressKind, moveFor } from "./rules"

describe("what the mobile app hears of a move", () => {
  const doc = "/spaces/team/documents/plans/launch"

  test("a page's own views, anchors and records stay in it", () => {
    expect(moveFor(doc, doc, false)).toBe("here")
    expect(
      moveFor("/spaces/a%20b/records/x/", "/spaces/a b/records/x", true)
    ).toBe("here")
  })

  test("any other page opens in the app, Home and the page's own Space too", () => {
    for (const to of ["/", "/spaces/team", "/spaces/team/documents/other"])
      expect(moveFor(doc, to, false)).toBe("navigate")
  })

  test("a moved Doc stays open, also at its old folder's path", () => {
    expect(moveFor(doc, "/spaces/team/documents/plans", true)).toBe("replace")
    expect(moveFor(doc, "/spaces/other/documents/launch", true)).toBe("replace")
  })

  test("a page that gives way to the place it was in is gone", () => {
    expect(moveFor(doc, "/spaces/team", true)).toBe("close")
    expect(
      moveFor(
        "/spaces/team/records/people/ana",
        "/spaces/team/records/people",
        true
      )
    ).toBe("close")
    expect(moveFor("/settings", "/", true)).toBe("close")
  })
})

test("addresses on this Worktable are pages or files; the rest are left alone", () => {
  const kind = (address: string, base = "") =>
    addressKind(new URL(address, "https://app.test"), "https://app.test", base)
  expect(kind("/spaces/team/documents/launch#next")).toBe("page")
  expect(kind("/")).toBe("page")
  expect(kind("/api/spaces/team/files/a.pdf?download=1")).toBe("file")
  expect(kind("/logout")).toBe(null)
  expect(kind("https://elsewhere.test/spaces/team")).toBe(null)
  // Two Worktables on Cloud share an origin.
  expect(kind("/t/one/spaces/team", "/t/one")).toBe("page")
  expect(kind("/t/other/spaces/team", "/t/one")).toBe(null)
})
