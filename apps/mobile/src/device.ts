import { Platform } from "react-native"
import { NativeModule, requireNativeModule } from "expo"
import { Directory, File, Paths } from "expo-file-system"
import { randomUUID } from "expo-crypto"
import { forgetVisits } from "./visit.ts"
import { forgetRecent } from "./recent.ts"
import { isNoteId, originFor, parseNote, type Note } from "./model.ts"

export interface DeviceChange {
  id: string
  data: string
}
/** Refusals the server explains in words for the person who asked. */
const explained = new Set(["STORAGE_LIMIT", "PAYLOAD_TOO_LARGE", "HIDDEN_NAME"])

/** Why something couldn't be done, when that helps more than `otherwise`. */
export function why(error: unknown, otherwise: string) {
  if (!(error instanceof RequestError))
    return "Couldn’t reach this Worktable. Try again."
  if (error.reason && explained.has(error.code ?? "")) return error.reason
  if (error.status === 403) return "You don’t have access to do this."
  return otherwise
}

/**
 * "old": the server can't send notifications yet. "unavailable": this phone
 * has no Google Play services to receive them.
 */
export type AlertsStatus = "on" | "off" | "blocked" | "old" | "unavailable"
/** A line in one of the iPhone's menus. */
export type MenuRow = {
  /** What `openMenu` answers when it is chosen. */
  id: number
  label: string
  detail?: string
  symbol?: string
  on?: boolean
  danger?: boolean
  disabled?: boolean
  /** A menu inside this one. */
  rows?: MenuRow[]
}
export type PhoneMenu = {
  title?: string
  sub?: string
  /** Emoji, in a row at the top. */
  quick?: MenuRow[]
  /** Larger, side by side. */
  big?: MenuRow[]
  rows: MenuRow[]
}
declare class Device extends NativeModule<{
  change: (event: DeviceChange) => void
  network: (event: { online: boolean }) => void
}> {
  call(
    origin: string,
    route: string,
    method: string,
    payload: string,
    epoch: string
  ): Promise<{ status: number; data: string }>
  upload(
    origin: string,
    route: string,
    uri: string,
    epoch: string
  ): Promise<{ status: number; data: string }>
  download(
    origin: string,
    route: string,
    name: string
  ): Promise<{ status: number; uri: string }>
  alerts(
    origin: string,
    scope: string,
    action: "on" | "off" | "pause" | "restore" | "status" | "test" | "settings"
  ): Promise<AlertsStatus>
  linkHosts(): Promise<Record<string, boolean>>
  linkSettings(): Promise<void>
  openBrowser(url: string): Promise<void>
  /** Android only: show one of the app's files in another app. */
  openFile(uri: string): Promise<void>
  /** The page on screen, in Android's print dialog, which also saves a PDF. */
  print(name: string): Promise<void>
  /** Android only: hides the phone's own bars, or brings them back. */
  fullScreen(on: boolean): Promise<void>
  /** Android only: the look the app starts in, before any of it has run. */
  startIn(look: "light" | "dark" | "auto"): Promise<void>
  /** Android 10 and later: put a copy where the phone keeps downloads. */
  saveFile(uri: string, name: string): Promise<void>
  /** iOS only: what VoiceOver calls each icon in the tab bar. */
  nameTabs(names: string[]): Promise<void>
  /**
   * iOS only: one of its menus, out of a view by its tag, out of `corner` or
   * `bar`, or out of what is being held. Answers what was chosen, or nothing.
   * A phone that can't open one from code refuses.
   */
  openMenu(
    menu: PhoneMenu,
    from?: number | "corner" | "bar" | null
  ): Promise<number | null>
  /** Changes the one that is open. */
  updateMenu(menu: PhoneMenu): Promise<void>
  closeMenu(): Promise<void>
  /** Each page's width for a height of one. */
  pdfPages(uri: string): Promise<number[]>
  /** A picture of one page. */
  pdfPage(uri: string, index: number, width: number): Promise<string>
  linkedDestination(origin: string): Promise<string>
  /** `member` is who the app has open, which a team's server asks. */
  listen(origin: string, id: string, member: string): Promise<void>
  forget(): Promise<void>
  prepareLocalNotes(): Promise<void>
}
export const device = requireNativeModule<Device>("WorktableDevice")
// What the server answered. Anything else that fails is the connection.
export class RequestError extends Error {
  readonly code?: string
  readonly reason?: string
  readonly body?: unknown
  constructor(
    readonly status: number,
    body = ""
  ) {
    super(
      status === 401 || (status >= 300 && status < 400)
        ? "signIn"
        : status === 403
          ? "Access denied"
          : status === 404
            ? "Unavailable"
            : status === 413
              ? "File too large"
              : "Connection failed"
    )
    try {
      const answer = JSON.parse(body) as { code?: unknown; error?: unknown }
      this.body = answer
      if (typeof answer.code === "string") this.code = answer.code
      if (typeof answer.error === "string") this.reason = answer.error
    } catch {}
  }
}
/** Whether trying the same request again later could work. */
export function passing(error: unknown) {
  if (error instanceof RequestError)
    return error.status >= 500 || error.status === 408 || error.status === 429
  // The app itself wouldn't send it, or the file it needs is gone.
  const code = (error as { code?: unknown } | undefined)?.code
  return code !== "ERR_ROUTE" && code !== "ERR_FILE"
}
function read<T>(response: { status: number; data: string }) {
  if (response.status < 200 || response.status >= 300)
    throw new RequestError(response.status, response.data)
  return (response.data ? JSON.parse(response.data) : undefined) as T
}
export async function request<T>(
  origin: string,
  route: string,
  method = "GET",
  body?: unknown,
  epoch = ""
): Promise<T> {
  return read<T>(
    await device.call(
      origin,
      route,
      method,
      body === undefined ? "" : JSON.stringify(body),
      epoch
    )
  )
}
export async function upload<T>(
  origin: string,
  route: string,
  uri: string,
  epoch = ""
) {
  return read<T>(await device.upload(origin, route, uri, epoch))
}
/** A file the server holds, as a copy in this app's cache. */
export async function download(origin: string, route: string, name: string) {
  const file = await device.download(origin, route, name)
  if (file.status !== 200) throw new RequestError(file.status)
  return file.uri
}

// Android's share screen reads the address on its own, so it keeps its file.
const connection = new File(Paths.document, "origin-v1")
const known = new File(Paths.document, "worktable-v1")
const notes = new Directory(Paths.document, "notes-v1")
const directory = (id: string) => new Directory(notes, id)

export function savedOrigin() {
  try {
    if (!connection.exists) return
    const value = connection.textSync()
    return originFor(value) === value ? value : undefined
  } catch {
    return
  }
}

/** The Worktable last open here, so the app can show it before asking again. */
export function savedWorkspace<T>(origin: string): T | undefined {
  try {
    if (!known.exists) return
    const saved = JSON.parse(known.textSync()) as {
      origin?: string
      workspace?: T
    }
    return saved.origin === origin ? saved.workspace : undefined
  } catch {
    return
  }
}

const whose = (workspace: unknown) => {
  const known = workspace as { id?: string; person?: { id?: string } }
  return known?.id + "/" + known?.person?.id
}

export async function remember(origin: string, workspace: unknown) {
  if (originFor(origin) !== origin) throw Error("Address unavailable")
  if (savedOrigin() !== origin) {
    if (Platform.OS === "android") await device.alerts("", "", "off")
    await connection.write(origin)
  }
  // What someone else opened, or on another Worktable, isn't theirs to see.
  if (whose(savedWorkspace(origin)) !== whose(workspace)) forgetRecent()
  await known.write(JSON.stringify({ origin, workspace }))
}

export async function forget() {
  await device.forget()
  for (const folder of [
    new Directory(Paths.document, "threads-v1"),
    new Directory(Paths.document, "seen-v1"),
    new Directory(Paths.cache, "composer-v2"),
    new Directory(Paths.cache, "thread-files"),
  ])
    if (folder.exists) folder.delete()
  if (known.exists) known.delete()
  if (connection.exists) connection.delete()
  forgetVisits()
  forgetRecent()
}

export function photoUri(id: string) {
  return new File(directory(id), "photo").uri
}

export async function loadNotes() {
  const items: Note[] = []
  let damaged = 0
  if (notes.exists) {
    for (const entry of notes.list()) {
      if (!(entry instanceof Directory) || !isNoteId(entry.name)) continue
      try {
        const item = parseNote(
          entry.name,
          await new File(entry, "note.json").text()
        )
        if (item.photo && !new File(entry, "photo").exists) damaged++
        items.push(item)
      } catch {
        damaged++
      }
    }
  }
  return { items: items.sort((a, b) => b.at - a.at), damaged }
}

// A shared image is ours before the note becomes visible. The final rename
// matches the Android share activity's on-disk format. No account owns this data.
export async function saveNote(text: string, image?: string): Promise<Note> {
  const id = randomUUID()
  const item = { id, at: Date.now(), body: text.trim(), photo: Boolean(image) }
  if (!item.body && !image) throw Error("Empty note")
  if (Platform.OS === "ios") await device.prepareLocalNotes()
  const stage = directory("." + id)
  stage.create({ intermediates: true })
  try {
    if (image) {
      const from = new File(image)
      if (!from.size || from.size > 32 * 1024 * 1024) throw Error("photo")
      const to = new File(stage, "photo")
      await from.copy(to)
      if (to.size !== from.size) throw Error("photo")
    }
    await new File(stage, "note.json").write(JSON.stringify(item))
    stage.rename(id)
    return item
  } catch (error) {
    if (stage.exists && stage.name === "." + id) stage.delete()
    throw error
  }
}

export function removeNote(id: string) {
  if (!isNoteId(id)) throw Error("Invalid note")
  directory(id).delete()
}

export async function updateNote(item: Note, text: string) {
  const updated = { ...item, body: text.trim() }
  if (!updated.body && !item.photo) throw Error("Empty note")
  const tmp = new File(directory(item.id), "note.tmp")
  await tmp.write(JSON.stringify(updated))
  await tmp.move(new File(directory(item.id), "note.json"), { overwrite: true })
}
