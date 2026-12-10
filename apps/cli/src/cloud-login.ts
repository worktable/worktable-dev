import { auth, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js"
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js"
import { randomBytes } from "node:crypto"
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

/** What the key store keeps for one program's Cloud sign-in. */
interface StoredSignIn {
  client?: OAuthClientInformationMixed
  tokens?: OAuthTokens
  /** When `tokens` arrived, for their `expires_in`. */
  obtainedAt?: number
  /** The address the client registered to return to; a refresh names it too. */
  redirectUrl?: string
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
  constructor(
    store: AgentKeyStore,
    program: RoutedProgram,
    stored: StoredSignIn,
    redirect?: { url: string; open: (url: URL) => void | Promise<void> }
  ) {
    this.store = store
    this.program = program
    this.stored = stored
    this.redirect = redirect
    this.provisional = redirect !== undefined
  }

  /** Keep what this sign-in has, replacing the program's earlier one. */
  async keep(): Promise<void> {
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
 * Sign one program in at its install's shared address: the person approves
 * in the browser once, and the tokens go to the key store.
 */
export async function signInProgram(
  program: RoutedProgram,
  origin: string,
  install: string,
  open: (url: URL) => void | Promise<void>,
  store: AgentKeyStore = openAgentKeyStore()
): Promise<void> {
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
    provider = new CloudSignInProvider(store, program, {}, {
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
    await provider.keep()
  } finally {
    void server.stop(true)
  }
}

/**
 * A current access token for a program's Cloud sign-in, refreshed when it is
 * about to run out. Null when the program isn't signed in.
 */
export async function cloudAccessToken(
  program: RoutedProgram,
  store: AgentKeyStore = openAgentKeyStore(),
  options: { force?: boolean } = {}
): Promise<string | null> {
  const signIn = readRouterState()?.cloud
  const install = signIn?.installs[program]
  if (!signIn || !install) return null
  const stored = await readStored(store, program)
  const tokens = stored.tokens
  if (!tokens) return null
  const expiresAt =
    stored.obtainedAt !== undefined && tokens.expires_in !== undefined
      ? stored.obtainedAt + tokens.expires_in * 1000
      : Infinity
  if (!options.force && expiresAt - REFRESH_EARLY_MS > Date.now()) return tokens.access_token
  if (!tokens.refresh_token) return options.force ? null : tokens.access_token
  // Refresh tokens are used once: calls at once share one refresh.
  const running = refreshing.get(program)
  if (running) return await running
  const refresh = (async () => {
    const provider = new CloudSignInProvider(store, program, stored)
    // With tokens that carry a refresh token, auth() refreshes them, each
    // request bounded so a stalled sign-in can't hold up the bridge.
    const bounded: typeof fetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) =>
      fetch(input, { ...init, signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS) })) as typeof fetch
    const result = await auth(provider, { serverUrl: sharedInstallAddress(signIn.origin, install), fetchFn: bounded }).catch(() => null)
    return result === "AUTHORIZED" ? (provider.current.tokens?.access_token ?? null) : null
  })()
  refreshing.set(program, refresh)
  try {
    return await refresh
  } finally {
    refreshing.delete(program)
  }
}

/** A refresh in progress, per program. */
const refreshing = new Map<RoutedProgram, Promise<string | null>>()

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
  const signIn = readRouterState()?.cloud
  const install = signIn?.installs[program]
  if (!signIn || !install) throw new CloudSignInNeeded("Sign in to Worktable Cloud with `worktable login`.")
  const send = (token: string) => {
    const headers = new Headers(init.headers)
    headers.set("Authorization", `Bearer ${token}`)
    headers.set(PROGRAM_HEADER, program)
    return fetch(`${sharedInstallAddress(signIn.origin, install)}${path}`, { ...init, headers, redirect: "error" })
  }
  const token = await cloudAccessToken(program, store)
  if (!token) throw new CloudSignInNeeded("Sign in to Worktable Cloud again with `worktable login`.")
  const response = await send(token)
  if (response.status !== 401) return response
  await response.body?.cancel()
  const fresh = await cloudAccessToken(program, store, { force: true })
  if (!fresh) throw new CloudSignInNeeded("Sign in to Worktable Cloud again with `worktable login`.")
  return send(fresh)
}

/** The program's Worktables on Cloud. */
export async function cloudDirectory(
  program: RoutedProgram,
  store?: AgentKeyStore,
  signal?: AbortSignal
): Promise<CloudWorktable[]> {
  const response = await cloudFetch(program, "/directory", { ...(signal ? { signal } : {}) }, store)
  const answer = (await response.json().catch(() => null)) as { worktables?: unknown; error?: unknown } | null
  if (!response.ok) {
    throw new Error(typeof answer?.error === "string" ? answer.error : `Worktable Cloud answered ${response.status}.`)
  }
  return Array.isArray(answer?.worktables) ? (answer.worktables as CloudWorktable[]) : []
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
