import { randomBytes } from "node:crypto"
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { getAppDir } from "./app-storage.ts"
import { logError } from "./debug-log.ts"
import { createPushKeys, type PushKeys, type PushTarget } from "./web-push.ts"
import { workspaceCacheKey } from "./workspace.ts"

/** Phones kept for one person; adding another drops the oldest. */
const PHONES_PER_PERSON = 10
/** Threads a phone is remembered to show an alert for. */
const SHOWN_PER_PHONE = 200

/** A phone that gets notifications, for the one person signed in on it. */
export interface Phone extends PushTarget {
  id: string
  /** Whose phone it is (participantKey). */
  person: string
  /** With Teams: the member, and the session they signed in with here. */
  member?: { id: string; sessionId: string }
  /** Without Teams: the owner sign-in it was added under (ownerSignIn). */
  signIn?: string
  addedAt: number
  /** The newest message alerted and not yet read, by thread. */
  shown: Record<string, number>
}

interface PhonesFile {
  type: "worktable.phones"
  version: 1
  keys: PushKeys
  phones: Phone[]
}

interface PhonesState {
  path: string
  loading: Promise<PhonesFile | null>
  /** Set once read; null until a phone first asks for the key. */
  file?: PhonesFile | null
}

let state: PhonesState | null = null
let saveCounter = 0
let writes: Promise<void> = Promise.resolve()

function current(): PhonesState {
  const path = join(getAppDir(), "phones", `${workspaceCacheKey()}.json`)
  if (state?.path === path) return state
  const next: PhonesState = { path, loading: load(path) }
  void next.loading.then((file) => {
    next.file ??= file
  })
  state = next
  return next
}

async function load(path: string): Promise<PhonesFile | null> {
  try {
    const parsed = JSON.parse(await readFile(path, "utf8")) as PhonesFile
    if (
      parsed?.type === "worktable.phones" &&
      parsed.version === 1 &&
      parsed.keys?.publicKey &&
      Array.isArray(parsed.phones)
    )
      return parsed
  } catch (error) {
    // A lost file costs nothing lasting: phones register again with the new
    // key the next time they check.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      console.error("[phone-alerts] starting afresh:", logError(error))
  }
  return null
}

async function loaded(): Promise<PhonesFile | null> {
  const reading = current()
  const file = await reading.loading
  return reading.file === undefined ? (reading.file = file) : reading.file
}

async function ensured(): Promise<PhonesFile> {
  const reading = current()
  const file = await loaded()
  if (file) return file
  // Another caller may have made it while this one waited.
  return (reading.file ??= {
    type: "worktable.phones",
    version: 1,
    keys: createPushKeys(),
    phones: [],
  })
}

function save(): Promise<void> {
  const saving = current()
  const write = writes.then(async () => {
    if (!saving.file) return
    await mkdir(dirname(saving.path), { recursive: true, mode: 0o700 })
    const tmp = `${saving.path}.tmp-${process.pid}-${(saveCounter += 1)}`
    await writeFile(tmp, `${JSON.stringify(saving.file)}\n`, { mode: 0o600 })
    await rename(tmp, saving.path)
  })
  writes = write.catch(() => undefined)
  return write
}

function saveSoon(): void {
  save().catch((error: unknown) => {
    console.error("[phone-alerts] could not save:", logError(error))
  })
}

/** Read the store ahead of the first change, so `hasPhones` can answer. */
export async function loadPhones(): Promise<void> {
  await loaded()
}

/** Whether anyone's phone gets notifications here. Costs a request nothing. */
export function hasPhones(person?: string): boolean {
  const phones = current().file?.phones
  return Boolean(
    phones?.length && (!person || phones.some((p) => p.person === person))
  )
}

export async function listPhones(): Promise<readonly Phone[]> {
  return (await loaded())?.phones ?? []
}

/** The key phones know this server by, made the first time one asks. */
export async function pushKeys(): Promise<PushKeys> {
  const known = await loaded()
  const { keys } = await ensured()
  if (!known) await save()
  return keys
}

/** Add this phone, or put it in the hands of whoever is signed in now. */
export async function addPhone(
  input: Omit<Phone, "id" | "addedAt" | "shown">
): Promise<Phone> {
  const file = await ensured()
  const same = file.phones.find((phone) => phone.endpoint === input.endpoint)
  const kept = same?.person === input.person ? same : undefined
  const phone: Phone = {
    ...input,
    id: kept?.id ?? randomBytes(24).toString("base64url"),
    addedAt: kept?.addedAt ?? Date.now(),
    shown: kept?.shown ?? {},
  }
  const others = file.phones.filter((other) => other !== same)
  const theirs = others.filter((other) => other.person === input.person)
  const dropped = new Set(
    theirs.slice(0, Math.max(0, theirs.length - PHONES_PER_PERSON + 1))
  )
  file.phones = [...others.filter((other) => !dropped.has(other)), phone]
  await save()
  return phone
}

export async function removePhones(
  gone: (phone: Phone) => boolean
): Promise<void> {
  const file = await loaded()
  if (!file?.phones.some(gone)) return
  file.phones = file.phones.filter((phone) => !gone(phone))
  await save()
}

/** The phone shows an alert for this thread, up to this message. */
export function notePhoneShows(
  phone: Phone,
  thread: string,
  sequence: number
): void {
  delete phone.shown[thread]
  phone.shown[thread] = sequence
  const threads = Object.keys(phone.shown)
  for (const old of threads.slice(0, threads.length - SHOWN_PER_PHONE))
    delete phone.shown[old]
  saveSoon()
}

export function notePhoneCleared(phone: Phone, thread: string): void {
  delete phone.shown[thread]
  saveSoon()
}

/** Another Worktable took this one's place in the folder. */
export function forgetPhones(): void {
  state = null
}
