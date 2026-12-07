import type {
  DocumentShareLinks,
  ShareLink,
  ShareLinkBlockedBy,
  ShareLinkLevel,
  SharerPolicy,
} from "@worktable/types"
import { toast } from "@worktable/ui/components/sonner"
import { copyLink } from "./clipboard"
import { formatArchiveDate } from "./lifetime"

// What the share dialog says about links, and the expiries it offers.

/** Whether a link has a short address, which can carry the page's name. */
export function hasShortAddress(link: ShareLink): boolean {
  if (!link.url) return false
  try {
    return !new URL(link.url).pathname.startsWith("/s/")
  } catch {
    return false
  }
}

/**
 * Copy a link's URL from its menu, which closes as it copies. With the
 * document's name, it pastes as that name where formatting is kept.
 */
export function copyShareLink(url: string, title?: string | null): void {
  void copyLink(url, title).then(
    () => toast.success("Link copied"),
    () => toast.error("Couldn’t copy the link")
  )
}

const DAY_MS = 86_400_000

export const SHARE_LINK_LEVEL_LABELS: Record<ShareLinkLevel, string> = {
  view: "Can view",
  comment: "Can comment",
  use: "Can use",
}

const BLOCKED_LABELS: Record<ShareLinkBlockedBy, string> = {
  paused: "Paused",
  space: "Not allowed in this Space",
  sharer: "Its creator can’t share anymore",
  password: "Needs a password",
  level: "Its access isn’t allowed",
  "expiry-cap": "Past the longest expiry",
}

/** Why a link the owner policy holds back doesn't open. */
export function shareLinkBlockedLabel(reason: ShareLinkBlockedBy): string {
  return BLOCKED_LABELS[reason]
}

/** Why the reader can't make a link to this document. */
export function createBlockedMessage(
  reason: DocumentShareLinks["createBlockedBy"]
): string {
  switch (reason) {
    case "paused":
      return "Links are paused for this Worktable."
    case "space":
      return "Links aren’t allowed in this Space."
    case "sharer":
      return "You can’t make links in this Space."
    default:
      return "This document can’t be shared by link right now."
  }
}

/** Links that open now: not revoked, expired, or held back by the owner policy. */
export function openShareLinkCount(links: readonly ShareLink[]): number {
  return links.filter((link) => link.status === "active").length
}

/** When a link was last opened: "today", "3 days ago", "Oct 3". */
function openedWhen(iso: string, now: number): string {
  const days = Math.floor((now - Date.parse(iso)) / DAY_MS)
  if (days < 1) return "today"
  if (days === 1) return "yesterday"
  if (days < 30) return `${days} days ago`
  return formatArchiveDate(iso)
}

/**
 * When a link was last opened: for a link that counts views, its last view;
 * for any other, its last fetch.
 */
function lastOpenedAt(link: Pick<ShareLink, "lastUsedAt" | "views">): string | null {
  return link.views ? link.views.lastViewAt : link.lastUsedAt
}

/** A link's Last opened cell: "Today", "3 days ago", or "Never". */
export function shareLinkLastOpened(
  link: Pick<ShareLink, "lastUsedAt" | "views">,
  now = Date.now()
): string {
  const at = lastOpenedAt(link)
  if (!at) return "Never"
  const when = openedWhen(at, now)
  return when.charAt(0).toUpperCase() + when.slice(1)
}

/**
 * What the share dialog says under its default link about views: "4 views ·
 * 2 people · Viewed today", or "No views yet". Empty for a link that doesn't
 * count views.
 */
export function shareLinkViewsLine(
  link: ShareLink,
  now = Date.now()
): ShareLinkDetail[] {
  if (!link.views || link.status === "revoked") return []
  return [...viewParts(link.views), ...viewedParts(link.views, now)]
}

/** "4 views · 2 people", or "No views yet", for a link that counts views. */
function viewParts(views: NonNullable<ShareLink["views"]>): ShareLinkDetail[] {
  if (views.count === 0) return [{ text: "No views yet" }]
  return [
    { text: views.count === 1 ? "1 view" : `${views.count} views` },
    { text: views.people === 1 ? "1 person" : `${views.people} people` },
    ...(views.returning ? [{ text: `${views.returning} came back` }] : []),
  ]
}

const SOURCE_NAMES = { linkedin: "LinkedIn", email: "email" } as const

/** "Viewed today · Acme · From LinkedIn": the latest view, as far as known. */
function viewedParts(
  views: NonNullable<ShareLink["views"]>,
  now: number
): ShareLinkDetail[] {
  if (!views.lastViewAt) return []
  const parts = [{ text: `Viewed ${openedWhen(views.lastViewAt, now)}` }]
  const latest = views.latest
  const place = latest?.organization ?? countryAndRegion(latest)
  if (place) parts.push({ text: place })
  const source =
    latest?.source === "linkedin" || latest?.source === "email"
      ? SOURCE_NAMES[latest.source]
      : null
  if (source) parts.push({ text: `From ${source}` })
  return parts
}

/** "CA, United States", or "United States" without a region. */
function countryAndRegion(
  place: { country: string | null; region: string | null } | null | undefined
): string | null {
  if (!place?.country) return null
  let country = place.country
  try {
    country =
      new Intl.DisplayNames(undefined, { type: "region" }).of(country) ??
      country
  } catch {
    // An unknown code shows as it is.
  }
  return place.region ? `${place.region}, ${country}` : country
}

export interface ShareLinkDetail {
  text: string
  /** This part is why the link no longer opens. */
  stopped?: true
}

/**
 * What a link's row says under its label, such as "Can view · Expires Nov 21
 * · Last opened 2 days ago".
 */
export function shareLinkDetails(
  link: ShareLink,
  now = Date.now()
): ShareLinkDetail[] {
  const parts: ShareLinkDetail[] = [
    { text: SHARE_LINK_LEVEL_LABELS[link.level] },
  ]
  if (link.status === "revoked") {
    parts.push({ text: "Revoked", stopped: true })
  } else if (link.status === "expired" && link.expiresAt) {
    parts.push({
      text: `Expired ${formatArchiveDate(link.expiresAt)}`,
      stopped: true,
    })
  } else if (link.expiresAt && link.blockedBy !== "expiry-cap") {
    parts.push({ text: `Expires ${formatArchiveDate(link.expiresAt)}` })
  }
  if (link.status === "blocked" && link.blockedBy) {
    parts.push({ text: BLOCKED_LABELS[link.blockedBy], stopped: true })
  }
  if (link.hasPassword) parts.push({ text: "Password" })
  if (link.views) parts.push(...viewParts(link.views))
  else
    parts.push({
      text: link.lastUsedAt
        ? `Last opened ${openedWhen(link.lastUsedAt, now)}`
        : "Not opened yet",
    })
  return parts
}

/**
 * A link's Expires cell, and whether it is why the link stopped. A link past
 * the longest expiry shows its date in red; its Access cell says why.
 */
export function shareLinkExpiry(link: ShareLink): ShareLinkDetail {
  if (link.status === "revoked") return { text: "Revoked" }
  if (!link.expiresAt) return { text: "Never" }
  const date = formatArchiveDate(link.expiresAt)
  if (link.status === "expired") {
    return { text: `Expired ${date}`, stopped: true }
  }
  return link.blockedBy === "expiry-cap"
    ? { text: date, stopped: true }
    : { text: date }
}

/** A link that hasn't been revoked or run out, even if the owner policy holds it back. */
function current(link: ShareLink): boolean {
  return link.status !== "revoked" && link.status !== "expired"
}

/**
 * The link the share dialog leads with: the oldest current one without a
 * label that the reader manages. Labelled links are made for someone and
 * stay under More links.
 */
export function defaultShareLink(
  links: readonly ShareLink[]
): ShareLink | null {
  let found: ShareLink | null = null
  for (const link of links) {
    if (link.label || !link.canManage || !current(link)) continue
    if (!found || Date.parse(link.createdAt) < Date.parse(found.createdAt))
      found = link
  }
  return found
}

/** Links other than the default that still open or may again. */
export function otherCurrentLinkCount(
  links: readonly ShareLink[],
  defaultLink: ShareLink | null
): number {
  return links.filter((link) => link !== defaultLink && current(link)).length
}

/** "Expires in 14 days" up to two weeks out, "Expires Nov 23" after, "Never expires". */
export function shareLinkExpiresText(
  expiresAt: string | null,
  now = Date.now()
): string {
  if (!expiresAt) return "Never expires"
  const days = Math.ceil((Date.parse(expiresAt) - now) / DAY_MS)
  if (days <= 0) return "Expires today"
  if (days === 1) return "Expires tomorrow"
  if (days <= 14) return `Expires in ${days} days`
  return `Expires ${formatArchiveDate(expiresAt)}`
}

/**
 * What the share dialog says under a link: "Password · Expires Nov 1 ·
 * Comments on · Opened today", or why it stopped. `opened` adds when it was last opened.
 */
export function shareLinkSummary(
  link: ShareLink,
  { opened = true, now = Date.now() }: { opened?: boolean; now?: number } = {}
): ShareLinkDetail[] {
  if (link.status === "revoked") return [{ text: "Revoked", stopped: true }]
  const parts: ShareLinkDetail[] = []
  if (link.hasPassword) parts.push({ text: "Password" })
  if (link.status === "expired" && link.expiresAt)
    parts.push({
      text: `Expired ${formatArchiveDate(link.expiresAt)}`,
      stopped: true,
    })
  else if (link.blockedBy !== "expiry-cap")
    parts.push({ text: shareLinkExpiresText(link.expiresAt, now) })
  if (link.status === "blocked" && link.blockedBy)
    parts.push({ text: BLOCKED_LABELS[link.blockedBy], stopped: true })
  if (link.level === "comment" && link.comments.autoPaused)
    parts.push({ text: "Comments paused", stopped: true })
  else if (link.level === "comment" && link.comments.acceptComments)
    parts.push({ text: "Comments on" })
  if (opened && link.views) {
    parts.push(...viewParts(link.views), ...viewedParts(link.views, now))
  } else if (opened && link.lastUsedAt) {
    const when = openedWhen(link.lastUsedAt, now)
    parts.push({ text: `Opened ${when}` })
  }
  return parts
}

/**
 * An expiry choice: "never", a number of days from now, or "keep" to leave
 * an edited link's expiry as it is.
 */
export type ShareLinkExpiry = string

const EXPIRY_DAYS = [7, 14, 30, 90]
const DEFAULT_EXPIRY_DAYS = 14

/** A new link's expiry: two weeks, or the owner policy's longest if shorter. */
export function defaultShareLinkExpiry(
  policy: SharerPolicy | undefined
): ShareLinkExpiry {
  const cap = policy?.maxExpiryDays ?? null
  return String(
    cap === null ? DEFAULT_EXPIRY_DAYS : Math.min(DEFAULT_EXPIRY_DAYS, cap)
  )
}

/**
 * Expiries within the owner policy's longest one, shortest first, plus the
 * edited link's own date. A longest expiry that isn't among them is offered
 * itself.
 */
export function shareLinkExpiryChoices(
  policy: SharerPolicy | undefined,
  editing: ShareLink | null
): Array<{ value: ShareLinkExpiry; label: string }> {
  const cap = policy?.maxExpiryDays ?? null
  const days = EXPIRY_DAYS.filter((count) => cap === null || count <= cap)
  if (cap !== null && !days.includes(cap)) days.push(cap)
  days.sort((a, b) => a - b)
  return [
    ...(editing?.expiresAt
      ? [{ value: "keep", label: formatArchiveDate(editing.expiresAt) }]
      : []),
    ...days.map((count) => ({
      value: String(count),
      label: count === 1 ? "1 day" : `${count} days`,
    })),
    ...(cap === null ? [{ value: "never", label: "Never" }] : []),
  ]
}

/** The chosen expiry, or the longest offered when it isn't. */
export function allowedShareLinkExpiry(
  choice: ShareLinkExpiry,
  choices: ReadonlyArray<{ value: ShareLinkExpiry }>
): ShareLinkExpiry {
  return choices.some((option) => option.value === choice)
    ? choice
    : (choices.at(-1)?.value ?? "never")
}

/** The expiry to send: a time, null for never, undefined to leave it. */
export function shareLinkExpiresAt(
  choice: ShareLinkExpiry,
  now = Date.now()
): string | null | undefined {
  if (choice === "keep") return undefined
  if (choice === "never") return null
  return new Date(now + Number(choice) * DAY_MS).toISOString()
}

/**
 * How many collections a tool reads that visitors won't see: those the link
 * doesn't name, or all of them while the owner policy keeps Records out.
 * `shared` null stands for a link about to be made with live data, which
 * names everything the tool reads.
 */
export function unsharedCollections(
  reads: readonly string[],
  { recordsOpen, shared }: { recordsOpen: boolean; shared: string[] | null }
): number {
  if (!recordsOpen) return reads.length
  if (shared === null) return 0
  return reads.filter((id) => !shared.includes(id)).length
}
