import type { PersonalNavigation } from "../../../packages/types/src/personal-navigation.ts"
import type { PendingItem } from "../../../packages/types/src/activity.ts"
import { markdownPlainText } from "../../../packages/types/src/markdown.ts"
import {
  ThreadQuestionSetSchema,
  type ThreadQuestionSet,
} from "../../../packages/types/src/thread-questions.ts"
import { itemWords, type ItemWords } from "../../web/src/lib/inbox-words.ts"

export type Page = "Home" | "Inbox" | "Threads" | "Spaces" | "Notes"
export type Kind =
  "space" | "doc" | "html" | "thread" | "comment" | "review" | "request"
export type Row = {
  title: string
  detail: string
  path: string
  kind: Kind
  at?: number
  spaceId?: string
  threadId?: string
  messageId?: string
  doneId?: string
  actor?: string
  actorId?: string
  color?: string
  symbol?: string
  /** The group a Space names, for people who haven't arranged their own. */
  group?: string
  /** A Space this person can read but not change. */
  readOnly?: boolean
  pathInSpace?: string
  format?: string
}
export type Section = { title?: string; rows: Row[] }

export function originFor(input: string) {
  const trimmed = input.trim()
  // Reject paths, embedded secrets and URL syntax that different native parsers
  // might normalize differently. A connection is one HTTPS origin.
  if (!/^(https:\/\/)?[a-z0-9.-]+(:\d{1,5})?\/?$/i.test(trimmed)) return
  try {
    const url = new URL(
      /^https:\/\//i.test(trimmed) ? trimmed : "https://" + trimmed
    )
    if (!url.hostname || url.port === "0" || url.hostname.endsWith(".")) return
    return url.origin
  } catch {
    return
  }
}

export function within(origin: string, target: string) {
  try {
    const url = new URL(target)
    return (
      url.protocol === "https:" &&
      url.origin === origin &&
      !url.username &&
      !url.password &&
      !target.includes("\\")
    )
  } catch {
    return false
  }
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function string(value: unknown) {
  return typeof value === "string" ? value.trim() : ""
}

// List excerpts have already lost their line breaks and may end halfway
// through a fenced block. Never show diagram source in place of a summary.
export function preview(excerpt: unknown) {
  const raw = string(excerpt).slice(0, 512)
  const fence = /(?:```|~~~)(\w*)/.exec(raw)
  const prose = fence ? raw.slice(0, fence.index) : raw
  return (
    markdownPlainText(prose)
      // Marks that led a line, now in the middle of one.
      .replace(/(^|\s)[-*+]\s+\[[ xX]\]\s+/g, "$1")
      .replace(/(^|\s)#{1,6}\s+(?=\S)/g, "$1")
      .replace(/\s+/g, " ")
      .trim() ||
    (fence ? (fence[1]?.toLowerCase() === "mermaid" ? "Diagram" : "Code") : "")
  )
}

function list(value: unknown) {
  if (!Array.isArray(value)) throw Error("Missing list")
  return value.map(record)
}

function segment(raw: unknown) {
  const s = string(raw)
  if (!s || s === "." || s === ".." || /[\\/\u0000-\u001f]/.test(s))
    throw Error("Invalid link")
  return encodeURIComponent(s)
}

export function documentPath(space: unknown, path: unknown) {
  return (
    "/spaces/" +
    segment(space) +
    "/documents/" +
    string(path).split("/").map(segment).join("/")
  )
}

export function threadPath(id: unknown, space: unknown, message?: unknown) {
  const prefix =
    space == null
      ? "/threads/worktable/"
      : "/spaces/" + segment(space) + "/threads/"
  return prefix + segment(id) + (message ? "?message=" + segment(message) : "")
}

export function worktableName(value: unknown) {
  const table = record(value)
  if (!string(table.id) || !string(table.name)) throw Error("Unknown Worktable")
  return string(table.name)
}

export function homeSections(places: unknown, digest: unknown): Section[] {
  const spaces = list(record(places).spaces).filter(
    (s) =>
      !s.archivedAt &&
      !s.archived &&
      !record(record(s.settings).archive).archivedAt
  )
  const names = new Map(spaces.map((s) => [s.id, string(s.name)]))
  function doc(space: unknown, d: Record<string, unknown>): Row {
    return {
      title: string(d.title) || string(d.path).split("/").at(-1) || "Doc",
      detail: names.get(space) || "",
      spaceId: string(space),
      pathInSpace: string(d.path),
      format: string(d.formatId),
      path: documentPath(space, d.path),
      kind: d.formatId === "worktable.html" ? "html" : "doc",
      at: Date.parse(string(d.at)),
    }
  }
  const home = record(digest)
  const seen = new Set<string>()
  const recent: Row[] = []
  for (const run of list(home.runs)) {
    for (const item of list(run.docs)) {
      if (!names.has(run.spaceId)) continue
      const row = doc(run.spaceId, item)
      if (record(run.actor).id !== "local:owner")
        row.actor = string(record(run.actor).name)
      if (!seen.has(row.path)) recent.push(row)
      seen.add(row.path)
    }
  }
  return [
    {
      title: "Pinned",
      rows: list(home.pins ?? [])
        .filter((p) => p.status === "active" && names.has(p.spaceId))
        .map((p) => doc(p.spaceId, p)),
    },
    {
      title: "Spaces",
      rows: spaces.map((s) => ({
        title: string(s.name),
        detail: "",
        path: "/spaces/" + segment(s.id),
        kind: "space",
        spaceId: string(s.id),
        color: string(record(s.settings).color),
        symbol: string(s.icon),
        group: string(s.group) || undefined,
        readOnly: record(s.permissions).edit === false,
      })),
    },
    { title: "Recent", rows: recent },
  ]
}

/** Until someone arranges their Spaces, they start from the groups those name. */
export function startingArrangement(spaces: Row[]): PersonalNavigation {
  const groups = new Map<string, { id: string; name: string }>()
  const spaceGroups: Record<string, string> = {}
  for (const { group, spaceId } of spaces) {
    const name = (group ?? "")
      .split("-")
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(" ")
      .slice(0, 60)
      .trim()
    if (!name || !spaceId) continue
    const key = name.toLocaleLowerCase()
    if (!groups.has(key))
      groups.set(key, { id: "shared-" + (groups.size + 1), name })
    spaceGroups[spaceId] = groups.get(key)!.id
  }
  return { revision: 0, groups: [...groups.values()], spaceGroups, pins: [] }
}

export type SpaceSection = { title: string; data: Row[] }
/** Pinned Spaces, then each group by name, then whatever is in none. */
export function arranged(
  spaces: Row[],
  arrangement?: PersonalNavigation
): SpaceSection[] {
  if (!arrangement) return [{ title: "", data: spaces }]
  const by = new Map(spaces.map((row) => [row.spaceId, row]))
  const pinned = arrangement.pins.flatMap((id) => by.get(id) ?? [])
  const groups = arrangement.groups
    .map((group) => ({
      title: group.name,
      data: spaces.filter(
        (row) => arrangement.spaceGroups[row.spaceId!] === group.id
      ),
    }))
    .filter((group) => group.data.length)
    .sort((a, b) =>
      a.title.localeCompare(b.title, undefined, { sensitivity: "base" })
    )
  const known = new Set(arrangement.groups.map((group) => group.id))
  const rest = spaces.filter(
    (row) => !known.has(arrangement.spaceGroups[row.spaceId!] ?? "")
  )
  return [
    { title: "Pinned", data: pinned },
    ...groups,
    // Only worth a name beside something else.
    { title: pinned.length || groups.length ? "Spaces" : "", data: rest },
  ].filter((section) => section.data.length)
}

export function threads(value: unknown): Row[] {
  return list(record(value).threads).map((t) => {
    const location = record(t.location)
    if (location.kind !== "worktable" && location.kind !== "space")
      throw Error("Missing thread location")
    if (location.kind === "space" && !location.spaceId)
      throw Error("Missing Space")
    return {
      title: string(t.title) || "Thread",
      detail: preview(record(t.lastMessage).excerpt),
      kind: "thread",
      at: Date.parse(string(t.updatedAt)),
      threadId: string(t.id),
      spaceId: string(location.spaceId) || undefined,
      path: threadPath(
        t.id,
        location.kind === "space" ? location.spaceId : null
      ),
    }
  })
}

/** One thing in the Inbox, in the words the web app has for it. */
export type Waiting = Row & {
  id: string
  /** Who it is from. */
  who: string
  /** The thread, Doc or library it belongs to. */
  place?: string
  /** What is asked, or what happened. */
  asks: string
  /** What opening it opens. */
  opens: string
  /** Someone wrote to this person, who can answer or let it go here. */
  here: boolean
  /** An agent wrote it, and goes on with the reply. */
  fromAgent?: boolean
  question?: ThreadQuestionSet
  /** The message whose words the list has, when it isn't the oldest. */
  wordsId?: string
  annotationId?: string
  /** Something went wrong, rather than someone asking. */
  failed?: boolean
  /** In History, how it ended. */
  answered?: boolean
}

export function pending(value: unknown): Waiting[] {
  return list(record(value).items).map((p) => {
    const from = record(p.from)
    const detail = preview(p.excerpt)
    const words = itemWords(
      { ...p, from, excerpt: detail } as unknown as PendingItem,
      (actor) => string(actor.name)
    ) as ItemWords | undefined
    const base = {
      id: string(p.id),
      at: Date.parse(string(p.at)),
      who: string(words?.who),
      place: string(words?.place) || undefined,
      asks: string(words?.title),
      opens: words?.opens ?? "Open",
      here: false,
      detail,
      actor: string(from.name),
      actorId: string(from.id),
      spaceId: string(p.spaceId) || undefined,
      answered: p.outcome === "answered",
    }
    switch (p.kind) {
      case "threadRequest":
      case "deliveryFailed": {
        const asked = p.kind === "threadRequest" && !p.guestReviews
        const question = ThreadQuestionSetSchema.safeParse(p.question)
        return {
          ...base,
          title: string(p.threadTitle) || "Thread",
          kind: p.guestReviews ? "review" : "thread",
          threadId: string(p.threadId),
          messageId: string(p.messageId),
          doneId: asked ? base.id : undefined,
          here: asked,
          fromAgent: from.kind === "agent",
          wordsId: string(p.excerptMessageId) || undefined,
          question: question.success ? question.data : undefined,
          failed: p.kind === "deliveryFailed",
          path: threadPath(p.threadId, p.spaceId, p.messageId),
        }
      }
      case "visitorComments":
      case "visitorCommentsPaused":
      case "commentRequest": {
        const asked = p.kind === "commentRequest"
        return {
          ...base,
          title: string(p.docTitle) || string(p.docPath),
          kind: "comment",
          doneId: asked ? base.id : undefined,
          here: asked,
          annotationId: string(p.annotationId),
          path:
            documentPath(p.spaceId, p.docPath) +
            (asked ? "#comment-" + segment(p.annotationId) : "#visitors"),
        }
      }
      case "skillProposal":
        return {
          ...base,
          title: string(p.skillTitle) || string(p.skillName),
          kind: "request",
          path:
            "/library/" + string(p.entryId).split("/").map(segment).join("/"),
        }
      case "agentJoinRequest":
        return {
          ...base,
          title: string(p.agentName),
          kind: "request",
          path: "/settings/agents",
        }
      // A newer server may ask for something this app hasn't heard of.
      default: {
        const title = string(p.title) || "Something needs you"
        return { ...base, title, asks: title, kind: "request", path: "/" }
      }
    }
  })
}

export type Note = { id: string; body: string; at: number; photo: boolean }
export const isNoteId = (id: string) =>
  /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)
export function parseNote(id: string, data: string): Note {
  const note = record(JSON.parse(data))
  if (
    note.id !== id ||
    !isNoteId(id) ||
    typeof note.at !== "number" ||
    !Number.isFinite(note.at) ||
    typeof note.body !== "string" ||
    typeof note.photo !== "boolean" ||
    (!note.body.trim() && !note.photo)
  ) {
    throw Error("Unreadable note")
  }
  return { id, body: note.body, photo: note.photo, at: note.at }
}

/** One of a web page's own actions, for the bar above it or its menu. */
export interface WebAction {
  id: string
  label: string
  icon?: string
  detail?: string
  prominent?: boolean
  disabled?: boolean
  checked?: boolean
  danger?: boolean
}
export type WebMessage =
  | { type: "page"; embedded: boolean; ready: boolean }
  | {
      type: "header"
      title?: string
      subtitle?: string
      status?: string
      actions: WebAction[]
    }
  | { type: "overlay"; open: boolean; dims: boolean }
  | { type: "navigate"; path: string; title?: string }
  | { type: "replace"; path: string }
  | { type: "close" }
  | { type: "download"; path: string; name: string }
  | { type: "download"; name: string; mime: string; data: string }

/**
 * What a web page told the app. Every frame can write to the app, an HTML
 * Doc's script included, and only the page itself knows the nonce.
 */
export function webMessage(raw: string, nonce: string): WebMessage | undefined {
  let value: Record<string, unknown>
  try {
    value = JSON.parse(raw) as Record<string, unknown>
  } catch {
    return
  }
  if (value?.worktable !== 1 || value.nonce !== nonce) return
  const words = (...keys: string[]) =>
    keys.every((key) => typeof value[key] === "string")
  const path = () =>
    words("path") &&
    /^\/(?![\/\\])[^\\\u0000-\u001f]*$/.test(String(value.path))
  const name = String(value.name ?? "")
    .replace(/[\/\\\u0000-\u001f]/g, "_")
    .replace(/^[. ]+/, "")
    .slice(-120)
  switch (value.type) {
    case "page":
      return {
        type: "page",
        embedded: value.embedded === true,
        ready: value.ready !== false,
      }
    case "header":
      if (!Array.isArray(value.actions)) return
      return {
        ...(value as unknown as Extract<WebMessage, { type: "header" }>),
        title: words("title") ? String(value.title) : undefined,
        actions: (value.actions as WebAction[]).filter(
          (action) =>
            typeof action?.id === "string" && typeof action.label === "string"
        ),
      }
    case "overlay":
      return {
        type: "overlay",
        open: value.open === true,
        dims: value.dims === true,
      }
    case "navigate":
      if (!path()) return
      return {
        type: "navigate",
        path: String(value.path),
        title: words("title") ? String(value.title) : undefined,
      }
    case "replace":
      return path() ? { type: "replace", path: String(value.path) } : undefined
    case "close":
      return { type: "close" }
    case "download":
      if (words("data", "mime"))
        return {
          type: "download",
          name: name || "File",
          mime: String(value.mime),
          data: String(value.data),
        }
      return path()
        ? { type: "download", path: String(value.path), name: name || "File" }
        : undefined
  }
}

// Parse the canonical global and Space-scoped routes. Keep the message anchor
// when a conversation is opened through a search result, link or notification.
export function destination(path: string) {
  if (!/^\/(?!\/)/.test(path) || /[\\\u0000-\u001f]/.test(path)) return
  const url = new URL(path, "https://worktable.invalid")
  const route = url.pathname.replace(/\/$/, "")
  const message = url.searchParams.get("message") ?? url.hash.slice(1)
  const target = /^msg_[\w-]+$/.test(message) ? message : undefined
  const thread =
    /^\/(?:threads\/(?:worktable|spaces\/([\w-]+))|spaces\/([\w-]+)\/threads)\/(thr_[\w-]+)$/.exec(
      route
    )
  if (thread)
    return {
      kind: "thread" as const,
      id: thread[3]!,
      space: thread[1] || thread[2],
      target,
    }
  if (route === "/threads")
    return { kind: "tab" as const, page: "Threads" as const }
  if (!route && !url.hash && !url.search)
    return { kind: "tab" as const, page: "Home" as const }
  const space = /^\/spaces\/([\w-]+)(?:\/folders\/(.+))?$/.exec(route)
  const tab = /^\?tab=(files|threads)$/.exec(url.search)?.[1] as
    "files" | "threads" | undefined
  if (space && (tab || !url.search) && !url.hash) {
    const folder: string[] = []
    try {
      if (space[2])
        for (const piece of space[2].split("/")) {
          const value = decodeURIComponent(piece)
          segment(value)
          folder.push(value)
        }
    } catch {
      return
    }
    return {
      kind: "space" as const,
      id: space[1]!,
      folder: folder.length ? folder.join("/") + "/" : undefined,
      ...(tab && { tab }),
    }
  }
  if (
    /^\/(?:spaces\/[\w-]+\/(?:documents|widgets|docs|records)\/|(?:library|settings|connect)(?:\/|$)|recent$|activity$)/.test(
      route
    )
  )
    return { kind: "page" as const, path }
}

// Web links carry a destination, never a new connection or credentials.
export const cloudOrigin = "https://app.worktable.cloud"
const notification = "dev.worktable.mobile.trial://open/"

/** A page for the browser. It may be plain http, like a preview at home. */
export function pageLink(raw: string) {
  if (!/^https?:\/\/[^/]+/i.test(raw) || /[\\\u0000-\u001f]/.test(raw)) return
  try {
    const url = new URL(raw)
    if (url.hostname && !url.username && !url.password) return url
  } catch {}
}

export function webLink(raw: string) {
  const url = pageLink(raw)
  return url?.protocol === "https:" ? url : undefined
}

export function linkedTarget(raw: string) {
  const url = webLink(raw)
  if (url?.origin !== cloudOrigin) return
  const id = /^\/linked\/open\/([a-f0-9]{32})\/?$/.exec(url.pathname)?.[1]
  if (!id) return
  const targets = url.searchParams.getAll("to")
  if (targets.length > 1 || (!targets.length && url.search)) return
  const path = (targets[0] ?? "/") + url.hash
  if (!destination(path)) return
  return { id, path }
}

/** The thread's name, which a notification already knows. */
export function incomingTitle(raw: string) {
  if (!raw.startsWith(notification)) return
  try {
    return decodeURIComponent(raw.split("#")[1] ?? "") || undefined
  } catch {}
}
export function incomingPath(raw: string, origin: string) {
  if (!origin) return
  if (raw.startsWith(notification)) {
    try {
      raw = decodeURIComponent(raw.slice(notification.length).split("#")[0]!)
    } catch {
      return
    }
  }
  const url = webLink(raw)
  if (!url || !within(origin, raw)) return
  const path = url.pathname + url.search + url.hash
  if (destination(path)) return path
}
