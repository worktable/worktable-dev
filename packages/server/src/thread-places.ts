import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import {
  threadLocationKey,
  type ThreadLocation,
  type ThreadPlace,
} from "@worktable/types"
import { getAppDir } from "./app-storage.ts"
import { logError } from "./debug-log.ts"
import { notifyWorkspaceChange, onWorkspaceChange } from "./workspace-events.ts"
import { workspaceCacheKey } from "./workspace.ts"

/**
 * How far each member has read in each thread: the sequence of the newest
 * message they have read, one number per member per thread. Places only move
 * forward. They are kept in memory and saved in the background, so reading
 * them costs a request nothing; a place lost to a crash moves again the next
 * time its member reads.
 */
interface PlacesFile {
  type: "worktable.threadPlaces"
  version: 1
  /** By thread (location key, then id), then by member. */
  threads: Record<string, Record<string, number>>
}

interface PlacesState {
  path: string
  file: Promise<PlacesFile>
  saveTimer: ReturnType<typeof setTimeout> | null
}

let state: PlacesState | null = null

function placesPath(): string {
  return join(getAppDir(), "thread-places", `${workspaceCacheKey()}.json`)
}

async function loadPlaces(path: string): Promise<PlacesFile> {
  try {
    const parsed = JSON.parse(await readFile(path, "utf8")) as PlacesFile
    if (parsed?.type === "worktable.threadPlaces" && parsed.version === 1) {
      return { type: parsed.type, version: 1, threads: parsed.threads ?? {} }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      console.error("[thread-places] starting afresh:", logError(error))
    }
  }
  return { type: "worktable.threadPlaces", version: 1, threads: {} }
}

function current(): PlacesState {
  const path = placesPath()
  if (state?.path === path) return state
  if (state?.saveTimer) clearTimeout(state.saveTimer)
  state = { path, file: loadPlaces(path), saveTimer: null }
  return state
}

function threadKey(location: ThreadLocation, threadId: string): string {
  return `${threadLocationKey(location)}\0${threadId}`
}

let saveCounter = 0
let writes: Promise<void> = Promise.resolve()

function queueSave(saving: PlacesState): Promise<void> {
  const write = writes.then(async () => {
    const file = await saving.file
    await mkdir(dirname(saving.path), { recursive: true, mode: 0o700 })
    const tmp = `${saving.path}.tmp-${process.pid}-${(saveCounter += 1)}`
    await writeFile(tmp, `${JSON.stringify(file)}\n`, { mode: 0o600 })
    await rename(tmp, saving.path)
  })
  writes = write.catch(() => undefined)
  return write
}

function scheduleSave(saving: PlacesState): void {
  if (saving.saveTimer) return
  saving.saveTimer = setTimeout(() => {
    saving.saveTimer = null
    void queueSave(saving).catch((error: unknown) => {
      console.error("[thread-places] could not save:", logError(error))
    })
  }, 1000)
  saving.saveTimer.unref?.()
}

// A burst of moves in one thread tells the app once.
const announcing = new Map<string, ReturnType<typeof setTimeout>>()

function announce(location: ThreadLocation, threadId: string): void {
  const key = threadKey(location, threadId)
  if (announcing.has(key)) return
  const timer = setTimeout(() => {
    announcing.delete(key)
    notifyWorkspaceChange({ type: "threadPlaces", location, threadId })
  }, 100)
  timer.unref?.()
  announcing.set(key, timer)
}

/** Each member's place in a thread. */
export async function threadPlaces(
  location: ThreadLocation,
  threadId: string
): Promise<ThreadPlace[]> {
  const places = (await current().file).threads[threadKey(location, threadId)]
  return places
    ? Object.entries(places).map(([memberId, sequence]) => ({
        memberId,
        sequence,
      }))
    : []
}

/** Move a member's place forward to this message; never back. */
export async function moveThreadPlace(
  location: ThreadLocation,
  threadId: string,
  memberId: string,
  sequence: number
): Promise<void> {
  if (!Number.isInteger(sequence) || sequence <= 0) return
  const moving = current()
  const file = await moving.file
  const key = threadKey(location, threadId)
  const places = (file.threads[key] ??= {})
  if ((places[memberId] ?? 0) >= sequence) return
  places[memberId] = sequence
  scheduleSave(moving)
  announce(location, threadId)
}

/** Write the places now, as at shutdown. */
export async function saveThreadPlaces(): Promise<void> {
  const saving = state
  if (!saving) return
  if (saving.saveTimer) clearTimeout(saving.saveTimer)
  saving.saveTimer = null
  await queueSave(saving)
}

onWorkspaceChange((event) => {
  if (event.type !== "workspaceReset") return
  if (state?.saveTimer) clearTimeout(state.saveTimer)
  state = null
})
