import { claimOrder, defaultWorktable, type Directory, type WorktableEntry } from "./directory.ts"
import {
  ambiguousWorktable,
  conflictingWorktables,
  defaultUnreachable,
  noDefault,
  noWorktables,
  spaceElsewhere,
  unknownWorktable,
  worktableRefused,
  worktableUnreachable,
  type RouterError,
} from "./errors.ts"
import { handleOfId, isWorktableHandle, splitSpaceId } from "./ids.ts"

/** How a call that asks several Worktables is answered. */
export type Merge = "state" | "search" | "pending" | "claim"

export type Route =
  /**
   * One Worktable answers. `unnamed` when nothing in the call named it and
   * the router picked it by the D3 rule, or a write's plain Space id sent
   * it to the Default: if it can't be reached, the write stops there (D4).
   */
  | {
      kind: "one"
      handle: string
      args: Record<string, unknown>
      unnamed?: true
      /**
       * A read of a Space no Worktable lists yet, such as one just made: if
       * `handle` answers with an error, these are asked in turn.
       */
      then?: string[]
    }
  /** Ask every Worktable where these ids are, then route again with the answers. */
  | { kind: "locate"; ids: string[] }
  /** Several Worktables, in this order, answered as `merge` says. */
  | { kind: "fanout"; handles: string[]; merge: Merge; args: Record<string, unknown> }
  | { kind: "error"; error: RouterError }

export interface RouteOptions {
  /** id -> the handles of the Worktables that said it is there. */
  located?: Record<string, string[]>
  /**
   * Whether the tool only reads. A read follows a plain Space id to
   * wherever it is, and one that names no Worktable may go elsewhere when
   * the Default is down. A write does neither. Unset means a write.
   */
  readOnly?: boolean
}

/** The argument the router adds to every tool, and removes before forwarding. */
export const WORKTABLE_ARGUMENT = "worktable"

const WORKTABLE_ARGUMENT_SCHEMA = {
  type: "string",
  description:
    "The Worktable to use, by name or @handle. Leave it out to use the one an id or space@handle names, or else your Default Worktable.",
} as const

/** The tool list with the `worktable` argument added to each tool's input. */
export function withWorktableArgument<T extends { inputSchema: object }>(tools: T[]): T[] {
  return tools.map((tool) => {
    const schema = tool.inputSchema as { properties?: Record<string, unknown> }
    if (schema.properties && Object.hasOwn(schema.properties, WORKTABLE_ARGUMENT)) return tool
    return {
      ...tool,
      inputSchema: {
        ...schema,
        properties: { ...schema.properties, [WORKTABLE_ARGUMENT]: WORKTABLE_ARGUMENT_SCHEMA },
      },
    }
  })
}

/** Tools that, when nothing names a Worktable, ask every one of them. */
const FANOUT: Record<string, Merge> = {
  worktable_state: "state",
  worktable_search: "search",
  search: "search",
  worktable_pending: "pending",
  worktable_delivery_claim: "claim",
}

/**
 * The arguments a Worktable itself reads a Space from: `spaceId` and a
 * move's `toSpaceId`, at the top level or inside these. Other objects, such
 * as a Record's data, hold the agent's content and never route a call.
 */
const SPACE_KEYS = new Set(["spaceId", "toSpaceId"])
const SPACE_CONTAINERS = ["scope", "location"]
/** Arguments, at the top level or inside these, that hold an id. */
const ID_CONTAINERS = ["scope", "assignResponse"]
const ID_KEYS = new Set([
  "threadId",
  "messageId",
  "annotationId",
  "leaseId",
  "deliveryLeaseId",
  "inReplyTo",
  "responseTo",
  "replyTo",
])
/** Old ids the server can locate; messages and comments it can't. */
const LOCATABLE_ID = /^(?:thr|lease)_[A-Za-z0-9_-]{12,}$/
const FETCH_ID_PREFIX = "wt1."

interface Reference {
  /** How the agent wrote it, for messages. */
  label: string
  value: string
}

/** Each string under one of `keys`, at the top level or inside one of `containers`. */
function references(args: Record<string, unknown>, keys: Set<string>, containers: string[]): Reference[] {
  const found: Reference[] = []
  const visit = (object: Record<string, unknown>, prefix: string) => {
    for (const key of keys) {
      const value = object[key]
      if (typeof value === "string") found.push({ label: `${prefix}${key}`, value })
    }
  }
  visit(args, "")
  for (const key of containers) {
    const nested = args[key]
    if (nested && typeof nested === "object" && !Array.isArray(nested))
      visit(nested as Record<string, unknown>, `${key}.`)
  }
  return found
}

/**
 * What a fetch id points at: its Worktable's handle from `w` (null in an id
 * made without one) and its Space. Undefined for anything the router can't read.
 */
function fetchTarget(id: string): { handle: string | null; spaceId?: string } | undefined {
  if (!id.startsWith(FETCH_ID_PREFIX)) return undefined
  try {
    const base64 = id.slice(FETCH_ID_PREFIX.length).replace(/-/g, "+").replace(/_/g, "/")
    const target: unknown = JSON.parse(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "=")))
    if (!target || typeof target !== "object") return undefined
    const { w, spaceId } = target as { w?: unknown; spaceId?: unknown }
    return {
      handle: typeof w === "string" ? w : null,
      ...(typeof spaceId === "string" ? { spaceId } : {}),
    }
  } catch {
    return undefined
  }
}

function byHandle(directory: Directory, handle: string): WorktableEntry | undefined {
  return directory.worktables.find((worktable) => worktable.handle === handle)
}

/** The Worktables whose ids carry `handle`: several when they are Spaces shared from the same one. */
function byIdHandle(directory: Directory, handle: string): WorktableEntry[] {
  return directory.worktables.filter((worktable) => (worktable.idHandle ?? worktable.handle) === handle)
}

/** A handle, `@handle`, or the exact name in any case of a Worktable or a shared Space. */
function named(directory: Directory, given: string): WorktableEntry[] {
  const value = given.trim()
  const handle = value.startsWith("@") ? value.slice(1) : value
  const exact = byHandle(directory, handle.toLowerCase())
  if (exact) return [exact]
  const name = value.toLowerCase()
  return directory.worktables.filter((worktable) =>
    [worktable.name, ...(worktable.shared ? worktable.spaces.map((space) => space.name) : [])].some(
      (candidate) => candidate.trim().toLowerCase() === name
    )
  )
}

/**
 * Where a tool call goes. In order, the first that names a Worktable wins:
 * 1. the `worktable` argument;
 * 2. a `spaceId` written `space@handle`;
 * 3. a handle inside an id, or a fetch id's `w`;
 * 4. an old thread or lease id, through `locate`;
 * 5. a plain `spaceId`: a read goes to the Default if it has it, else to the
 *    one Worktable that does. A write always means the Default: if the
 *    Default doesn't have the Space, the write goes nowhere and the agent is
 *    told where it is. With the Default down it gets D4, never another
 *    Worktable; the Default's last known Spaces say where a Space is then;
 * 6. nothing: search, pending, claims and the Worktable list ask every
 *    Worktable; anything else goes to the Default if the agent is in it,
 *    else to its only Worktable, else the agent is asked to choose (D3).
 *    A write never goes anywhere else when the Default is down (D4).
 *
 * Arguments that name different Worktables in steps 1 to 3 are refused, so
 * a call never lands anywhere but where every id and Space in it points.
 */
export function routeCall(
  call: { name: string; arguments?: Record<string, unknown> },
  directory: Directory,
  options: RouteOptions = {}
): Route {
  const { [WORKTABLE_ARGUMENT]: worktableArgument, ...args } = call.arguments ?? {}
  const merge = FANOUT[call.name]
  const fetched =
    call.name === "fetch" && typeof args["id"] === "string" ? fetchTarget(args["id"]) : undefined
  const spaces = references(args, SPACE_KEYS, SPACE_CONTAINERS)
  // A result id from a Worktable that doesn't put itself in its ids still
  // names its Space. Unlike a Space the agent names, it never means the
  // Default just because the Default has a Space by that name.
  const unqualified = fetched?.handle === null
  if (unqualified && fetched.spaceId) spaces.push({ label: "This result id", value: fetched.spaceId })
  // worktable_state with a Space describes that Space, not the Worktables.
  const fanout = merge === "state" && spaces.length > 0 ? undefined : merge
  const to = (handle: string, unnamed = false): Route =>
    fanout
      ? { kind: "fanout", handles: [handle], merge: fanout, args: ownSpaceIds(args, handle) }
      : { kind: "one", handle, args: ownSpaceIds(args, handle), ...(unnamed ? { unnamed: true as const } : {}) }
  const error = (routerError: RouterError): Route => ({ kind: "error", error: routerError })

  // Steps 1 to 3: everything that names a Worktable outright must agree.
  const picked: { chosen?: { handle: string; label: string } } = {}
  const choose = (handle: string, label: string): RouterError | undefined => {
    const { chosen } = picked
    if (!chosen) picked.chosen = { handle, label }
    else if (chosen.handle !== handle) return conflictingWorktables(chosen.label, label)
    return undefined
  }
  if (typeof worktableArgument === "string" && worktableArgument.trim()) {
    const matches = named(directory, worktableArgument)
    if (matches.length === 0) return error(unknownWorktable(JSON.stringify(worktableArgument), directory))
    if (matches.length > 1)
      return error(ambiguousWorktable(`Several Worktables are called ${JSON.stringify(worktableArgument)}`, matches))
    choose(matches[0]!.handle, `worktable ${JSON.stringify(worktableArgument)}`)
  }
  for (const space of spaces) {
    const { handle } = splitSpaceId(space.value)
    if (handle === null) continue
    if (!isWorktableHandle(handle) || !byHandle(directory, handle))
      return error(unknownWorktable(`${space.label} ${JSON.stringify(space.value)}`, directory))
    const conflict = choose(handle, `${space.label} ${JSON.stringify(space.value)}`)
    if (conflict) return error(conflict)
  }
  const old: string[] = []
  // Ids of one Worktable that shares several Spaces with the person.
  const split: Array<{ id: string; label: string; among: WorktableEntry[] }> = []
  const chooseById = (handle: string, id: string, label: string): RouterError | undefined => {
    const among = byIdHandle(directory, handle)
    if (among.length === 0) return unknownWorktable(label, directory)
    if (among.length === 1) return choose(among[0]!.handle, label)
    split.push({ id, label, among })
    return undefined
  }
  for (const { value } of references(args, ID_KEYS, ID_CONTAINERS)) {
    const handle = handleOfId(value)
    if (handle === null) {
      if (LOCATABLE_ID.test(value)) old.push(value)
      continue
    }
    const wrong = chooseById(handle, value, value)
    if (wrong) return error(wrong)
  }
  if (fetched) {
    const id = args["id"] as string
    if (fetched.handle) {
      const wrong = chooseById(fetched.handle, id, "This result id")
      if (wrong) return error(wrong)
    } else old.push(id)
  }
  // Which of them: the one the rest of the call names, or whose Space it does.
  const spaceIds = [...spaces.map((space) => space.value), ...(fetched?.handle && fetched.spaceId ? [fetched.spaceId] : [])]
  for (const { id, label, among } of split) {
    const { chosen } = picked
    if (chosen) {
      if (!among.some((worktable) => worktable.handle === chosen.handle)) return error(conflictingWorktables(chosen.label, label))
      continue
    }
    const has = among.filter((worktable) => worktable.spaces.some((space) => spaceIds.includes(space.id)))
    if (has.length === 1) choose(has[0]!.handle, label)
    else if (LOCATABLE_ID.test(id)) old.push(id)
    else return error(ambiguousWorktable(`${label} could be from several Spaces`, among))
  }
  if (picked.chosen) return to(picked.chosen.handle)

  // Step 4: ids from before handles. Where the host has asked, use that.
  if (old.length > 0 && directory.worktables.length > 1) {
    const located = options.located ?? {}
    const unasked = old.filter((id) => !Object.hasOwn(located, id) && !id.startsWith(FETCH_ID_PREFIX))
    if (unasked.length > 0) return { kind: "locate", ids: unasked }
    let found: { handle: string; id: string } | undefined
    for (const id of old) {
      const here = (located[id] ?? []).filter((handle) => byHandle(directory, handle))
      if (here.length > 1)
        return error(
          ambiguousWorktable(
            `${id} is in several Worktables`,
            here.map((handle) => byHandle(directory, handle)!)
          )
        )
      if (here.length === 1) {
        if (found && found.handle !== here[0]) return error(conflictingWorktables(found.id, id))
        found = { handle: here[0]!, id }
      }
    }
    // None said here: the call goes on, and its Worktable answers not found.
    if (found) return to(found.handle)
    // An id from a Worktable that shares several Spaces never goes anywhere
    // else: any of them answers that it isn't there, or that it's offline.
    const from = split.find(({ id }) => old.includes(id))
    if (from) return to(from.among[0]!.handle)
  }

  // Step 5: Spaces named without their Worktable.
  const home = defaultWorktable(directory)
  const plain = [...new Set(spaces.map((space) => space.value))]
  const has = (worktable: WorktableEntry, id: string) => worktable.spaces.some((candidate) => candidate.id === id)
  const holding = (ids: string[]) => directory.worktables.filter((worktable) => ids.every((id) => has(worktable, id)))
  if (plain.length > 0 && !options.readOnly && !unqualified) {
    // A write always means the Default, or the only Worktable when there's
    // no Default. Another Worktable's claim to have the Space never draws it.
    const all = directory.worktables
    const target = home ?? (all.length === 1 ? all[0] : undefined)
    const missing = target ? plain.filter((id) => !has(target, id)) : plain
    const others = (ids: string[]) => {
      const found = holding(ids).filter((worktable) => worktable !== target)
      return found.length > 0 || ids.length === 1 ? found : holding(ids.slice(0, 1)).filter((worktable) => worktable !== target)
    }
    const elsewhere = missing.length > 0 ? others(missing) : []
    if (target) {
      // A down Default is judged by its last known Spaces. Without them, or
      // with nowhere else to point to, the write waits for it (D4).
      const known = target.available || target.spaces.length > 0
      if (missing.length === 0 || elsewhere.length === 0 || !known) {
        if (target.available) return to(target.handle, true)
        return error(down(target, holding(plain).filter((worktable) => worktable !== target && worktable.available)))
      }
      return error(spaceElsewhere(missing, target, elsewhere))
    }
    if (elsewhere.length > 0) return error(spaceElsewhere(plain, undefined, elsewhere))
    // No Default, and no Worktable has it: step 6 asks which one.
  } else if (plain.length > 0) {
    // A read follows the Spaces: the Default if it has them all, else the
    // one Worktable that does. When none has them all (a move to a Space
    // made since the list was read), the first one decides.
    const all = holding(plain)
    const holders = all.length > 0 ? all : holding(plain.slice(0, 1))
    if (home && holders.includes(home) && !unqualified) return to(home.handle)
    if (holders.length === 1) return to(holders[0]!.handle)
    if (holders.length > 1)
      return error(
        ambiguousWorktable(
          `Several Worktables have ${plain.length > 1 ? "the Spaces" : "a Space"} ${plain.map((id) => JSON.stringify(id)).join(" and ")}`,
          holders
        )
      )
  }

  // Step 6: nothing names a Worktable.
  if (directory.worktables.length === 0) return error(noWorktables())
  if (unqualified && directory.worktables.length > 1)
    return error(ambiguousWorktable("This result id doesn't say which Worktable it's from", directory.worktables))
  const order = claimOrder(directory)
  if (fanout) return { kind: "fanout", handles: order, merge: fanout, args }
  const all = directory.worktables
  if (options.readOnly) {
    // Reads continue wherever is up, the Default first.
    const up = order.map((handle) => byHandle(directory, handle)!).filter((worktable) => worktable.available)
    if (up.length === 0) return error(down(home ?? byHandle(directory, order[0]!)!, [], false))
    // A Space none lists may be new: the others are asked if the first has none.
    if (plain.length > 0 && up.length > 1)
      return { kind: "one", handle: up[0]!.handle, args, unnamed: true, then: up.slice(1).map((worktable) => worktable.handle) }
    return to(up[0]!.handle, true)
  }
  const pick = home ?? (all.length === 1 ? all[0] : undefined)
  if (!pick) return error(noDefault(all, directory.chooseDefaultAt))
  if (!pick.available) return error(down(pick, all.filter((worktable) => worktable !== pick && worktable.available)))
  return to(pick.handle, true)
}

/**
 * Why a Worktable the call needs is unavailable: it turned the agent away,
 * or it can't be reached. A write for the Default waits for it (D4) unless
 * `waits` is false.
 */
function down(target: WorktableEntry, others: WorktableEntry[], waits = true): RouterError {
  if (target.refused) return worktableRefused(target)
  return waits && target.isDefault ? defaultUnreachable(target.name, others) : worktableUnreachable(target)
}

/**
 * The call's arguments as the Worktable at `handle` takes them: a Space it
 * names as `space@handle` is its own plain Space id. Released Worktables
 * don't read the handle form; the router has already chosen by it.
 */
export function ownSpaceIds(args: Record<string, unknown>, handle: string): Record<string, unknown> {
  const own = (value: Record<string, unknown>) => {
    let changed: Record<string, unknown> | null = null
    for (const key of ["spaceId", "toSpaceId"]) {
      const spaceId = value[key]
      if (typeof spaceId !== "string") continue
      const split = splitSpaceId(spaceId)
      if (split.handle !== handle) continue
      changed ??= { ...value }
      changed[key] = split.spaceId
    }
    return changed ?? value
  }
  let result = own(args)
  // Where a Space is named inside an argument: pending's scope and a thread's location.
  for (const key of ["scope", "location"]) {
    const nested = result[key]
    if (!nested || typeof nested !== "object" || Array.isArray(nested)) continue
    const owned = own(nested as Record<string, unknown>)
    if (owned !== nested) result = { ...result, [key]: owned }
  }
  return result
}
