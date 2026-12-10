import { getAppDir } from "@worktable/server/app-storage"
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { withFileLock } from "./file-lock.ts"

// What the routing bridge knows about this computer: the Worktables its agents
// reach, which one is the Default, and where their keys are kept. Never a key.

export type KeyStoreKind = "keychain" | "file"

export interface RouterWorktable {
  handle: string
  name: string
  kind: "this-computer" | "self-hosted"
  /** The MCP address, for a Worktable on another computer. */
  address?: string
}

/**
 * This computer's programs signed in to Worktable Cloud with `worktable
 * login`: each at its own install, for every Worktable its agent is in.
 */
export interface CloudSignIn {
  origin: string
  /** Each signed-in program's install id. */
  installs: Partial<Record<"codex" | "claude-code", string>>
  /** The Cloud entries each program had, put back by `worktable logout`. */
  folded?: Partial<Record<"codex" | "claude-code", Array<{ entry: string; url: string }>>>
}

export interface RouterState {
  version: 1
  /** The Default Worktable's handle. With Cloud signed in, Cloud's Default wins. */
  default?: string
  worktables: RouterWorktable[]
  /** Where agent keys were found to work when this computer was set up. */
  keys?: KeyStoreKind
  cloud?: CloudSignIn
}

export class RouterStateError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "RouterStateError"
  }
}

/** Whether two MCP addresses are the same, ignoring a trailing slash. */
export function sameAddress(left: string, right: string): boolean {
  const normal = (value: string) => {
    try {
      return new URL(value).href.replace(/\/+$/, "")
    } catch {
      return value.replace(/\/+$/, "")
    }
  }
  return normal(left) === normal(right)
}

/**
 * Where this computer already reaches the Worktable with this handle, when
 * that is somewhere other than `address`. A Worktable names its own handle,
 * so a key kept for a handle must only ever go to the one address it came from.
 */
export function handleElsewhere(state: RouterState | null, handle: string, address: string): string | null {
  const listed = state?.worktables.find((worktable) => worktable.handle === handle)
  if (!listed) return null
  if (listed.kind === "this-computer") return "this computer"
  return listed.address && !sameAddress(listed.address, address) ? listed.address : null
}

export function routerStatePath(): string {
  return join(getAppDir(), "router.json")
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function parseWorktable(value: unknown): RouterWorktable | null {
  if (!isObject(value)) return null
  const { handle, name, kind, address } = value
  if (typeof handle !== "string" || typeof name !== "string") return null
  if (kind !== "this-computer" && kind !== "self-hosted") return null
  if (address !== undefined && typeof address !== "string") return null
  return { handle, name, kind, ...(address === undefined ? {} : { address }) }
}

const PROGRAMS = ["codex", "claude-code"] as const

/** The Cloud sign-in, keeping only what it can read. */
function parseCloud(value: unknown): CloudSignIn | undefined {
  if (!isObject(value) || typeof value["origin"] !== "string") return undefined
  const installs: CloudSignIn["installs"] = {}
  const folded: NonNullable<CloudSignIn["folded"]> = {}
  for (const program of PROGRAMS) {
    const install = isObject(value["installs"]) ? value["installs"][program] : undefined
    if (typeof install === "string") installs[program] = install
    const entries = isObject(value["folded"]) ? value["folded"][program] : undefined
    if (Array.isArray(entries))
      folded[program] = entries.filter(
        (entry): entry is { entry: string; url: string } =>
          isObject(entry) && typeof entry["entry"] === "string" && typeof entry["url"] === "string"
      )
  }
  return { origin: value["origin"], installs, ...(Object.keys(folded).length ? { folded } : {}) }
}

function parse(text: string, path: string): RouterState {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new RouterStateError(`${path} isn't valid JSON.`)
  }
  if (!isObject(parsed) || parsed["version"] !== 1) {
    throw new RouterStateError(`${path} was written by another version of Worktable.`)
  }
  const keys = parsed["keys"]
  if (keys !== undefined && keys !== "keychain" && keys !== "file") {
    throw new RouterStateError(`${path} names an unknown key store.`)
  }
  const fallback = parsed["default"]
  const worktables = Array.isArray(parsed["worktables"]) ? parsed["worktables"].map(parseWorktable) : []
  if (worktables.some((entry) => entry === null)) {
    throw new RouterStateError(`${path} lists a Worktable it can't read.`)
  }
  const cloud = parseCloud(parsed["cloud"])
  return {
    version: 1,
    ...(typeof fallback === "string" ? { default: fallback } : {}),
    worktables: worktables as RouterWorktable[],
    ...(keys === undefined ? {} : { keys }),
    ...(cloud ? { cloud } : {}),
  }
}

/** This computer's router state, or null before anything was set up. */
export function readRouterState(): RouterState | null {
  const path = routerStatePath()
  if (!existsSync(path)) return null
  return parse(readFileSync(path, "utf8"), path)
}

/** Read, change and write router.json as one step, readable only by this user. */
export function updateRouterState(change: (state: RouterState) => void): RouterState {
  const path = routerStatePath()
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  return withFileLock(path, () => {
    const state = readRouterState() ?? { version: 1, worktables: [] }
    change(state)
    const tmp = `${path}.tmp.${process.pid}`
    writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 })
    chmodSync(tmp, 0o600)
    renameSync(tmp, path)
    return state
  })
}
