import { describe, expect, it } from "bun:test"
import fc from "fast-check"
import { parseWidgetExternalLink, resolveWidgetApiTarget } from "./widget-broker"
import { htmlDocumentApiPath } from "./html-document-api-path"

const ORIGIN = "https://host.example"
const SPACE = "welcome"
const WIDGET = "welcome-tour"

// Mirrors the server's WidgetIdSchema: slash-joined canonical segments, with
// reserved route-suffix names forbidden as any segment.
const RESERVED = new Set(["records", "state", "content", "archive", "restore", "versions", "review"])
const segmentArb = fc
  .stringMatching(/^[a-z0-9][a-z0-9-]{0,10}[a-z0-9]$|^[a-z0-9]$/)
  .filter((s) => !RESERVED.has(s))
const widgetIdArb = fc
  .array(segmentArb, { minLength: 1, maxLength: 3 })
  .map((segments) => segments.join("/"))

describe("resolveWidgetApiTarget", () => {
  it("denies owner-authenticated widget routes that skip permission checks", () => {
    // These live under the widget prefix but are NOT permission-checked runtime
    // surfaces — a sandboxed widget must not reach them through the parent.
    for (const path of ["archive", "restore", "content", "", "state-extra"]) {
      expect(
        resolveWidgetApiTarget(`${htmlDocumentApiPath(SPACE, WIDGET)}/${path}`, SPACE, WIDGET, ORIGIN)
      ).toBeNull()
    }
    // Another HTML Doc's state is not this one's either.
    expect(
      resolveWidgetApiTarget(
        `${htmlDocumentApiPath(SPACE, "other")}/state`, SPACE, WIDGET, ORIGIN)
    ).toBeNull()
    // ...and the widget resource itself (PUT/PATCH/DELETE the widget).
    expect(
      resolveWidgetApiTarget(
        htmlDocumentApiPath(SPACE, WIDGET), SPACE, WIDGET, ORIGIN)
    ).toBeNull()
  })

  // Path-style widget ids (slash-joined segments) can't climb out either.
  describe("path-style ids (properties)", () => {
    it("normalizes traversal before the prefix check for nested ids", () => {
      fc.assert(
        fc.property(segmentArb, widgetIdArb, (spaceId, widgetId) => {
          const escapes = [
            `${htmlDocumentApiPath(spaceId, widgetId)}/../../../tokens`,
            `${htmlDocumentApiPath(spaceId, widgetId)}/state/../../other/state`,
            `${htmlDocumentApiPath(spaceId, widgetId)}/records/../archive`,
          ]
          for (const path of escapes) {
            const resolved = resolveWidgetApiTarget(path, spaceId, widgetId, ORIGIN)
            if (resolved !== null) {
              const base = `${htmlDocumentApiPath(spaceId, widgetId)}/`
              const pathname = resolved.split("?")[0] ?? ""
              expect(pathname === `${base}state` || pathname.startsWith(`${base}records/`)).toBe(true)
            }
          }
        })
      )
    })
  })
})

describe("parseWidgetExternalLink", () => {
  it("rejects non-web schemes, credentials, relative paths, and overlong URLs", () => {
    for (const bad of [
      "",
      null,
      123,
      "plans/brief",
      "#section",
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "mailto:hi@example.test",
      "https://user:pass@example.test/secret",
      "https://user@example.test/secret",
      `https://example.test/${"a".repeat(2050)}`,
    ]) {
      expect(parseWidgetExternalLink(bad)).toBeNull()
    }
  })
})
