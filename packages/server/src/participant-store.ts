import { createHash, randomBytes } from "node:crypto"
import { readFileSync } from "node:fs"
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import type { ParticipantKind, ParticipantRef } from "@worktable/types"
import {
  defaultAgentNameForLabel,
  ParticipantRefSchema,
} from "@worktable/types"
import { ensureAppDir, getAppDir } from "./app-storage.ts"
import { withCrossProcessLock } from "./cross-process-lock.ts"
import { listSpaces } from "./store.ts"
import { renameThreadMember, scanAllThreadDigests } from "./thread-store.ts"
import {
  listTokens,
  type RequestPrincipal,
  type TokenIdentity,
} from "./token-store.ts"
import { getWorkspaceRoot, workspaceCacheKey } from "./workspace.ts"
import { notifyWorkspaceChange } from "./workspace-events.ts"
import { logError } from "./debug-log.ts"
import { movedAgentKey } from "./local-agent-spaces.ts"
import {
  guestAgentKey,
  guestById,
  guestIdOfKey,
  isGuestAgentKey,
} from "./space-share-store.ts"

interface ParticipantBinding {
  key: string
  participant: ParticipantRef
  defaultSpaceId?: string
  /** Location-aware delivery protocol supported by this participant adapter. */
  threadLocationVersion?: 2
  createdAt: string
  updatedAt: string
}

interface ParticipantBindingsFile {
  type: "worktable.participant-bindings"
  version: 1
  bindings: ParticipantBinding[]
}

export interface ResolveParticipantOptions {
  /** Renames the participant if it already exists. */
  name?: string
  /** Names the participant only if it does not exist yet. */
  initialName?: string
  /** Pass null when a connection explicitly removes its saved default Space. */
  defaultSpaceId?: string | null
  threadLocationVersion?: 2
}

let mutationQueue: Promise<unknown> = Promise.resolve()
let tmpCounter = 0

function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const locked = () =>
    withCrossProcessLock(
      `${bindingsPath()}.lock`,
      { label: "Participant bindings" },
      fn
    )
  const next = mutationQueue.then(locked, locked)
  mutationQueue = next.catch(() => undefined)
  return next
}

function bindingsPath(appDir = ensureAppDir()): string {
  return join(appDir, "participants", `${workspaceCacheKey()}.json`)
}

async function loadBindings(): Promise<ParticipantBindingsFile> {
  try {
    const parsed = JSON.parse(await readFile(bindingsPath(), "utf8")) as unknown
    if (
      !parsed ||
      typeof parsed !== "object" ||
      (parsed as { type?: unknown }).type !==
        "worktable.participant-bindings" ||
      (parsed as { version?: unknown }).version !== 1 ||
      !Array.isArray((parsed as { bindings?: unknown }).bindings)
    ) {
      throw new Error("Invalid participant bindings file")
    }
    const bindings = (parsed as ParticipantBindingsFile).bindings.filter(
      (binding) =>
        typeof binding.key === "string" &&
        ParticipantRefSchema.safeParse(binding.participant).success
    )
    return {
      type: "worktable.participant-bindings",
      version: 1,
      bindings,
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return {
        type: "worktable.participant-bindings",
        version: 1,
        bindings: [],
      }
    }
    throw error
  }
}

async function saveBindings(file: ParticipantBindingsFile): Promise<void> {
  const path = bindingsPath()
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const tmp = `${path}.tmp-${process.pid}-${tmpCounter++}`
  await writeFile(tmp, `${JSON.stringify(file, null, 2)}\n`, "utf8")
  await chmod(tmp, 0o600)
  await rename(tmp, path)
  namesCache = null
}

async function notifyParticipantsChanged(): Promise<void> {
  notifyWorkspaceChange({ type: "participants" })
  for (const space of await listSpaces()) {
    notifyWorkspaceChange({ type: "participants", spaceId: space.id })
  }
}

export function participantKey(
  identity: Pick<TokenIdentity, "agent" | "principal">
): string {
  if (identity.principal.participantKey) return identity.principal.participantKey
  return identity.agent
    ? `agent:${identity.agent}`
    : `principal:${identity.principal.id}`
}

export function connectionIdForIdentity(
  identity: Pick<TokenIdentity, "agent" | "principal">
): string {
  return `con_${createHash("sha256")
    .update(participantKey(identity))
    .digest("base64url")}`
}

/** What ties a portable thread member to the identity that acts as it. */
export function participantIdentityFingerprint(
  identity: Pick<TokenIdentity, "agent" | "principal">
): string {
  return `pid_${createHash("sha256")
    .update(participantKey(identity))
    .digest("base64url")}`
}

function legacyManagedBinding(
  file: ParticipantBindingsFile,
  key: string
): ParticipantBinding | undefined {
  if (!key.startsWith("agent:managed:")) return undefined
  return file.bindings.find((binding) => binding.key === "agent:managed")
}

function localCredentialAgentForBinding(key: string): string | undefined {
  if (!key.startsWith("agent:")) return undefined
  return key.slice("agent:".length)
}

function localCredentialPrincipalForBinding(key: string): string | undefined {
  const prefix = "principal:local-token:"
  return key.startsWith(prefix) ? key.slice("principal:".length) : undefined
}

function kindForPrincipal(principal: RequestPrincipal): ParticipantKind {
  return principal.type
}

function createParticipant(
  identity: Pick<TokenIdentity, "agent" | "principal">,
  name?: string
): ParticipantRef {
  return {
    id: `ptc_${randomBytes(16).toString("base64url")}`,
    kind: kindForPrincipal(identity.principal),
    name:
      name?.trim() ||
      (identity.principal.participantKey ? identity.principal.displayName : defaultAgentNameForLabel(identity.agent)) ||
      identity.principal.displayName,
    identityFingerprint: participantIdentityFingerprint(identity),
  }
}

async function recoverPortableParticipant(
  identity: Pick<TokenIdentity, "agent" | "principal">,
  options: ResolveParticipantOptions
): Promise<ParticipantRef | undefined> {
  const fingerprint = participantIdentityFingerprint(identity)
  const matches = new Map<string, ParticipantRef>()
  const scan = await scanAllThreadDigests()
  if (!scan.complete) {
    throw new ThreadParticipantError(
      "THREAD_STORE_INCOMPLETE",
      "Participant recovery is temporarily unavailable while a portable thread file is unreadable"
    )
  }
  for (const { summary } of scan.threads) {
    for (const member of summary.members) {
      if (member.identityFingerprint === fingerprint) {
        matches.set(member.id, member)
      }
    }
  }
  if (matches.size > 1) {
    throw new ThreadParticipantError(
      "AMBIGUOUS_PARTICIPANT",
      "The authenticated identity maps to more than one portable participant"
    )
  }
  const recovered = matches.values().next().value as ParticipantRef | undefined
  const name = options.name?.trim()
  return recovered ? { ...recovered, ...(name ? { name } : {}) } : undefined
}

/**
 * The identity's existing binding when resolving it would change nothing, so
 * the lookup needs no lock: bindings are replaced atomically, and every
 * change goes through the locked path below.
 */
function unchangedBinding(
  file: ParticipantBindingsFile,
  identity: Pick<TokenIdentity, "agent" | "principal">,
  options: ResolveParticipantOptions
): ParticipantBinding | undefined {
  // A rename also brings the participant's threads in line.
  if (options.name?.trim()) return undefined
  const key = participantKey(identity)
  const existing = file.bindings.find((binding) => binding.key === key)
  if (
    !existing ||
    existing.participant.identityFingerprint !==
      participantIdentityFingerprint(identity)
  ) {
    return undefined
  }
  const nextDefault =
    options.defaultSpaceId === null
      ? undefined
      : (options.defaultSpaceId ?? existing.defaultSpaceId)
  const nextThreadLocationVersion =
    options.threadLocationVersion ?? existing.threadLocationVersion
  return nextDefault === existing.defaultSpaceId &&
    nextThreadLocationVersion === existing.threadLocationVersion
    ? existing
    : undefined
}

/**
 * The member each credential resolved to in this process. Comments name
 * their author by credential; this finds the member behind an agent's.
 */
const participantByPrincipal = new Map<string, string>()

/** The member an agent's credential last resolved to, if it has since start. */
export function participantForPrincipal(principalId: string): string | undefined {
  return participantByPrincipal.get(principalId)
}

export async function resolveParticipant(
  identity: Pick<TokenIdentity, "agent" | "principal">,
  options: ResolveParticipantOptions = {}
): Promise<{
  participant: ParticipantRef
  defaultSpaceId?: string
  threadLocationVersion?: 2
}> {
  const resolved = await resolveParticipantBinding(identity, options)
  participantByPrincipal.set(identity.principal.id, resolved.participant.id)
  return resolved
}

async function resolveParticipantBinding(
  identity: Pick<TokenIdentity, "agent" | "principal">,
  options: ResolveParticipantOptions
): Promise<{
  participant: ParticipantRef
  defaultSpaceId?: string
  threadLocationVersion?: 2
}> {
  const unchanged = unchangedBinding(await loadBindings(), identity, options)
  if (unchanged) {
    return {
      participant: unchanged.participant,
      defaultSpaceId: unchanged.defaultSpaceId,
      threadLocationVersion: unchanged.threadLocationVersion,
    }
  }
  let renamed: ParticipantRef | undefined
  const resolved = await serialized(async () => {
    const file = await loadBindings()
    const key = participantKey(identity)
    const exact = file.bindings.find((binding) => binding.key === key)
    const existing = exact ?? legacyManagedBinding(file, key)
    const now = new Date().toISOString()
    if (existing) {
      const identityFingerprint = participantIdentityFingerprint(identity)
      const nextName =
        options.name?.trim() ||
        (!exact && key.startsWith("agent:managed:")
          ? identity.principal.displayName
          : undefined)
      const nextDefault =
        options.defaultSpaceId === null
          ? undefined
          : (options.defaultSpaceId ?? existing.defaultSpaceId)
      const nextThreadLocationVersion =
        options.threadLocationVersion ?? existing.threadLocationVersion
      if (
        existing.key !== key ||
        existing.participant.identityFingerprint !== identityFingerprint ||
        (nextName && nextName !== existing.participant.name) ||
        nextDefault !== existing.defaultSpaceId ||
        nextThreadLocationVersion !== existing.threadLocationVersion
      ) {
        existing.key = key
        existing.participant = {
          ...existing.participant,
          identityFingerprint,
          ...(nextName ? { name: nextName } : {}),
        }
        existing.defaultSpaceId = nextDefault
        existing.threadLocationVersion = nextThreadLocationVersion
        existing.updatedAt = now
        await saveBindings(file)
        await notifyParticipantsChanged()
      }
      // An explicit name also brings threads in line when the binding
      // already has it, so a rename interrupted before its threads finished
      // completes when it is repeated.
      if (options.name?.trim()) renamed = existing.participant
      return {
        participant: existing.participant,
        defaultSpaceId: existing.defaultSpaceId,
        threadLocationVersion: existing.threadLocationVersion,
      }
    }

    const recovered = await recoverPortableParticipant(identity, options)
    const participant =
      recovered ??
      createParticipant(identity, options.name ?? options.initialName)
    if (recovered && options.name?.trim()) renamed = recovered
    file.bindings.push({
      key,
      participant,
      ...(options.defaultSpaceId
        ? { defaultSpaceId: options.defaultSpaceId }
        : {}),
      threadLocationVersion: options.threadLocationVersion,
      createdAt: now,
      updatedAt: now,
    })
    await saveBindings(file)
    await notifyParticipantsChanged()
    return {
      participant,
      ...(options.defaultSpaceId
        ? { defaultSpaceId: options.defaultSpaceId }
        : {}),
      threadLocationVersion: options.threadLocationVersion,
    }
  })
  // Outside the binding lock: threads take their own locks.
  // The rename is made. Threads following it is best effort: a failure here
  // is retried by the next rename, and must not report the rename failed.
  if (renamed) {
    await reconcileThreadNames(renamed.id).catch((error: unknown) => {
      console.error("Could not update thread names after a rename", logError(error))
    })
  }
  return resolved
}

const reconciling = new Map<string, Promise<void>>()

/**
 * Bring a participant's threads in line with its current name. Runs for one
 * participant at a time, each run reading the name then, so overlapping
 * renames finish on the latest one.
 */
function reconcileThreadNames(participantId: string): Promise<void> {
  const run = async () => {
    const binding = (await loadBindings()).bindings.find(
      (candidate) => candidate.participant.id === participantId
    )
    if (binding) {
      await renameThreadMember(participantId, binding.participant.name)
    }
  }
  const next = (reconciling.get(participantId) ?? Promise.resolve()).then(
    run,
    run
  )
  const settled = next.catch(() => undefined)
  reconciling.set(participantId, settled)
  void settled.then(() => {
    if (reconciling.get(participantId) === settled) {
      reconciling.delete(participantId)
    }
  })
  return next
}

// This server writes the bindings it cares about here, so they are read
// once and refreshed by its own saves; summaries carried by every page then
// cost no file I/O. A binding another process adds shows after a restart.
let namesCache: { path: string; names: Map<string, ParticipantRef> } | null = null

/** Each identity's participant, without reading the file again. */
export function cachedParticipants(): ReadonlyMap<string, ParticipantRef> {
  // Reading creates nothing, so it costs no directory check.
  const path = bindingsPath(getAppDir())
  if (namesCache?.path !== path) {
    const names = new Map<string, ParticipantRef>()
    try {
      const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<ParticipantBindingsFile>
      for (const binding of Array.isArray(parsed.bindings) ? parsed.bindings : []) {
        if (typeof binding?.key === "string" && ParticipantRefSchema.safeParse(binding.participant).success) {
          names.set(binding.key, binding.participant)
        }
      }
    } catch {
      // Missing or unreadable: no participants yet.
    }
    namesCache = { path, names }
  }
  return namesCache.names
}

export const OWNER_PARTICIPANT_KEY = "principal:local:owner"

/**
 * The guest of a shared Space a participant is or works for; null for the
 * Worktable's owner and their agents. Comments name their writer by
 * credential, which does as well with the Space they are in.
 */
export function guestOfParticipant(
  id: string,
  spaceId?: string
): string | null {
  for (const [key, participant] of cachedParticipants())
    if (participant.id === id) return guestIdOfKey(key)
  const writer = spaceId ? guestKeyOfCredential(id, spaceId) : null
  return writer === null ? null : guestIdOfKey(writer)
}

/**
 * The key of the guest, or of the guest's agent, that a credential is for in
 * a Space. An agent has one credential and a key in each Space it is in.
 */
export function guestKeyOfCredential(
  id: string,
  spaceId: string
): string | null {
  const person = `principal:${id}`
  if (guestIdOfKey(person) !== null) return person
  for (const key of cachedParticipants().keys()) {
    const guest = isGuestAgentKey(key) ? guestIdOfKey(key) : null
    if (
      guest !== null &&
      guestById(guest)?.spaceId === spaceId &&
      key === guestAgentKey(guest, id)
    )
      return key
  }
  return null
}

/** A participant, for summaries that ride along with every page. */
export function cachedParticipantForKey(key: string): ParticipantRef | null {
  return cachedParticipants().get(key) ?? null
}

/**
 * An agent working in Worktable can be sent comments and messages: give it a
 * participant the first time it acts. After that this is a cached lookup.
 */
export async function ensureParticipant(
  identity: Pick<TokenIdentity, "agent" | "principal">
): Promise<void> {
  if (cachedParticipantForKey(participantKey(identity))) return
  await resolveParticipant(identity).catch((error: unknown) => {
    console.error("[participants] could not record an agent:", logError(error))
  })
}

/** Each identity's current participant, keyed like `participantKey`. */
export async function participantsByKey(): Promise<
  Map<string, ParticipantRef>
> {
  const file = await loadBindings()
  return new Map(
    file.bindings.map((binding) => [binding.key, binding.participant])
  )
}

export async function listParticipantBindings(): Promise<
  Array<{
    participant: ParticipantRef
    defaultSpaceId?: string
    threadLocationVersion?: 2
  }>
> {
  const file = await loadBindings()
  const tokens = await listTokens()
  const workspace = getWorkspaceRoot()
  const localAgentCredentials = new Map<string, boolean>()
  const localPrincipalCredentials = new Map<string, boolean>()
  for (const token of tokens) {
    if (token.workspace !== workspace) continue
    localPrincipalCredentials.set(
      token.principal.id,
      (localPrincipalCredentials.get(token.principal.id) ?? false) ||
        !token.revokedAt
    )
    if (token.agent) {
      localAgentCredentials.set(
        token.agent,
        (localAgentCredentials.get(token.agent) ?? false) || !token.revokedAt
      )
    }
  }
  return file.bindings
    .filter((binding) => {
      // It works through Cloud now, as the same participant.
      if (movedAgentKey(binding.key)) return true
      const credentialAgent = localCredentialAgentForBinding(binding.key)
      if (credentialAgent) {
        const credentialActive = localAgentCredentials.get(credentialAgent)
        // An absent entry is an externally authenticated identity. Local agents
        // with known credentials remain discoverable only while one is active.
        return credentialActive ?? true
      }
      const credentialPrincipal = localCredentialPrincipalForBinding(
        binding.key
      )
      if (!credentialPrincipal) return true
      return localPrincipalCredentials.get(credentialPrincipal) ?? false
    })
    .map(({ participant, defaultSpaceId, threadLocationVersion }) => ({
      participant,
      ...(defaultSpaceId ? { defaultSpaceId } : {}),
      ...(threadLocationVersion ? { threadLocationVersion } : {}),
    }))
}

export async function findParticipant(
  value: string
): Promise<ParticipantRef | null> {
  const needle = value.trim().toLocaleLowerCase()
  const participants = (await listParticipantBindings()).map(
    (binding) => binding.participant
  )
  // Threads name a participant's own identity beside it, and agents pass either.
  const id = value.replace(/^idt_/, "ptc_")
  const byId = participants.find((participant) => participant.id === id)
  if (byId) return byId
  const byName = participants.filter(
    (participant) => participant.name.toLocaleLowerCase() === needle
  )
  if (byName.length > 1) {
    throw new ThreadParticipantError(
      "AMBIGUOUS_PARTICIPANT",
      `More than one participant is named "${value}"; use a participant ID`
    )
  }
  return byName[0] ?? null
}

export class ThreadParticipantError extends Error {
  readonly code:
    | "PARTICIPANT_NOT_FOUND"
    | "AMBIGUOUS_PARTICIPANT"
    | "THREAD_STORE_INCOMPLETE"

  constructor(
    code:
      | "PARTICIPANT_NOT_FOUND"
      | "AMBIGUOUS_PARTICIPANT"
      | "THREAD_STORE_INCOMPLETE",
    message: string
  ) {
    super(message)
    this.name = "ThreadParticipantError"
    this.code = code
  }
}

export async function requireParticipant(
  value: string
): Promise<ParticipantRef> {
  const participant = await findParticipant(value)
  if (!participant) {
    throw new ThreadParticipantError(
      "PARTICIPANT_NOT_FOUND",
      `Participant not found: ${value}`
    )
  }
  return participant
}
