import { hostname } from "node:os"
import { openAgentKeyStore, type AgentKeyStore } from "./agent-keys.ts"
import { applyRuntimeConfig, readConfig } from "./config.ts"
import {
  handleElsewhere,
  readRouterState,
  updateRouterState,
  type RouterState,
  type RouterWorktable,
} from "./router-state.ts"
import {
  agentPreviewsOn,
  PREVIEWS_OFF_MESSAGE,
  PREVIEW_TOOLS_SETTING,
  PROGRAM_LABELS,
  ROUTED_PROGRAMS,
  type RoutedProgram,
} from "./routed-programs.ts"
import { openUrl } from "./open-url.ts"
import { mcpPreviewEnvOverride, turnOnPreviewTools } from "@worktable/server/mcp-surface"
import { style, UsageError } from "./style.ts"
import {
  claudeCodeAdd,
  removeWorktableEntry,
  worktableEntries,
  writeCodexUrl,
} from "@worktable/mcp-connect"
import {
  CLOUD_KEY,
  type CloudSignIn,
  cloudOrigin,
  newInstallId,
  signInProgram,
  forgetCloudDirectory,
  type CloudWorktable,
} from "./cloud-login.ts"

// The Worktables this computer's agents reach besides its own: `worktable add`,
// `default` and `remove`, and the list in `worktable mcp status`. Behind agent
// previews until the routing bridge that uses them ships.

export {
  agentPreviewsOn,
  PREVIEWS_OFF_MESSAGE,
  PROGRAM_LABELS,
  ROUTED_PROGRAMS,
  type RoutedProgram,
} from "./routed-programs.ts"

function requirePreviews(): void {
  if (!agentPreviewsOn()) throw new UsageError(PREVIEWS_OFF_MESSAGE)
}

/** Codex and Claude Code, where setup connected them on this computer. */
function programsSetUp(): RoutedProgram[] {
  const clients = readConfig().mcp.clients
  return ROUTED_PROGRAMS.filter((program) => clients[program]?.desired)
}

export function isCloudHost(host: string): boolean {
  const name = host.toLowerCase()
  return name === "worktable.cloud" || name.endsWith(".worktable.cloud")
}

function isLoopback(url: URL): boolean {
  const host = url.hostname.toLowerCase()
  return host === "localhost" || host === "[::1]" || /^127(\.\d{1,3}){3}$/.test(host)
}

/**
 * The Worktable's origin, from an address with or without a scheme or /mcp.
 * Pairing sends a poll token and then a key, so a Worktable on another
 * computer is reached over HTTPS only; plain HTTP stays for this computer.
 */
export function worktableOrigin(address: string): URL {
  const trimmed = address.trim()
  let url: URL
  try {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
      url = new URL(trimmed)
    } else {
      url = new URL(`https://${trimmed}`)
      if (isLoopback(url)) url = new URL(`http://${trimmed}`)
    }
  } catch {
    throw new UsageError(`${address} isn't an address.`)
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new UsageError(`${address} isn't an address.`)
  }
  if (url.protocol === "http:" && !isLoopback(url)) {
    throw new UsageError("Use an https:// address for a Worktable on another computer.")
  }
  if (isCloudHost(url.hostname)) {
    throw new UsageError("Cloud Worktables can't be added here yet.")
  }
  return new URL(url.origin)
}

/** The MCP address Worktable answered, only on the host that was asked and never downgraded. */
function sameWorktable(asked: URL, answered: string): string {
  let answer: URL
  try {
    answer = new URL(answered)
  } catch {
    throw new Error(`${asked.host} answered with an address Worktable can't read.`)
  }
  const downgraded = asked.protocol === "https:" && answer.protocol !== "https:"
  if (answer.host !== asked.host || downgraded) {
    throw new Error(`${asked.host} answered with an address somewhere else: ${answer.origin}.`)
  }
  return answer.href
}

async function postJson<T>(url: string, body: unknown, token?: string): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  })
  const result = (await response.json().catch(() => ({}))) as { error?: unknown }
  if (!response.ok) {
    const message = typeof result.error === "string" ? result.error : `HTTP ${response.status}`
    throw Object.assign(new Error(message), { status: response.status })
  }
  return result as T
}

interface ConnectionRequest {
  code: string
  pollToken: string
  approvalUrl: string
  expiresAt: string
  interval?: number
}

type RequestPoll = { status: "pending" | "denied" | "expired" } | { status: "approved"; code: string }

interface Redeemed {
  mcpUrl: string
  token: string
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** Wait for the owner to answer one program's request; the pairing code once approved. */
async function waitForApproval(origin: URL, request: ConnectionRequest, label: string): Promise<string> {
  const interval = Math.max(1, request.interval ?? 2) * 1000
  const deadline = Date.parse(request.expiresAt)
  let failures = 0
  for (;;) {
    await sleep(interval)
    let poll: RequestPoll
    try {
      poll = await postJson<RequestPoll>(`${origin.origin}/api/pairing/requests/poll`, {
        pollToken: request.pollToken,
      })
      failures = 0
    } catch (error) {
      // A restarting or briefly unreachable Worktable doesn't end the wait.
      failures += 1
      const status = (error as { status?: number }).status
      if ((status !== undefined && status !== 429 && status < 500) || failures > 30) throw error
      continue
    }
    if (poll.status === "approved") return poll.code
    if (poll.status === "denied") throw new Error(`${label} was declined.`)
    if (poll.status === "expired" || (Number.isFinite(deadline) && Date.now() >= deadline)) {
      throw new Error(`The request for ${label} expired.`)
    }
  }
}

async function mcpCall(
  mcpUrl: string,
  token: string,
  body: Record<string, unknown>,
  signal?: AbortSignal
): Promise<unknown> {
  const response = await fetch(mcpUrl, {
    method: "POST",
    ...(signal ? { signal } : {}),
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...body }),
  })
  if (!response.ok) throw new Error(`The Worktable answered HTTP ${response.status}.`)
  const reply = (await response.json()) as { result?: unknown; error?: { message?: string } }
  if (reply.error) throw new Error(reply.error.message ?? "The Worktable returned an error.")
  return reply.result
}

export interface Identity {
  handle?: string
  name: string
}

/** The Worktable's handle and name, as its own agents see them. No handle means previews are off there. */
export async function readIdentity(mcpUrl: string, token: string, signal?: AbortSignal): Promise<Identity> {
  await mcpCall(mcpUrl, token, {
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "worktable-add", version: "1" },
    },
  }, signal)
  const result = (await mcpCall(mcpUrl, token, {
    method: "tools/call",
    params: { name: "worktable_state", arguments: {} },
  }, signal)) as {
    isError?: boolean
    structuredContent?: unknown
    content?: Array<{ type?: string; text?: string }>
  }
  if (result?.isError) throw new Error("The Worktable couldn't say what it is.")
  let state = result?.structuredContent as
    | { workspace?: { name?: unknown }; worktables?: Array<{ handle?: unknown; name?: unknown }> }
    | undefined
  if (!state) {
    const text = result?.content?.find((item) => item.type === "text")?.text
    try {
      state = text ? JSON.parse(text) : undefined
    } catch {
      state = undefined
    }
  }
  const own = state?.worktables?.[0]
  const name =
    typeof own?.name === "string" ? own.name : typeof state?.workspace?.name === "string" ? state.workspace.name : ""
  return { ...(typeof own?.handle === "string" ? { handle: own.handle } : {}), name }
}

/** Give back a key Worktable minted but this computer won't keep. */
async function rollBack(origin: URL, code: string, detail: string): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await postJson(`${origin.origin}/api/pairing/progress`, { code, event: "rolled_back", detail })
      return
    } catch {
      await sleep(250 * 2 ** attempt)
    }
  }
}

async function completePairing(origin: URL, code: string, token: string): Promise<void> {
  let failure: unknown
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await postJson(`${origin.origin}/api/pairing/complete`, { code }, token)
      return
    } catch (error) {
      failure = error
      await sleep(250 * 2 ** attempt)
    }
  }
  throw failure
}

class PreviewsOffThere extends Error {}

interface Paired {
  program: RoutedProgram
  handle: string
  name: string
  mcpUrl: string
}

/**
 * One program's request, from approval to its key in the store. It settles on
 * its own: a failure gives back the key Worktable minted for it and puts back
 * whatever key this program had for that Worktable before, so another
 * program's result, or an earlier add, is never undone by this one.
 */
async function pairProgram(
  origin: URL,
  program: RoutedProgram,
  request: ConnectionRequest,
  store: AgentKeyStore
): Promise<Paired> {
  const label = PROGRAM_LABELS[program]
  const code = await waitForApproval(origin, request, label)
  const redeemed = await postJson<Redeemed>(`${origin.origin}/api/pairing/redeem`, {
    code,
    hostname: hostname().split(".")[0],
    client: program,
  })
  let replaced: { handle: string; previous: string | null } | null = null
  try {
    const mcpUrl = sameWorktable(origin, redeemed.mcpUrl)
    const identity = await readIdentity(mcpUrl, redeemed.token)
    if (!identity.handle) throw new PreviewsOffThere(identity.name || origin.host)
    // A key kept for a handle goes to the one address listed for it.
    const elsewhere = handleElsewhere(readRouterState(), identity.handle, mcpUrl)
    if (elsewhere) {
      throw new Error(`${origin.host} answers as @${identity.handle}, which ${elsewhere} already is.`)
    }
    const previous = await store.get(program, identity.handle)
    replaced = { handle: identity.handle, previous }
    await store.set(program, identity.handle, redeemed.token)
    await completePairing(origin, code, redeemed.token)
    return { program, handle: identity.handle, name: identity.name || origin.host, mcpUrl }
  } catch (error) {
    // Rolling back revokes the new key, so the previous one is what still works.
    await rollBack(origin, code, `${label} wasn't added on this computer.`)
    if (replaced) {
      const { handle, previous } = replaced
      await (previous ? store.set(program, handle, previous) : store.delete(program, handle)).catch(
        () => undefined
      )
    }
    throw error
  }
}

/** `worktable add <address>`: one approval per program set up here. */
export async function addWorktable(address: string): Promise<void> {
  requirePreviews()
  const origin = worktableOrigin(address)
  const programs = programsSetUp()
  if (programs.length === 0) {
    throw new UsageError("Set up Codex or Claude Code first with `worktable mcp setup`.")
  }
  // Probed with the environment each program gives the bridge, which can lack the keychain's.
  const { settleKeyStore } = await import("./agent-entries.ts")
  await settleKeyStore(programs)
  const store = openAgentKeyStore()

  // Each program's request stands alone: one that can't be made doesn't
  // strand another that was.
  const asked = await Promise.allSettled(
    programs.map((program) =>
      postJson<ConnectionRequest>(`${origin.origin}/api/pairing/requests`, {
        target: { kind: "mcp-client", client: program },
        hostname: hostname().split(".")[0],
      })
    )
  )
  const requests = programs.flatMap((program, index) => {
    const result = asked[index]!
    return result.status === "fulfilled" ? [{ program, request: result.value }] : []
  })
  const failures: string[] = []
  asked.forEach((result, index) => {
    if (result.status === "rejected") {
      failures.push(`${PROGRAM_LABELS[programs[index]!]} wasn't asked: ${(result.reason as Error).message}`)
    }
  })
  if (requests.length === 0) {
    throw new UsageError(`Couldn't reach a Worktable at ${origin.host}. ${failures.join(" ")}`)
  }
  console.log(`Approve each program in ${origin.host}:`)
  for (const { program, request } of requests) {
    console.log(`  ${PROGRAM_LABELS[program].padEnd(12)} ${request.approvalUrl}`)
  }
  console.log("Waiting for approval…")

  const results = await Promise.allSettled(
    requests.map(({ program, request }) => pairProgram(origin, program, request, store))
  )
  const paired = results.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []))
  results.forEach((result, index) => {
    if (result.status === "rejected" && !(result.reason instanceof PreviewsOffThere)) {
      failures.push(`${PROGRAM_LABELS[requests[index]!.program]} wasn't added: ${(result.reason as Error).message}`)
    }
  })
  for (const failure of failures) console.error(failure)
  const first = paired[0]
  if (!first) {
    const previewsOff = results.find(
      (result): result is PromiseRejectedResult =>
        result.status === "rejected" && result.reason instanceof PreviewsOffThere
    )
    if (previewsOff) {
      throw new UsageError(
        `In ${(previewsOff.reason as Error).message}, turn on ${PREVIEW_TOOLS_SETTING} first.`
      )
    }
    process.exitCode = 1
    return
  }
  if (paired.some((done) => done.handle !== first.handle)) {
    throw new UsageError(`${origin.host} answered as more than one Worktable. Nothing was listed.`)
  }
  const state = updateRouterState((router) => {
    const entry: RouterWorktable = {
      handle: first.handle,
      name: first.name,
      kind: "self-hosted",
      address: first.mcpUrl,
    }
    const index = router.worktables.findIndex((worktable) => worktable.handle === first.handle)
    if (index === -1) router.worktables.push(entry)
    else router.worktables[index] = entry
  })
  const who = paired.map((done) => PROGRAM_LABELS[done.program]).join(" and ")
  console.log(`Added ${first.name} for ${who}.`)
  if (!state.default) console.log(`Make it your Default with \`worktable default ${quoted(first.name)}\`.`)
  if (paired.length < programs.length) process.exitCode = 1
}

function quoted(name: string): string {
  return /^[A-Za-z0-9._@-]+$/.test(name) ? name : `"${name.replace(/(["\\$`])/g, "\\$1")}"`
}

/** A Worktable by handle (with or without @) or by its name, ignoring case. */
function findWorktable(state: RouterState, name: string): RouterWorktable {
  const wanted = name.trim().replace(/^@/, "").toLowerCase()
  const byHandle = state.worktables.find((worktable) => worktable.handle === wanted)
  if (byHandle) return byHandle
  const byName = state.worktables.filter((worktable) => worktable.name.toLowerCase() === wanted)
  if (byName.length === 1) return byName[0]!
  if (byName.length > 1) {
    throw new UsageError(
      `More than one Worktable is called ${name}. Use its handle: ${byName.map((worktable) => `@${worktable.handle}`).join(", ")}.`
    )
  }
  const known = state.worktables.map((worktable) => worktable.name).join(", ")
  throw new UsageError(
    known ? `No Worktable called ${name}. This computer has ${known}.` : `No Worktable called ${name}.`
  )
}

function worktableLines(state: RouterState): string[] {
  const nameWidth = Math.max(...state.worktables.map((worktable) => worktable.name.length))
  return state.worktables.map((worktable) => {
    const mark = worktable.handle === state.default ? style.green("Default") : ""
    const place = worktable.kind === "this-computer" ? "This computer" : (worktable.address ?? "")
    return `  ${worktable.name.padEnd(nameWidth)}  @${worktable.handle}  ${place}${mark ? `  ${mark}` : ""}`
  })
}

/** `worktable default [name]`: the list with the Default marked, or set it. */
export function defaultWorktable(name?: string): void {
  requirePreviews()
  const state = readRouterState()
  // Signed in to Cloud, the Default is the one chosen there, for every agent.
  if (state?.cloud) {
    const agentsPage = `${state.cloud.origin}/gateway/agents`
    if (name !== undefined) throw new UsageError(`Your Default comes from Worktable Cloud. Change it on the Agents page: ${agentsPage}`)
    console.log(`Your Default comes from Worktable Cloud. Change it on the Agents page: ${agentsPage}`)
    return
  }
  if (!state || state.worktables.length === 0) {
    console.log("No Worktables yet. Add one with `worktable add <address>`.")
    return
  }
  if (name === undefined) {
    console.log("Worktables:")
    for (const line of worktableLines(state)) console.log(line)
    if (!state.default) console.log("No Default yet. Set one with `worktable default <name>`.")
    return
  }
  const chosen = findWorktable(state, name)
  updateRouterState((router) => {
    router.default = chosen.handle
  })
  console.log(`${chosen.name} is your Default Worktable.`)
}

/** `worktable remove <name>`: forget a Worktable and delete its keys on this computer. */
export async function removeWorktable(name: string): Promise<void> {
  requirePreviews()
  const state = readRouterState()
  if (!state) throw new UsageError(`No Worktable called ${name}.`)
  const chosen = findWorktable(state, name)
  if (state.keys) {
    const store = openAgentKeyStore()
    for (const program of ROUTED_PROGRAMS) await store.delete(program, chosen.handle)
  }
  updateRouterState((router) => {
    router.worktables = router.worktables.filter((worktable) => worktable.handle !== chosen.handle)
    if (router.default === chosen.handle) delete router.default
  })
  console.log(`Removed ${chosen.name}.`)
  if (chosen.kind === "self-hosted") {
    console.log(`Its agents stay in ${chosen.name}'s Settings → Agents until you remove them there.`)
  }
}

/** The Worktables section of `worktable mcp status`, with previews on. */
export function printWorktablesStatus(): void {
  if (!agentPreviewsOn()) return
  let state: RouterState | null
  try {
    state = readRouterState()
  } catch (error) {
    console.log()
    console.log(`Worktables: ${(error as Error).message}`)
    return
  }
  console.log()
  if (!state || state.worktables.length === 0) {
    console.log("Worktables: none. Add one with `worktable add <address>`.")
    return
  }
  console.log("Worktables:")
  for (const line of worktableLines(state)) console.log(line)
  if (state.keys) {
    console.log(`Keys are kept ${state.keys === "keychain" ? "in the keychain" : "in a private file"}.`)
  }
}

/** A program's Cloud entries: an address on `origin` it reaches itself, with its own sign-in. */
function cloudEntriesOf(program: RoutedProgram, origin: string): Array<{ entry: string; url: string; install?: string }> {
  return worktableEntries(program).flatMap((entry) => {
    if (!entry.url) return []
    let url: URL
    try {
      url = new URL(entry.url)
    } catch {
      return []
    }
    if (url.origin !== origin) return []
    const install = /\/api\/mcp\/(?:w\/[A-Za-z0-9_-]+\/)?i\/([A-Za-z0-9_-]{16,64})\/?$/.exec(url.pathname)?.[1]
    return [{ entry: entry.name, url: entry.url, ...(install ? { install } : {}) }]
  })
}

/**
 * `worktable login`: sign each program set up here in to Worktable Cloud
 * once, so the routing bridge reaches every Worktable its agent is in there.
 * A program's own Cloud entries are folded in once Cloud answers it.
 */
export async function loginCloud(options: { cloud?: string; client?: string; browser?: boolean } = {}): Promise<void> {
  const origin = cloudOrigin(options.cloud)
  const chosen = options.client ? ROUTED_PROGRAMS.filter((program) => program === options.client) : programsSetUp()
  if (options.client && chosen.length === 0)
    throw new UsageError(`worktable login signs in ${ROUTED_PROGRAMS.map((program) => PROGRAM_LABELS[program]).join(" and ")}.`)
  if (chosen.length === 0) throw new UsageError("Set up Codex or Claude Code first with `worktable mcp setup`.")
  // Signed in elsewhere: that sign-in and the entries it replaced go first.
  const current = readRouterState()?.cloud
  if (current && current.origin !== origin)
    throw new UsageError(`This computer is signed in to ${current.origin}. Run \`worktable logout\` first.`)
  // This computer's Worktable, as its server sees it, for setup and the move below.
  applyRuntimeConfig(readConfig())
  // A program reaches Cloud through the routing bridge, which runs with agent
  // previews on. Cloud's own preview decides whether the sign-in is taken.
  if (!agentPreviewsOn()) {
    if (mcpPreviewEnvOverride() === false) throw new UsageError(PREVIEWS_OFF_MESSAGE)
    await turnOnPreviewTools()
    console.log("Turned on preview agent tools.")
  }
  const { routeThroughBridge } = await import("./mcp.ts")
  const programs = await routeThroughBridge(chosen)
  if (programs.length < chosen.length) process.exitCode = 1
  if (programs.length === 0) return
  const { settleKeyStore } = await import("./agent-entries.ts")
  await settleKeyStore(programs)
  const store = openAgentKeyStore()
  const signedIn: RoutedProgram[] = []
  const listed = new Map<RoutedProgram, CloudWorktable[]>()
  const { addProgramToWorktables } = await import("@worktable/server/agent-move")
  for (const program of programs) {
    const entries = cloudEntriesOf(program, origin)
    // The agent it connected to this computer's Worktable with signs in, so
    // it keeps its name, picture, access and threads instead of a second one.
    const here = readRouterState()?.worktables.find((worktable) => worktable.kind === "this-computer")
    const key = here ? await store.get(program, here.handle).catch(() => null) : null
    const moving = key ? await addProgramToWorktables(key, origin).catch(() => false) : null
    if (moving === false)
      console.error(
        `${PROGRAM_LABELS[program]} signs in as a new agent: Worktable Cloud couldn't be told which one it replaces.`
      )
    // The program's install carries over, so it stays the same member.
    const install =
      readRouterState()?.cloud?.installs[program] ?? entries.find((entry) => entry.install)?.install ?? newInstallId()
    try {
      const worktables = await signInProgram(
        program,
        origin,
        install,
        async (url) => {
          console.log(`Sign in for ${PROGRAM_LABELS[program]}: ${url.href}`)
          if (options.browser !== false) openUrl(url.href)
        },
        store
      )
      updateRouterState((router) => {
        const cloud = router.cloud?.origin === origin ? router.cloud : { origin, installs: {} }
        cloud.installs[program] = install
        router.cloud = cloud
      })
      listed.set(program, worktables)
    } catch (error) {
      console.error(`${PROGRAM_LABELS[program]} wasn't signed in: ${(error as Error).message}`)
      process.exitCode = 1
      continue
    }
    signedIn.push(program)
    // Its key for this computer's Worktable stops working once the agent
    // moves, so that Worktable is reached through Cloud from now on.
    if (moving === true && here) await store.delete(program, here.handle).catch(() => false)
    // Cloud answered, so the program's own Cloud entries are no longer needed.
    if (entries.length > 0) {
      // Recorded first, so logout can put back whatever was removed.
      updateRouterState((router) => {
        const folded = (router.cloud!.folded ??= {})
        folded[program] = [
          ...(folded[program] ?? []).filter((kept) => !entries.some((entry) => entry.entry === kept.entry)),
          ...entries.map(({ entry, url }) => ({ entry, url })),
        ]
      })
      for (const entry of entries) removeWorktableEntry(program, entry.entry)
    }
  }
  if (signedIn.length === 0) return
  console.log(`Signed in to Worktable Cloud for ${signedIn.map((program) => PROGRAM_LABELS[program]).join(" and ")}.`)
  for (const program of signedIn) {
    const worktables = listed.get(program) ?? []
    if (worktables.length === 0) {
      console.log(`${PROGRAM_LABELS[program]} isn't in a Worktable there yet. Add it on the Agents page.`)
      continue
    }
    console.log(`${PROGRAM_LABELS[program]}:`)
    for (const worktable of worktables)
      console.log(`  ${worktable.name}  @${worktable.handle}${worktable.isDefault ? `  ${style.green("Default")}` : ""}`)
  }
  // As the bridge decides: Cloud's Default, or else the one listed here that
  // the program holds a key for. With neither, the person chooses one in Cloud.
  const state = readRouterState()
  const localDefault = state?.worktables.find((worktable) => worktable.handle === state.default)
  let noDefault = false
  for (const program of signedIn) {
    const worktables = listed.get(program) ?? []
    if (worktables.length === 0 || worktables.some((worktable) => worktable.isDefault)) continue
    if (localDefault && (await store.get(program, localDefault.handle).catch(() => null))) continue
    noDefault = true
  }
  if (noDefault) console.log(`You don't have a Default Worktable yet. Choose one at ${origin}/gateway/agents so new things go there.`)
}

/** `worktable logout`: forget each program's Cloud sign-in and put back the entries it replaced. */
export async function logoutCloud(): Promise<void> {
  requirePreviews()
  const state = readRouterState()
  const cloud = state?.cloud
  if (!cloud) {
    // Tokens an earlier logout couldn't delete go now.
    if (state?.keys) {
      const store = openAgentKeyStore()
      for (const program of ROUTED_PROGRAMS) await store.delete(program, CLOUD_KEY).catch(() => undefined)
    }
    console.log("Not signed in to Worktable Cloud.")
    return
  }
  const store = openAgentKeyStore()
  // What couldn't be put back stays recorded, with its sign-in, for the next try.
  const kept: NonNullable<CloudSignIn["folded"]> = {}
  for (const program of ROUTED_PROGRAMS) {
    const left: Array<{ entry: string; url: string }> = []
    for (const folded of cloud.folded?.[program] ?? []) {
      try {
        // Back already, from a logout that stopped part way: nothing to do.
        // Another entry by that name is the person's, and stays.
        const there = worktableEntries(program).find((entry) => entry.name === folded.entry)
        if (there?.url === folded.url) continue
        if (there) throw new Error(`another ${folded.entry} entry is there now`)
        if (program === "codex") writeCodexUrl(folded.url, undefined, undefined, folded.entry)
        else {
          const added = claudeCodeAdd(folded.url, undefined, folded.entry)
          if (!added.ok) throw new Error(added.message ?? "unknown")
        }
      } catch (error) {
        console.error(`${PROGRAM_LABELS[program]}'s ${folded.entry} entry wasn't put back: ${(error as Error).message}`)
        left.push(folded)
      }
    }
    if (left.length > 0) kept[program] = left
  }
  const unrestored = Object.keys(kept) as RoutedProgram[]
  updateRouterState((router) => {
    if (unrestored.length === 0) delete router.cloud
    else
      router.cloud = {
        origin: cloud.origin,
        installs: Object.fromEntries(unrestored.flatMap((program) => (cloud.installs[program] ? [[program, cloud.installs[program]]] : []))),
        folded: kept,
      }
  })
  // Deleted once the state no longer names the sign-in, so a refresh that
  // finishes meanwhile doesn't save its tokens again.
  for (const program of ROUTED_PROGRAMS) {
    if (unrestored.includes(program) || !cloud.installs[program]) continue
    forgetCloudDirectory(program)
    try {
      await store.delete(program, CLOUD_KEY)
    } catch (error) {
      console.error(`${PROGRAM_LABELS[program]}'s Cloud sign-in wasn't deleted: ${(error as Error).message}`)
      process.exitCode = 1
    }
  }
  if (unrestored.length > 0) {
    process.exitCode = 1
    console.error(`${unrestored.map((program) => PROGRAM_LABELS[program]).join(" and ")} stayed signed in. Run \`worktable logout\` again once that's fixed.`)
    return
  }
  console.log("Signed out of Worktable Cloud. Each program reaches Cloud with its own sign-in again.")
}
