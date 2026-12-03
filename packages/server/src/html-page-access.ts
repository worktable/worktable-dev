// ============================================================
// What an HTML Doc may use, and who said so
// ============================================================
//
// A page reads the collections its writer let it read. Editing a collection
// (adding, changing or deleting Records) and exchanging data with a website
// wait for a person: the page asks, someone signed in answers Allow or Deny
// on the page, in their Inbox or in Edit Details, and the answer holds
// through later edits to the page. Asking for more is a new request for that
// part only, and narrowing needs nobody.
//
// Worktable finds the sites a page uses itself: from the addresses its code
// names when it is saved, and from the requests its frame was refused while
// someone had it open. Only a site's name is kept, never an address, which
// can carry a key.

import {
  PageSiteSchema,
  type PageAccessDecision,
  type PageAccessSummary,
  type PageEditAction,
  type PageUse,
  type WidgetFile,
} from "@worktable/types"

type Permissions = WidgetFile["permissions"]
type Requests = NonNullable<WidgetFile["requests"]>
type Access = NonNullable<WidgetFile["access"]>

export const PAGE_EDIT_ACTIONS: readonly PageEditAction[] = ["create", "update", "delete"]

/** The edits a grant allows, in a fixed order. */
export function editActionsOf(
  grant: Partial<Record<PageEditAction | "read", boolean | undefined>> | undefined
): PageEditAction[] {
  return PAGE_EDIT_ACTIONS.filter((action) => grant?.[action] === true)
}

/** A site's name for an address, or null for one that isn't a website. */
export function siteOf(address: string): string | null {
  let url: URL
  try {
    url = new URL(address)
  } catch {
    return null
  }
  if (!["https:", "wss:", "http:", "ws:"].includes(url.protocol)) return null
  const site = url.host.toLowerCase()
  return PageSiteSchema.safeParse(site).success ? site : null
}

const SCRIPT_RE = /<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi
const ADDRESS_RE = /["'`]((?:https?|wss?):\/\/[^"'`\s<>\\]+)["'`]/gi
const SITES_FOUND_MAX = 50

/**
 * The sites a page's scripts name in a quoted address. Links in its markup
 * open elsewhere and aren't counted; an address built from pieces is found
 * when the page runs instead.
 */
export function sitesInHtml(html: string): string[] {
  const found = new Set<string>()
  for (const script of html.matchAll(SCRIPT_RE)) {
    for (const address of (script[1] ?? "").matchAll(ADDRESS_RE)) {
      const site = siteOf(address[1] ?? "")
      if (site) found.add(site)
      if (found.size >= SITES_FOUND_MAX) return [...found]
    }
  }
  return [...found].sort()
}

/** The frame's connect-src sources for the sites a person allowed. */
export function siteSources(sites: readonly string[]): string[] {
  return sites.flatMap((site) => [`https://${site}`, `wss://${site}`])
}

/** The most sites a page asks for at once, as its file allows. */
export const MAX_SITES = 50

function decided(state: PageAccessDecision["state"] | undefined): boolean {
  return state === "denied" || state === "off"
}

function withoutEmpty<T extends object>(value: T): T | undefined {
  return Object.values(value).some((entry) =>
    Array.isArray(entry) ? entry.length > 0 : entry !== undefined && (typeof entry !== "object" || Object.keys(entry).length > 0)
  )
    ? value
    : undefined
}

function cleanRequests(requests: Requests): Requests | undefined {
  const records = requests.records && Object.keys(requests.records).length > 0 ? requests.records : undefined
  const sites = requests.sites && requests.sites.length > 0 ? requests.sites : undefined
  if (!records && !sites && !requests.network) return undefined
  return {
    ...(requests.network ? { network: true as const } : {}),
    ...(requests.by ? { by: requests.by } : {}),
    ...(requests.at ? { at: requests.at } : {}),
    ...(records ? { records } : {}),
    ...(sites ? { sites } : {}),
  }
}

/** The page's asks once the older "any website" request is answered. */
export function withoutNetworkAsk(requests: Requests | undefined): Requests | undefined {
  if (!requests) return undefined
  const rest = { ...requests }
  delete rest.network
  return cleanRequests(rest)
}

/** A write's agent asks; what it may have at once and what waits. */
export interface AgentAsk {
  permissions: Permissions
  requests: Requests | undefined
  /** Collections and sites whose request is new with this write. */
  asked: { records: Record<string, PageEditAction[]>; sites: string[] }
  /** Collections and sites a person turned down, which aren't asked again. */
  turnedDown: { records: string[]; sites: string[] }
}

/**
 * What an agent's write leaves the page with. Reading is granted as asked
 * (the caller checked the writer's scopes). An edit the page already has
 * stays; a new one waits for a person, unless a person turned it down, and
 * then it isn't asked again. A site the page's code names is asked for the
 * same way. A person allowed what the page reaches, not its code, so an
 * allowed collection or site holds through the edit; only the older "any
 * website" answer, given for the code a person saw, ends with a change to
 * the code.
 */
export function applyAgentAsk(input: {
  /** The permissions the write sets, or undefined to keep the page's. */
  requested: Permissions | undefined
  existing: Pick<WidgetFile, "permissions" | "requests" | "access"> | undefined
  /** The page as it will be saved, when the write changes its code. */
  html: string | undefined
  /** The asking agent's name, unless it connected without one. */
  by: string | undefined
}): AgentAsk {
  const { requested, existing, html, by } = input
  const current = existing?.permissions
  const access = existing?.access
  const pending: Requests = { ...(existing?.requests ?? {}) }
  const asked: AgentAsk["asked"] = { records: {}, sites: [] }
  const turnedDown: AgentAsk["turnedDown"] = { records: [], sites: [] }

  let records = current?.records ?? {}
  if (requested) {
    const nextRecords: Permissions["records"] = {}
    const nextPending: Record<string, PageEditAction[]> = {}
    for (const [collectionId, grant] of Object.entries(requested.records ?? {})) {
      const have = new Set(editActionsOf(current?.records?.[collectionId]))
      const keep: Permissions["records"][string] = {}
      // An explicit "no" stays, so a "*" grant doesn't read it.
      if (grant.read !== undefined) keep.read = grant.read
      const wanted = editActionsOf(grant)
      const waiting: PageEditAction[] = []
      for (const action of wanted) {
        if (have.has(action)) keep[action] = true
        else waiting.push(action)
      }
      const decision = access?.records?.[collectionId]
      if (waiting.length > 0 && decided(decision?.state)) turnedDown.records.push(collectionId)
      else if (waiting.length > 0) {
        nextPending[collectionId] = waiting
        const before = new Set(pending.records?.[collectionId] ?? [])
        if (waiting.some((action) => !before.has(action))) asked.records[collectionId] = waiting
      }
      if (Object.keys(keep).length > 0) nextRecords[collectionId] = keep
    }
    records = nextRecords
    pending.records = nextPending
  }

  const sitesAllowed = new Set(current?.sites ?? [])
  const sitesPending = new Set(pending.sites ?? [])
  for (const site of html === undefined ? [] : sitesInHtml(html)) {
    if (sitesAllowed.has(site) || sitesPending.has(site)) continue
    if (decided(access?.sites?.[site]?.state)) {
      turnedDown.sites.push(site)
      continue
    }
    if (sitesPending.size >= MAX_SITES) continue
    sitesPending.add(site)
    asked.sites.push(site)
  }
  pending.sites = [...sitesPending].sort()

  // The older "any website" answer covered the code a person saw.
  const network = html === undefined ? (current?.network ?? false) : false
  // An older open request for any website gives way to named sites.
  if (html !== undefined) delete pending.network

  if (Object.keys(asked.records).length > 0 || asked.sites.length > 0) {
    if (by) pending.by = by
    // When the oldest ask still waiting opened, for whoever lists them.
    if (!pending.at || !askSurvives(existing?.requests, pending)) pending.at = new Date().toISOString()
  }

  return {
    permissions: {
      network,
      records,
      state: requested?.state ?? current?.state ?? { read: true, write: true },
      ...(sitesAllowed.size > 0 ? { sites: [...sitesAllowed].sort() } : {}),
    },
    requests: cleanRequests(pending),
    asked,
    turnedDown,
  }
}

/** What a person answers about one thing a page uses. */
export type PageAccessAnswer =
  /** `actions`: the edits the person was shown, so an Allow grants no more. */
  | { collection: string; allow: boolean; actions?: PageEditAction[] }
  | { site: string; allow: boolean }

export class PageAccessAnswerError extends Error {}

/**
 * The page after a person's answer. Allow grants what was asked, or turns
 * back on what was turned down; not allowing denies a request or switches
 * off what the page had. The answer is kept, so it isn't asked again.
 */
export function answerPageAccess(
  widget: Pick<WidgetFile, "permissions" | "requests" | "access">,
  answer: PageAccessAnswer,
  person: { name: string; at?: string }
): Pick<WidgetFile, "permissions" | "requests" | "access"> {
  const at = person.at ?? new Date().toISOString()
  const permissions: Permissions = { ...widget.permissions, records: { ...widget.permissions.records } }
  const requests: Requests = { ...(widget.requests ?? {}) }
  const access: Access = {
    records: { ...(widget.access?.records ?? {}) },
    sites: { ...(widget.access?.sites ?? {}) },
  }
  const askedBy = requests.by

  if ("collection" in answer) {
    const id = answer.collection
    const waiting = requests.records?.[id] ?? []
    const granted = editActionsOf(permissions.records[id])
    const before = access.records![id]
    // A request's Allow and Deny name the edits it showed; the Edit Details
    // switch names none.
    const shown = answer.actions
    const asked = shown ? waiting.filter((action) => shown.includes(action)) : []
    if (shown && asked.length === 0) throw new PageAccessAnswerError("This page's request changed. Look at it again.")
    // Edits an agent asked for after the person looked stay asked. Denying
    // or switching off ends every ask.
    const stillWaiting = answer.allow ? waiting.filter((action) => !asked.includes(action)) : []
    // Turning a collection back on restores what a person had allowed before.
    const restored = shown ? [] : (before?.actions ?? [])
    const actions = [...new Set([...asked, ...granted, ...restored])]
      .filter((action): action is PageEditAction => PAGE_EDIT_ACTIONS.includes(action))
      .sort((a, b) => PAGE_EDIT_ACTIONS.indexOf(a) - PAGE_EDIT_ACTIONS.indexOf(b))
    if (actions.length === 0) throw new PageAccessAnswerError(`This page doesn't edit ${id}.`)
    // Denying a request leaves what the page already had; switching a
    // collection off takes away all its edits.
    const denied = Boolean(shown) && !answer.allow
    const kept = answer.allow ? actions : denied ? granted : []
    const grant = { ...(permissions.records[id] ?? {}) }
    for (const action of PAGE_EDIT_ACTIONS) delete grant[action]
    for (const action of kept) grant[action] = true
    if (Object.keys(grant).length > 0) permissions.records[id] = grant
    else delete permissions.records[id]
    if (requests.records) {
      const rest = { ...requests.records }
      if (stillWaiting.length > 0) rest[id] = stillWaiting
      else delete rest[id]
      requests.records = rest
    }
    const asker = shown ? askedBy : before?.askedBy
    access.records![id] = {
      state: answer.allow ? "allowed" : denied ? "denied" : "off",
      by: person.name,
      at,
      // What switching it back on restores.
      actions: denied && granted.length > 0 ? granted : actions,
      ...(asker ? { askedBy: asker } : {}),
    }
  } else {
    const site = answer.site
    if (!PageSiteSchema.safeParse(site).success) throw new PageAccessAnswerError("That isn't a site.")
    const asked = (requests.sites ?? []).includes(site)
    const allowed = new Set(permissions.sites ?? [])
    const before = access.sites![site]
    if (!asked && !allowed.has(site) && !before) throw new PageAccessAnswerError(`This page doesn't use ${site}.`)
    if (answer.allow && !allowed.has(site) && allowed.size >= MAX_SITES) {
      throw new PageAccessAnswerError(`A page can use ${MAX_SITES} sites at most. Turn one off first.`)
    }
    if (answer.allow) allowed.add(site)
    else allowed.delete(site)
    permissions.sites = [...allowed].sort()
    if (permissions.sites.length === 0) delete permissions.sites
    requests.sites = (requests.sites ?? []).filter((entry) => entry !== site)
    // Worktable finds a page's sites itself, so nobody asked for one.
    const asker = before?.askedBy
    access.sites![site] = {
      state: answer.allow ? "allowed" : asked ? "denied" : "off",
      by: person.name,
      at,
      ...(asker ? { askedBy: asker } : {}),
    }
  }

  return {
    permissions,
    requests: cleanRequests(requests),
    access: withoutEmpty({
      ...(Object.keys(access.records!).length > 0 ? { records: access.records } : {}),
      ...(Object.keys(access.sites!).length > 0 ? { sites: access.sites } : {}),
    }),
  }
}

/**
 * A site the page tried to reach while someone had it open. It becomes a
 * request unless the page has it, asked for it already or a person turned
 * it down. Returns the requests to save, or null when nothing changes.
 */
export function noteTriedSite(
  widget: Pick<WidgetFile, "permissions" | "requests" | "access">,
  site: string
): Requests | null {
  if (!PageSiteSchema.safeParse(site).success) return null
  if (widget.permissions.network || (widget.permissions.sites ?? []).includes(site)) return null
  if ((widget.requests?.sites ?? []).includes(site)) return null
  if (decided(widget.access?.sites?.[site]?.state)) return null
  if ((widget.requests?.sites?.length ?? 0) >= MAX_SITES) return null
  return {
    ...(widget.requests ?? {}),
    sites: [...(widget.requests?.sites ?? []), site].sort(),
    ...(hadAsks(widget.requests) && widget.requests?.at ? {} : { at: new Date().toISOString() }),
  }
}

/** Whether an ask that was waiting before still waits. */
function askSurvives(before: Requests | undefined, after: Requests): boolean {
  if (before?.network && after.network) return true
  if ((before?.sites ?? []).some((site) => (after.sites ?? []).includes(site))) return true
  return Object.entries(before?.records ?? {}).some(([id, actions]) =>
    actions.some((action) => (after.records?.[id] ?? []).includes(action))
  )
}

function hadAsks(requests: WidgetFile["requests"] | undefined): boolean {
  return Boolean(requests?.network || Object.keys(requests?.records ?? {}).length > 0 || (requests?.sites?.length ?? 0) > 0)
}

/**
 * What a person sees about a page's access: what waits on them, and each
 * collection it edits and site it uses, on or off. Reading isn't listed:
 * a page reads what its writer let it read. Null when there is nothing.
 */
export function pageAccessSummary(
  widget: Pick<WidgetFile, "permissions" | "requests" | "access">,
  nameOf: (collectionId: string) => string
): PageAccessSummary | null {
  const decisions = widget.access ?? {}
  const asksRecords = Object.entries(widget.requests?.records ?? {}).map(([collection, actions]) => ({
    collection,
    name: nameOf(collection),
    actions,
  }))
  const asksSites = widget.requests?.sites ?? []
  const uses: PageUse[] = []
  const seen = new Set<string>()
  for (const [collection, grant] of Object.entries(widget.permissions.records)) {
    const actions = editActionsOf(grant)
    if (actions.length === 0) continue
    seen.add(collection)
    const decision = decisions.records?.[collection]
    uses.push({ kind: "records", collection, name: nameOf(collection), actions, on: true, ...(decision ? { decision } : {}) })
  }
  for (const [collection, decision] of Object.entries(decisions.records ?? {})) {
    if (seen.has(collection) || !decided(decision.state) || !decision.actions?.length) continue
    uses.push({ kind: "records", collection, name: nameOf(collection), actions: decision.actions, on: false, decision })
  }
  const allowed = new Set(widget.permissions.sites ?? [])
  for (const site of allowed) {
    const decision = decisions.sites?.[site]
    uses.push({ kind: "site", site, on: true, ...(decision ? { decision } : {}) })
  }
  for (const [site, decision] of Object.entries(decisions.sites ?? {})) {
    if (allowed.has(site) || !decided(decision.state)) continue
    uses.push({ kind: "site", site, on: false, decision })
  }
  if (widget.permissions.network) uses.push({ kind: "network", on: true })
  const asks = asksRecords.length > 0 || asksSites.length > 0
    ? {
        ...(widget.requests?.by ? { by: widget.requests.by } : {}),
        ...(widget.requests?.at ? { at: widget.requests.at } : {}),
        records: asksRecords,
        sites: asksSites,
      }
    : undefined
  if (!asks && uses.length === 0) return null
  return { ...(asks ? { asks } : {}), uses }
}
