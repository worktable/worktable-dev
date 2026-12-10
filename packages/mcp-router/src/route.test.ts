import { describe, expect, it } from "bun:test"
import fc from "fast-check"
import { routedInstructions, type Directory, type WorktableEntry } from "./directory.ts"
import { routeCall, withWorktableArgument, type Route, type RouteOptions } from "./route.ts"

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
const defaultDown = directory({ ...ana, available: false }, acme, northwind)

const thread = (handle: string) => `thr_${handle}_${"a".repeat(16)}`
const oldThread = `thr_${"q".repeat(16)}`
function fetchId(target: Record<string, unknown>): string {
  return `wt1.${btoa(JSON.stringify(target)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`
}

type Row = [
  step: string,
  call: { name: string; arguments?: Record<string, unknown> },
  expected: Partial<Route> & { code?: string },
  dir?: Directory,
  options?: RouteOptions,
]

const rows: Row[] = [
  // 1. The worktable argument, by handle or by name in any case. It never reaches the Worktable.
  ["1 handle", { name: "worktable_docs_read", arguments: { worktable: `@${ACME}`, spaceId: "general", docPath: "a" } },
    { kind: "one", handle: ACME, args: { spaceId: "general", docPath: "a" } }],
  ["1 name", { name: "worktable_docs_write", arguments: { worktable: "northwind", spaceId: "research", docPath: "a" } },
    { kind: "one", handle: NORTHWIND }],
  ["1 unknown", { name: "worktable_docs_read", arguments: { worktable: "Globex" } }, { code: "unknown_worktable" }],
  // 2. A Space written space@handle, at the top or inside location.
  ["2 spaceId", { name: "worktable_docs_read", arguments: { spaceId: `general@${NORTHWIND}`, docPath: "a" } },
    { kind: "one", handle: NORTHWIND, args: { spaceId: "general", docPath: "a" } }],
  ["2 location", { name: "worktable_threads_post", arguments: { location: { kind: "space", spaceId: `sales@${ACME}` }, body: "Hi" } },
    { kind: "one", handle: ACME, args: { location: { kind: "space", spaceId: "sales" }, body: "Hi" } }],
  ["2 move's destination", { name: "worktable_files_update", arguments: { spaceId: "general", path: "plan", toSpaceId: `sales@${ACME}` } },
    { kind: "one", handle: ACME }],
  ["2 move between Worktables", { name: "worktable_files_update", arguments: { spaceId: `general@${ANA}`, path: "plan", toSpaceId: `sales@${ACME}` } },
    { code: "wrong_worktable" }],
  ["2 unknown handle", { name: "worktable_docs_read", arguments: { spaceId: "general@zzzzzzzz" } }, { code: "unknown_worktable" }],
  // 3. A handle inside an id, or a fetch id's w.
  ["3 thread", { name: "worktable_threads_read", arguments: { threadId: thread(ACME) } }, { kind: "one", handle: ACME }],
  ["3 fetch", { name: "fetch", arguments: { id: fetchId({ kind: "doc", spaceId: "research", docPath: "a", w: NORTHWIND }) } },
    { kind: "one", handle: NORTHWIND }],
  ["3 fetch id without w", { name: "fetch", arguments: { id: fetchId({ kind: "doc", spaceId: "sales", docPath: "a" }) } },
    { kind: "one", handle: ACME }],
  ["3 fetch id without w, Space in several", { name: "fetch", arguments: { id: fetchId({ kind: "doc", spaceId: "general", docPath: "a" }) } },
    { code: "ambiguous_worktable" }],
  ["3 fetch id without w, seen in a search", { name: "fetch", arguments: { id: fetchId({ kind: "doc", spaceId: "general", docPath: "a" }) } },
    { kind: "one", handle: ACME }, all, { located: { [fetchId({ kind: "doc", spaceId: "general", docPath: "a" })]: [ACME] } }],
  ["3 assigned message", { name: "worktable_threads_update", arguments: { threadId: thread(ACME), assignResponse: { messageId: `msg_${NORTHWIND}_${"m".repeat(16)}`, identityId: null } } },
    { code: "wrong_worktable" }],
  ["3 content isn't an address", {
    name: "worktable_records_create",
    arguments: { spaceId: "general", collectionId: "c", metadata: { threadId: thread(ACME) }, data: { spaceId: `x@${NORTHWIND}` } },
  }, { kind: "one", handle: ANA, unnamed: true }],
  ["3 disagree", { name: "worktable_threads_post", arguments: { worktable: "Acme", threadId: thread(NORTHWIND), body: "Hi" } },
    { code: "wrong_worktable" }],
  // 4. An old id: locate first, then route by the answers.
  ["4 ask", { name: "worktable_threads_read", arguments: { threadId: oldThread } }, { kind: "locate", ids: [oldThread] }],
  ["4 one here", { name: "worktable_threads_read", arguments: { threadId: oldThread } }, { kind: "one", handle: NORTHWIND },
    all, { located: { [oldThread]: [NORTHWIND] } }],
  ["4 two here", { name: "worktable_threads_read", arguments: { threadId: oldThread } }, { code: "ambiguous_worktable" },
    all, { located: { [oldThread]: [ACME, NORTHWIND] } }],
  ["4 none here", { name: "worktable_threads_read", arguments: { threadId: oldThread } }, { kind: "one", handle: ANA, unnamed: true },
    all, { located: { [oldThread]: [] }, readOnly: true }],
  // 5. A plain Space. A read follows it: the Default if it has it, else the one that does.
  ["5 read, Default has it", { name: "worktable_docs_read", arguments: { spaceId: "general", docPath: "a" } }, { kind: "one", handle: ANA },
    all, { readOnly: true }],
  ["5 read, one has it", { name: "worktable_docs_read", arguments: { spaceId: "sales", docPath: "a" } }, { kind: "one", handle: ACME },
    all, { readOnly: true }],
  ["5 read, two have it", { name: "worktable_docs_read", arguments: { spaceId: "projects", docPath: "a" } }, { code: "ambiguous_worktable" },
    all, { readOnly: true }],
  ["5 read, every Space named", { name: "worktable_files_read", arguments: { spaceId: "projects", path: "plan", toSpaceId: "research" } },
    { kind: "one", handle: NORTHWIND }, all, { readOnly: true }],
  ["5 state of a Space", { name: "worktable_state", arguments: { spaceId: "research" } }, { kind: "one", handle: NORTHWIND },
    all, { readOnly: true }],
  // A write always means the Default, and goes nowhere else.
  ["5 write, Default has it", { name: "worktable_docs_write", arguments: { spaceId: "general", docPath: "a" } },
    { kind: "one", handle: ANA, unnamed: true }],
  ["5 write, only Acme has it", { name: "worktable_docs_write", arguments: { spaceId: "sales", docPath: "a" } }, { code: "space_elsewhere" }],
  ["5 write, two others have it", { name: "worktable_docs_write", arguments: { spaceId: "projects", docPath: "a" } }, { code: "space_elsewhere" }],
  ["5 write, Default lacks the destination", { name: "worktable_files_update", arguments: { spaceId: "general", path: "plan", toSpaceId: "research" } },
    { code: "space_elsewhere" }],
  ["5 write, nobody lists it", { name: "worktable_docs_write", arguments: { spaceId: "archive", docPath: "a" } },
    { kind: "one", handle: ANA, unnamed: true }],
  ["5 write, no Default", { name: "worktable_docs_write", arguments: { spaceId: "sales", docPath: "a" } }, { code: "space_elsewhere" },
    directory(acme, northwind)],
  ["5 write, only Worktable", { name: "worktable_docs_write", arguments: { spaceId: "sales", docPath: "a" } },
    { kind: "one", handle: ACME, unnamed: true }, directory(acme)],
  ["5 write, Default down and had it", { name: "worktable_docs_write", arguments: { spaceId: "general", docPath: "a" } },
    { code: "default_unreachable" }, defaultDown],
  ["5 write, Default down and didn't have it", { name: "worktable_docs_write", arguments: { spaceId: "sales", docPath: "a" } },
    { code: "space_elsewhere" }, defaultDown],
  ["5 write, Default down, Spaces unknown", { name: "worktable_docs_write", arguments: { spaceId: "sales", docPath: "a" } },
    { code: "default_unreachable" }, directory({ ...ana, available: false, spaces: [] }, acme, northwind)],
  // 6. Nothing names a Worktable.
  ["6 search asks all, Default first", { name: "worktable_search", arguments: { query: "plan" } },
    { kind: "fanout", merge: "search", handles: [ANA, ACME, NORTHWIND] }],
  ["6 list", { name: "worktable_state", arguments: {} }, { kind: "fanout", merge: "state", handles: [ANA, ACME, NORTHWIND] }],
  ["6 claims", { name: "worktable_delivery_claim", arguments: {} }, { kind: "fanout", merge: "claim", handles: [ANA, ACME, NORTHWIND] }],
  ["6 pending named", { name: "worktable_pending", arguments: { worktable: "Acme" } }, { kind: "fanout", merge: "pending", handles: [ACME] }],
  ["6 D3 Default", { name: "worktable_spaces_write", arguments: { name: "Plans" } }, { kind: "one", handle: ANA, unnamed: true }],
  ["6 D3 only Worktable", { name: "worktable_spaces_write", arguments: { name: "Plans" } }, { kind: "one", handle: ACME, unnamed: true },
    directory(acme)],
  ["6 D3 asks", { name: "worktable_spaces_write", arguments: { name: "Plans" } }, { code: "ambiguous_worktable" },
    directory(acme, northwind)],
  // D4: the Default is down. Reads and searches go on; a create without a Worktable fails.
  ["D4 create", { name: "worktable_spaces_write", arguments: { name: "Plans" } }, { code: "default_unreachable" }, defaultDown],
  ["D4 read", { name: "worktable_guidance", arguments: {} }, { kind: "one", handle: ACME, unnamed: true }, defaultDown, { readOnly: true }],
  ["D4 search", { name: "search", arguments: { query: "plan" } }, { kind: "fanout", handles: [ANA, ACME, NORTHWIND] }, defaultDown],
  ["D4 named elsewhere", { name: "worktable_spaces_write", arguments: { name: "Plans", worktable: "Acme" } }, { kind: "one", handle: ACME },
    defaultDown],
]

describe("routing a call", () => {
  it.each(rows)("%s", (_step, call, expected, dir = all, options = {}) => {
    const route = routeCall(call, dir, options)
    const { code, ...shape } = expected
    if (code) expect(route).toMatchObject({ kind: "error", error: { code } })
    else expect(route).toMatchObject(shape)
    if (route.kind === "one" || route.kind === "fanout") expect(route.args).not.toHaveProperty("worktable")
    if (route.kind === "one" && !("unnamed" in expected)) expect(route).not.toHaveProperty("unnamed")
  })

  it("names the Default as the Default when a create can't reach it", () => {
    const route = routeCall({ name: "worktable_docs_write", arguments: { docPath: "a", content: "x" } }, defaultDown)
    expect(route).toEqual({
      kind: "error",
      error: {
        code: "default_unreachable",
        message:
          "Ana's Worktable, your Default Worktable, can't be reached right now. Name another Worktable to create this there, or try again later.",
        worktables: [
          { handle: ACME, name: "Acme", isDefault: false },
          { handle: NORTHWIND, name: "Northwind", isDefault: false },
        ],
      },
    })
  })

  it("tells a write where a Space the Default doesn't have is", () => {
    const write = (spaceId: string, dir = all) =>
      routeCall({ name: "worktable_docs_write", arguments: { spaceId, docPath: "a" } }, dir)
    expect(write("sales")).toEqual({
      kind: "error",
      error: {
        code: "space_elsewhere",
        message:
          `The Space "sales" isn't in Ana's Worktable, your Default Worktable. It's in Acme, a Team Worktable. To write there, give the Space id as "sales@${ACME}".`,
        worktables: [{ handle: ACME, name: "Acme", isDefault: false }],
      },
    })
    expect(write("projects")).toMatchObject({
      error: {
        message:
          `The Space "projects" isn't in Ana's Worktable, your Default Worktable. It's in Acme (a Team Worktable, "projects@${ACME}") and Northwind (a Team Worktable, "projects@${NORTHWIND}"). Ask the person which one, then give the Space id that way.`,
      },
    })
    // The same answer while the Default is down, from its last known Spaces.
    expect(write("sales", defaultDown)).toEqual(write("sales"))
    // A Space the Default had waits for it, and names only where else it is.
    expect(write("general", defaultDown)).toMatchObject({
      error: { code: "default_unreachable", worktables: [{ handle: ACME, name: "Acme", isDefault: false }] },
    })
  })

  it("adds an optional worktable argument to every tool", () => {
    const tools = withWorktableArgument([
      { name: "a", inputSchema: { type: "object", properties: { spaceId: { type: "string" } }, required: ["spaceId"] } },
      { name: "b", inputSchema: { type: "object" } },
    ])
    for (const tool of tools) {
      expect(tool.inputSchema).toMatchObject({ properties: { worktable: { type: "string" } } })
      expect((tool.inputSchema as { required?: string[] }).required ?? []).not.toContain("worktable")
    }
    expect(tools[0]!.inputSchema).toMatchObject({ properties: { spaceId: { type: "string" } }, required: ["spaceId"] })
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

describe("a routed agent's instructions", () => {
  it("name every Worktable it reaches and its Default, where the Worktable named itself", () => {
    const base = 'Skills come first.\n\nYou are connected to the Worktable "Local Workspace".\n\nWorktable stores private Docs.'
    const worktables = [
      { handle: ACME, name: "Acme", kind: "team" as const, isDefault: false },
      { handle: ANA, name: "Ana's Worktable", kind: "personal" as const, isDefault: true },
    ]
    const routed = routedInstructions(base, worktables)
    expect(routed).toBe(
      `Skills come first.\n\nYou can reach several Worktables: "Ana's Worktable" (@${ANA}, your Default) and a Team Worktable (@${ACME}). Don't move content between them unless the person asks.\n\nWorktable stores private Docs.`
    )
    // Applied again, as the gateway and then the bridge do, it stays one line.
    expect(routedInstructions(routed, worktables)).toBe(routed)
  })
})
