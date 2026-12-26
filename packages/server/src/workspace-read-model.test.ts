import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  setSystemTime,
} from "bun:test"
import {
  appendFile,
  mkdir,
  mkdtemp,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Hono } from "hono"
import { ownerIdentity } from "./auth.ts"
import { listDocuments } from "./document-query.ts"
import { advanceGenerationOnWrite, shareInFlightReads } from "./shared-reads.ts"
import { writeSpace, setDocArchived, writeDoc } from "./store.ts"
import {
  ensureWorkspaceManifest,
  setWorkspaceRootOverride,
} from "./workspace.ts"
import { SPACE_SNAPSHOT_MAX_AGE_MS } from "./workspace-read-model.ts"
import { createRegisteredDocument } from "./document-write-service.ts"
import { updateWidgetMetadata } from "./widget-store.ts"
import { writeManagedFixtureHtml } from "./fixtures/managed-content.ts"
import { readDocumentPage } from "./document-page-service.ts"

function openPage(path: string) {
  return readDocumentPage({
    spaceId,
    path,
    includeArchived: true,
    rawSourceAuthorized: false,
    annotationsAuthorized: false,
    sharingAuthorized: false,
  })
}

const spaceId = "read-model"
let root = ""

function spacePath(space: string, ...segments: string[]): string {
  return join(root, "spaces", space, ...segments)
}

/** Make a file look settled, as files untouched for a while are. */
async function settle(path: string): Promise<void> {
  const past = new Date(Date.now() - 60_000)
  await utimes(path, past, past)
}

/** A Space holding one Markdown file written outside Worktable. */
async function createSpace(id: string): Promise<void> {
  const now = new Date().toISOString()
  await writeSpace({
    type: "worktable.space",
    version: 1,
    id,
    name: id,
    createdAt: now,
    updatedAt: now,
    createdBy: "test",
    settings: {},
  })
  await mkdir(spacePath(id, "docs", "notes"), { recursive: true })
  await writeFile(spacePath(id, "docs", "notes", "a.md"), "# A\n")
  await settle(spacePath(id, "docs", "notes", "a.md"))
}

async function listed(
  space = spaceId
): Promise<Map<string, { title: string; updatedAt?: string }>> {
  return new Map(
    (await listDocuments({ spaceId: space })).flatMap((item) =>
      item.kind === "document"
        ? [[item.path, { title: item.title, updatedAt: item.updatedAt }]]
        : []
    )
  )
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "worktable-read-model-"))
  setWorkspaceRootOverride(root)
  ensureWorkspaceManifest()
  await createSpace(spaceId)
})

afterEach(async () => {
  setSystemTime()
  setWorkspaceRootOverride(null)
  await rm(root, { recursive: true, force: true })
})

describe("workspace read model", () => {
  it("checks an expired snapshot against edits nothing reported", async () => {
    const note = (name: string) => spacePath(spaceId, "docs", "notes", name)
    await writeFile(note("b.md"), "# B\n")
    // Past the racy window an unchanged fingerprint is trusted, so only the
    // files themselves can show what changed. No watcher is running.
    let now = Date.now() + 60_000
    setSystemTime(new Date(now))
    expect([...(await listed()).keys()]).toEqual(["notes/a", "notes/b"])

    // An editor saves one file in place.
    await appendFile(note("a.md"), "\nEdited elsewhere.\n")
    const edited = new Date("2020-01-02T03:04:05.000Z")
    await utimes(note("a.md"), edited, edited)
    now += SPACE_SNAPSHOT_MAX_AGE_MS
    setSystemTime(new Date(now))
    expect((await listed()).get("notes/a")?.updatedAt).toBe(
      edited.toISOString()
    )

    // A sync client adds one file and removes another.
    await writeFile(note("unseen.md"), "# Unseen\n")
    await rm(note("b.md"))
    now += SPACE_SNAPSHOT_MAX_AGE_MS
    setSystemTime(new Date(now))
    expect([...(await listed()).keys()]).toEqual(["notes/a", "notes/unseen"])
  })

  it("opens a document as its file is now, not as the list last saw it", async () => {
    const page = () => openPage("notes/a")
    setSystemTime(new Date(Date.now() + 60_000))
    expect([...(await listed()).keys()]).toEqual(["notes/a"])

    const source = spacePath(spaceId, "docs", "notes", "a.md")
    await appendFile(source, "\nEdited elsewhere.\n")
    const edited = new Date("2020-01-02T03:04:05.000Z")
    await utimes(source, edited, edited)
    const opened = await page()
    expect(opened?.kind === "document" && opened.document.updatedAt).toBe(
      edited.toISOString()
    )
    expect((await listed()).get("notes/a")?.updatedAt).toBe(
      edited.toISOString()
    )

    await rm(source)
    expect(await page()).toBeNull()
  })

  it("lists the server's own writes as soon as they return", async () => {
    const markdown = { id: "worktable.markdown", sourceVersion: 1 } as const
    const writes = [
      {
        space: "created",
        write: () =>
          createRegisteredDocument({
            spaceId: "created",
            path: "notes/b",
            format: markdown,
            bytes: new TextEncoder().encode("# B"),
            createdBy: "test",
            source: "rest-api",
          }),
        paths: ["notes/a", "notes/b"],
      },
      {
        space: "archived",
        write: () => setDocArchived("archived", "notes/a", true, "test"),
        paths: [],
      },
      {
        space: "written",
        write: () =>
          writeDoc("written", "notes/c", "# C", {
            updatedBy: "test",
            source: "rest-api",
          }),
        paths: ["notes/a", "notes/c"],
      },
      {
        space: "edited",
        write: () =>
          writeDoc("edited", "notes/a", "# A\n\nEdited.", {
            updatedBy: "test",
            source: "rest-api",
          }),
        paths: ["notes/a"],
      },
      {
        space: "renamed",
        write: async () =>
          (
            await updateWidgetMetadata("renamed", "boards/status", {
              name: "Renamed board",
            })
          ).release?.(),
        paths: ["boards/status", "notes/a"],
      },
    ]
    // Each write lands in its own Space after that Space's list is current.
    for (const { space } of writes) await createSpace(space)
    const now = new Date().toISOString()
    const created = await writeManagedFixtureHtml(
      "renamed",
      {
        version: 1,
        kind: "worktable.widget",
        id: "boards/status",
        name: "Status",
        createdAt: now,
        updatedAt: now,
        createdBy: "test",
        metadata: {},
        runtime: { type: "html", entry: "index.html" },
        permissions: {
          network: false,
          records: {},
          state: { read: true, write: true },
        },
      },
      "<h1>Status</h1>"
    )
    created.release?.()
    const before = new Map<string, Awaited<ReturnType<typeof listed>>>()
    for (const { space } of writes) before.set(space, await listed(space))
    expect(before.get("renamed")?.get("boards/status")?.title).toBe("Status")

    for (const { space, write, paths } of writes) {
      await write()
      const after = await listed(space)
      expect([...after.keys()]).toEqual(paths)
      if (space === "edited") {
        expect(after.get("notes/a")?.updatedAt).not.toBe(
          before.get(space)?.get("notes/a")?.updatedAt
        )
      }
      if (space === "renamed") {
        expect(after.get("boards/status")?.title).toBe("Renamed board")
      }
    }
  })
})

describe("shared in-flight reads", () => {
  function app(
    path = "/api/recent",
    data: () => Record<string, unknown> = () => ({})
  ) {
    let calls = 0
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let started!: () => void
    const entered = new Promise<void>((resolve) => {
      started = resolve
    })
    const instance = new Hono()
    instance.use("*", async (c, next) => {
      const scopes = c.req.header("x-test-scopes")?.split(",") ?? ["*"]
      c.set("identity", { ...ownerIdentity(), scopes })
      return next()
    })
    instance.use("*", advanceGenerationOnWrite)
    instance.use("/api/*", shareInFlightReads)
    instance.get(path, async (c) => {
      calls += 1
      const call = calls
      const snapshot = data()
      started()
      await gate
      return c.json({ call, ...snapshot })
    })
    instance.post("/api/spaces", (c) => c.json({ ok: true }, 201))
    return { instance, entered, calls: () => calls, release: () => release() }
  }

  it("shares one computation among identical requests made while it runs", async () => {
    const server = app()
    const first = server.instance.request("/api/recent?limit=5&sort=updated")
    const same = server.instance.request("/api/recent?sort=updated&limit=5")
    const otherScopes = server.instance.request(
      "/api/recent?limit=5&sort=updated",
      { headers: { "x-test-scopes": "documents:read" } }
    )
    server.release()
    const bodies = await Promise.all(
      [first, same, otherScopes].map(async (response) =>
        (await response).json()
      )
    )
    expect(bodies[0]).toEqual(bodies[1])
    expect(bodies[2]).not.toEqual(bodies[0])
    expect(server.calls()).toBe(2)
  })

  it("never lets a request made after a write join an earlier computation", async () => {
    const server = app()
    const before = server.instance.request("/api/recent")
    const write = await server.instance.request("/api/spaces", {
      method: "POST",
    })
    expect(write.status).toBe(201)
    const after = server.instance.request("/api/recent")
    server.release()
    const [beforeBody, afterBody] = await Promise.all(
      [before, after].map(async (response) => (await response).json())
    )
    expect(beforeBody).toEqual({ call: 1 })
    expect(afterBody).toEqual({ call: 2 })
  })
})
