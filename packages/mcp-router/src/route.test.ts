import { describe, expect, it } from "bun:test"
import fc from "fast-check"
import type { Directory, WorktableEntry } from "./directory.ts"
import { routeCall, type Route } from "./route.ts"

const ANA = "k7q2m9xd"
const ACME = "p3x8w2ra"
const NORTHWIND = "n4w9r2tb"

function entry(handle: string, name: string, spaces: string[], extra: Partial<WorktableEntry> = {}): WorktableEntry {
  return {
    handle,
    name,
    kind: extra.isDefault ? "personal" : "team",
    access: "edit",
    spaces: spaces.map((id) => ({ id, name: id })),
    isDefault: false,
    available: true,
    ...extra,
  }
}

function directory(...worktables: WorktableEntry[]): Directory {
  return { worktables }
}

const ana = entry(ANA, "Ana's Worktable", ["general", "notes"], { isDefault: true })
const acme = entry(ACME, "Acme", ["general", "sales", "projects"])
const northwind = entry(NORTHWIND, "Northwind", ["projects", "research"])
const all = directory(ana, acme, northwind)

const thread = (handle: string) => `thr_${handle}_${"a".repeat(16)}`
const oldThread = `thr_${"q".repeat(16)}`
function fetchId(target: Record<string, unknown>): string {
  return `wt1.${btoa(JSON.stringify(target)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`
}

type Row = [
  step: string,
  call: { name: string; arguments: Record<string, unknown> },
  expected: Partial<Route> & { code?: string },
  dir: Directory,
]

const rows: Row[] = [
  ["content isn't an address", {
    name: "worktable_records_create",
    arguments: { spaceId: "general", collectionId: "c", metadata: { threadId: thread(ACME) }, data: { spaceId: `x@${NORTHWIND}` } },
  }, { kind: "one", handle: ANA, unnamed: true }, all],
  ["a write to a Space, no Default", { name: "worktable_docs_write", arguments: { spaceId: "sales", docPath: "a" } },
    { code: "space_elsewhere" }, directory(acme, northwind)],
  ["a create, no Default", { name: "worktable_spaces_write", arguments: { name: "Plans" } },
    { code: "ambiguous_worktable" }, directory(acme, northwind)],
]

// Two Spaces Ana was given a link to, both in Olu's Worktable.
const OLU = "w8r4t2k6"
const house = entry("h5s7e9q3", "House Project, shared by Olu", ["house-project"], { shared: true, idHandle: OLU, spaces: [{ id: "house-project", name: "House Project" }] })
const garden = entry("g2d4n6x8", "Garden, shared by Olu", ["garden"], { shared: true, idHandle: OLU, spaces: [{ id: "garden", name: "Garden" }] })
const shared = directory(ana, house, garden)
const message = `msg_${OLU}_${"b".repeat(16)}`

rows.push(
  ["a shared Space by its name", { name: "worktable_docs_write", arguments: { worktable: "house project", docPath: "a" } },
    { kind: "one", handle: house.handle }, shared],
  ["an id from the only Space shared from a Worktable", { name: "worktable_threads_post", arguments: { threadId: thread(OLU) } },
    { kind: "one", handle: house.handle }, directory(ana, house)],
  ["an id from one of two Spaces of a Worktable asks them", { name: "worktable_threads_post", arguments: { threadId: thread(OLU) } },
    { kind: "locate", ids: [thread(OLU)] }, shared],
  ["the Space named with an id says which", { name: "worktable_threads_post", arguments: { threadId: thread(OLU), spaceId: "garden@g2d4n6x8" } },
    { kind: "one", handle: garden.handle, args: { threadId: thread(OLU), spaceId: "garden" } }, shared],
  ["a result id's own Space says which", { name: "fetch", arguments: { id: fetchId({ w: OLU, spaceId: "garden", path: "a" }) } },
    { kind: "one", handle: garden.handle }, shared],
  ["an id nobody can look up is asked about", { name: "worktable_threads_update", arguments: { messageId: message } },
    { code: "ambiguous_worktable" }, shared],
  ["an id from a shared Space never goes with another Worktable's", { name: "worktable_threads_post", arguments: { threadId: thread(OLU), spaceId: `general@${ANA}` } },
    { code: "wrong_worktable" }, shared],
  ["new work never lands in a shared Space by itself", { name: "worktable_docs_write", arguments: { spaceId: "house-project", docPath: "a" } },
    { code: "space_elsewhere" }, shared],
)

describe("routing a call", () => {
  it.each(rows)("%s", (_step, call, expected, dir) => {
    const route = routeCall(call, dir, {})
    const { code, ...shape } = expected
    if (code) expect(route).toMatchObject({ kind: "error", error: { code } })
    else expect(route).toMatchObject(shape)
  })

  it("never sends a shared Space's id to the Default when its Worktable is offline", () => {
    const call = { name: "worktable_threads_post", arguments: { threadId: thread(OLU) } }
    expect(routeCall(call, shared, { located: { [thread(OLU)]: [] } })).toMatchObject({ kind: "one", handle: house.handle })
  })
})

describe("an id or Space that carries a handle", () => {
  const HANDLE_CHARS = "0123456789abcdefghjkmnpqrstvwxyz".split("")
  const handle = fc.string({ unit: fc.constantFrom(...HANDLE_CHARS), minLength: 8, maxLength: 8 })
  const worktables = fc
    .uniqueArray(
      fc.record({ handle, name: fc.constantFrom("Ana", "Acme", "Northwind", "acme", "Ana"), available: fc.boolean() }),
      { minLength: 1, maxLength: 4, selector: (worktable) => worktable.handle }
    )
    .chain((list) =>
      fc.record({
        list: fc.constant(list),
        defaultIndex: fc.option(fc.nat({ max: list.length - 1 })),
        spaces: fc.array(fc.subarray(["general", "sales", "projects"]), { minLength: list.length, maxLength: list.length }),
      })
    )
    .map(({ list, defaultIndex, spaces }) =>
      directory(
        ...list.map((worktable, index) =>
          entry(worktable.handle, worktable.name, spaces[index]!, {
            available: worktable.available,
            isDefault: index === defaultIndex,
          })
        )
      )
    )
  // A reference that names handle h, in each form a call can carry one.
  // Only fetch reads its id argument as a result id.
  const reference = (h: string, name: string) =>
    fc.oneof(
      fc.constant<[string, unknown]>(["spaceId", `general@${h}`]),
      fc.constant<[string, unknown]>(["toSpaceId", `sales@${h}`]),
      fc.constant<[string, unknown]>(["location", { kind: "space", spaceId: `sales@${h}` }]),
      fc.constant<[string, unknown]>(["threadId", `thr_${h}_${"b".repeat(16)}`]),
      fc.constant<[string, unknown]>(["messageId", `msg_${h}_${"c".repeat(16)}`]),
      fc.constant<[string, unknown]>(["annotationId", `ann_${h}_${"d".repeat(12)}`]),
      fc.constant<[string, unknown]>(["leaseId", `lease_${h}_${"e".repeat(24)}`]),
      fc.constant<[string, unknown]>(["scope", { threadId: `thr_${h}_${"f".repeat(16)}` }]),
      fc.constant<[string, unknown]>(
        name === "fetch"
          ? ["id", fetchId({ kind: "doc", spaceId: "general", docPath: "a", w: h })]
          : ["inReplyTo", `msg_${h}_${"g".repeat(16)}`]
      )
    )
  const tool = fc.constantFrom(
    "fetch", "search", "worktable_state", "worktable_search", "worktable_pending", "worktable_delivery_claim",
    "worktable_docs_read", "worktable_docs_write", "worktable_threads_post", "worktable_threads_read"
  )

  it("never routes anywhere else", () => {
    fc.assert(
      fc.property(
        worktables.chain((dir) =>
          fc.record({
            dir: fc.constant(dir),
            target: fc.constantFrom(...dir.worktables.map((worktable) => worktable.handle)),
            other: fc.constantFrom(...dir.worktables.map((worktable) => worktable.handle)),
            name: tool,
          })
        ).chain(({ dir, target, other, name }) =>
          fc.record({
            dir: fc.constant(dir),
            target: fc.constant(target),
            name: fc.constant(name),
            carried: reference(target, name),
            extra: fc.array(fc.oneof(reference(other, name), reference(target, name)), { maxLength: 2 }),
            worktable: fc.option(fc.constantFrom(other, target, "Acme", "Ana", "Globex")),
            plain: fc.option(fc.constantFrom("general", "sales", "projects")),
            located: fc.dictionary(fc.constant(oldThread), fc.subarray(dir.worktables.map((w) => w.handle))),
            readOnly: fc.boolean(),
          })
        ),
        ({ dir, target, name, carried, extra, worktable, plain, located, readOnly }) => {
          const args: Record<string, unknown> = {}
          for (const [key, value] of [...extra, carried]) args[key] = value
          if (worktable !== null) args["worktable"] = worktable
          if (plain !== null && !("spaceId" in args)) args["spaceId"] = plain
          const route = routeCall({ name, arguments: args }, dir, { located, readOnly })
          if (route.kind === "one") expect(route.handle).toBe(target)
          else if (route.kind === "fanout") expect(route.handles).toEqual([target])
          else expect(route.kind).toBe("error")
        }
      ),
      { numRuns: 2000 }
    )
  })
})
