import { expect, test } from "bun:test"
import { defaultSharingPolicy, type ShareLink } from "@worktable/types"
import {
  defaultShareLink,
  defaultShareLinkExpiry,
  shareLinkSummary,
  shareLinkViewsLine,
} from "./share-links"
import { HttpError } from "./http"
import { refusalReason } from "./share-link-access-api"

const DAY = 86_400_000

function link(
  id: string,
  daysAgo: number,
  overrides: Partial<ShareLink> = {}
): ShareLink {
  return {
    id,
    spaceId: "space",
    documentId: "doc_plan",
    kind: "doc",
    path: "plan",
    title: "Plan",
    label: "",
    level: "view",
    createdBy: { id: "owner", name: "Owner" },
    createdAt: new Date(Date.now() - daysAgo * DAY).toISOString(),
    expiresAt: null,
    hasPassword: false,
    lastUsedAt: null,
    status: "active",
    tokenHint: "abcd",
    canManage: true,
    previewImage: false,
    pageNameInLink: false,
    comments: {
      acceptComments: true,
      autoPaused: false,
    },
    ...overrides,
  }
}

test("the default link is the oldest unlabelled one the reader can still hand out", () => {
  const paused = link("paused", 3, { status: "blocked", blockedBy: "paused" })
  const links = [
    link("newer", 1),
    link("labelled", 9, { label: "Board" }),
    link("revoked", 8, { status: "revoked" }),
    link("expired", 7, { status: "expired" }),
    link("theirs", 6, { canManage: false }),
    paused,
  ]
  // A link the owner policy holds back is still the one to show, with why.
  expect(defaultShareLink(links)).toBe(paused)
  expect(defaultShareLink(links.slice(1, 5))).toBeNull()
})

test("new links expire in two weeks, or sooner when the owner policy says so", () => {
  expect(defaultShareLinkExpiry(defaultSharingPolicy())).toBe("14")
  expect(
    defaultShareLinkExpiry({ ...defaultSharingPolicy(), maxExpiryDays: 7 })
  ).toBe("7")
})

test("a link that counts views says how many people viewed it, not when anything fetched it", () => {
  const now = Date.now()
  const fetched = new Date(now - 60_000).toISOString()
  const text = (overrides: Partial<ShareLink>) =>
    shareLinkSummary(link("live", 1, overrides), { now })
      .map((part) => part.text)
      .join(" · ")
  // Only a scanner fetched it: no views yet, whatever the last fetch says.
  expect(
    text({ lastUsedAt: fetched, views: { count: 0, people: 0, lastViewAt: null, returning: 0, latest: null } })
  ).toBe("Never expires · No views yet")
  expect(
    text({
      lastUsedAt: fetched,
      views: {
        count: 4,
        people: 2,
        lastViewAt: fetched,
        returning: 1,
        latest: { country: "US", region: "CA", organization: null, source: "direct" },
      },
    })
  ).toBe("Never expires · 4 views · 2 people · 1 came back · Viewed today · CA, United States")
  // A link that doesn't count views keeps when it was last opened.
  expect(text({ lastUsedAt: fetched })).toBe("Never expires · Opened today")
  // The default link says it on its own line.
  expect(
    shareLinkViewsLine(
      link("live", 1, {
        views: {
          count: 1,
          people: 1,
          lastViewAt: fetched,
          returning: 0,
          latest: {
            country: "US",
            region: "CA",
            organization: "Acme Corp",
            source: "linkedin",
          },
        },
      }),
      now
    ).map((part) => part.text)
  ).toEqual(["1 view", "1 person", "Viewed today", "Acme Corp", "From LinkedIn"])
})

test("a refused link change says the server's reason; a failure says none", () => {
  const issue = 'Field "kind" has a name records use for themselves, so links can\'t show it.'
  expect(
    refusalReason(
      new HttpError(400, {
        error: "This access doesn't fit the collections it names",
        code: "LINK_GRANT_INVALID",
        issues: [{ collectionId: "jobs", message: issue }],
      }, "This access doesn't fit the collections it names")
    )
  ).toBe(issue)
  expect(
    refusalReason(new HttpError(400, { error: "Live links aren't allowed here" }, ""))
  ).toBe("Live links aren't allowed here")
  expect(refusalReason(new HttpError(500, { error: "boom" }, "boom"))).toBeNull()
  expect(refusalReason(new TypeError("Failed to fetch"))).toBeNull()
})
