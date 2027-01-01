import {
  cloudAccountStatus,
  cloudAgentMove,
  cloudAppIntent,
  cloudLinkRequest,
  linkedCloudOrigin,
} from "./cloud-account.ts"
import { profileWithin, worktableProfile } from "./cloud-routed.ts"
import { createHash, randomBytes, randomUUID } from "node:crypto"
import { rmSync } from "node:fs"
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { hostname } from "node:os"
import { z } from "zod"
import {
  HOSTED_OAUTH_SCOPES,
  LINKED_CAPABILITIES,
  LINKED_WORKTABLE_ID,
  linkedWorktableIdFor,
  LinkedHostReply,
  LINKED_PROFILE_MAX_BYTES,
  GROK_LINKED_EMAIL_WAKE_PATH,
  SPACE_NOTICES_PATH,
  AppChoices,
  type AppFamily,
  type GrokEmailWake,
  type SpaceNotice,
} from "@worktable/hosted-contract"
import { ensureAppDir } from "./app-storage.ts"
import {
  ensureWorkspaceManifest,
  getWorkspaceRoot,
  workspaceCacheKey,
} from "./workspace.ts"
import { getWorkspaceCollaborationEpoch } from "./collaboration-epoch.ts"
import {
  listedWorkspaceMark,
  listedWorkspaceMarkKey,
} from "./workspace-logo.ts"
import { withCrossProcessLock } from "./cross-process-lock.ts"
import { createLinkedIngress } from "./linked-ingress.ts"
import { linkedConnectorBinary } from "./linked-connector.ts"
import { setLinkedSharing, setLinkedSpaceGuests } from "./linked-sharing.ts"
import { takeGuestsLeft } from "./space-guests.ts"
import { teamsEnabled } from "./team-database.ts"
import { invalidateAllDocumentShares } from "./share-store.ts"
import { revokeAllLinks } from "./share-links-lifecycle.ts"
import { forgetLinkedApps } from "./agent-connection-store.ts"
import { logError } from "./debug-log.ts"
import { isHosted } from "./hosted.ts"
import { mcpModernEraOverLink } from "./mcp/surface.ts"
import {
  localServiceOrigin,
  resolveConfiguredWorkspaceOrigin,
} from "./workspace-origin.ts"
import { currentTeamWorktable, requireTeamDatabase } from "./team-database.ts"
import { cloudAgentListHeartbeat } from "./cloud-agent-list.ts"
import {
  currentRequestIdentity,
  requireTeamHuman,
  TeamAccessError,
} from "./team-policy.ts"

const StoredLink = z
  .object({
    version: z.literal(1),
    cloudOrigin: z.string().url(),
    controlSecret: z.string().regex(/^[a-f0-9]{64}$/),
    workspaceEpoch: z.string(),
    label: z.string(),
    bootSequence: z.number().int().nonnegative(),
    disabled: z.boolean(),
    billingWorkspaceId: z.string().optional(),
    teamAuthorizationRequired: z.boolean().optional(),
  })
  .strict()
type StoredLink = z.infer<typeof StoredLink>
export type LinkedStatus = {
  state:
    | "unlinked"
    | "awaiting_approval"
    | "connecting"
    | "online"
    | "offline"
    | "locked"
    | "paused"
    | "revoked"
    | "unlinking"
    | "error"
  cloudOrigin: string
  enabled: boolean | null
  mcpUrl?: string
  /** This device's id on Cloud, once Cloud has named it. */
  destinationId?: string
  label?: string
  billingWorkspaceId?: string
  teamAuthorizationRequired?: boolean
}
let status: LinkedStatus = {
  state: "connecting",
  enabled: null,
  cloudOrigin: "https://app.worktable.cloud",
}
let stopRuntime: (() => Promise<void>) | null = null
let actions: Promise<unknown> = Promise.resolve()
let running = false

function path() {
  return join(ensureAppDir(), "linked", `${workspaceCacheKey()}.json`)
}
async function readLink(file: string): Promise<StoredLink | null> {
  try {
    return StoredLink.parse(JSON.parse(await readFile(file, "utf8")))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
    throw error
  }
}
async function saveLink(file: string, link: StoredLink) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, JSON.stringify(link), {
      mode: 0o600,
      flag: "wx",
    })
    await rename(temporary, file)
  } finally {
    await rm(temporary, { force: true })
  }
}
/**
 * The Cloud account that turned Link on, so Settings can name it once that
 * account signs out or another signs in. It sits beside the link file, which
 * older versions read strictly.
 */
const LinkOwner = z.object({
  id: z.string().min(1),
  email: z.string().optional(),
  name: z.string().optional(),
})
export type LinkOwner = z.infer<typeof LinkOwner>
const ownerPath = (file: string) => file.replace(/\.json$/, ".owner.json")
export async function linkOwner(): Promise<LinkOwner | null> {
  try {
    return LinkOwner.parse(
      JSON.parse(await readFile(ownerPath(path()), "utf8"))
    )
  } catch {
    return null
  }
}
async function saveLinkOwner(file: string, owner: LinkOwner | null) {
  if (!owner) return rm(ownerPath(file), { force: true })
  const temporary = `${ownerPath(file)}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, JSON.stringify(owner), {
      mode: 0o600,
      flag: "wx",
    })
    await rename(temporary, ownerPath(file))
  } finally {
    await rm(temporary, { force: true })
  }
}
const cloudOrigin = linkedCloudOrigin
/**
 * Where the owner opens this Worktable, for Cloud to link to: the Workspace
 * URL when one is set, else this host's local address.
 */
export function linkedOpenUrl(): { openUrl?: string } {
  const configured = resolveConfiguredWorkspaceOrigin()
  const openUrl =
    configured && configured.originSource !== "resource"
      ? configured.origin
      : localServiceOrigin()
  return openUrl.length <= 2048 ? { openUrl } : {}
}

export function linkedStatus(): LinkedStatus {
  return { ...status }
}

/**
 * Where the owner manages the apps that reach this Worktable through Link:
 * the device's AI connections on Cloud, or its devices until Cloud names it.
 */
export function linkedManagementUrl(): string {
  return status.destinationId
    ? `${status.cloudOrigin}/linked/agents?destinationId=${status.destinationId}`
    : `${status.cloudOrigin}/linked`
}

/**
 * The person turned on Link from a chat app's setup steps here, so Cloud
 * sends that app here: the ones they already connected and the next new
 * one. One best-effort attempt per action; a Cloud without it answers 404,
 * which changes nothing. A team Worktable's apps belong to its members, so
 * it says nothing.
 */
export async function noteAppSetup(app: AppFamily): Promise<void> {
  if (
    isHosted() ||
    currentTeamWorktable() ||
    status.enabled !== true ||
    ["locked", "error"].includes(status.state)
  )
    return
  try {
    const link = await readLink(path())
    if (!link || link.disabled) return
    await cloudAppIntent(link.cloudOrigin, {
      app,
      enrollment: enrollment(link),
    })
  } catch {
    // Signed out or offline: Cloud's Apps page still changes it.
  }
}

/**
 * The owner chose Add to Your Worktables for an agent connected straight
 * here: Cloud takes the same app's next sign-in, within a day, as that agent.
 * True once Cloud has it, false when it couldn't now, null when Link is off
 * or Cloud hasn't this yet.
 */
export async function noteAgentMove(move: {
  connectionId: string
  platform: string
  clientId: string | null
  /** Only a link to this Cloud. */
  cloudOrigin?: string
}): Promise<boolean | null> {
  // Outside the server (`worktable login`) Link's state is unknown here, so
  // the link on disk decides.
  if (
    isHosted() ||
    currentTeamWorktable() ||
    status.enabled === false ||
    ["locked", "error"].includes(status.state)
  )
    return null
  const link = await readLink(path())
  if (!link || link.disabled) return null
  const { cloudOrigin, ...body } = move
  if (cloudOrigin && cloudOrigin !== link.cloudOrigin) return null
  return cloudAgentMove(link.cloudOrigin, {
    ...body,
    enrollment: enrollment(link),
  })
}

/**
 * Where the owner's apps at Cloud's shared address work, with this device's
 * Worktable marked `here`; with `clientId`, that app moves here first. Cloud
 * knows the device by its link, so it can only ever choose this one. Null
 * when Link isn't on here; a Cloud without app choices throws.
 */
export async function linkedAppChoices(
  clientId?: string
): Promise<AppChoices | null> {
  // A team Worktable's apps are its members' own, not the Link owner's.
  if (
    isHosted() ||
    currentTeamWorktable() ||
    status.enabled !== true ||
    ["locked", "error"].includes(status.state)
  )
    return null
  const link = await readLink(path())
  if (!link || link.disabled) return null
  const answer = await cloudLinkRequest(link.cloudOrigin, {
    action: clientId ? "choose" : "apps",
    enrollment: enrollment(link),
    ...(clientId ? { clientId } : {}),
  })
  return AppChoices.parse(answer)
}

/** The name Cloud knows this device by: its link's label, else the one a link would take. */
export function linkedDeviceLabel(): string {
  return status.label ?? newDeviceLabel()
}
const newDeviceLabel = () => hostname().slice(0, 80) || "My device"

/** Uses this device's existing host credential; Cloud binds it to its live link. */
export function sendLinkedGrokEmailWake(
  wake: GrokEmailWake,
  options: { fetch: typeof fetch; signal: AbortSignal }
): Promise<Response> {
  return tellCloud(GROK_LINKED_EMAIL_WAKE_PATH, wake, options)
}

/** Something a guest of a shared Space should be emailed. Fails when it may work later. */
export async function sendSpaceNotice(notice: SpaceNotice): Promise<void> {
  const response = await tellCloud(
    SPACE_NOTICES_PATH,
    { notice },
    { fetch, signal: AbortSignal.timeout(15_000) }
  )
  await response.body?.cancel()
  if (response.ok) return
  const refused = `Cloud answered ${response.status}`
  // It won't take this one later either.
  if (response.status === 400 || response.status === 404)
    console.warn("[linked] a guest was not told:", refused)
  else throw new Error(refused)
}

async function tellCloud(
  to: string,
  said: object,
  options: { fetch: typeof fetch; signal: AbortSignal }
): Promise<Response> {
  if (status.state !== "online") return new Response(null, { status: 503 })
  const link = await readLink(path())
  if (!link || link.disabled) return new Response(null, { status: 503 })
  return options.fetch(new URL(to, link.cloudOrigin).href, {
    method: "POST",
    redirect: "error",
    signal: options.signal,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${link.controlSecret}`,
    },
    body: JSON.stringify({
      ...said,
      workspaceEpoch: link.workspaceEpoch,
      bootSequence: link.bootSequence,
    }),
  })
}

async function change<T>(operation: () => Promise<T>): Promise<T> {
  const next = actions
    .catch(() => undefined)
    .then(async () => {
      await stopRuntime?.()
      stopRuntime = null
      try {
        return await operation()
      } finally {
        if (running) launch()
      }
    })
  actions = next
  return next
}

async function prepareLink(): Promise<StoredLink> {
  const file = path()
  let link = await readLink(file)
  const epoch = await getWorkspaceCollaborationEpoch()
  if (link?.disabled)
    throw new Error("Unlinking is still in progress. Try again shortly.")
  if (link && link.workspaceEpoch !== epoch)
    throw new Error("Unlink this device before connecting its replacement.")
  if (!link) {
    link = {
      version: 1,
      cloudOrigin: cloudOrigin(),
      controlSecret: randomBytes(32).toString("hex"),
      workspaceEpoch: epoch,
      label: newDeviceLabel(),
      bootSequence: 0,
      disabled: false,
    }
    await saveLink(file, link)
  }
  return link
}
/**
 * The folder's own id, so relinking it keeps its Worktable's address, and its
 * name for the account's list of Worktables.
 */
/** How long a mark waits after a heartbeat carrying it fails. */
const MARK_RETRY_MS = 10 * 60_000

function localWorkspace(): {
  localWorkspaceId?: string
  localWorkspaceName?: string
} {
  try {
    const { id, name } = ensureWorkspaceManifest()
    const trimmed = name.trim().slice(0, 100)
    return {
      ...(/^ws_[A-Za-z0-9_-]{1,128}$/.test(id) ? { localWorkspaceId: id } : {}),
      ...(trimmed ? { localWorkspaceName: trimmed } : {}),
    }
  } catch {
    return {}
  }
}

function enrollment(link: StoredLink) {
  return {
    controlHash: createHash("sha256").update(link.controlSecret).digest("hex"),
    workspaceEpoch: link.workspaceEpoch,
    label: link.label,
    ...localWorkspace(),
  }
}

/**
 * The device's own id and its Worktable's MCP address. A Cloud that names no
 * Worktable gave it its first destination's id.
 */
function linkedAddress(
  cloudOrigin: string,
  reply: { destinationId: string; worktableId?: unknown }
): { mcpUrl: string; destinationId: string } {
  const worktableId =
    typeof reply.worktableId === "string" &&
    LINKED_WORKTABLE_ID.test(reply.worktableId)
      ? reply.worktableId
      : linkedWorktableIdFor(reply.destinationId)
  return {
    mcpUrl: `${cloudOrigin}/api/mcp/w/${worktableId}`,
    destinationId: reply.destinationId,
  }
}

/** Released web clients can finish their explicit browser approval after an update. */
export async function beginLink(): Promise<{ url: string }> {
  return change(async () => {
    const link = await prepareLink()
    const response = await fetch(`${link.cloudOrigin}/linked/enroll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(enrollment(link)),
      signal: AbortSignal.timeout(15_000),
      redirect: "error",
    })
    if (!response.ok) throw new Error("Could not start linking. Try again.")
    const data = z
      .object({ url: z.string().url() })
      .parse(await response.json())
    if (new URL(data.url).origin !== link.cloudOrigin)
      throw new Error("Invalid linking response")
    status = {
      state: "awaiting_approval",
      enabled: false,
      cloudOrigin: link.cloudOrigin,
      billingWorkspaceId: link.billingWorkspaceId,
      label: link.label,
    }
    return data
  })
}

async function enableLink(billingWorkspaceId?: string): Promise<LinkedStatus> {
  const worktable = currentTeamWorktable()
  const member = worktable ? requireTeamHuman(currentRequestIdentity()!) : null
  return change(async () => {
    const link = await prepareLink()
    // Only the person's own choice: without one, Cloud keeps a linked
    // device on its plan. A plan remembered here may be another account's.
    const selected = billingWorkspaceId
    const account = worktable ? await cloudAccountStatus() : null
    if (worktable && member && account?.user) {
      const binding = requireTeamDatabase()
        .query<
          { user_id: string },
          [string, string, string]
        >("SELECT user_id FROM wt_identity_bindings WHERE worktable_id = ? AND issuer = ? AND subject = ?")
        .get(worktable.id, link.cloudOrigin, account.user.id)
      if (binding && binding.user_id !== member.userId)
        throw new TeamAccessError(
          "This Cloud account is connected to another member"
        )
    }
    const data = await cloudLinkRequest(link.cloudOrigin, {
      action: "enable",
      ...(selected ? { workspaceId: selected } : {}),
      enrollment: enrollment(link),
    })
    if (worktable && member) {
      const subject = z.string().min(1).parse(data["ownerSubject"])
      if (
        !account?.user ||
        account.user.id !== subject ||
        currentTeamWorktable()?.id !== worktable.id
      )
        throw new TeamAccessError("Cloud account changed. Sign in again.")
      requireTeamHuman(currentRequestIdentity()!)
      const db = requireTeamDatabase()
      const binding = db
        .query<
          { user_id: string },
          [string, string, string]
        >("SELECT user_id FROM wt_identity_bindings WHERE worktable_id = ? AND issuer = ? AND subject = ?")
        .get(worktable.id, link.cloudOrigin, subject)
      if (binding && binding.user_id !== member.userId)
        throw new TeamAccessError(
          "This Cloud account is connected to another member"
        )
      db.query(
        "INSERT OR IGNORE INTO wt_identity_bindings(worktable_id, issuer, subject, user_id) VALUES (?, ?, ?, ?)"
      ).run(worktable.id, link.cloudOrigin, subject, member.userId)
    }
    const approvedWorkspaceId = z.string().min(1).parse(data["workspaceId"])
    const destinationId = z
      .string()
      .regex(/^[a-f0-9]{32}$/)
      .parse(data["destinationId"])
    if (data["state"] === "paused")
      await cloudLinkRequest(link.cloudOrigin, {
        action: "pause",
        enrollment: enrollment(link),
        paused: false,
      })
    // Record the authorization only once Cloud has accepted the resume, so a
    // failed attempt still starts paused next time.
    delete link.teamAuthorizationRequired
    link.billingWorkspaceId = approvedWorkspaceId
    await saveLink(path(), link)
    // The account Cloud approved this under; an older Cloud doesn't say.
    // Only a label for Settings: Link is on even if it can't be saved.
    const owner =
      typeof data["ownerSubject"] === "string" ? data["ownerSubject"] : null
    const user = (account ?? (await cloudAccountStatus())).user
    await saveLinkOwner(
      path(),
      user && user.id === owner
        ? {
            id: user.id,
            ...(user.email ? { email: user.email } : {}),
            ...(user.name ? { name: user.name } : {}),
          }
        : null
    ).catch((error: unknown) => {
      console.warn(
        "[linked] could not save which account Link uses:",
        logError(error)
      )
    })
    status = {
      state: "connecting",
      enabled: true,
      cloudOrigin: link.cloudOrigin,
      billingWorkspaceId: link.billingWorkspaceId,
      label: link.label,
      ...linkedAddress(link.cloudOrigin, {
        destinationId,
        worktableId: data["worktableId"],
      }),
    }
    return linkedStatus()
  })
}

/** Activation replaces implicit owner authority with explicit member authorization. */
export async function pauseLinkForTeamActivation(): Promise<void> {
  await change(async () => {
    const link = await readLink(path())
    if (!link || link.disabled) return
    link.teamAuthorizationRequired = true
    await saveLink(path(), link)
    status = {
      state: "paused",
      enabled: false,
      cloudOrigin: link.cloudOrigin,
      label: link.label,
      billingWorkspaceId: link.billingWorkspaceId,
      teamAuthorizationRequired: true,
    }
  })
}

export async function setLinkEnabled(
  enabled: boolean,
  billingWorkspaceId?: string
): Promise<LinkedStatus> {
  if (enabled) return enableLink(billingWorkspaceId)
  return change(async () => {
    const link = await readLink(path())
    if (!link || link.disabled) throw new Error("This device is not linked.")
    const data = await cloudLinkRequest(link.cloudOrigin, {
      action: "pause",
      paused: true,
      enrollment: enrollment(link),
    })
    const destinationId = z
      .string()
      .regex(/^[a-f0-9]{32}$/)
      .parse(data["destinationId"])
    status = {
      state: "paused",
      enabled: false,
      cloudOrigin: link.cloudOrigin,
      billingWorkspaceId: link.billingWorkspaceId,
      label: link.label,
      ...linkedAddress(link.cloudOrigin, {
        destinationId,
        worktableId: data["worktableId"],
      }),
    }
    return linkedStatus()
  })
}

export async function disconnectLink(): Promise<void> {
  await change(async () => {
    const file = path()
    const link = await readLink(file)
    await invalidateAllDocumentShares()
    await revokeAllLinks("link-disconnected")
    if (link) {
      await saveLink(file, { ...link, disabled: true })
      // An unlinked device has no plan, whoever signs in next.
      status = {
        state: "unlinking",
        enabled: false,
        cloudOrigin: link.cloudOrigin,
      }
    } else
      status = { state: "unlinked", enabled: false, cloudOrigin: cloudOrigin() }
    // Only the Agents list: unlinking stands even if this fails.
    await forgetLinkedApps().catch((error: unknown) => {
      console.warn(
        "[linked] could not forget apps connected through Link:",
        logError(error)
      )
    })
  })
}

function launch(): void {
  if (isHosted()) return
  const file = path()
  const root = getWorkspaceRoot()
  const controller = new AbortController()
  let ingress: Awaited<ReturnType<typeof createLinkedIngress>> | null = null
  let listener: ReturnType<typeof Bun.serve> | null = null
  let connector: ReturnType<typeof Bun.spawn> | null = null
  let connected = false
  let metricsPort: number | null = null
  const stopping = new Set<Promise<void>>()
  const stoppingChildren = new Set<ReturnType<typeof Bun.spawn>>()
  const stoppingCredentials = new Set<string>()
  function stopConnector() {
    const child = connector
    const credentialFile = tokenFile
    tokenFile = null
    if (child) stoppingChildren.add(child)
    if (credentialFile) stoppingCredentials.add(credentialFile)
    connector = null
    connected = false
    metricsPort = null
    child?.kill()
    const timer = child
      ? setTimeout(() => child.kill("SIGKILL"), 3000)
      : undefined
    const stopped = (child?.exited ?? Promise.resolve())
      .then(async () => {
        if (credentialFile) await rm(credentialFile, { force: true })
      })
      .catch(() => {
        console.error("Could not remove a stopped connector credential")
      })
      .finally(() => {
        clearTimeout(timer)
        if (child) stoppingChildren.delete(child)
        if (credentialFile) stoppingCredentials.delete(credentialFile)
        stopping.delete(stopped)
      })
    stopping.add(stopped)
  }
  let tokenFile: string | null = null
  // Some CLI owners exit synchronously on signals. Never leave their connector behind.
  const onExit = () => {
    connector?.kill("SIGKILL")
    for (const child of stoppingChildren) child.kill("SIGKILL")
    for (const file of [
      ...stoppingCredentials,
      ...(tokenFile ? [tokenFile] : []),
    ]) {
      try {
        rmSync(file, { force: true })
      } catch {
        /* Normal async shutdown reports cleanup failures. */
      }
    }
  }
  process.once("exit", onExit)
  function fence() {
    ingress?.revoke()
    ingress = null
    listener?.stop(true)
    listener = null
    stopConnector()
    setLinkedSharing(null)
    setLinkedSpaceGuests(null)
  }
  const wait = (ms: number) =>
    new Promise<void>((resolve) => {
      if (controller.signal.aborted) return resolve()
      const done = () => {
        clearTimeout(timer)
        controller.signal.removeEventListener("abort", done)
        resolve()
      }
      const timer = setTimeout(done, ms)
      controller.signal.addEventListener("abort", done, { once: true })
    })
  const work = (async () => {
    const initial = await readLink(file)
    if (!initial) {
      status = { state: "unlinked", enabled: false, cloudOrigin: cloudOrigin() }
      return
    }
    if (initial.teamAuthorizationRequired) {
      status = {
        state: "paused",
        enabled: false,
        cloudOrigin: initial.cloudOrigin,
        label: initial.label,
        billingWorkspaceId: initial.billingWorkspaceId,
        teamAuthorizationRequired: true,
      }
      return
    }
    await withCrossProcessLock(
      `${file}.runtime-lock`,
      { label: "linked installation host" },
      async () => {
        const link = (await readLink(file))!
        const signal = () =>
          AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)])
        const headers = {
          Authorization: `Bearer ${link.controlSecret}`,
          "Content-Type": "application/json",
        }
        if (
          !link.disabled &&
          link.workspaceEpoch !== (await getWorkspaceCollaborationEpoch())
        ) {
          link.disabled = true
        }
        link.bootSequence += 1
        await saveLink(file, link)
        let bootNonce = randomUUID()
        let renewBoot = false
        let port = 0
        // How this Worktable looks in Cloud's lists, sent once Cloud says it
        // takes marks and again whenever it changes.
        let cloudTakesMarks = false
        let savedMark: string | null = null
        let markRetryAt = 0
        // Cloud's agent router learns this Worktable's handle and Spaces
        // from its heartbeat, as a hosted one reports them (cloud-routed.ts).
        let cloudTakesProfiles = false
        let savedProfile: string | null = null
        let profileRetryAt = 0
        // The one agent list, once Cloud keeps it (cloud-agent-list.ts).
        const agentList = cloudAgentListHeartbeat()
        while (!controller.signal.aborted && getWorkspaceRoot() === root) {
          try {
            if (link.disabled) {
              status = {
                state: "unlinking",
                enabled: false,
                cloudOrigin: link.cloudOrigin,
              }
              const response = await fetch(
                `${link.cloudOrigin}/linked/disconnect`,
                { method: "POST", headers, signal: signal(), redirect: "error" }
              )
              if (!response.ok) throw new Error("DISCONNECT_FAILED")
              await rm(file, { force: true })
              await saveLinkOwner(file, null)
              status = {
                state: "unlinked",
                enabled: false,
                cloudOrigin: link.cloudOrigin,
              }
              return
            }
            if (
              link.workspaceEpoch !== (await getWorkspaceCollaborationEpoch())
            ) {
              fence()
              link.disabled = true
              await saveLink(file, link)
              continue
            }
            if (!listener) {
              listener = Bun.serve({
                hostname: "127.0.0.1",
                port: 0,
                fetch: (request) =>
                  ingress
                    ? ingress.fetch(request)
                    : new Response(null, { status: 403 }),
              })
              port = listener.port!
            }
            connected = false
            if (connector && connector.exitCode === null && metricsPort) {
              try {
                const ready = await fetch(
                  `http://127.0.0.1:${metricsPort}/ready`,
                  {
                    signal: AbortSignal.any([
                      controller.signal,
                      AbortSignal.timeout(2000),
                    ]),
                    redirect: "error",
                  }
                )
                connected = ready.ok
                await ready.body?.cancel()
              } catch {
                /* A running connector may have lost its edge connections. */
              }
            }
            const manifest = ensureWorkspaceManifest()
            // Cloud names a linked Worktable in up to 100 characters, as
            // linking it does.
            const name = manifest.name.trim().slice(0, 100)
            const markKey = JSON.stringify([
              name,
              listedWorkspaceMarkKey(manifest),
            ])
            const mark =
              cloudTakesMarks &&
              markKey !== savedMark &&
              Date.now() >= markRetryAt
                ? {
                    ...(name ? { name } : {}),
                    ...(await listedWorkspaceMark(root, manifest)),
                  }
                : undefined
            const read = cloudTakesProfiles && Date.now() >= profileRetryAt ? await worktableProfile() : null
            const profile = read ? profileWithin(read, LINKED_PROFILE_MAX_BYTES) : null
            const profileKey = profile ? JSON.stringify(profile) : null
            const sendProfile = profile && profileKey !== savedProfile ? profile : undefined
            const agentFields = await agentList.fields().catch((error: unknown) => {
              console.warn("[linked] could not list direct agents:", logError(error))
              return {}
            })
            const response = await fetch(
              `${link.cloudOrigin}/linked/heartbeat`,
              {
                method: "POST",
                headers,
                body: JSON.stringify({
                  ...(mark ? { mark } : {}),
                  ...(sendProfile ? { profile: sendProfile } : {}),
                  ...agentFields,
                  workspaceEpoch: link.workspaceEpoch,
                  bootSequence: link.bootSequence,
                  bootNonce,
                  port,
                  connected,
                  capabilities: [
                    LINKED_CAPABILITIES.SHARE_TICKETS,
                    LINKED_CAPABILITIES.SHARE_BRIDGE,
                    LINKED_CAPABILITIES.SHARE_READ_HINTS,
                    LINKED_CAPABILITIES.SHARE_COMMENTS,
                    LINKED_CAPABILITIES.SHARE_THREADS,
                    LINKED_CAPABILITIES.SHARE_CARD,
                    LINKED_CAPABILITIES.SHARE_SHORT,
                    LINKED_CAPABILITIES.FILE_LINKS,
                    LINKED_CAPABILITIES.ANALYTICS_REPORT,
                    LINKED_CAPABILITIES.DIRECT_AGENTS,
                    LINKED_CAPABILITIES.AGENT_MOVES,
                    LINKED_CAPABILITIES.MEMBER_REPLACES,
                    LINKED_CAPABILITIES.SPACE_GUESTS,
                    ...(mcpModernEraOverLink()
                      ? [LINKED_CAPABILITIES.MCP_HEADERS]
                      : []),
                  ],
                  ...linkedOpenUrl(),
                }),
                signal: signal(),
                redirect: "error",
              }
            )
            // Cloud answers any failure alike, so after one that carried a
            // mark the next heartbeats go without it and the mark waits. A
            // mark Cloud refuses can't keep the device offline.
            if (!response.ok && mark) markRetryAt = Date.now() + MARK_RETRY_MS
            if (!response.ok && sendProfile) profileRetryAt = Date.now() + MARK_RETRY_MS
            if (!response.ok) agentList.failed(Date.now(), MARK_RETRY_MS)
            if (!response.ok) throw new Error("HEARTBEAT_FAILED")
            const reply = LinkedHostReply.parse(await response.json())
            // A device waiting for approval has no row to keep a mark on.
            cloudTakesMarks = reply.marks === true && reply.state !== "pending"
            if (mark && reply.markSaved) savedMark = markKey
            cloudTakesProfiles = reply.profiles === true && reply.state !== "pending"
            if (sendProfile && reply.profileSaved) savedProfile = profileKey
            await agentList.replied(reply).catch((error: unknown) => {
              console.warn("[linked] could not keep Cloud's agent list:", logError(error))
            })
            if (controller.signal.aborted) break
            if (reply.state === "revoked" || reply.state === "superseded") {
              fence()
              status = {
                state: "revoked",
                enabled: false,
                cloudOrigin: link.cloudOrigin,
                billingWorkspaceId: link.billingWorkspaceId,
              }
              return
            }
            if (reply.state === "locked" || reply.state === "paused") {
              // Recovery starts a fresh signed-request epoch, including replay memory.
              renewBoot = true
              ingress?.revoke()
              ingress = null
              stopConnector()
              setLinkedSharing(null)
              setLinkedSpaceGuests(null)
              status = {
                ...status,
                state: reply.state,
                enabled: reply.state !== "paused" && !reply.paused,
                cloudOrigin: link.cloudOrigin,
                billingWorkspaceId: link.billingWorkspaceId,
                ...(reply.destinationId
                  ? {
                      ...linkedAddress(link.cloudOrigin, {
                        destinationId: reply.destinationId,
                        worktableId: reply.worktableId,
                      }),
                    }
                  : {}),
                label: link.label,
              }
            } else if (reply.state === "pending") {
              status = {
                state: "awaiting_approval",
                enabled: false,
                cloudOrigin: link.cloudOrigin,
                billingWorkspaceId: link.billingWorkspaceId,
                label: link.label,
              }
            } else {
              if (ingress && ingress.binding.generation !== reply.generation) {
                ingress.revoke()
                ingress = null
                stopConnector()
                setLinkedSharing(null)
                setLinkedSpaceGuests(null)
                renewBoot = true
              }
              if (renewBoot) {
                link.bootSequence += 1
                bootNonce = randomUUID()
                await saveLink(file, link)
                renewBoot = false
                continue
              }
              if (
                !reply.installationId ||
                !reply.destinationId ||
                !reply.ownerSubject ||
                !reply.generation ||
                !reply.signingKey
              )
                throw new Error("INVALID_BINDING")
              const address = linkedAddress(link.cloudOrigin, {
                destinationId: reply.destinationId,
                worktableId: reply.worktableId,
              })
              if (!ingress)
                ingress = await createLinkedIngress({
                  binding: {
                    installationId: reply.installationId,
                    destinationId: reply.destinationId,
                    ownerSubject: reply.ownerSubject,
                    generation: reply.generation,
                  },
                  key: Buffer.from(reply.signingKey, "hex"),
                  scopes: HOSTED_OAUTH_SCOPES,
                  publicOrigin: reply.publicOrigin,
                  identityIssuer: link.cloudOrigin,
                  bootNonce,
                })
              ingress.setSharingOrigin(
                reply.sharingEnabled ? reply.shareOrigin : null
              )
              if (
                reply.tunnelToken &&
                (!connector || connector.exitCode !== null)
              ) {
                const binary = await linkedConnectorBinary(controller.signal)
                if (controller.signal.aborted) break
                tokenFile = `${file}.${bootNonce}.tunnel-token`
                await writeFile(tokenFile, reply.tunnelToken, { mode: 0o600 })
                connected = false
                connector = Bun.spawn(
                  [
                    binary,
                    "tunnel",
                    "--no-autoupdate",
                    "--loglevel",
                    "info",
                    "--metrics",
                    "127.0.0.1:0",
                    "run",
                    "--token-file",
                    tokenFile,
                  ],
                  { stdout: "ignore", stderr: "pipe" }
                )
                const child = connector
                void (async () => {
                  if (!child.stderr || typeof child.stderr === "number") return
                  const reader = child.stderr.getReader()
                  const decoder = new TextDecoder()
                  let tail = ""
                  try {
                    for (;;) {
                      const chunk = await reader.read()
                      if (chunk.done) break
                      tail = (
                        tail + decoder.decode(chunk.value, { stream: true })
                      ).slice(-8192)
                      const metrics =
                        /Starting metrics server on 127\.0\.0\.1:(\d+)\/metrics/.exec(
                          tail
                        )
                      if (metrics && connector === child)
                        metricsPort = Number(metrics[1])
                    }
                  } finally {
                    reader.releaseLock()
                    if (connector === child) connected = false
                  }
                })().catch(() => {
                  if (connector === child) connected = false
                })
              }
              const online = connected && reply.ready
              status = {
                state: online ? "online" : "connecting",
                enabled: true,
                cloudOrigin: link.cloudOrigin,
                billingWorkspaceId: link.billingWorkspaceId,
                ...address,
                label: link.label,
              }
              // Auto-reply reads On, and held events go, only once agents
              // can reach this device.
              ingress.setOnline(online)
              if (reply.spaceGuestsLeft?.length)
                await takeGuestsLeft(reply.spaceGuestsLeft).catch((error: unknown) => {
                  console.warn("[linked] could not note guests who left:", logError(error))
                })
              setLinkedSpaceGuests(
                reply.spaceGuests && !teamsEnabled()
                  ? {
                      origin: reply.publicOrigin,
                      destinationId: reply.destinationId,
                    }
                  : null
              )
              setLinkedSharing(
                reply.sharingEnabled
                  ? {
                      workspaceId: `d-${reply.destinationId}`,
                      shareOrigin: reply.shareOrigin,
                      htmlShareOrigin: reply.htmlShareOrigin,
                      ...(reply.shareName ? { shareName: reply.shareName } : {}),
                    }
                  : null
              )
            }
          } catch {
            ingress?.setOnline(false)
            if (!controller.signal.aborted)
              status = {
                ...status,
                state: link.disabled ? "unlinking" : "offline",
                cloudOrigin: link.cloudOrigin,
                billingWorkspaceId: link.billingWorkspaceId,
              }
          }
          await wait(connected ? 20_000 : 5_000)
        }
      }
    )
  })()
    .catch(() => {
      status = { ...status, state: "error" }
    })
    .finally(async () => {
      fence()
      await Promise.allSettled(stopping)
      process.removeListener("exit", onExit)
      if (tokenFile) await rm(tokenFile, { force: true })
    })
  stopRuntime = async () => {
    controller.abort()
    fence()
    await work
  }
}

/** A fresh process's Link state, as `worktable login` starts with. */
export function resetLinkedStatusForTests(): void {
  status = { state: "connecting", enabled: null, cloudOrigin: cloudOrigin() }
}

/** The server owns this lifecycle, including when Desktop owns the server process. */
export function startLinkedRuntime(): () => Promise<void> {
  status = { state: "connecting", enabled: null, cloudOrigin: cloudOrigin() }
  running = true
  launch()
  return async () => {
    running = false
    await actions.catch(() => undefined)
    await stopRuntime?.()
    stopRuntime = null
  }
}
