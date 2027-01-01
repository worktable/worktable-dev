import { managesTeam } from "@worktable/types"
// ============================================================
// Skill libraries
// ============================================================
//
// A library skill is an ordinary Doc plus an entry here that refers to it by
// its durable identity. Three libraries hold entries: the Worktable's (every
// agent connected to it), a Space's (every agent that can work in that Space)
// and one agent's own. Adding a Doc never copies or moves it and never widens
// who can read it: an agent gets a skill only when its library applies to the
// agent and the agent can read the Doc's Space.
//
// What agents get is an explicit saved version: a meaningful checkpoint of
// the Doc, never its autosaved content. A person makes a version live by
// adding the Doc or by Save. Agents only propose; a proposal does nothing
// until a person approves it.
//
// Entries live in one portable file at the workspace root, so they travel
// with an export. Reads use an in-memory copy that one stat revalidates at
// most once a second; writes go through a lock and an atomic replace.

import { createHash, randomBytes } from "node:crypto"
import { readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import type { LibrarySkillMode } from "@worktable/types/setup"
import {
  DocumentGenerationIdSchema,
  DocumentIdSchema,
  savedSinceLive,
  skillNameFrom,
  type DocLastSave,
  type PendingItem,
  type PendingSkillChange,
  type FoundResult,
} from "@worktable/types"
import { listAgentConnections } from "./agent-connection-store.ts"
import { ensureAppDir } from "./app-storage.ts"
import { atomicWriteText } from "./atomic-file.ts"
import { withCrossProcessLock } from "./cross-process-lock.ts"
import { logError } from "./debug-log.ts"
import { readDocumentIdentities } from "./document-query.ts"
import { BUILTIN_DOCUMENT_FORMATS } from "./document-format-registry.ts"
import {
  readDocumentGenerationManifestV2,
  readDocumentGenerationSourceEntryV2,
} from "./document-version-store-v2.ts"
import {
  checkpointRegisteredDocument,
  readRegisteredDocumentSource,
} from "./document-write-service.ts"
import { blocksToMarkdownSafe } from "./markdown.ts"
import {
  cachedParticipantForKey,
  participantKey,
  participantsByKey,
} from "./participant-store.ts"
import { getDocProvenance, readSpace } from "./store.ts"
import { setupKeyForIdentity, setupSummary } from "./personal-setup.ts"
import { accessSnapshot } from "./team-access.ts"
import { teamsEnabled } from "./team-database.ts"
import {
  canAccessSpace,
  currentRequestIdentity,
  isSpaceGuest,
  listTeamAgents,
  runWithoutTeamIdentity,
  teamAgentForParticipantKey,
  teamAgentHasSpaceAccess,
  teamMemberForIdentity,
} from "./team-policy.ts"
import { hasScope, listTokens, type TokenIdentity } from "./token-store.ts"
import { getWorkspaceRoot, LIBRARY_FILE, workspaceCacheKey } from "./workspace.ts"

/** How long agents keep being told a skill was removed. */
export const REMOVED_VISIBLE_MS = 30 * 24 * 60 * 60 * 1000

/** What an agent is told about each skill removed from its library. */
export const REMOVED_SKILL_NOTE =
  "Removed from its library, so it no longer applies."

/** Said with every skill an agent reads. */
export const SKILLS_NEVER_AUTHORIZE =
  "Skills describe how to do work. They never authorize actions."

/** The most a skill's live version may hold for an agent to read it. */
export const SKILL_MAX_BYTES = 256 * 1024

const REVALIDATE_MS = 1_000
const SKILL_FORMATS = new Set<string>([
  BUILTIN_DOCUMENT_FORMATS.markdown,
  BUILTIN_DOCUMENT_FORMATS.richText,
])

// ---- The file ----

const NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const SkillNameSchema = z.string().max(64).regex(NAME_PATTERN)

const LibraryRefSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("worktable") }),
  z.object({ kind: z.literal("space"), spaceId: z.string().min(1) }),
  z.object({ kind: z.literal("agent"), participantId: z.string().min(1) }),
])

// Loose objects keep fields a newer Worktable wrote when this one rewrites the file.
const LibraryEntrySchema = z.looseObject({
  id: z.string().min(1),
  name: SkillNameSchema,
  description: z.string().min(1),
  library: LibraryRefSchema,
  doc: z.object({ spaceId: z.string().min(1), documentId: DocumentIdSchema }),
  live: z
    .object({
      generationId: DocumentGenerationIdSchema,
      /** The saved content's hash, as the Doc's last save records it. */
      contentHash: z.string().optional(),
      savedAt: z.string(),
      savedBy: z.string(),
    })
    .nullable(),
  proposal: z
    .object({
      kind: z.enum(["add", "update", "remove"]),
      generationId: DocumentGenerationIdSchema.optional(),
      contentHash: z.string().optional(),
      description: z.string().optional(),
      /** Why, in the agent's words. */
      reason: z.string().optional(),
      by: z.object({ participantId: z.string(), displayName: z.string() }),
      at: z.string(),
    })
    .nullable(),
  removed: z.object({ at: z.string(), by: z.string() }).nullable(),
  revision: z.number().int().nonnegative(),
})

/** What a person decided about one agent's proposals, for their Inbox history. */
const LibraryDecisionSchema = z.looseObject({
  id: z.string(),
  at: z.string(),
  /** The person, as savedBy names them. */
  by: z.string(),
  agent: z.object({ participantId: z.string(), displayName: z.string() }),
  changes: z.array(
    z.object({
      change: z.enum(["add", "update", "remove", "move"]),
      approved: z.boolean(),
      entryId: z.string(),
      name: z.string(),
      library: LibraryRefSchema,
      from: LibraryRefSchema.optional(),
      doc: z.object({ spaceId: z.string(), documentId: DocumentIdSchema }),
    })
  ),
})

const LibraryFileSchema = z.looseObject({
  type: z.literal("worktable.library"),
  version: z.literal(1),
  revision: z.number().int().nonnegative(),
  entries: z.array(LibraryEntrySchema),
  decisions: z.array(LibraryDecisionSchema).optional().catch(undefined),
})

export type LibraryRef = z.infer<typeof LibraryRefSchema>
export type LibraryEntry = z.infer<typeof LibraryEntrySchema>
export type LibraryProposal = NonNullable<LibraryEntry["proposal"]>
type LibraryFile = z.infer<typeof LibraryFileSchema>

export type LibraryErrorCode =
  | "not_found"
  | "conflict"
  | "forbidden"
  | "invalid"
  | "unreadable"

export class LibraryError extends Error {
  readonly code: LibraryErrorCode
  constructor(code: LibraryErrorCode, message: string) {
    super(message)
    this.name = "LibraryError"
    this.code = code
  }
}

const EMPTY: LibraryFile = Object.freeze({
  type: "worktable.library",
  version: 1,
  revision: 0,
  entries: [],
}) as LibraryFile

function libraryPath(): string {
  return join(getWorkspaceRoot(), LIBRARY_FILE)
}

/** The lock lives in app storage, so taking it never touches the workspace root. */
function lockPath(): string {
  return join(ensureAppDir(), "library", `${workspaceCacheKey()}.lock`)
}

function signatureOf(path: string): string {
  try {
    const stat = statSync(path)
    return `${stat.ino}:${stat.size}:${stat.mtimeMs}`
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? "missing"
      : "unreadable"
  }
}

function load(path: string, signature: string): { file: LibraryFile; readable: boolean } {
  if (signature === "missing") return { file: EMPTY, readable: true }
  try {
    const parsed = LibraryFileSchema.safeParse(
      JSON.parse(readFileSync(path, "utf8"))
    )
    if (parsed.success) return { file: parsed.data, readable: true }
    console.error("[library] library.json is not a library file; serving none")
  } catch (error) {
    console.error("[library] could not read library.json:", logError(error))
  }
  return { file: EMPTY, readable: false }
}

let cache: {
  path: string
  signature: string
  checkedAt: number
  file: LibraryFile
} | null = null

/** Every entry, as the file holds them now (within a second). */
export function readLibrary(): LibraryFile {
  const path = libraryPath()
  const now = Date.now()
  if (cache?.path === path && now - cache.checkedAt < REVALIDATE_MS) return cache.file
  const signature = signatureOf(path)
  if (cache?.path === path && cache.signature === signature) {
    cache.checkedAt = now
    return cache.file
  }
  cache = { path, signature, checkedAt: now, file: load(path, signature).file }
  return cache.file
}

let queue: Promise<unknown> = Promise.resolve()

const changeListeners = new Set<() => void>()
/** Called after each change to a library made by this server. */
export function onLibraryChange(listener: () => void): void {
  changeListeners.add(listener)
}

/**
 * Change the library under its lock, from what is on disk now. A change that
 * throws writes nothing. A file that can't be read is never overwritten.
 */
function changeLibrary<T>(change: (file: LibraryFile, now: string) => T): Promise<T> {
  const run = () =>
    withCrossProcessLock(lockPath(), { label: "Skill library" }, async () => {
      const path = libraryPath()
      const loaded = load(path, signatureOf(path))
      if (!loaded.readable) {
        throw new LibraryError(
          "unreadable",
          "The library file can't be read, so it isn't changed. Move library.json aside to start a new library."
        )
      }
      const file: LibraryFile = structuredClone(loaded.file)
      const now = new Date().toISOString()
      const result = change(file, now)
      const cutoff = Date.parse(now) - REMOVED_VISIBLE_MS
      file.entries = file.entries.filter(
        (entry) => !entry.removed || Date.parse(entry.removed.at) >= cutoff
      )
      if (file.decisions)
        file.decisions = file.decisions.filter(({ at }) => Date.parse(at) >= cutoff)
      file.revision += 1
      await atomicWriteText(path, `${JSON.stringify(file, null, 2)}\n`)
      cache = { path, signature: signatureOf(path), checkedAt: Date.now(), file }
      for (const listener of changeListeners) listener()
      return result
    })
  const next = queue.then(run, run)
  queue = next.catch(() => undefined)
  return next
}

/**
 * A skill's Doc moved to another Space: its entries name that Space now,
 * and stay in their libraries. Its live version is a generation in the
 * Doc's history, which moved with it. Safe to repeat.
 */
export async function moveLibraryDoc(
  documentId: string,
  fromSpaceId: string,
  toSpaceId: string
): Promise<void> {
  const names = (doc: LibraryEntry["doc"]) =>
    doc.spaceId === fromSpaceId && doc.documentId === documentId
  if (!readLibrary().entries.some((entry) => names(entry.doc))) return
  await changeLibrary((file) => {
    for (const entry of file.entries) {
      if (!names(entry.doc)) continue
      entry.doc = { ...entry.doc, spaceId: toSpaceId }
      touched(entry)
    }
  })
}

// ---- Names, libraries and versions ----

/** A library as one string, as the app's Library addresses name it. */
function libraryKeyOf(library: LibraryRef): string {
  if (library.kind === "space") return `space:${library.spaceId}`
  if (library.kind === "agent") return `agent:${library.participantId}`
  return "worktable"
}

function sameLibrary(a: LibraryRef, b: LibraryRef): boolean {
  if (a.kind !== b.kind) return false
  if (a.kind === "space") return a.spaceId === (b as typeof a).spaceId
  if (a.kind === "agent") return a.participantId === (b as typeof a).participantId
  return true
}

function checkedName(name: string): string {
  if (!NAME_PATTERN.test(name) || name.length > 64) {
    throw new LibraryError(
      "invalid",
      "A skill's name is lowercase words joined by hyphens, such as release-checklist, up to 64 characters."
    )
  }
  return name
}

function checkedDescription(description: string | undefined): string {
  const line = (description ?? "").replace(/\s+/g, " ").trim()
  if (!line) {
    throw new LibraryError("invalid", "A skill needs a one-line description of when it applies.")
  }
  if (line.length > 280) {
    throw new LibraryError("invalid", "A skill's description is one line of up to 280 characters.")
  }
  return line
}

function assertNameFree(
  file: LibraryFile,
  library: LibraryRef,
  name: string,
  except?: string
): void {
  const taken = file.entries.some(
    (entry) =>
      entry.id !== except &&
      !entry.removed &&
      sameLibrary(entry.library, library) &&
      entry.name === name
  )
  if (taken) {
    throw new LibraryError(
      "conflict",
      `This library already has a skill named ${name}. Choose another name, or change that skill.`
    )
  }
}

/** A short, stable token for a live version, so a reader can tell versions apart. */
export function skillVersion(generationId: string): string {
  return `v_${createHash("sha256").update(generationId).digest("base64url").slice(0, 8)}`
}

function mintEntryId(): string {
  return `skl_${randomBytes(12).toString("base64url")}`
}

function entryById(file: LibraryFile, id: string): LibraryEntry {
  const entry = file.entries.find((candidate) => candidate.id === id)
  if (!entry) throw new LibraryError("not_found", "No skill with that id is in a library.")
  return entry
}

function touched(entry: LibraryEntry): void {
  entry.revision += 1
}

// ---- Docs ----

interface DocLocation {
  path: string
  title: string
  /** What the Doc's last save made, where that is recorded. */
  lastSave?: DocLastSave
}

type Locate = (doc: LibraryEntry["doc"]) => Promise<DocLocation | null>

/**
 * A Space's Doc identities, read as Worktable itself: a library reaches
 * agents that can't open the Space, so finding where its skill's Doc is
 * mustn't depend on the request's Space access. Callers decide what of it
 * to show.
 */
function skillDocIdentities(spaceId: string): ReturnType<typeof readDocumentIdentities> {
  return runWithoutTeamIdentity(() => readDocumentIdentities(spaceId))
}

/**
 * Where Docs are now, or null for one deleted, archived or in an archived
 * Space. Each Space's identities come from its read-model snapshot, once per
 * locator.
 */
function docLocator(): Locate {
  const spaces = new Map<string, ReturnType<typeof readDocumentIdentities>>()
  return async (doc) => {
    if (!spaces.has(doc.spaceId)) spaces.set(doc.spaceId, skillDocIdentities(doc.spaceId))
    try {
      const { identities } = (await spaces.get(doc.spaceId))!
      if (identities.spaceArchived) return null
      return identities.current.get(doc.documentId) ?? null
    } catch {
      return null
    }
  }
}

const docLocation: Locate = (doc) => docLocator()(doc)

/** An archived skill Doc: where it waits, and whether its Space is what was archived. */
export interface ArchivedDoc {
  path: string
  title: string
  space?: true
}

/**
 * Where archived Docs wait to be restored, or null for one that opens or is
 * gone. A skill keeps its approved version while its Doc is archived.
 */
function archiveLocator(): (doc: LibraryEntry["doc"]) => Promise<ArchivedDoc | null> {
  const spaces = new Map<string, ReturnType<typeof readDocumentIdentities>>()
  return async (doc) => {
    if (!spaces.has(doc.spaceId)) spaces.set(doc.spaceId, skillDocIdentities(doc.spaceId))
    try {
      const { identities } = (await spaces.get(doc.spaceId))!
      const archived = identities.archived.get(doc.documentId)
      if (identities.spaceArchived) {
        const kept = archived ?? identities.current.get(doc.documentId)
        return kept ? { path: kept.path, title: kept.title, space: true } : null
      }
      return archived ? { path: archived.path, title: archived.title } : null
    } catch {
      return null
    }
  }
}

/** The Doc at a path as it is now, after checking it can be a skill. */
async function currentSkillDoc(spaceId: string, path: string) {
  const source = await readRegisteredDocumentSource({ spaceId, path })
  if (!SKILL_FORMATS.has(source.format.id)) {
    throw new LibraryError("invalid", "A skill is a Doc: Markdown or rich text.")
  }
  return source
}

/** A version a skill goes live with, and the hash of what it holds when known. */
interface SavedVersion {
  documentId: string
  generationId: string
  path: string
  contentHash?: string
}

/**
 * Save the Doc's current content as a version kept for good, the version a
 * skill goes live with. Saving a version needs Edit on the Doc's Space.
 */
async function saveVersion(options: {
  spaceId: string
  path: string
  /** The Doc the version must be of, for a skill that has one already. */
  documentId?: string
  createdBy: string
  source: string
  label: string
}): Promise<SavedVersion> {
  if (!canAccessSpace(options.spaceId, "edit")) {
    throw new LibraryError("forbidden", "Saving a version of this Doc needs Edit on its Space.")
  }
  const current = await currentSkillDoc(options.spaceId, options.path)
  const saved = await checkpointRegisteredDocument({
    spaceId: options.spaceId,
    path: current.path,
    expectedRevision: current.sourceRevision,
    createdBy: options.createdBy,
    source: options.source,
    label: options.label,
  })
  // A rename can hand the path to another Doc between finding the skill's Doc
  // and saving it; that Doc's version is never the skill's.
  if (options.documentId && saved.documentId !== options.documentId) {
    throw new LibraryError("conflict", "This skill's Doc moved while it was being saved. Try again.")
  }
  // The Doc's last save names the content's hash. A save since makes it
  // another version's, so it is left out and versions compare instead.
  const after = await getDocProvenance(options.spaceId, saved.path)
  return {
    documentId: saved.documentId,
    generationId: saved.versionId,
    path: saved.path,
    ...(after?.versionId === saved.versionId ? { contentHash: after.contentHash } : {}),
  }
}

/**
 * A Doc that changes how it is stored (Markdown to rich text, or back) holds
 * the same content under another hash. Skills whose live or proposed version
 * is that content follow it, so opening a skill in the editor isn't shown as
 * a change to save. Entry revisions stay, so a review under way still stands.
 */
export async function carrySkillHashAcrossConversion(
  spaceId: string,
  path: string,
  before: string | undefined,
  after: string | undefined
): Promise<void> {
  try {
    if (!before || !after || before === after) return
    const holds = (entry: LibraryEntry) =>
      entry.doc.spaceId === spaceId &&
      (entry.live?.contentHash === before || entry.proposal?.contentHash === before)
    if (!readLibrary().entries.some(holds)) return
    const { identities } = await readDocumentIdentities(spaceId)
    const documentId = [...identities.current].find(([, doc]) => doc.path === path)?.[0]
    if (!documentId) return
    await changeLibrary((file) => {
      for (const entry of file.entries) {
        if (!holds(entry) || entry.doc.documentId !== documentId) continue
        if (entry.live?.contentHash === before) entry.live.contentHash = after
        if (entry.proposal?.contentHash === before) entry.proposal.contentHash = after
      }
    })
  } catch (error) {
    console.error("[library] could not carry a skill across its Doc's conversion:", logError(error))
  }
}

/** A saved version as an entry records it. */
function versionFields(saved: SavedVersion): { generationId: string; contentHash?: string } {
  return {
    generationId: saved.generationId,
    ...(saved.contentHash ? { contentHash: saved.contentHash } : {}),
  }
}

/** How much text of saved versions stays in memory between reads. */
const VERSION_TEXT_CACHE_CHARS = 8 * 1024 * 1024
const versionTexts = new Map<string, string>()
let versionTextChars = 0

/**
 * A saved version's content, as Markdown. A version never changes, so its
 * text is read once and kept while it fits; the oldest give way.
 */
async function liveContent(entry: LibraryEntry, generationId: string): Promise<string> {
  const key = `${workspaceCacheKey()}\0${entry.doc.spaceId}\0${entry.doc.documentId}\0${generationId}`
  const kept = versionTexts.get(key)
  if (kept !== undefined) return kept
  // A saved version, as Worktable reads it: the library decided who gets it.
  const text = await runWithoutTeamIdentity(() => readVersionText(entry, generationId))
  if (!versionTexts.has(key)) {
    versionTexts.set(key, text)
    versionTextChars += text.length
    for (const [oldest, value] of versionTexts) {
      if (versionTextChars <= VERSION_TEXT_CACHE_CHARS) break
      versionTexts.delete(oldest)
      versionTextChars -= value.length
    }
  }
  return text
}

async function readVersionText(entry: LibraryEntry, generationId: string): Promise<string> {
  const workspaceRoot = getWorkspaceRoot()
  const manifest = await readDocumentGenerationManifestV2({
    workspaceRoot,
    spaceId: entry.doc.spaceId,
    documentId: entry.doc.documentId,
    generationId,
  }).catch(() => null)
  const entryPath =
    manifest?.authoredSource.kind === "file"
      ? manifest.authoredSource.entries[0]?.path
      : undefined
  if (!manifest || !entryPath || !SKILL_FORMATS.has(manifest.format.id)) {
    throw new LibraryError("not_found", "No skill by that name applies to you.")
  }
  const bytes = await readDocumentGenerationSourceEntryV2({
    workspaceRoot,
    manifest,
    entryPath,
    maxBytes: SKILL_MAX_BYTES,
  })
  if (!bytes) throw new LibraryError("invalid", "This skill is too large to read.")
  return sourceText(manifest.format.id, bytes)
}

/** A skill Doc's stored source as Markdown: as it is, or from its blocks. */
async function sourceText(formatId: string, bytes: Uint8Array): Promise<string> {
  const text = new TextDecoder().decode(bytes)
  if (formatId === BUILTIN_DOCUMENT_FORMATS.markdown) return text
  let blocks: unknown = null
  try {
    blocks = JSON.parse(text)
  } catch {
    // Not blocks: refused below like any other unreadable Doc.
  }
  const markdown = Array.isArray(blocks) ? await blocksToMarkdownSafe(blocks) : null
  if (markdown === null) throw new LibraryError("invalid", "This skill's Doc can't be read as text.")
  return markdown
}

/**
 * The skill's Doc as saved right now, or null when it can't be read. While
 * someone edits, its saves land before a version names them, so a draft
 * compares against this rather than the Doc's last version.
 */
async function currentDocText(entry: LibraryEntry, path: string): Promise<string | null> {
  try {
    const source = await currentSkillDoc(entry.doc.spaceId, path)
    if (source.documentId !== entry.doc.documentId || source.bytes.byteLength > SKILL_MAX_BYTES) return null
    return await sourceText(source.format.id, source.bytes)
  } catch {
    return null
  }
}

// ---- Who may change a library ----

/** Whether a person reached this server: not an agent and not an operator check. */
export function isPerson(identity: TokenIdentity): boolean {
  return (
    identity.principal.type === "human" &&
    identity.agent === null &&
    !identity.through &&
    !identity.operatorVerification
  )
}

/** A local owner's bearer credential can change without changing the person. */
function skillAuthorId({ principal }: Pick<TokenIdentity, "principal">): string {
  if (!teamsEnabled() && principal.type === "human" && principal.id.startsWith("local-token:")) {
    return "local:owner"
  }
  return principal.id
}

// Older local versions recorded the credential instead of the owner. Agent
// credentials share the prefix, so verify the author once per Library snapshot.
const legacyAuthors = new WeakMap<LibraryFile, Promise<Set<string>>>()

function localOwnerCredentials(file: LibraryFile): Promise<Set<string>> {
  const cached = legacyAuthors.get(file)
  if (cached) return cached
  const workspace = getWorkspaceRoot()
  const authors = listTokens()
    .then((tokens) => {
      const ids = new Set<string>()
      for (const { workspace: root, principal } of tokens) {
        if (root === workspace && principal.type === "human") ids.add(principal.id)
      }
      return ids
    })
    .catch((error: unknown) => {
      console.error("[library] could not verify older skill authors:", logError(error))
      return new Set<string>()
    })
  legacyAuthors.set(file, authors)
  return authors
}

async function participantKeyFor(participantId: string): Promise<string | null> {
  for (const [key, participant] of await participantsByKey()) {
    if (participant.id === participantId) return key
  }
  return null
}

/**
 * Whether a person may change a library: Edit on a Space's; any member on a
 * team Worktable (the owner otherwise) for the Worktable's; an agent's owner
 * for an agent's: the member a personal agent belongs to, or a Team owner or
 * admin for a team agent and for an agent that is no longer connected.
 */
export async function personMayChange(
  library: LibraryRef,
  identity: TokenIdentity
): Promise<boolean> {
  if (!isPerson(identity)) return false
  if (library.kind === "space") return canAccessSpace(library.spaceId, "edit", identity)
  if (!teamsEnabled()) return true
  const member = teamMemberForIdentity(identity)
  if (!member) return false
  if (library.kind === "worktable") return true
  const key = await participantKeyFor(library.participantId)
  const agent = key ? teamAgentForParticipantKey(key) : null
  if (agent?.ownership === "personal") return agent.memberId === member.id
  return managesTeam(member.role)
}

async function requirePersonMayChange(
  library: LibraryRef,
  identity: TokenIdentity
): Promise<void> {
  if (!(await personMayChange(library, identity))) {
    throw new LibraryError("forbidden", "You can't change this library.")
  }
}

/**
 * The skill a person changes: one they can see, as the list shows it (its
 * Doc's Space readable), in a library they may change. A skill they can't
 * see is not found, so nothing about it comes back.
 */
async function entryPersonMayChange(id: string, identity: TokenIdentity): Promise<LibraryEntry> {
  const entry = entryById(readLibrary(), id)
  if (!canAccessSpace(entry.doc.spaceId, "read", identity)) {
    throw new LibraryError("not_found", "No skill with that id is in a library.")
  }
  await requirePersonMayChange(entry.library, identity)
  return entry
}

function attribution(identity: TokenIdentity): { createdBy: string; source: string } {
  // On a team, each person is their own author, as Doc writes record it.
  return { createdBy: teamsEnabled() ? identity.principal.id : "user", source: "rest-api" }
}

// ---- Labels ----

async function spaceNames(spaceIds: Iterable<string>): Promise<Map<string, string>> {
  const names = new Map<string, string>()
  await Promise.all(
    [...new Set(spaceIds)].map(async (spaceId) => {
      const { data } = await readSpace(spaceId)
      names.set(spaceId, data?.name ?? spaceId)
    })
  )
  return names
}

function agentLabel(library: LibraryRef, spaces: Map<string, string>): string {
  if (library.kind === "worktable") return "Worktable"
  if (library.kind === "space") return `Space: ${spaces.get(library.spaceId) ?? library.spaceId}`
  return "Yours"
}

interface PersonLabels {
  /** How a person sees the library named, such as "Space: Ops". */
  label: (library: LibraryRef) => string
  /** The Space's or agent's own name; absent for the Worktable's library. */
  name: (library: LibraryRef) => string | undefined
}

async function personLabels(entries: Array<Pick<LibraryEntry, "library">>): Promise<PersonLabels> {
  const spaces = await spaceNames(
    entries.flatMap((entry) => (entry.library.kind === "space" ? [entry.library.spaceId] : []))
  )
  const agents = entries.some((entry) => entry.library.kind === "agent")
    ? new Map([...(await participantsByKey()).values()].map((participant) => [participant.id, participant.name]))
    : new Map<string, string>()
  const name = (library: LibraryRef) =>
    library.kind === "agent"
      ? (agents.get(library.participantId) ?? "Removed agent")
      : library.kind === "space"
        ? (spaces.get(library.spaceId) ?? library.spaceId)
        : undefined
  return {
    label: (library) =>
      library.kind === "agent" ? `Agent: ${name(library)}` : agentLabel(library, spaces),
    name,
  }
}

// ---- People ----

export interface LibraryInput {
  spaceId: string
  path?: string
  documentId?: string
  name?: string
  description: string
  library:
    | { kind: "worktable" }
    | { kind: "space"; spaceId?: string }
    | { kind: "agent"; participantId: string }
}

export interface LibraryEntryView extends LibraryEntry {
  libraryLabel: string
  /** The Space's or agent's name; absent for the Worktable's library. */
  libraryName?: string
  /** The Doc's path and title now; absent when it no longer opens. */
  docPath?: string
  docTitle?: string
  /** The Doc is archived: its skill stays live at its approved version until restored or removed. */
  docArchived?: ArchivedDoc
  /**
   * Agents the library reaches that can't open the Doc's Space, by name.
   * They still follow the skill: its approved text, never the rest of the Space.
   */
  outsideAgents?: string[]
  /** The Doc was saved since its live version, so Save would change what agents get. */
  draft: boolean
  /** Whether the person reading may change this skill's library. */
  mayChange: boolean
}

/** Whether the person may change each library, asked once per library. */
function changeRights(identity: TokenIdentity): (library: LibraryRef) => Promise<boolean> {
  const rights = new Map<string, Promise<boolean>>()
  return (library) => {
    const key = libraryKeyOf(library)
    if (!rights.has(key)) rights.set(key, personMayChange(library, identity))
    return rights.get(key)!
  }
}

/**
 * Whether a person sees a library: a Space's when they can read the Space,
 * the Worktable's always, an agent's when they may change it. Each library is
 * asked once per request.
 */
function libraryVisibility(identity: TokenIdentity): (library: LibraryRef) => Promise<boolean> {
  const mayChange = changeRights(identity)
  return async (library) =>
    library.kind === "space"
      ? canAccessSpace(library.spaceId, "read", identity)
      : library.kind === "worktable" || (await mayChange(library))
}

/** An agent as "agents outside" asks about it: who it is and what it opens. */
interface AudienceAgent {
  id: string
  name: string
  reads: (spaceId: string) => boolean
}

/** A team's agents as a person sees them, or, without Teams, the agents limited to some Spaces. */
async function audienceAgents(identity: TokenIdentity): Promise<AudienceAgent[]> {
  try {
    if (teamsEnabled())
      return listTeamAgents(identity)
        .filter((agent) => agent.active)
        .map((agent) => ({
          id: agent.id,
          name: agent.name,
          reads: (spaceId) => teamAgentHasSpaceAccess(agent, spaceId, "read"),
        }))
    // An agent with every Space opens every Doc, so only limited ones count.
    return (await listAgentConnections()).flatMap((connection) => {
      const spaceIds = connection.spaceIds
      return spaceIds && connection.participant
        ? [{ id: connection.participant.id, name: connection.displayName, reads: (spaceId: string) => spaceIds.includes(spaceId) }]
        : []
    })
  } catch {
    return []
  }
}

/** The agent whose library this is, among those `audienceAgents` lists. */
async function libraryOwnerId(participantId: string): Promise<string | null> {
  if (!teamsEnabled()) return participantId
  const key = await participantKeyFor(participantId)
  return (key ? teamAgentForParticipantKey(key) : null)?.id ?? null
}

/**
 * The agents a library reaches, as a person sees them, that can't open a
 * Space: a team's agents, or the agents their owner limited to some Spaces.
 */
function agentsOutside(identity: TokenIdentity): (library: LibraryRef, spaceId: string) => Promise<string[]> {
  let agents: Promise<AudienceAgent[]> | null = null
  return async (library, spaceId) => {
    const all = await (agents ??= audienceAgents(identity))
    if (all.length === 0) return []
    let audience = all
    if (library.kind === "space") {
      audience = all.filter((agent) => agent.reads(library.spaceId))
    } else if (library.kind === "agent") {
      const owner = await libraryOwnerId(library.participantId)
      audience = all.filter((candidate) => candidate.id === owner)
    }
    return audience
      .filter((agent) => !agent.reads(spaceId))
      .map((agent) => agent.name)
      .sort((a, b) => a.localeCompare(b))
  }
}

/**
 * Before a Doc is added to a library: the agents that library would reach
 * that can't open the Doc's Space, so the person adding it can see who gets
 * the skill's text without the Space.
 */
export async function agentsOutsideLibrary(
  identity: TokenIdentity,
  input: { spaceId: string; library: LibraryInput["library"] }
): Promise<string[]> {
  if (!isPerson(identity) || !canAccessSpace(input.spaceId, "read", identity)) return []
  const library = await resolveLibrary(input.library, input.spaceId)
  // Only someone who could add to that library learns who it reaches.
  if (!(await personMayChange(library, identity))) return []
  return agentsOutside(identity)(library, input.spaceId)
}

async function viewOf(
  entries: LibraryEntry[],
  identity: TokenIdentity
): Promise<LibraryEntryView[]> {
  const labels = await personLabels(entries)
  const locate = docLocator()
  const archivedAt = archiveLocator()
  const mayChange = changeRights(identity)
  const outside = agentsOutside(identity)
  return Promise.all(
    entries.map(async (entry) => {
      const location = await locate(entry.doc)
      const docArchived = location ? null : await archivedAt(entry.doc)
      const libraryName = labels.name(entry.library)
      const outsideAgents = entry.removed ? [] : await outside(entry.library, entry.doc.spaceId)
      return {
        ...entry,
        libraryLabel: labels.label(entry.library),
        ...(libraryName ? { libraryName } : {}),
        ...(location ? { docPath: location.path, docTitle: location.title } : {}),
        ...(docArchived ? { docArchived } : {}),
        ...(outsideAgents.length > 0 ? { outsideAgents } : {}),
        // The snapshot names what the Doc's last save made, so this reads
        // nothing more.
        draft: !entry.removed && savedSinceLive(entry.live, location?.lastSave),
        mayChange: await mayChange(entry.library),
      }
    })
  )
}

/** The entries a person may see: their libraries, for Docs they can read. */
export async function listLibraryForPerson(
  identity: TokenIdentity
): Promise<{ revision: number; entries: LibraryEntryView[] }> {
  const file = readLibrary()
  const sees = libraryVisibility(identity)
  const visible: LibraryEntry[] = []
  for (const entry of file.entries) {
    if (!canAccessSpace(entry.doc.spaceId, "read", identity)) continue
    if (await sees(entry.library)) visible.push(entry)
  }
  return { revision: file.revision, entries: await viewOf(visible, identity) }
}

/**
 * The library skills a Doc is, as a person sees them on the Doc's own page.
 * A Space with no skill Docs reads nothing.
 */
export async function skillsOfDoc(
  identity: TokenIdentity,
  spaceId: string,
  documentId: string
): Promise<
  Array<{ id: string; live: { generationId: string; contentHash?: string } | null; proposed: boolean; removed?: true }>
> {
  if (!isPerson(identity)) return []
  // Removed skills too, marked: the Library still opens their Doc to restore them.
  const candidates = readLibrary().entries.filter(
    (entry) => entry.doc.spaceId === spaceId && entry.doc.documentId === documentId
  )
  const sees = libraryVisibility(identity)
  const found = []
  for (const entry of candidates) {
    if (!(await sees(entry.library))) continue
    found.push({
      id: entry.id,
      live: entry.live
        ? {
            generationId: entry.live.generationId,
            ...(entry.live.contentHash ? { contentHash: entry.live.contentHash } : {}),
          }
        : null,
      proposed: Boolean(entry.proposal),
      ...(entry.removed ? { removed: true as const } : {}),
    })
  }
  return found
}

/** Lowercase words of a skill's name, when to use it, or its Doc's title. */
const wordsOf = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)

/**
 * A person's search, with the Library in it. A Doc hit that is a skill they
 * see says so. A skill whose name or when to use it matches comes first,
 * found even when its Doc's text does not match. Only skills that are live
 * count: a proposed one isn't approved yet.
 */
export async function withSkills(
  identity: TokenIdentity,
  query: string,
  results: FoundResult[],
  options: { spaceId?: string; maxResults: number }
): Promise<FoundResult[]> {
  if (!isPerson(identity)) return results
  const sees = libraryVisibility(identity)
  const live: LibraryEntry[] = []
  for (const entry of readLibrary().entries) {
    if (entry.removed || !entry.live) continue
    if (options.spaceId && entry.doc.spaceId !== options.spaceId) continue
    if (!canAccessSpace(entry.doc.spaceId, "read", identity)) continue
    if (await sees(entry.library)) live.push(entry)
  }
  if (live.length === 0) return results

  const tokens = wordsOf(query)
  const matches = (entry: LibraryEntry, title: string) =>
    tokens.length > 0 &&
    tokens.every((token) =>
      wordsOf(`${entry.name} ${entry.description} ${title}`).some((word) => word.startsWith(token))
    )

  // Each Doc once, where it is now (an archived or missing Doc is not
  // found), as the first of its skills that matches, or else its first.
  const locate = docLocator()
  const skills = new Map<string, { entry: LibraryEntry; path: string; title: string; matched: boolean }>()
  for (const entry of live) {
    const location = await locate(entry.doc)
    if (!location) continue
    const key = `${entry.doc.spaceId}\0${location.path}`
    const matched = matches(entry, location.title)
    const held = skills.get(key)
    if (!held || (matched && !held.matched)) {
      skills.set(key, { entry, path: location.path, title: location.title, matched })
    }
  }
  if (skills.size === 0) return results

  const shown = new Map<string, LibraryEntry>()
  const first: FoundResult[] = []
  const rest: FoundResult[] = []
  for (const result of results) {
    const key = result.type === "doc" && result.path ? `${result.spaceId}\0${result.path}` : undefined
    const skill = key ? skills.get(key) : undefined
    if (!key || !skill || result.type === "thread") {
      rest.push(result)
      continue
    }
    skills.delete(key)
    shown.set(skill.entry.id, skill.entry)
    const marked = { ...result, skill: { id: skill.entry.id, library: skill.entry.library } }
    ;(skill.matched ? first : rest).push(marked)
  }
  // Skills found by their name or when to use them, beyond the Docs' text.
  const top = Math.max(0, ...results.map((result) => result.score)) + 1
  for (const skill of skills.values()) {
    if (!skill.matched) continue
    shown.set(skill.entry.id, skill.entry)
    first.push({
      spaceId: skill.entry.doc.spaceId,
      type: "doc",
      path: skill.path,
      title: skill.title,
      score: top,
      documentKind: "document",
      documentView: "doc",
      excerpt: skill.entry.description,
      skill: { id: skill.entry.id, library: skill.entry.library },
    })
  }
  if (shown.size === 0) return results

  const labels = await personLabels([...shown.values()])
  return [...first, ...rest].slice(0, options.maxResults).map((result) => {
    if (result.type === "thread" || !result.skill) return result
    const libraryName = labels.name(result.skill.library)
    return libraryName ? { ...result, skill: { ...result.skill, libraryName } } : result
  })
}

async function resolveLibrary(input: LibraryInput["library"], docSpaceId: string): Promise<LibraryRef> {
  if (input.kind === "worktable") return { kind: "worktable" }
  if (input.kind === "space") return { kind: "space", spaceId: input.spaceId ?? docSpaceId }
  const known = await participantKeyFor(input.participantId)
  const participant = known ? (await participantsByKey()).get(known) : null
  if (participant?.kind !== "agent") {
    throw new LibraryError("not_found", "No agent with that id is connected to this Worktable.")
  }
  return { kind: "agent", participantId: input.participantId }
}

/** Add a Doc to a library. Its current content is saved as a version and goes live. */
export async function addToLibrary(
  identity: TokenIdentity,
  input: LibraryInput
): Promise<LibraryEntryView> {
  if (!canAccessSpace(input.spaceId, "read", identity)) {
    throw new LibraryError("not_found", "That Doc isn't in this Space.")
  }
  const library = await resolveLibrary(input.library, input.spaceId)
  await requirePersonMayChange(library, identity)
  const description = checkedDescription(input.description)
  let path = input.path
  if (!path && input.documentId) {
    const location = await docLocation({ spaceId: input.spaceId, documentId: input.documentId })
    if (!location) throw new LibraryError("not_found", "That Doc isn't in this Space.")
    path = location.path
  }
  if (!path) throw new LibraryError("invalid", "Name the Doc by path or documentId.")
  const current = await currentSkillDoc(input.spaceId, path)
  const name = checkedName(input.name ?? skillNameFrom(current.path.split("/").at(-1) ?? ""))
  assertNameFree(readLibrary(), library, name)
  const saved = await saveVersion({
    spaceId: input.spaceId,
    path: current.path,
    ...attribution(identity),
    label: "Library skill",
  })
  const entry = await changeLibrary((file, now) => {
    assertNameFree(file, library, name)
    const created: LibraryEntry = {
      id: mintEntryId(),
      name,
      description,
      library,
      doc: { spaceId: input.spaceId, documentId: saved.documentId },
      live: { ...versionFields(saved), savedAt: now, savedBy: skillAuthorId(identity) },
      proposal: null,
      removed: null,
      revision: 1,
    }
    // A skill removed under this name gives way to the new one.
    file.entries = file.entries.filter(
      (other) => !(other.removed && other.name === name && sameLibrary(other.library, library))
    )
    file.entries.push(created)
    return created
  })
  return (await viewOf([entry], identity))[0]!
}

/** Make the Doc's current content the live version, and optionally rename or redescribe it. */
export async function saveLibrarySkill(
  identity: TokenIdentity,
  id: string,
  input: { name?: string; description?: string; contentHash?: string } = {}
): Promise<LibraryEntryView> {
  const before = await entryPersonMayChange(id, identity)
  if (before.removed) throw new LibraryError("not_found", "This skill was removed from its library.")
  const name = input.name === undefined ? undefined : checkedName(input.name)
  const description = input.description === undefined ? undefined : checkedDescription(input.description)
  const location = await docLocation(before.doc)
  if (!location) throw new LibraryError("not_found", "This skill's Doc no longer opens.")
  // Agents get what the person saw: content saved since they looked is
  // theirs to see first. A version made of the same content changes nothing.
  if (input.contentHash && location.lastSave?.contentHash !== input.contentHash) {
    throw new LibraryError("conflict", "This Doc changed since you looked at it. Look again, then save.")
  }
  const saved = await saveVersion({
    spaceId: before.doc.spaceId,
    path: location.path,
    documentId: before.doc.documentId,
    ...attribution(identity),
    label: "Library skill",
  })
  // Content saved between that check and the version is the person's to see first.
  if (input.contentHash && saved.contentHash !== input.contentHash) {
    throw new LibraryError("conflict", "This Doc changed since you looked at it. Look again, then save.")
  }
  const entry = await changeLibrary((file, now) => {
    const entry = entryById(file, id)
    if (entry.removed) throw new LibraryError("not_found", "This skill was removed from its library.")
    if (name !== undefined) assertNameFree(file, entry.library, name, entry.id)
    entry.live = { ...versionFields(saved), savedAt: now, savedBy: skillAuthorId(identity) }
    if (name !== undefined) entry.name = name
    if (description !== undefined) entry.description = description
    // A proposal to add it is answered: it is live.
    if (entry.proposal?.kind === "add") entry.proposal = null
    touched(entry)
    return entry
  })
  return (await viewOf([entry], identity))[0]!
}

/** The proposal a person reviewed is still the one waiting. */
function assertReviewed(entry: LibraryEntry, revision: number): void {
  if (entry.revision !== revision) {
    throw new LibraryError("conflict", "This proposal changed since you reviewed it. Review it again.")
  }
}

/** An entry as the person reviewed it. */
export interface Reviewed {
  id: string
  revision: number
}

/** One agent's proposal, with the removal elsewhere that makes it a move. */
interface ProposedChange {
  entry: LibraryEntry
  proposal: LibraryProposal
  from?: LibraryEntry
}

/**
 * One agent's proposals as the changes a person decides on. A skill added
 * to one library and removed by the same name from another moves: apart, a
 * person could take it away and leave agents without it.
 */
function changesOf(entries: LibraryEntry[]): ProposedChange[] {
  const taken = new Set<LibraryEntry>()
  const removals = entries.filter((entry) => entry.proposal?.kind === "remove")
  const changes = entries.flatMap((entry): ProposedChange[] => {
    const proposal = entry.proposal
    if (!proposal || proposal.kind === "remove") return []
    const from =
      proposal.kind === "add"
        ? removals.find(
            (other) =>
              !taken.has(other) &&
              other.name === entry.name &&
              other.proposal!.by.participantId === proposal.by.participantId
          )
        : undefined
    if (from) taken.add(from)
    return [{ entry, proposal, ...(from ? { from } : {}) }]
  })
  return [
    ...changes,
    ...removals.flatMap((entry) => (taken.has(entry) ? [] : [{ entry, proposal: entry.proposal! }])),
  ]
}

function groupByAgent(entries: LibraryEntry[]): Map<string, LibraryEntry[]> {
  const byAgent = new Map<string, LibraryEntry[]>()
  for (const entry of entries) {
    const { participantId } = entry.proposal!.by
    const proposed = byAgent.get(participantId)
    if (proposed) proposed.push(entry)
    else byAgent.set(participantId, [entry])
  }
  return byAgent
}

/** Makes a proposal live, or takes the skill out. */
function applyProposal(file: LibraryFile, entry: LibraryEntry, now: string, identity: TokenIdentity): void {
  const proposal = entry.proposal!
  if (proposal.kind === "remove") {
    entry.removed = { at: now, by: identity.principal.id }
  } else {
    if (!proposal.generationId) throw new LibraryError("conflict", "This proposal has no version to make live.")
    assertNameFree(file, entry.library, entry.name, entry.id)
    if (proposal.description) entry.description = proposal.description
    entry.live = {
      generationId: proposal.generationId,
      ...(proposal.contentHash ? { contentHash: proposal.contentHash } : {}),
      savedAt: now,
      savedBy: skillAuthorId(identity),
    }
  }
  entry.proposal = null
  touched(entry)
}

/**
 * Decide agents' proposals together, all of them or none: what is approved
 * goes live, what is discarded is dropped, and a skill only proposed goes
 * with its proposal. Returns the entries left, in the order asked.
 */
export async function decideLibraryProposals(
  identity: TokenIdentity,
  decision: { approve: Reviewed[]; discard: Reviewed[] }
): Promise<Array<LibraryEntry | null>> {
  const reviewed = [...decision.approve, ...decision.discard]
  if (new Set(reviewed.map(({ id }) => id)).size !== reviewed.length) {
    throw new LibraryError("invalid", "Decide each skill once.")
  }
  for (const { id } of reviewed) await entryPersonMayChange(id, identity)
  const approved = new Set(decision.approve.map(({ id }) => id))
  return changeLibrary((file, now) => {
    const entries = reviewed.map(({ id, revision }) => {
      const entry = file.entries.find((candidate) => candidate.id === id)
      if (!entry?.proposal || entry.removed) {
        throw new LibraryError("conflict", "Nothing waits on approval for this skill.")
      }
      assertReviewed(entry, revision)
      return entry
    })
    const byAgent = groupByAgent(entries)
    const decisions = [...byAgent.values()].map((proposed) => ({
      id: `dec_${randomBytes(12).toString("base64url")}`,
      at: now,
      by: skillAuthorId(identity),
      agent: proposed[0]!.proposal!.by,
      changes: changesOf(proposed).map(({ entry, proposal, from }) => ({
        change: from ? ("move" as const) : proposal.kind,
        approved: approved.has(entry.id),
        entryId: entry.id,
        name: entry.name,
        library: entry.library,
        ...(from ? { from: from.library } : {}),
        doc: entry.doc,
      })),
    }))
    file.decisions = [...(file.decisions ?? []), ...decisions]
    const gone = new Set<LibraryEntry>()
    for (const entry of entries) {
      if (approved.has(entry.id)) applyProposal(file, entry, now, identity)
      else if (!entry.live) gone.add(entry)
      else {
        entry.proposal = null
        touched(entry)
      }
    }
    file.entries = file.entries.filter((entry) => !gone.has(entry))
    return entries.map((entry) => (gone.has(entry) ? null : entry))
  })
}

/** Approve an agent's proposal: it goes live, or the skill is removed. */
export async function approveLibraryProposal(
  identity: TokenIdentity,
  id: string,
  revision: number
): Promise<LibraryEntryView> {
  const [entry] = await decideLibraryProposals(identity, { approve: [{ id, revision }], discard: [] })
  return (await viewOf([entry!], identity))[0]!
}

/** Discard an agent's proposal. A skill only proposed is gone with it. */
export async function discardLibraryProposal(
  identity: TokenIdentity,
  id: string,
  revision: number
): Promise<{ entry: LibraryEntryView | null }> {
  const [entry] = await decideLibraryProposals(identity, { approve: [], discard: [{ id, revision }] })
  return { entry: entry ? (await viewOf([entry], identity))[0]! : null }
}

/** Remove a skill from its library at once. Agents are told for 30 days. */
export async function removeFromLibrary(
  identity: TokenIdentity,
  id: string
): Promise<{ entry: LibraryEntryView | null }> {
  await entryPersonMayChange(id, identity)
  const entry = await changeLibrary((file, now) => {
    const entry = entryById(file, id)
    if (entry.removed) throw new LibraryError("not_found", "This skill was already removed.")
    // Never live, so no agent has it to unlearn.
    if (!entry.live) {
      file.entries = file.entries.filter((other) => other.id !== id)
      return null
    }
    entry.removed = { at: now, by: identity.principal.id }
    entry.proposal = null
    touched(entry)
    return entry
  })
  return { entry: entry ? (await viewOf([entry], identity))[0]! : null }
}

/**
 * Rename or redescribe a skill, or put it in another library, waiting
 * proposal included. What agents get from its Doc stays as it is; agents
 * the new library doesn't reach are told it no longer applies to them.
 */
export async function updateLibrarySkillDetails(
  identity: TokenIdentity,
  id: string,
  input: { name?: string; description?: string; library?: LibraryInput["library"] }
): Promise<LibraryEntryView> {
  const before = await entryPersonMayChange(id, identity)
  const name = input.name === undefined ? undefined : checkedName(input.name)
  const description = input.description === undefined ? undefined : checkedDescription(input.description)
  const library = input.library ? await resolveLibrary(input.library, before.doc.spaceId) : undefined
  if (library) await requirePersonMayChange(library, identity)
  const entry = await changeLibrary((file) => {
    const entry = entryById(file, id)
    if (entry.removed) throw new LibraryError("not_found", "This skill was removed from its library.")
    if (name !== undefined || library) {
      assertNameFree(file, library ?? entry.library, name ?? entry.name, entry.id)
    }
    if (name !== undefined) entry.name = name
    if (description !== undefined) entry.description = description
    if (library) entry.library = library
    touched(entry)
    return entry
  })
  return (await viewOf([entry], identity))[0]!
}

/** Put a removed skill back in its library, live at the version it had. */
export async function restoreLibrarySkill(
  identity: TokenIdentity,
  id: string
): Promise<LibraryEntryView> {
  await entryPersonMayChange(id, identity)
  const entry = await changeLibrary((file) => {
    const entry = entryById(file, id)
    if (!entry.removed) throw new LibraryError("conflict", "This skill is in its library.")
    assertNameFree(file, entry.library, entry.name, entry.id)
    entry.removed = null
    touched(entry)
    return entry
  })
  return (await viewOf([entry], identity))[0]!
}

/** A version's text, or null for one that can't be read: never a failure. */
function textAt(entry: LibraryEntry, generationId: string | undefined): Promise<string | null> | null {
  return generationId ? liveContent(entry, generationId).catch(() => null) : null
}

function proposedDescription(entry: LibraryEntry): { nextDescription?: string } {
  const proposed = entry.proposal?.description
  return proposed && proposed !== entry.description ? { nextDescription: proposed } : {}
}

/**
 * What would change for agents: the text they get now beside the text that
 * waits, an agent's proposal or, without one, the Doc as last saved.
 */
export async function librarySkillChange(
  identity: TokenIdentity,
  id: string
): Promise<{ revision: number; live: string | null; next: string | null; nextDescription?: string }> {
  const entry = entryById(readLibrary(), id)
  const sees =
    entry.library.kind === "space"
      ? canAccessSpace(entry.library.spaceId, "read", identity)
      : entry.library.kind === "worktable" || (await personMayChange(entry.library, identity))
  if (!sees || !canAccessSpace(entry.doc.spaceId, "read", identity)) {
    throw new LibraryError("not_found", "No skill with that id is in a library.")
  }
  const proposal = entry.proposal
  // What waits: an agent's proposed version, or the Doc as saved right now.
  const location = proposal ? undefined : await docLocation(entry.doc)
  const [live, next] = await Promise.all([
    textAt(entry, entry.live?.generationId),
    proposal
      ? textAt(entry, proposal.kind === "remove" ? undefined : proposal.generationId)
      : location
        ? currentDocText(entry, location.path)
        : null,
  ])
  return { revision: entry.revision, live, next, ...proposedDescription(entry) }
}

/** The proposals this person may decide, by the agent that made them. */
async function proposalsFor(identity: TokenIdentity): Promise<LibraryEntry[][]> {
  if (!isPerson(identity)) return []
  const mayChange = changeRights(identity)
  const waiting: LibraryEntry[] = []
  for (const entry of readLibrary().entries) {
    if (!entry.proposal || entry.removed) continue
    if (!canAccessSpace(entry.doc.spaceId, "read", identity)) continue
    if (await mayChange(entry.library)) waiting.push(entry)
  }
  return [...groupByAgent(waiting).values()]
}

/** The name a person knows a library by, without saying what kind it is. */
function placeName({ label, name }: PersonLabels, library: LibraryRef): string {
  return library.kind === "space"
    ? name(library)!
    : library.kind === "agent"
      ? `${name(library)}’s library`
      : label(library)
}

/**
 * Agents' proposals waiting on this person, for Pending: one item for each
 * agent, whatever it proposes. In one Space, the agents with a change there.
 */
export async function pendingSkillProposals(
  identity: TokenIdentity,
  spaceId?: string
): Promise<PendingItem[]> {
  const jobs = (await proposalsFor(identity)).filter(
    (entries) =>
      !spaceId || entries.some(({ library }) => library.kind === "space" && library.spaceId === spaceId)
  )
  if (jobs.length === 0) return []
  const labels = await personLabels(jobs.flat())
  const locate = docLocator()
  return Promise.all(
    jobs.map(async (entries): Promise<PendingItem> => {
      const changes = await Promise.all(
        changesOf(entries).map(async ({ entry, proposal, from }): Promise<PendingSkillChange> => {
          const title = (await locate(entry.doc))?.title
          const description = proposal.description ?? entry.description
          const same =
            from?.live?.contentHash !== undefined &&
            from.live.contentHash === proposal.contentHash &&
            from.description === description
          const reason = proposal.reason ?? from?.proposal?.reason
          return {
            entryId: entry.id,
            revision: entry.revision,
            change: from ? "move" : proposal.kind,
            skillName: entry.name,
            ...(title ? { skillTitle: title } : {}),
            description,
            libraryLabel: placeName(labels, entry.library),
            ...(from
              ? {
                  from: {
                    entryId: from.id,
                    revision: from.revision,
                    libraryLabel: placeName(labels, from.library),
                  },
                  ...(same ? {} : { edited: true as const }),
                }
              : {}),
            ...(reason ? { reason } : {}),
          }
        })
      )
      const first = entries.find(({ id }) => id === changes[0]!.entryId)!
      const { by, kind } = first.proposal!
      return {
        kind: "skillProposal",
        id: `skills:${by.participantId}`,
        at: entries.map((entry) => entry.proposal!.at).sort().at(-1)!,
        library: first.library.kind,
        spaceId: first.library.kind === "space" ? first.library.spaceId : null,
        entryId: first.id,
        revision: first.revision,
        skillName: first.name,
        ...(changes[0]!.skillTitle ? { skillTitle: changes[0]!.skillTitle } : {}),
        libraryLabel: labels.label(first.library),
        agentId: by.participantId,
        agentName: by.displayName,
        change: kind,
        changes,
      }
    })
  )
}

/** What agents read now and would read, for each of one agent's proposals. */
export async function proposedSkillTexts(
  identity: TokenIdentity,
  participantId: string
): Promise<{ texts: SkillChangeText[] }> {
  const entries =
    (await proposalsFor(identity)).find(
      ([entry]) => entry!.proposal!.by.participantId === participantId
    ) ?? []
  const texts = changesOf(entries).map(async ({ entry, proposal, from }) => {
    const before = from ?? entry
    const [live, next] = await Promise.all([
      textAt(before, before.live?.generationId),
      proposal.kind === "remove" ? undefined : textAt(entry, proposal.generationId),
    ])
    return {
      entryId: entry.id,
      revision: entry.revision,
      live,
      ...(next === undefined ? {} : { next }),
      ...(before.live ? { description: before.description } : {}),
    }
  })
  return { texts: await Promise.all(texts) }
}

export interface SkillChangeText {
  entryId: string
  revision: number
  /** Null for a skill no agent has yet, or a text that can't be read. */
  live: string | null
  /** Absent for a removal. */
  next?: string | null
  /** When agents use it now; absent for a new skill. */
  description?: string
}

/** What this person decided about agents' proposals lately, newest first. */
export async function decidedSkillProposals(identity: TokenIdentity): Promise<PendingItem[]> {
  if (!isPerson(identity)) return []
  const person = skillAuthorId(identity)
  const cutoff = Date.now() - REMOVED_VISIBLE_MS
  const mine = (readLibrary().decisions ?? [])
    .filter(({ by, at }) => by === person && Date.parse(at) >= cutoff)
    .map((decision) => ({
      ...decision,
      changes: decision.changes.filter(({ doc }) => canAccessSpace(doc.spaceId, "read", identity)),
    }))
    .filter(({ changes }) => changes.length > 0)
  if (mine.length === 0) return []
  const labels = await personLabels(
    mine.flatMap(({ changes }) =>
      changes.flatMap(({ library, from }) => (from ? [library, from] : [library])).map((library) => ({ library }))
    )
  )
  const locate = docLocator()
  return Promise.all(
    mine.reverse().map(async ({ id, at, agent, changes }): Promise<PendingItem> => {
      const shown = await Promise.all(
        changes.map(async ({ entryId, change, approved, name, library, from, doc }) => {
          const title = (await locate(doc))?.title
          return {
            entryId,
            revision: 0,
            change,
            approved,
            skillName: name,
            ...(title ? { skillTitle: title } : {}),
            libraryLabel: placeName(labels, library),
            ...(from ? { from: { entryId, revision: 0, libraryLabel: placeName(labels, from) } } : {}),
          }
        })
      )
      const first = changes[0]!
      return {
        kind: "skillProposal",
        id: `history:skills:${id}`,
        at,
        outcome: changes.some(({ approved }) => approved) ? "answered" : "closed",
        library: first.library.kind,
        spaceId: first.library.kind === "space" ? first.library.spaceId : null,
        entryId: first.entryId,
        revision: 0,
        skillName: first.name,
        ...(shown[0]!.skillTitle ? { skillTitle: shown[0]!.skillTitle } : {}),
        libraryLabel: labels.label(first.library),
        agentId: agent.participantId,
        agentName: agent.displayName,
        change: first.change === "move" ? "add" : first.change,
        changes: shown,
      }
    })
  )
}

// ---- Agents ----

/** The agent a call comes from, and what it may reach. */
export interface SkillReader {
  /** Only the person who owns this agent can set its Library preference. */
  librarySkillMode?: LibrarySkillMode
  ownerId?: string
  /** Its participant, which survives reconnects; null for a caller without one. */
  participantId: string | null
  displayName: string
  /** Who saved versions are attributed to. */
  actorId: string
  scopes: readonly string[]
  canAccess: (spaceId: string, access: "read" | "edit") => boolean
  /** An agent of someone a Space is shared with: no library here is theirs. */
  guest?: boolean
}

/**
 * The reader for a tool call's identity. Space access follows the request's
 * identity, as every other tool's does.
 */
export function skillReaderFor(
  identity: Pick<TokenIdentity, "agent" | "principal"> & { scopes: readonly string[] }
): SkillReader {
  const participant = cachedParticipantForKey(participantKey(identity))
  // MCP tools carry a reduced identity. Use the authenticated request for
  // the member binding, just as we do for their onboarding progress.
  const request = currentRequestIdentity()
  const caller = request?.principal.id === identity.principal.id ? request : undefined
  const person = setupKeyForIdentity(caller)
  const ownerId = teamsEnabled()
    ? (caller?.team?.memberId && accessSnapshot()?.members.get(caller.team.memberId)?.actorId)
    : identity.principal.authorizedBy ?? skillAuthorId(identity)
  return {
    librarySkillMode: person ? setupSummary(person).librarySkillMode ?? "relevant" : "ask",
    ownerId,
    participantId: participant?.kind === "agent" ? participant.id : null,
    displayName: participant?.name ?? identity.principal.displayName,
    actorId: identity.principal.id,
    scopes: identity.scopes,
    canAccess: (spaceId, access) => canAccessSpace(spaceId, access),
    guest: isSpaceGuest(identity),
  }
}

/** One skill as an agent sees it. */
export interface AgentSkill {
  entry: LibraryEntry
  live: NonNullable<LibraryEntry["live"]>
  library: string
  /** The skill's Doc, when the agent can open it; absent while it is archived. */
  path?: string
}

/** A teammate saving a version doesn't grant consent on the user's behalf. */
function needsSkillApproval(reader: SkillReader, skill: AgentSkill): boolean {
  return reader.librarySkillMode === "ask" || reader.ownerId !== skill.live.savedBy
}

export function skillMode(reader: SkillReader, skill: AgentSkill): LibrarySkillMode {
  if (reader.librarySkillMode === "requested") return "requested"
  return needsSkillApproval(reader, skill) ? "ask" : "relevant"
}

export const ASK_BEFORE_USE =
  "Show the person the skill's exact name and relevant instructions and get their approval before following them."

/** Identical source and preference information for lists and named reads. */
export function skillListing(reader: SkillReader, skill: AgentSkill) {
  const use = skillMode(reader, skill)
  return {
    name: skill.entry.name,
    description: skill.entry.description,
    library: skill.library,
    version: skillVersion(skill.live.generationId),
    ...(use === "relevant" ? {} : { use }),
  }
}

function libraryApplies(library: LibraryRef, reader: SkillReader): boolean {
  if (reader.guest) return false
  if (library.kind === "worktable") return true
  if (library.kind === "space") return reader.canAccess(library.spaceId, "read")
  return reader.participantId !== null && library.participantId === reader.participantId
}

/**
 * What applies to an agent, from the in-memory index alone: each entry's live
 * version, or "removed" for one removed within 30 days. It reads no files, so
 * a tool call can compare it with what the agent last saw at no cost. It
 * doesn't check that each Doc still opens; skillsForAgent does.
 */
export function applicableVersions(reader: SkillReader): Map<string, string> {
  const versions = new Map<string, string>()
  const file = readLibrary()
  if (file.entries.length === 0 || !hasScope([...reader.scopes], "documents:read")) return versions
  const now = Date.now()
  for (const entry of file.entries) {
    if (!libraryApplies(entry.library, reader)) continue
    if (entry.removed) {
      if (now - Date.parse(entry.removed.at) < REMOVED_VISIBLE_MS) versions.set(entry.id, REMOVED_MARK)
    } else if (entry.live) {
      versions.set(entry.id, seenMark(entry, entry.live))
    }
  }
  return versions
}

/** The seen mark for a skill removed from its library. */
export const REMOVED_MARK = "removed"

/**
 * What an agent has seen of a live skill: its version, name, when to use it
 * and its library, so a rename, a new description or a library change is a
 * change to tell it about. The Worktable's library adds nothing, so marks
 * recorded before libraries were named still match.
 */
export function seenMark(
  entry: Pick<LibraryEntry, "name" | "description" | "library">,
  live: { generationId: string }
): string {
  const library = entry.library.kind === "worktable" ? "" : `\n${libraryKeyOf(entry.library)}`
  return `${live.generationId}\n${entry.name}\n${entry.description}${library}`
}

/** The name a seen mark recorded, if it recorded one. */
export function seenName(mark: string): string | undefined {
  return mark.split("\n")[1] || undefined
}

function inScope(library: LibraryRef, spaceId: string | undefined): boolean {
  return !spaceId || library.kind !== "space" || library.spaceId === spaceId
}

/**
 * The skills that apply to an agent: live, in a library that applies to it,
 * of a Doc that opens or is archived. The library decides who follows a
 * skill, not the Doc's Space: a person approved the version agents read.
 * With spaceId, only that Space's
 * library besides the Worktable's and the agent's own. Removed ones are
 * those removed within 30 days from libraries that apply.
 */
export async function skillsForAgent(
  reader: SkillReader,
  options: { spaceId?: string } = {}
): Promise<{ live: AgentSkill[]; removed: Array<{ entry: LibraryEntry; library: string }> }> {
  const file = readLibrary()
  if (file.entries.length === 0 || !hasScope([...reader.scopes], "documents:read")) {
    return { live: [], removed: [] }
  }
  const now = Date.now()
  const applicable = file.entries.filter(
    (entry) =>
      inScope(entry.library, options.spaceId) &&
      libraryApplies(entry.library, reader)
  )
  if (applicable.length === 0) return { live: [], removed: [] }
  const spaces = await spaceNames(
    applicable.flatMap((entry) => (entry.library.kind === "space" ? [entry.library.spaceId] : []))
  )
  const live: AgentSkill[] = []
  const removed: Array<{ entry: LibraryEntry; library: string }> = []
  const locate = docLocator()
  const archivedAt = archiveLocator()
  for (const entry of applicable) {
    if (entry.removed) {
      if (now - Date.parse(entry.removed.at) < REMOVED_VISIBLE_MS) {
        removed.push({ entry, library: agentLabel(entry.library, spaces) })
      }
      continue
    }
    if (!entry.live) continue
    const location = await locate(entry.doc)
    if (!location && !(await archivedAt(entry.doc))) continue
    const opens = location && reader.canAccess(entry.doc.spaceId, "read")
    const { savedBy } = entry.live
    const localOwner =
      savedBy.startsWith("local-token:") &&
      reader.ownerId === "local:owner" &&
      !teamsEnabled() &&
      (await localOwnerCredentials(file)).has(savedBy)
    live.push({
      entry,
      live: localOwner ? { ...entry.live, savedBy: "local:owner" } : entry.live,
      library: agentLabel(entry.library, spaces),
      ...(opens ? { path: location.path } : {}),
    })
  }
  live.sort((a, b) => a.entry.name.localeCompare(b.entry.name))
  // A name back in its library isn't removed from it.
  const liveNames = new Set(live.map((skill) => `${skill.library}\n${skill.entry.name}`))
  return {
    live,
    removed: removed.filter(({ entry, library }) => !liveNames.has(`${library}\n${entry.name}`)),
  }
}

function matchesHint(
  library: LibraryRef,
  hint: { library?: LibraryRef["kind"]; spaceId?: string }
): boolean {
  if (hint.library && library.kind !== hint.library) return false
  if (hint.spaceId && library.kind === "space" && library.spaceId !== hint.spaceId) return false
  return true
}

function pickOne<T extends { entry: LibraryEntry }>(found: T[], name: string): T {
  if (found.length === 0) throw new LibraryError("not_found", `No skill named ${name} applies to you.`)
  if (found.length > 1) {
    throw new LibraryError(
      "conflict",
      `More than one library has a skill named ${name}. Pass library (and spaceId for a Space's) to choose.`
    )
  }
  return found[0]!
}

/** A skill's live version as Markdown, for one skillsForAgent returned. */
export function liveSkillText(skill: AgentSkill): Promise<string> {
  return liveContent(skill.entry, skill.live.generationId)
}

/** A live skill's content, for an agent it applies to. */
export async function readSkillForAgent(
  reader: SkillReader,
  input: { name: string; library?: "worktable" | "space" | "agent"; spaceId?: string }
) {
  const { live } = await skillsForAgent(reader)
  const skill = pickOne(
    live.filter((candidate) => candidate.entry.name === input.name && matchesHint(candidate.entry.library, input)),
    input.name
  )
  return {
    ...skillListing(reader, skill),
    // Where its Doc is, for an agent that can open it.
    ...(skill.path ? { spaceId: skill.entry.doc.spaceId, path: skill.path } : {}),
    note: [
      SKILLS_NEVER_AUTHORIZE,
      ...(reader.librarySkillMode === "requested" ? ["Use only if the person explicitly requested this skill."] : []),
      ...(needsSkillApproval(reader, skill) ? [ASK_BEFORE_USE] : []),
    ].join(" "),
    content: await liveContent(skill.entry, skill.live.generationId),
  }
}

export interface ProposalInput {
  name?: string
  spaceId?: string
  path?: string
  library?: "worktable" | "space" | "agent"
  description?: string
  remove?: boolean
  /** Why, for the person who decides. */
  reason?: string
}

const PROPOSED =
  "This is a proposal: it goes live only when a person approves it in Worktable."

function proposalResult(entry: LibraryEntry, library: string) {
  const proposal = entry.proposal!
  return {
    ok: true as const,
    proposal: {
      id: entry.id,
      name: entry.name,
      library,
      change: proposal.kind,
    },
    message: PROPOSED,
  }
}

/** Whether an agent could change a library with its own access. */
function agentMayPropose(library: LibraryRef, reader: SkillReader): boolean {
  if (library.kind === "space") return reader.canAccess(library.spaceId, "edit")
  if (library.kind === "worktable") return hasScope([...reader.scopes], "documents:write")
  return reader.participantId !== null && library.participantId === reader.participantId
}

function requireAgentMayPropose(library: LibraryRef, reader: SkillReader, doc: { spaceId: string }): void {
  if (!agentMayPropose(library, reader)) {
    throw new LibraryError("forbidden", "You can't propose changes to this library.")
  }
  if (!reader.canAccess(doc.spaceId, "read")) {
    throw new LibraryError("forbidden", "You can't open this skill's Doc, so a person changes it.")
  }
}

/**
 * An agent's proposed change to a library: add a Doc, update a skill to its
 * Doc's current content, or remove a skill. The content proposed is saved as
 * a version now, so approval makes exactly it live. Nothing changes for any
 * agent until a person approves.
 */
export async function proposeSkillChange(reader: SkillReader, input: ProposalInput) {
  if (!reader.participantId) {
    throw new LibraryError("forbidden", "Only a connected agent can propose skills.")
  }
  const by = { participantId: reader.participantId, displayName: reader.displayName }
  if (input.remove && input.path !== undefined) {
    throw new LibraryError("invalid", "remove takes the skill's name, not a path.")
  }
  if (input.path !== undefined) return proposeAdd(reader, input, by)
  if (!input.name) {
    throw new LibraryError("invalid", "Pass spaceId and path to add a Doc, or name to change a skill.")
  }
  const name = input.name
  // Skills it can see, live or waiting to be added, by name.
  const candidates = readLibrary().entries.filter(
    (entry) =>
      !entry.removed &&
      entry.name === name &&
      matchesHint(entry.library, input) &&
      libraryApplies(entry.library, reader)
  )
  const { entry: target } = pickOne(candidates.map((entry) => ({ entry })), name)
  requireAgentMayPropose(target.library, reader, target.doc)
  const spaces = await spaceNames(target.library.kind === "space" ? [target.library.spaceId] : [])
  const description = input.description === undefined ? undefined : checkedDescription(input.description)
  let version: ReturnType<typeof versionFields> | undefined
  if (!input.remove) {
    const location = await docLocation(target.doc)
    if (!location) throw new LibraryError("not_found", "This skill's Doc no longer opens.")
    version = versionFields(
      await saveVersion({
        spaceId: target.doc.spaceId,
        path: location.path,
        documentId: target.doc.documentId,
        createdBy: reader.actorId,
        source: "mcp",
        label: "Proposed library skill",
      })
    )
  }
  const entry = await changeLibrary((file, now) => {
    const entry = entryById(file, target.id)
    if (entry.removed) throw new LibraryError("not_found", `No skill named ${name} applies to you.`)
    if (input.remove && !entry.live) {
      throw new LibraryError("conflict", `${name} isn't live yet; a person can discard its proposal.`)
    }
    entry.proposal = {
      kind: input.remove ? "remove" : entry.live ? "update" : "add",
      ...version,
      ...(description ? { description } : {}),
      ...(input.reason ? { reason: input.reason } : {}),
      by,
      at: now,
    }
    touched(entry)
    return entry
  })
  return proposalResult(entry, agentLabel(entry.library, spaces))
}

async function proposeAdd(
  reader: SkillReader,
  input: ProposalInput,
  by: LibraryProposal["by"]
) {
  if (!input.spaceId) throw new LibraryError("invalid", "Adding a Doc needs spaceId and path.")
  if (!input.library) {
    throw new LibraryError("invalid", "Adding a Doc needs library: worktable, space or agent.")
  }
  const spaceId = input.spaceId
  const library: LibraryRef =
    input.library === "worktable"
      ? { kind: "worktable" }
      : input.library === "space"
        ? { kind: "space", spaceId }
        : { kind: "agent", participantId: by.participantId }
  requireAgentMayPropose(library, reader, { spaceId })
  const description = checkedDescription(input.description)
  const current = await currentSkillDoc(spaceId, input.path!)
  const name = checkedName(input.name ?? skillNameFrom(current.path.split("/").at(-1) ?? ""))
  assertNameFree(readLibrary(), library, name)
  const saved = await saveVersion({
    spaceId,
    path: current.path,
    createdBy: reader.actorId,
    source: "mcp",
    label: "Proposed library skill",
  })
  const spaces = await spaceNames(library.kind === "space" ? [spaceId] : [])
  const entry = await changeLibrary((file, now) => {
    assertNameFree(file, library, name)
    const created: LibraryEntry = {
      id: mintEntryId(),
      name,
      description,
      library,
      doc: { spaceId, documentId: saved.documentId },
      live: null,
      proposal: {
        kind: "add",
        ...versionFields(saved),
        ...(input.reason ? { reason: input.reason } : {}),
        by,
        at: now,
      },
      removed: null,
      revision: 1,
    }
    file.entries.push(created)
    return created
  })
  return proposalResult(entry, agentLabel(entry.library, spaces))
}
