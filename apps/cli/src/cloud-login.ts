import { auth, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js"
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js"
import { randomBytes } from "node:crypto"
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { getAppDir } from "@worktable/server/app-storage"
import { withFileLock } from "./file-lock.ts"
import { openAgentKeyStore, type AgentKeyStore } from "./agent-keys.ts"
import { readRouterState, type CloudSignIn } from "./router-state.ts"
import { PROGRAM_LABELS, type RoutedProgram } from "./routed-programs.ts"

// `worktable login`: sign each program on this computer in to Worktable Cloud
// once, at its install's shared address, `<cloud>/api/mcp/i/<install>`. Cloud's
// agent router then reaches every Worktable that program's agent is in, and
// the routing bridge lists them beside this computer's (Model C step 8).
//
// The program stays its own member: Cloud treats the sign-in as the
// program's existing agent at that install (decided 9 December). Tokens are
// kept in the key store as `<program>@cloud`, never in a config file.

/** The key store's name for a program's Cloud sign-in. */
export const CLOUD_KEY = "cloud"
/** Sent with every request at the shared install address; Cloud names a new install's agent by it. */
export const PROGRAM_HEADER = "x-worktable-program"
/** Refresh this long before a token runs out. */
const REFRESH_EARLY_MS = 60_000
const SIGN_IN_TIMEOUT_MS = 10 * 60_000
/** Each request a token refresh makes. */
const REFRESH_TIMEOUT_MS = 5_000
/** Asking Cloud which app `worktable login` signs in as. */
const METADATA_TIMEOUT_MS = 10_000

/** What the key store keeps for one program's Cloud sign-in. */
interface StoredSignIn {
  client?: OAuthClientInformationMixed
  tokens?: OAuthTokens
  /** When `tokens` arrived, for their `expires_in`. */
  obtainedAt?: number
  /** The address the client registered to return to; a refresh names it too. */
  redirectUrl?: string
}

/** Which Cloud and install a program's sign-in is for. */
export interface CloudSignInAt {
  origin: string
  install: string
}

/** The program's current Cloud sign-in, read from disk each time. */
export function currentSignIn(program: RoutedProgram): CloudSignInAt | null {
  const cloud = readRouterState()?.cloud
  const install = cloud?.installs[program]
  return cloud && install ? { origin: cloud.origin, install } : null
}

/** Whether the program is still signed in as `at`. */
export function stillSignedIn(program: RoutedProgram, at: CloudSignInAt): boolean {
  const now = currentSignIn(program)
  return now?.origin === at.origin && now.install === at.install
}

/** The Cloud origin to sign in to: Worktable Cloud, or another for testing. */
export function cloudOrigin(given?: string): string {
  const value = (given ?? process.env["WORKTABLE_CLOUD_ORIGIN"] ?? "https://app.worktable.cloud").replace(/\/+$/, "")
  const url = new URL(value)
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost"
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new Error(`${value} isn't an https address.`)
  }
  return url.origin
}

/** A program's own address on Cloud, for every Worktable it is in. */
export function sharedInstallAddress(origin: string, install: string): string {
  return `${origin}/api/mcp/i/${install}`
}

/** A new install id for a program on this computer, as Cloud's Add step makes one. */
export function newInstallId(): string {
  return randomBytes(18).toString("base64url")
}

async function readStored(store: AgentKeyStore, program: RoutedProgram): Promise<StoredSignIn> {
  const raw = await store.get(program, CLOUD_KEY)
  if (!raw) return {}
  try {
    return JSON.parse(raw) as StoredSignIn
  } catch {
    return {}
  }
}

/**
 * The OAuth client for one program's Cloud sign-in, kept in the key store.
 * `redirectUrl` is set only while signing in.
 */
class CloudSignInProvider implements OAuthClientProvider {
  #verifier = ""
  #state = randomBytes(16).toString("base64url")
  private readonly store: AgentKeyStore
  private readonly program: RoutedProgram
  private stored: StoredSignIn
  private readonly redirect: { url: string; open: (url: URL) => void | Promise<void> } | undefined
  /** A new sign-in is kept only once it succeeds, so a failed one loses nothing. */
  private readonly provisional: boolean
  /** A refresh's sign-in: its tokens are kept only while it is still the current one. */
  private readonly at: CloudSignInAt | undefined
  /** Signing in as Cloud's own app, which issues a refresh token only when asked. */
  private readonly ownApp: boolean
  constructor(
    store: AgentKeyStore,
    program: RoutedProgram,
    stored: StoredSignIn,
    redirect?: { url: string; open: (url: URL) => void | Promise<void> },
    at?: CloudSignInAt
  ) {
    this.store = store
    this.program = program
    this.stored = stored
    this.redirect = redirect
    this.provisional = redirect !== undefined
    this.at = at
    this.ownApp = redirect !== undefined && stored.client !== undefined
  }

  /** Keep what this sign-in has, replacing the program's earlier one. */
  async keep(): Promise<void> {
    // A refresh that finishes after logout doesn't bring the sign-in back.
    if (this.at && !stillSignedIn(this.program, this.at)) return
    await this.store.set(this.program, CLOUD_KEY, JSON.stringify(this.stored))
  }

  get redirectUrl(): string | undefined {
    return this.redirect?.url ?? this.stored.redirectUrl
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: `Worktable for ${PROGRAM_LABELS[this.program]}`,
      redirect_uris: this.redirect ? [this.redirect.url] : [],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      ...(this.ownApp ? { scope: "offline_access" } : {}),
    }
  }

  state(): string {
    return this.#state
  }

  clientInformation() {
    return this.stored.client
  }

  async saveClientInformation(client: OAuthClientInformationMixed) {
    this.stored = { ...this.stored, client, ...(this.redirect ? { redirectUrl: this.redirect.url } : {}) }
    if (!this.provisional) await this.keep()
  }

  tokens() {
    return this.stored.tokens
  }

  async saveTokens(tokens: OAuthTokens) {
    this.stored = { ...this.stored, tokens, obtainedAt: Date.now() }
    if (!this.provisional) await this.keep()
  }

  async redirectToAuthorization(url: URL) {
    if (!this.redirect) throw new Error("Sign in again with `worktable login`.")
    await this.redirect.open(url)
  }

  saveCodeVerifier(verifier: string) {
    this.#verifier = verifier
  }

  codeVerifier() {
    return this.#verifier
  }

  get current(): StoredSignIn {
    return this.stored
  }
}

/**
 * The app Cloud has `worktable login` sign in as, from the install address's
 * metadata. Without one, the sign-in registers its own client, which the
 * sign-in page shows as unverified.
 */
async function cloudLoginClient(origin: string, install: string): Promise<string | undefined> {
  try {
    const response = await fetch(`${origin}/.well-known/oauth-protected-resource/api/mcp/i/${install}`, {
      redirect: "error",
      signal: AbortSignal.timeout(METADATA_TIMEOUT_MS),
    })
    const metadata = (await response.json()) as { worktable_cli_client_id?: unknown }
    const id = metadata.worktable_cli_client_id
    return response.ok && typeof id === "string" && id.trim() ? id.trim() : undefined
  } catch {
    return undefined
  }
}

/**
 * Sign one program in at its install's shared address: the person approves
 * in the browser once. The tokens go to the key store only once Cloud lists
 * the program's Worktables with them, which this returns.
 */
export async function signInProgram(
  program: RoutedProgram,
  origin: string,
  install: string,
  open: (url: URL) => void | Promise<void>,
  store: AgentKeyStore = openAgentKeyStore()
): Promise<CloudWorktable[]> {
  let settle!: (code: string) => void
  let fail!: (error: Error) => void
  const received = new Promise<string>((resolve, reject) => {
    settle = resolve
    fail = reject
  })
  // It can be turned down before anything waits for it.
  received.catch(() => undefined)
  let provider: CloudSignInProvider | undefined
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      if (url.pathname !== "/callback") return new Response("Not found", { status: 404 })
      const code = url.searchParams.get("code")
      if (!code || url.searchParams.get("state") !== provider?.state()) {
        fail(new Error(url.searchParams.get("error_description") ?? "The sign-in was refused."))
        return new Response("Worktable couldn't sign in. Go back to the terminal.", { status: 400 })
      }
      settle(code)
      return new Response("Signed in to Worktable Cloud. You can close this tab.")
    },
  })
  const serverUrl = sharedInstallAddress(origin, install)
  try {
    const client = await cloudLoginClient(origin, install)
    provider = new CloudSignInProvider(store, program, client ? { client: { client_id: client } } : {}, {
      url: `http://127.0.0.1:${server.port}/callback`,
      open,
    })
    if ((await auth(provider, { serverUrl })) !== "AUTHORIZED") {
      const timer = setTimeout(() => fail(new Error("The sign-in wasn't finished in time.")), SIGN_IN_TIMEOUT_MS)
      const code = await received.finally(() => clearTimeout(timer))
      if ((await auth(provider, { serverUrl, authorizationCode: code })) !== "AUTHORIZED") {
        throw new Error("Worktable Cloud didn't accept the sign-in.")
      }
    }
    // Kept only once Cloud answers with it: a sign-in Cloud turns away, such
    // as one without the agent router preview, isn't recorded.
    const response = await fetch(`${serverUrl}/directory`, {
      headers: { Authorization: `Bearer ${provider.current.tokens?.access_token ?? ""}`, [PROGRAM_HEADER]: program },
      redirect: "error",
    })
    const worktables = await directoryOf(response)
    await provider.keep()
    keepCloudDirectory(program, { origin, install }, worktables)
    return worktables
  } finally {
    void server.stop(true)
  }
}

/**
 * A current access token for a program's Cloud sign-in, refreshed when it is
 * about to run out. Null when the program isn't signed in, or no longer as `at`.
 */
export async function cloudAccessToken(
  program: RoutedProgram,
  store: AgentKeyStore = openAgentKeyStore(),
  options: { force?: boolean; at?: CloudSignInAt } = {}
): Promise<string | null> {
  const at = options.at ?? currentSignIn(program)
  if (!at) return null
  const token = await tokenFor(program, at, store, options.force === true)
  // The key store holds one sign-in per program: a token read after it
  // changed belongs to another Cloud, and never goes to this one's address.
  return token && stillSignedIn(program, at) ? token : null
}

async function tokenFor(program: RoutedProgram, at: CloudSignInAt, store: AgentKeyStore, force: boolean): Promise<string | null> {
  if (!stillSignedIn(program, at)) return null
  const stored = await readStored(store, program)
  const tokens = stored.tokens
  if (!tokens) return null
  const expiresAt =
    stored.obtainedAt !== undefined && tokens.expires_in !== undefined
      ? stored.obtainedAt + tokens.expires_in * 1000
      : Infinity
  if (!force && expiresAt - REFRESH_EARLY_MS > Date.now()) return tokens.access_token
  if (!tokens.refresh_token) return force ? null : tokens.access_token
  // Refresh tokens are used once: calls at once share one refresh, of this sign-in only.
  const key = `${program} ${at.origin} ${at.install}`
  const running = refreshing.get(key)
  if (running) return await running
  const refresh = (async () => {
    const provider = new CloudSignInProvider(store, program, stored, undefined, at)
    // With tokens that carry a refresh token, auth() refreshes them, each
    // request bounded so a stalled sign-in can't hold up the bridge.
    const bounded: typeof fetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) =>
      fetch(input, { ...init, signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS) })) as typeof fetch
    const result = await auth(provider, { serverUrl: sharedInstallAddress(at.origin, at.install), fetchFn: bounded }).catch(() => null)
    return result === "AUTHORIZED" ? (provider.current.tokens?.access_token ?? null) : null
  })()
  refreshing.set(key, refresh)
  try {
    return await refresh
  } finally {
    refreshing.delete(key)
  }
}

/** A refresh in progress, per program and sign-in. */
const refreshing = new Map<string, Promise<string | null>>()

/** The Worktables Cloud's router lists for a program, as `/directory` answers. */
export interface CloudWorktable {
  handle: string
  name: string
  kind: "personal" | "team"
  access: "edit" | "read-reply" | "read-only" | "custom"
  spaces: Array<{ id: string; name: string }>
  isDefault: boolean
  available: boolean
}

export class CloudSignInNeeded extends Error {}

/** Fetch at a program's Cloud address with its current token, refreshing once on a 401. */
export async function cloudFetch(
  program: RoutedProgram,
  path: string,
  init: RequestInit = {},
  store: AgentKeyStore = openAgentKeyStore()
): Promise<Response> {
  const at = currentSignIn(program)
  if (!at) throw new CloudSignInNeeded("Sign in to Worktable Cloud with `worktable login`.")
  // Each token is checked against this sign-in, so a retry after the person
  // signs in elsewhere never sends the new sign-in's token here.
  const send = async (force: boolean) => {
    const token = await cloudAccessToken(program, store, { force, at })
    if (!token) throw new CloudSignInNeeded("Sign in to Worktable Cloud again with `worktable login`.")
    const headers = new Headers(init.headers)
    headers.set("Authorization", `Bearer ${token}`)
    headers.set(PROGRAM_HEADER, program)
    return fetch(`${sharedInstallAddress(at.origin, at.install)}${path}`, { ...init, headers, redirect: "error" })
  }
  const response = await send(false)
  if (response.status !== 401) return response
  await response.body?.cancel()
  return send(true)
}

/** The program's Worktables on Cloud, kept on disk for the bridge's next start. */
export async function cloudDirectory(
  program: RoutedProgram,
  store?: AgentKeyStore,
  signal?: AbortSignal
): Promise<CloudWorktable[]> {
  const at = currentSignIn(program)
  const response = await cloudFetch(program, "/directory", { ...(signal ? { signal } : {}) }, store)
  const worktables = await directoryOf(response)
  // An answer for a sign-in that has since changed isn't kept.
  if (at && stillSignedIn(program, at)) keepCloudDirectory(program, at, worktables)
  return worktables
}

/** The Worktables in Cloud's `/directory` answer, or why Cloud refused. */
async function directoryOf(response: Response): Promise<CloudWorktable[]> {
  const answer = (await response.json().catch(() => null)) as { worktables?: unknown; error?: unknown } | null
  if (!response.ok) {
    throw new Error(typeof answer?.error === "string" ? answer.error : `Worktable Cloud answered ${response.status}.`)
  }
  return Array.isArray(answer?.worktables) ? (answer.worktables as CloudWorktable[]) : []
}

interface CloudDirectoryCache {
  version: 1
  programs: Partial<Record<RoutedProgram, { origin: string; install: string; worktables: CloudWorktable[] }>>
}

function cloudDirectoryPath(): string {
  return join(getAppDir(), "router-cloud.json")
}

function readCloudDirectories(): CloudDirectoryCache {
  try {
    const parsed = JSON.parse(readFileSync(cloudDirectoryPath(), "utf8")) as Partial<CloudDirectoryCache>
    if (parsed.version === 1 && parsed.programs && typeof parsed.programs === "object") return parsed as CloudDirectoryCache
  } catch {
    // None yet, or unreadable: it is only a cache.
  }
  return { version: 1, programs: {} }
}

function keepCloudDirectory(program: RoutedProgram, at: CloudSignInAt | null, worktables: CloudWorktable[]): void {
  const path = cloudDirectoryPath()
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    withFileLock(path, () => {
      const cache = readCloudDirectories()
      if (at) cache.programs[program] = { origin: at.origin, install: at.install, worktables }
      else delete cache.programs[program]
      const tmp = `${path}.tmp.${process.pid}`
      writeFileSync(tmp, `${JSON.stringify(cache)}\n`, { mode: 0o600 })
      renameSync(tmp, path)
    })
  } catch {
    // Only a cache: the next read tries again.
  }
}

/**
 * Forget what Cloud last listed for the program: a new sign-in can be another
 * account at the same install, and a signed-out program reaches none of it.
 */
export function forgetCloudDirectory(program: RoutedProgram): void {
  keepCloudDirectory(program, null, [])
}

/** What Cloud last listed for this sign-in of the program, for naming its Worktables before Cloud answers. */
export function keptCloudDirectory(program: RoutedProgram, at: CloudSignInAt): CloudWorktable[] {
  const kept = readCloudDirectories().programs[program]
  return kept?.origin === at.origin && kept.install === at.install && Array.isArray(kept.worktables) ? kept.worktables : []
}

/** Which of the agent's Cloud Worktables has each old id, by handle; null when Cloud can't say. */
export async function cloudLocate(
  program: RoutedProgram,
  ids: string[],
  store?: AgentKeyStore,
  signal?: AbortSignal
): Promise<Record<string, string[]> | null> {
  const response = await cloudFetch(
    program,
    "/locate",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids }),
      ...(signal ? { signal } : {}),
    },
    store
  )
  if (!response.ok) return null
  const answer = (await response.json().catch(() => null)) as { here?: unknown } | null
  return answer?.here && typeof answer.here === "object" ? (answer.here as Record<string, string[]>) : null
}

export type { CloudSignIn }
