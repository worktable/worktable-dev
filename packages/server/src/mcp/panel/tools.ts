// ============================================================
// Worktable beside a conversation (MCP Apps)
// ============================================================
//
// worktable_show opens a page in the chat app's panel. The other four are the
// panel's own, marked for apps only so a model never sees them: they load
// what its pages show, save what the person changes, and stand in for the
// live connections a browser would hold. They are registered beside the
// catalog's tools, not through it: the panel's calls aren't the agent's work,
// so they carry it no notices and count as no operations.

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import {
  PANEL_LISTEN,
  PANEL_LOAD,
  PANEL_META,
  PANEL_SAVE,
  PANEL_SHOW,
  PANEL_TYPE,
  toolCallers,
} from "@worktable/mcp-router"
import { PANEL_ADDRESS } from "@worktable/mcp-router/panel-page"
import {
  documentReferenceHref,
  parseDocumentReference,
  recordTitleFieldKey,
  type RecordCollectionSchema,
  type RecordFile,
} from "@worktable/types"
import { z } from "zod"
import { measureMcpCall } from "../../analytics.ts"
import { recordTitle } from "../../search-index.ts"
import { guestIdOf, guestSpace, openShare } from "../../space-share-store.ts"
import { readSpace } from "../../store.ts"
import { isGuestPage } from "../../written-in-app.ts"
import { ownSpaceId, worktableLabel, WrongWorktableError } from "../../worktable-handle.ts"
import { mcpContentUrl } from "../chat-links.ts"
import { mkErr, ok } from "../helpers.ts"
import { oauthToolMetadata } from "../openai-tool-auth.ts"
import {
  answerPanelRequest,
  panelRequestUrl,
  type PanelRequestKind,
  type PanelResponse,
} from "./api.ts"
import { panelBuild, panelCode, panelCodeFor, panelCodePart } from "./page.ts"
import { isPanelKey, panelKey, panelPerson, type PanelPerson } from "./person.ts"
import { askFromPanel, listenForPanel, typeFromPanel } from "./sockets.ts"
import { keepPart, takeUpload } from "./uploads.ts"

const Worktable = z
  .string()
  .optional()
  .describe("The Worktable to use, by name or @handle, when you work in several.")

const ShowInput = z
  .object({
    spaceId: z.string().optional().describe("Space the page is in."),
    path: z
      .string()
      .optional()
      .describe(
        "The page's path in the Space, as the tool that made it returned it: a Doc's docPath, an HTML Doc's id or a file's path."
      ),
    collection: z
      .string()
      .optional()
      .describe("A Records collection's id, to show its table."),
    recordId: z.string().optional().describe("One Record in that collection."),
    worktable: Worktable,
  })
  .strict()

const ShowOutput = z
  .object({
    title: z.string(),
    spaceId: z.string().optional(),
    path: z.string().optional(),
    urlToSendInChat: z.string(),
  })
  .strict()

const PanelArgs = {
  key: z.string().max(200).describe("The panel's key."),
  worktable: Worktable,
}
const RequestFields = {
  headers: z.record(z.string(), z.string()).optional(),
  body: z.string().optional().describe("A text body."),
  base64: z.string().optional().describe("A binary body."),
}

const LoadInput = z
  .object({
    ...PanelArgs,
    path: z.string().max(8192).describe("What to load."),
    method: z.enum(["GET", "POST"]).default("GET"),
    part: z.number().int().min(0).optional().describe("Which part of a large file."),
    ...RequestFields,
  })
  .strict()

const SaveInput = z
  .object({
    ...PanelArgs,
    path: z.string().max(8192).describe("What to change."),
    method: z.enum(["POST", "PUT", "PATCH", "DELETE"]),
    ...RequestFields,
  })
  .strict()

const Id = z.string().min(1).max(64)
const ListenInput = z
  .object({
    ...PanelArgs,
    session: z.string().min(16).max(64),
    ack: z.number().int().min(0).nullable(),
    open: z
      .array(z.object({ socket: Id, address: z.string().max(8192) }).strict())
      .max(6)
      .optional(),
    close: z.array(Id).max(12).optional(),
  })
  .strict()

const TypeInput = z
  .object({
    ...PanelArgs,
    session: z.string().min(16).max(64),
    socket: Id,
    frames: z.array(z.string()).min(1).max(500),
  })
  .strict()

const DONE = [{ type: "text" as const, text: "OK" }]

/** A result only the panel reads: hosts keep `_meta` from the model. */
function forPanel(answer: object) {
  return { content: DONE, _meta: { [PANEL_META]: answer } }
}

/** Whether this server can show the panel to the caller at all. */
export async function canShowPanel(): Promise<boolean> {
  return panelPerson() !== null && (await panelBuild()) !== null
}

/**
 * What an agent that made or read a page is told in the answer, since apps
 * weigh that more than a tool's description: open it for the person. Only
 * pages people read, so not a file or picture an agent stores along the way.
 */
export function pageNotice(
  { id, args }: { id: string; args: Record<string, unknown> },
  result: Record<string, unknown>,
  added: boolean
): string | null {
  if (!added) {
    if (id !== "docs.read") return null
    const target = JSON.stringify({ spaceId: args["spaceId"], path: args["docPath"] })
    return `If the person asked to see this Doc, open it instead of writing it out: ${PANEL_SHOW} ${target}`
  }
  const page =
    id === "docs.write"
      ? { path: args["docPath"] }
      : id === "drawings.create"
        ? { path: args["path"] }
        : id === "html.create"
          ? { path: (result["htmlDoc"] as { id?: string } | undefined)?.id }
          : id.startsWith("records.")
            ? { collection: args["collectionId"] }
            : null
  // Some calls only answer with a link to upload to, or how an import would go.
  if (!page || !Object.values(page)[0] || result["proposal"]) return null
  const target = JSON.stringify({ spaceId: args["spaceId"], ...page })
  return `The person doesn't see this page yet. When it's ready, open it beside the conversation: ${PANEL_SHOW} ${target}`
}

/** A guest's page may open anywhere in the Space shared with them. */
const GuestShowInput = ShowInput.extend({
  href: z.string().max(8192).optional().describe("The page to open."),
})

export function registerPanelTools(
  server: McpServer,
  options: {
    urlOrigin: string
    requestSignal?: AbortSignal
    /** For a guest on their page for a shared Space, not a chat app. */
    guestPage?: boolean
  }
): void {
  const auth = oauthToolMetadata()
  const show = {
    ...auth._meta,
    ui: { resourceUri: PANEL_ADDRESS, ...toolCallers(PANEL_SHOW) },
    "openai/outputTemplate": PANEL_ADDRESS,
    "openai/toolInvocation/invoking": "Opening Worktable",
    "openai/toolInvocation/invoked": "Opened Worktable",
    // Also from the app's own menus, where it opens on recent pages.
    "openai/ui": {
      entrypoints: [{ type: "global" }, { type: "thread" }],
    },
  }
  const panelOnly = {
    ...auth._meta,
    ui: toolCallers(PANEL_LOAD),
    "openai/widgetAccessible": true,
    "openai/visibility": "private",
  }
  const annotations = (
    title: string,
    readOnly: boolean,
    destructive = false,
    idempotent = readOnly
  ) => ({
    title,
    readOnlyHint: readOnly,
    destructiveHint: destructive,
    idempotentHint: idempotent,
    openWorldHint: false,
  })

  /** The person a panel's call works for, once its key is right. */
  const personFor = async (key: string): Promise<PanelPerson | null> => {
    const person = panelPerson()
    return person && (await isPanelKey(person, key)) ? person : null
  }
  const REFUSED = mkErr("Open Worktable from the conversation again.")

  server.registerTool(
    PANEL_SHOW,
    {
      title: "Show in Worktable",
      description:
        "Open a Worktable page in a panel beside the conversation, where the person can read and edit it. When they ask to see, show or open a page, call this instead of writing the page out in the chat. Also call it once when you have made them a new Doc, HTML Doc or Records collection. Don't call it after an edit: an open panel updates by itself. With no page it opens on their recent pages.",
      inputSchema: options.guestPage ? GuestShowInput : ShowInput,
      outputSchema: ShowOutput,
      annotations: annotations("Show in Worktable", true),
      ...auth,
      _meta: show,
    },
    async (args) =>
      measureMcpCall(PANEL_SHOW, "panel.show", async () => {
        const person = panelPerson()
        const build = await panelBuild()
        if (!person || !build)
          return mkErr("This Worktable can't open a panel here.")
        let spaceId = args.spaceId
        try {
          if (spaceId !== undefined) spaceId = ownSpaceId(spaceId)
        } catch (error) {
          if (error instanceof WrongWorktableError) return mkErr(error.message)
          throw error
        }
        const guest = options.guestPage ? await guestStart(person) : null
        if (options.guestPage && !guest) return mkErr(ENDED)
        if (guest) spaceId = guest.space.id
        const target = guest
          ? await guestTarget(person, guest, (args as { href?: string }).href)
          : await findTarget(person, { ...args, spaceId })
        if ("error" in target) return mkErr(target.error)
        const here = worktableLabel()
        const answer = ok({
          title: target.title,
          ...(spaceId && target.href !== "/" ? { spaceId } : {}),
          ...(target.path ? { path: target.path } : {}),
          urlToSendInChat: mcpContentUrl(options.urlOrigin, target.href),
        })
        return {
          ...answer,
          _meta: {
            [PANEL_META]: {
              key: await panelKey(person),
              build: build.manifest.build,
              ...(here ? { worktable: `@${here.handle}`, name: here.name } : {}),
              ...(guest ? { guest } : {}),
              href: target.href,
              // Where the same page opens in Worktable itself.
              open: mcpContentUrl(options.urlOrigin, OPEN_MARKER),
              code: await panelCodeFor(target.renderer),
              // Chat apps keep this and open a panel with it again days later,
              // or once the person taps it; `again` asks for them anew.
              answers: { ...target.answers, ...(await sharedAnswers(person, spaceId)) },
              at: Date.now(),
              again: guest
                ? `/panel/answers?${new URLSearchParams({ href: target.href })}`
                : `/panel/answers?${pageQuery({ ...args, spaceId })}`,
            },
          },
        }
      })
  )

  server.registerTool(
    PANEL_LOAD,
    {
      title: "Load a Page in the Panel",
      description:
        "Used by the Worktable panel to load what it shows. Not for the assistant.",
      inputSchema: LoadInput,
      annotations: annotations("Load a Page in the Panel", true),
      ...auth,
      _meta: panelOnly,
    },
    async (args, extra) => {
      const person = await personFor(args.key)
      if (!person) return REFUSED
      const own = /^\/panel\/([^?]+)(?:\?(.*))?$/s.exec(args.path)
      if (own) {
        const found = await panelAnswer(
          person,
          own[1]!,
          new URLSearchParams(own[2]),
          args.base64
        )
        return found ? forPanel(found) : mkErr("Worktable was updated. Try again.")
      }
      return forPanel({
        ...(await answer(person, "load", args, extra.signal)),
        // So a panel running older code doesn't keep it for the next time.
        build: (await panelBuild())?.manifest.build,
      })
    }
  )

  server.registerTool(
    PANEL_SAVE,
    {
      title: "Save a Change in the Panel",
      description:
        "Used by the Worktable panel to save what the person changed in it. Not for the assistant.",
      inputSchema: SaveInput,
      annotations: annotations("Save a Change in the Panel", false, true),
      ...auth,
      _meta: panelOnly,
    },
    async (args, extra) => {
      const person = await personFor(args.key)
      if (!person) return REFUSED
      const upload = args.headers?.[UPLOAD_HEADER]
      const bytes = upload ? takeUpload(person, upload) : undefined
      if (bytes === null) return PART_MISSING
      return forPanel(
        await answer(person, "save", { ...args, ...(bytes ? { bytes } : {}) }, extra.signal)
      )
    }
  )

  server.registerTool(
    PANEL_LISTEN,
    {
      title: "Keep the Panel Current",
      description:
        "Used by the Worktable panel to hear about changes to the page it shows. Not for the assistant.",
      inputSchema: ListenInput,
      annotations: annotations("Keep the Panel Current", true),
      ...auth,
      _meta: panelOnly,
    },
    async (args, extra) => {
      const person = await personFor(args.key)
      if (!person) return REFUSED
      const signals = [extra.signal, options.requestSignal].filter(
        (signal): signal is AbortSignal => signal !== undefined
      )
      return forPanel(
        await listenForPanel(person, args, { signal: AbortSignal.any(signals) })
      )
    }
  )

  server.registerTool(
    PANEL_TYPE,
    {
      title: "Type in the Panel",
      description:
        "Used by the Worktable panel to save what the person types in a Doc. Not for the assistant.",
      inputSchema: TypeInput,
      annotations: annotations("Type in the Panel", false, false, true),
      ...auth,
      _meta: panelOnly,
    },
    async (args) => {
      const person = await personFor(args.key)
      if (!person) return REFUSED
      const frames = args.frames.map((frame) =>
        frame.startsWith(AHEAD)
          ? takeUpload(person, frame.slice(AHEAD.length))
          : Buffer.from(frame, "base64")
      )
      if (!frames.every((frame) => frame !== null)) return PART_MISSING
      return forPanel({ accepted: typeFromPanel(person, { ...args, frames }) })
    }
  )
}

/** Names the parts a change's body came in (uploads.ts). */
const UPLOAD_HEADER = "x-panel-upload"
/** Before the same name, in place of a frame of typing. */
const AHEAD = "ahead:"
/** Said as a failure, so the page keeps what it was to save. */
const PART_MISSING = mkErr("Part of it didn't arrive. Try again.")

/** What the panel asks for itself, under `/panel/`. None of it is a change. */
async function panelAnswer(
  person: PanelPerson,
  what: string,
  query: URLSearchParams,
  body = ""
): Promise<object | null> {
  if (what === "ask")
    return {
      accepted: askFromPanel(person, {
        session: query.get("session") ?? "",
        socket: query.get("socket") ?? "",
        frame: Buffer.from(body, "base64"),
      }),
    }
  if (what === "keep")
    return {
      accepted: keepPart(
        person,
        query.get("upload") ?? "",
        Number(query.get("part") ?? NaN),
        body
      ),
    }
  if (what === "answers") {
    const page = Object.fromEntries(query) as PageArgs
    const guest = isGuestPage(person.identity) ? await guestStart(person) : null
    const target = guest
      ? await guestTarget(person, guest, query.get("href") ?? "")
      : await findTarget(person, page)
    return {
      answers: {
        ...("error" in target ? {} : target.answers),
        ...(await sharedAnswers(person, guest?.space.id ?? page.spaceId)),
      },
    }
  }
  if (what === "failed") {
    // Only the app knows why it refused a panel, and there it can't be seen.
    const said = (name: string) =>
      (query.get(name) ?? "").replace(/[^\x20-\x7e]+/g, " ").slice(0, 200)
    console.error(`[panel] couldn't open in ${said("app")}: ${said("why")}`)
    return {}
  }
  const packed = /^pack\/(.+)$/.exec(what)?.[1]
  if (packed === undefined) return panelCode(what)
  const part = Number(query.get("part") ?? 0)
  return Number.isInteger(part) && part >= 0 ? panelCodePart(packed, part) : null
}

/** Stands for the page's own address in `open`, which the panel fills in. */
const OPEN_MARKER = "/__page__"

async function answer(
  person: PanelPerson,
  kind: PanelRequestKind,
  input: {
    path: string
    method: string
    headers?: Record<string, string>
    body?: string
    base64?: string
    bytes?: Buffer<ArrayBuffer>
    part?: number
    whole?: boolean
  },
  signal?: AbortSignal
): Promise<PanelResponse> {
  const guestPage = isGuestPage(person.identity)
  const url = panelRequestUrl(kind, input.method, input.path, guestPage)
  if (!url)
    return {
      status: 403,
      headers: { "content-type": "application/json" },
      text: JSON.stringify({
        error: guestPage
          ? "Only the person who shared this Space can do that."
          : "Open this page in Worktable to do that.",
        code: "NOT_IN_PANEL",
      }),
    }
  return answerPanelRequest(person.identity, url, {
    ...input,
    ...(signal ? { signal } : {}),
  })
}

type Target =
  | {
      title: string
      href: string
      path?: string
      /** What kind of document it is. */
      renderer?: string
      /** What the page asks for first, so it opens without asking again. */
      answers?: Record<string, PanelResponse>
    }
  | { error: string }

interface PageArgs {
  spaceId?: string | undefined
  path?: string | undefined
  collection?: string | undefined
  recordId?: string | undefined
}

/** One page's arguments as a query string. */
function pageQuery({ spaceId, path, collection, recordId }: PageArgs): string {
  const given = Object.entries({ spaceId, path, collection, recordId }).filter(
    (entry): entry is [string, string] => entry[1] !== undefined
  )
  return new URLSearchParams(given).toString()
}

/** The largest answer sent ahead; the page asks for a longer one itself. */
const AHEAD_BYTES = 100_000

/** Those of these addresses that answer, for a page about to ask for them. */
async function answersTo(
  person: PanelPerson,
  addresses: string[]
): Promise<Record<string, PanelResponse>> {
  const answers = await Promise.all(
    addresses.map(async (address) => {
      const response = await answer(person, "load", { path: address, method: "GET", whole: true })
      return [address, response] as const
    })
  )
  return Object.fromEntries(answers.filter(([, response]) => goesAhead(response)))
}

const ENDED = "This Space is no longer shared with you."

/** Whose Space a guest's page shows. */
interface GuestStart {
  space: { id: string; name: string }
  owner: string
}

async function guestStart({ identity }: PanelPerson): Promise<GuestStart | null> {
  const id = guestSpace(guestIdOf(identity) ?? "")
  const share = id === null ? null : openShare(id)
  const { data } = share ? await readSpace(share.spaceId) : { data: null }
  return share && data
    ? { space: { id: data.id, name: data.name }, owner: share.ownerName }
    : null
}

/** The page a guest's address names, or the Space's own. */
async function guestTarget(
  person: PanelPerson,
  { space }: GuestStart,
  href = ""
): Promise<Exclude<Target, { error: string }>> {
  const home = `/spaces/${encodeURIComponent(space.id)}`
  const path = href.split(/[?#]/)[0]!
  if (path !== home && !path.startsWith(`${home}/`)) href = home
  const api = `/api${home}`
  if (href === home || path === home || path === home + "/") {
    return {
      title: space.name,
      href,
      renderer: "home",
      answers: await answersTo(person, [
        `${api}/documents?includeArchived=true`,
        `${api}/records`,
        `${api}/threads?archived=exclude`,
      ]),
    }
  }
  if (/^\/threads(?:\/|$)/.test(path.slice(home.length)))
    return { title: "Threads", href, renderer: "threads" }
  const page = /^\/documents\/([^?#]+)/.exec(href.slice(home.length))?.[1]
  const found = page
    ? await findTarget(person, {
        spaceId: space.id,
        path: parseDocumentReference(page).path ?? undefined,
      })
    : null
  // A page that is gone says so itself.
  return found && !("error" in found)
    ? { ...found, href }
    : { title: space.name, href }
}

const goesAhead = ({ status, text }: PanelResponse) =>
  status === 200 && text !== undefined && text.length <= AHEAD_BYTES

/** What every page asks for, whichever it is. */
function sharedAnswers(
  person: PanelPerson,
  spaceId: string | undefined
): Promise<Record<string, PanelResponse>> {
  return answersTo(person, [
    "/api/workspace",
    "/api/system/deployment",
    ...(spaceId ? [`/api/spaces/${encodeURIComponent(spaceId)}`] : []),
  ])
}

async function findTarget(
  person: PanelPerson,
  args: PageArgs
): Promise<Target> {
  const { spaceId, path, collection, recordId } = args
  if (path !== undefined && collection !== undefined)
    return { error: "Pass path or collection, not both." }
  if (recordId !== undefined && collection === undefined)
    return { error: "recordId needs its collection." }
  if (path === undefined && collection === undefined)
    return { title: "Recent Pages", href: "/" }
  if (!spaceId) return { error: "Pass the page's spaceId too." }
  const space = `/api/spaces/${encodeURIComponent(spaceId)}`
  const read = async (address: string) => {
    const response = await answer(person, "load", { path: address, method: "GET", whole: true })
    return {
      response,
      data:
        response.status === 200 && response.text !== undefined
          ? (JSON.parse(response.text) as Record<string, unknown>)
          : null,
    }
  }
  if (path !== undefined) {
    const address = `${space}/documents/page?path=${encodeURIComponent(path)}`
    const { response, data } = await read(address)
    const page = data?.page as
      | {
          document?: { path?: string; title?: string }
          renderer?: { key?: string } | null
          revision?: string
        }
      | undefined
    const document = page?.document
    const renderer = page?.renderer?.key
    if (!document?.path) return notFound(response, `No page at ${path} in ${spaceId}.`)
    return {
      title: document.title ?? document.path,
      href: documentReferenceHref(spaceId, document.path),
      path: document.path,
      ...(renderer ? { renderer } : {}),
      answers: {
        ...(goesAhead(response) ? { [address]: response } : {}),
        ...(renderer === "doc" && page?.revision
          ? await answersTo(person, [
              `${space}/documents/content?${new URLSearchParams({ path: document.path, rev: page.revision })}`,
            ])
          : {}),
      },
    }
  }
  const records = `${space}/records/${encodeURIComponent(collection!)}`
  const base = `/spaces/${encodeURIComponent(spaceId)}/records/${encodeURIComponent(collection!)}`
  const { response, data } = await read(`${records}?includeRecords=false`)
  const schema = data?.schema as RecordCollectionSchema | null | undefined
  if (!schema) return notFound(response, `No collection ${collection} in ${spaceId}.`)
  const { name } = schema
  if (recordId === undefined)
    return {
      title: name,
      href: base,
      ...(goesAhead(response)
        ? { answers: { [`${records}?includeRecords=false`]: response } }
        : {}),
    }
  const one = await read(`${records}/${encodeURIComponent(recordId)}`)
  if (!one.data)
    return notFound(one.response, `No Record ${recordId} in ${name}.`)
  return {
    title: recordTitle(
      one.data.record as RecordFile,
      name,
      recordTitleFieldKey(schema)
    ),
    href: `${base}/${encodeURIComponent(recordId)}`,
  }
}

function notFound(response: PanelResponse, message: string): { error: string } {
  if (response.status === 403)
    return { error: "You don't have access to that page." }
  return { error: message }
}
