import { advanceGenerationOnWrite } from "./shared-reads.ts"
import { LinkGrantSchema } from "@worktable/types"
import { createHash } from "node:crypto"
import {
  buildRecordCollectionSchema,
  writeRecordCollectionSchema,
  writeRecord,
  writeWidgetState,
} from "./record-store.ts"
import * as linkQueries from "./link-query.ts"
import { recordIndex } from "./record-index.ts"
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test"
import { Database } from "bun:sqlite"
import {
  defaultSharingPolicy,
  type CreatedShareLink,
  type DocumentShareLinks,
  type ShareLinkBlockedBy,
  type SharingPolicy,
} from "@worktable/types"
import { SHARE_PREVIEW_CARD_HEADER } from "@worktable/hosted-contract"
import { Hono } from "hono"
import * as fsPromises from "node:fs/promises"
import { existsSync } from "node:fs"
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setAppDirOverride } from "./app-storage.ts"
import { renameDocAndSync } from "./doc-rename.ts"
import { noteSpaceChanged } from "./workspace-read-model.ts"
import {
  getWorkspaceCollaborationEpoch,
  rotateWorkspaceCollaborationEpoch,
} from "./collaboration-epoch.ts"
import { readDocumentPage } from "./document-page-service.ts"
import {
  deleteRegisteredDocument,
  setRegisteredDocumentArchived,
} from "./document-write-service.ts"
import { createHtmlDocument } from "./html-document-create.ts"
import * as views from "./share-link-views.ts"
import { setLinkedSharing } from "./linked-sharing.ts"
import { createPublicSharesRouter } from "./routes/public-shares.ts"
import { sharesRouter } from "./routes/shares.ts"
import { drainV1ShareLinks } from "./share-links-drain.ts"
import { settleShareLinkReconciles } from "./share-links-lifecycle.ts"
import { createDocumentShare, resolveDocumentShare } from "./share-store.ts"
import {
  closeShareLinkStores,
  flushShareLinkUse,
  revokeShareLink,
  shareLinksDatabasePath,
  updateShareLink, saveSharingPolicy, refreshShareLinkGrantProofs, getShareLink, documentShareLinkSummary,
} from "./share-links-store.ts"
import { operatorSnapshotDirectory } from "./operator-snapshot.ts"
import {
  setDocArchived,
  setSpaceArchived,
  writeDoc,
  writeSpace,
} from "./store.ts"
import type { TokenIdentity } from "./token-store.ts"
import {
  ensureWorkspaceManifest,
  setWorkspaceRootOverride,
  workspaceCacheKey,
} from "./workspace.ts"
import {
  drainWorkspaceChanges,
  notifyWorkspaceChangeAndWaitOrThrow,
} from "./workspace-events.ts"
import { writeWorkspaceSnapshot } from "./workspace-snapshot.ts"
import { recoverMissingWorkspaceSnapshot } from "./workspace-snapshot-restore.ts"
import { runSelfTest } from "./self-test.ts"
import type { RecordFile } from "@worktable/types"

// Links on a Worktable shared through Link: not hosted, so this also covers
// lifecycle revocation outside Cloud.

const originalEnv = { ...process.env }
const sharing = {
  workspaceId: "ws_synthetic",
  shareOrigin: "https://share.example.test",
  htmlShareOrigin: "https://html.example.test",
}
let appDir: string
let workspaceDir: string

function person(scopes = ["*"]): TokenIdentity {
  return {
    user: "owner",
    workspace: "synthetic",
    credentialClass: "local",
    scopes,
    agent: null,
    principal: { id: "local:owner", type: "human", displayName: "Owner" },
  }
}

const agent: TokenIdentity = {
  ...person(),
  agent: "codex",
  principal: { id: "agent:codex", type: "agent", displayName: "Codex" },
}

function app(identity: TokenIdentity = person()): Hono {
  const next = new Hono()
  next.use("*", advanceGenerationOnWrite)
  next.use("*", async (c, proceed) => {
    c.set("identity", identity)
    await proceed()
  })
  next.route("/api/shares", sharesRouter)
  next.route(
    "/public/share",
    createPublicSharesRouter(() => sharing.shareOrigin)
  )
  return next
}

async function send(
  method: string,
  path: string,
  body?: unknown,
  identity?: TokenIdentity
): Promise<Response> {
  return await app(identity).request(path, {
    method,
    ...(body === undefined
      ? {}
      : {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
  })
}

async function createLink(
  path: string,
  extra: Record<string, unknown> = {},
  kind: "doc" | "html" = "doc"
): Promise<CreatedShareLink & { token: string }> {
  const response = await send("POST", "/api/shares/links", {
    target: { kind, spaceId: "space", path },
    ...extra,
  })
  expect(response.status).toBe(201)
  const created = (await response.json()) as CreatedShareLink
  return { ...created, token: created.url.split("/").at(-1)! }
}

async function view(
  token: string,
  surface = "/public/share",
  unlock?: string
): Promise<Response> {
  return await app().request(surface, {
    headers: {
      "x-worktable-share-capability": token,
      ...(unlock ? { "x-worktable-share-unlock": unlock } : {}),
    },
  })
}

async function documentLinks(
  path: string,
  kind = "doc"
): Promise<DocumentShareLinks> {
  const query = new URLSearchParams({ kind, spaceId: "space", path })
  return (await (
    await send("GET", `/api/shares/links?${query}`)
  ).json()) as DocumentShareLinks
}

beforeEach(async () => {
  appDir = await mkdtemp(join(tmpdir(), "worktable-share-links-app-"))
  workspaceDir = await mkdtemp(join(tmpdir(), "worktable-share-links-ws-"))
  setAppDirOverride(appDir)
  setWorkspaceRootOverride(workspaceDir)
  ensureWorkspaceManifest()
  delete process.env["WORKTABLE_HOSTED"]
  setLinkedSharing(sharing)
  const now = new Date().toISOString()
  await writeSpace({
    type: "worktable.space",
    version: 1,
    id: "space",
    name: "Test space",
    createdAt: now,
    updatedAt: now,
    createdBy: "test",
    settings: {},
  })
})

afterEach(async () => {
  await recordIndex.whenIdle()
  recordIndex.stop()
  setLinkedSharing(null)
  closeShareLinkStores()
  setAppDirOverride(null)
  setWorkspaceRootOverride(null)
  process.env = { ...originalEnv }
  await Promise.all([
    rm(appDir, { recursive: true, force: true }),
    rm(workspaceDir, { recursive: true, force: true }),
  ])
})

async function useHtmlStorageV2(): Promise<void> {
  const manifestPath = join(workspaceDir, "worktable.workspace.json")
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"))
  await writeFile(
    manifestPath,
    `${JSON.stringify({ ...manifest, version: 2 }, null, 2)}\n`
  )
}

describe("share links", () => {
  it("opens live tools through ticketed frames and grant-only reads, including policy changes during a read", async () => {
    process.env["WORKTABLE_RECORDS_INDEX"] = "1"
    const policy = (await (await send("GET", "/api/shares/policy")).json())
      .policy as SharingPolicy
    expect(
      (await send("PUT", "/api/shares/policy", { ...policy, liveLinks: true }))
        .status
    ).toBe(200)
    await writeRecordCollectionSchema(
      "space",
      buildRecordCollectionSchema({
        id: "deals",
        name: "Deals",
        fields: { name: { type: "text" }, secret: { type: "text" } },
      })
    )
    const at = new Date().toISOString()
    await writeRecord("space", {
      version: 1,
      kind: "worktable.record",
      id: "private-id",
      collectionId: "deals",
      createdAt: at,
      updatedAt: at,
      createdBy: "test",
      metadata: {},
      data: { name: "Public name", secret: "Hidden data" },
    })
    await createHtmlDocument({
      spaceId: "space",
      name: "Board",
      html: "<!doctype html><html><head></head><body><h1>Board</h1></body></html>",
      permissions: {
        network: true,
        records: { deals: { read: true } },
        state: {},
      },
      versionSource: "test",
      versionUpdatedBy: "test",
    })
    await writeWidgetState("space", "board", { team: "default" })
    const beforeLive = await readDocumentPage({
      spaceId: "space",
      path: "board",
      rawSourceAuthorized: false,
      annotationsAuthorized: false,
      sharingAuthorized: true,
    })
    expect(
      beforeLive?.kind === "document" ? beforeLive.sharing?.activeLinks : null
    ).toBe(0)
    const grant = LinkGrantSchema.parse({
      version: 1,
      collections: { deals: { fields: ["name"], timestamps: false } },
      state: "team-read",
    })
    await writeDoc("space", "plan", "# Plan")
    expect(
      (
        await send("POST", "/api/shares/links", {
          target: { kind: "doc", spaceId: "space", path: "plan" },
          grant,
        })
      ).status
    ).toBe(400)
    expect(
      (
        await send("POST", "/api/shares/links", {
          target: { kind: "html", spaceId: "space", path: "board" },
          grant: {
            ...grant,
            collections: {
              deals: { ...grant.collections.deals, fields: ["missing"] },
            },
          },
        })
      ).status
    ).toBe(400)
    const created = await createLink("board", { grant }, "html")
    expect(Date.parse(created.link.expiresAt!) - Date.now()).toBeGreaterThan(
      29 * 86_400_000
    )
    const neverExpires = await createLink(
      "board",
      { grant, expiresAt: null },
      "html"
    )
    expect(neverExpires.link.expiresAt).toBeNull()
    const page = await readDocumentPage({
      spaceId: "space",
      path: "board",
      rawSourceAuthorized: false,
      annotationsAuthorized: false,
      sharingAuthorized: true,
    })
    expect(page?.kind === "document" ? page.sharing?.activeLinks : null).toBe(2)
    const projection = await (await view(created.token)).json()
    expect(projection.live.poll).toBe(30)
    const frame = await view(projection.contentTicket, "/public/share/content")
    expect(frame.status).toBe(200)
    // Its scripts run in a frame that reaches nothing: no network, no
    // pop-ups, no origin of its own.
    const csp = frame.headers.get("Content-Security-Policy")
    expect(csp).toStartWith(
      "sandbox allow-scripts allow-forms; default-src 'none'; script-src 'unsafe-inline'"
    )
    expect(csp).toContain("connect-src 'none'")
    expect(csp).toContain("form-action 'none'")
    const html = await frame.text()
    expect(createHash("sha256").update(html).digest("base64url")).toBe(
      projection.live.rev
    )
    expect(html).toContain("mode:'share'")
    expect(html).not.toContain(created.token)
    expect((await view(created.token, "/public/share/content")).status).toBe(
      404
    )
    expect(
      (await send("PATCH", `/api/shares/links/${created.link.id}`, { grant }))
        .status
    ).toBe(200)
    expect(
      (await view(projection.contentTicket, "/public/share/content")).status
    ).toBe(404)
    const bridge = (
      token: string,
      call: unknown = {
        v: 1,
        op: "records.query",
        collection: "deals",
        query: {},
      }
    ) =>
      app().request("/public/share/bridge", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-worktable-share-capability": token,
          Origin: sharing.shareOrigin,
          Cookie: "member=ignored",
          Authorization: "Bearer ignored",
        },
        body: JSON.stringify(call),
      })
    // A watcher echo can advance the first cold snapshot after a fixture
    // write. Like the outer broker, retry that explicit transient response.
    const readRecords = async (token: string): Promise<Response> => {
      let response = await bridge(token)
      for (
        let attempt = 0;
        response.status === 429 && attempt < 10;
        attempt++
      ) {
        if ((await response.clone().json()).error?.code !== "LINK_BUSY") break
        await drainWorkspaceChanges()
        response = await bridge(token)
      }
      return response
    }
    recordIndex.start()
    await recordIndex.whenReady()
    const response = await readRecords(created.token)
    expect(response.status).toBe(200)
    const result = await response.json()
    expect(result.result.records[0].data).toEqual({ name: "Public name" })
    expect(JSON.stringify(result)).not.toContain("private-id")
    expect(JSON.stringify(result)).not.toContain("Hidden data")
    expect(
      await (await bridge(created.token, { v: 1, op: "state.read" })).json()
    ).toEqual({ ok: true, result: { state: { team: "default" } } })
    const otherLink = await (await readRecords(neverExpires.token)).json()
    expect(otherLink.result.records[0].id).not.toBe(result.result.records[0].id)
    expect(
      (
        await bridge(created.token, {
          v: 1,
          op: "records.create",
          collection: "deals",
          data: {},
        })
      ).status
    ).toBe(400)
    // A link with nothing saved on it runs its page and reads no Records.
    const plain = await createLink("board", {}, "html")
    const unavailable = await bridge("X".repeat(43))
    expect(unavailable.status).toBe(404)
    const unshared = await bridge(plain.token)
    expect(unshared.status).toBe(403)
    expect(await unshared.json()).toMatchObject({
      error: { code: "LINK_FORBIDDEN" },
    })
    await writeRecordCollectionSchema(
      "space",
      buildRecordCollectionSchema({
        id: "deals",
        name: "Deals",
        fields: { name: { type: "document" }, secret: { type: "text" } },
      })
    )
    expect((await bridge(created.token)).status).toBe(403)
    await writeRecordCollectionSchema(
      "space",
      buildRecordCollectionSchema({
        id: "deals",
        name: "Deals",
        fields: { name: { type: "text" }, secret: { type: "text" } },
      })
    )
    expect((await readRecords(created.token)).status).toBe(200)
    const original = linkQueries.queryRecordsForLink
    const paused = spyOn(linkQueries, "queryRecordsForLink").mockImplementation(
      async (...args) => {
        const read = await original(...args)
        expect(
          (
            await send("PUT", "/api/shares/policy", {
              ...policy,
              liveLinks: true,
              records: "none",
            })
          ).status
        ).toBe(200)
        return read
      }
    )
    try {
      expect((await bridge(created.token)).status).toBe(404)
    } finally {
      paused.mockRestore()
    }
    expect((await bridge(created.token)).status).toBe(403)
    expect(
      (await send("PUT", "/api/shares/policy", { ...policy, liveLinks: false }))
        .status
    ).toBe(200)
    // Live data off closes the Records and the team's state, not the link:
    // its page still runs.
    expect((await bridge(created.token)).status).toBe(403)
    expect(
      (await bridge(created.token, { v: 1, op: "state.read" })).status
    ).toBe(403)
    expect((await bridge(created.token, { v: 1, op: "ping" })).status).toBe(200)
  })

  it("keeps links saved while links had several ways to read Records", async () => {
    process.env["WORKTABLE_RECORDS_INDEX"] = "1"
    saveSharingPolicy(
      { ...defaultSharingPolicy(), liveLinks: true },
      "local:owner"
    )
    await writeRecordCollectionSchema(
      "space",
      buildRecordCollectionSchema({
        id: "deals",
        name: "Deals",
        fields: {
          name: { type: "text" },
          stage: { type: "select", values: ["won"] },
        },
      })
    )
    const at = new Date().toISOString()
    await writeRecord("space", {
      version: 1,
      kind: "worktable.record",
      id: "deal",
      collectionId: "deals",
      createdAt: at,
      updatedAt: at,
      createdBy: "test",
      metadata: {},
      data: { name: "Renewal", stage: "won" },
    })
    await createHtmlDocument({
      spaceId: "space",
      name: "Board",
      html: "<h1>Board</h1>",
      permissions: {
        network: false,
        records: { deals: { read: true } },
        state: {},
      },
      versionSource: "test",
      versionUpdatedBy: "test",
    })
    await writeDoc("space", "plan", "# Plan")
    const grant = LinkGrantSchema.parse({
      version: 1,
      collections: { deals: { fields: ["name"] } },
    })
    const [scoped, totals, saved] = [
      await createLink("board", { grant }, "html"),
      await createLink("board", { grant }, "html"),
      await createLink("board", { grant }, "html"),
    ]
    const doc = await createLink("plan")
    // Grants and the owner policy as earlier versions stored them.
    const stored = (collection: Record<string, unknown>) =>
      JSON.stringify({
        version: 1,
        collections: {
          deals: {
            rows: null,
            fields: ["name"],
            timestamps: true,
            ...collection,
          },
        },
        limits: {
          rowsPerQuery: 200,
          queriesPerMinute: 120,
          rowsPerHour: 10_000,
        },
        state: "visitor",
      })
    closeShareLinkStores()
    const db = new Database(shareLinksDatabasePath())
    for (const [link, collection] of [
      [scoped, { mode: "scoped" }],
      [
        totals,
        {
          mode: "summaries",
          fields: [],
          summaries: {
            groupBy: ["stage"],
            measures: [],
            fns: ["count"],
            minGroupSize: 5,
          },
        },
      ],
      [
        saved,
        { mode: "fixed", fixed: [{ id: "read-1", query: {}, params: {} }] },
      ],
    ] as const) {
      db.query("UPDATE share_links SET grant_json = ? WHERE id = ?").run(
        stored(collection),
        link.link.id
      )
      // The proof an earlier reader wrote for that grant.
      db.query(
        "INSERT OR REPLACE INTO share_link_grants (link_id, grant_json, reader_version) VALUES (?, ?, 1)"
      ).run(link.link.id, stored(collection))
    }
    db.close()
    // The boot refresh keeps the proof of a grant this version reads and drops
    // the others, so the document's summary counts only links that open.
    expect(refreshShareLinkGrantProofs()).toEqual({ kept: 1, dropped: 2 })
    const board = getShareLink(scoped.link.id)!
    expect(
      documentShareLinkSummary(
        board.spaceId,
        board.documentId,
        Date.now(),
        null,
        () => true,
        false,
        true
      ).activeLinks
    ).toBe(1)
    const bridge = async (token: string) => {
      let response = await app().request("/public/share/bridge", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-worktable-share-capability": token,
        },
        body: JSON.stringify({
          v: 1,
          op: "records.query",
          collection: "deals",
          query: {},
        }),
      })
      for (
        let attempt = 0;
        response.status === 429 && attempt < 10;
        attempt++
      ) {
        await drainWorkspaceChanges()
        response = await app().request("/public/share/bridge", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-worktable-share-capability": token,
          },
          body: JSON.stringify({
            v: 1,
            op: "records.query",
            collection: "deals",
            query: {},
          }),
        })
      }
      return response
    }
    recordIndex.start()
    await recordIndex.whenReady()
    // A scoped grant opens as before; totals and saved reads close their own
    // link only.
    expect((await view(scoped.token)).status).toBe(200)
    const opened = await bridge(scoped.token)
    expect(opened.status).toBe(200)
    expect(
      (await opened.json()).result.records.map(
        (record: RecordFile) => record.data
      )
    ).toEqual([{ name: "Renewal" }])
    expect([
      (await view(totals.token)).status,
      (await view(saved.token)).status,
    ]).toEqual([404, 404])
    expect((await view(doc.token)).status).toBe(200)

    // A policy that allowed only totals or saved reads turns live Records
    // off, and pauses nothing.
    for (const records of ["summaries", "fixed"]) {
      closeShareLinkStores()
      const policyDb = new Database(shareLinksDatabasePath())
      policyDb
        .query(
          "UPDATE share_policy SET policy = ?, revision = revision + 1 WHERE id = 1"
        )
        .run(
          JSON.stringify({
            ...defaultSharingPolicy(),
            liveLinks: true,
            records,
          })
        )
      policyDb.close()
      expect(
        (await (await send("GET", "/api/shares/policy")).json()).policy
      ).toMatchObject({ paused: false, liveLinks: true, records: "none" })
      expect([
        (await view(scoped.token)).status,
        (await view(doc.token)).status,
      ]).toEqual([200, 200])
      expect((await bridge(scoped.token)).status).toBe(403)
    }
  })

  it("requires passwords, binds unlocks to current credentials, and expires links", async () => {
    await writeDoc("space", "plan", "# Plan")
    const password = "test-only visitor password"
    const plain = await createLink("plan")
    const created = await createLink("plan", { password })
    expect(JSON.stringify(created)).not.toContain("argon2")
    const store = new Database(shareLinksDatabasePath(), { readonly: true })
    expect(
      store
        .query<{ password_hash: string }, [string]>(
          "SELECT password_hash FROM share_links WHERE id = ?"
        )
        .get(created.link.id)?.password_hash
    ).toStartWith("$argon2id$")
    store.close()
    // Chat apps get a picture of an open page, never of a locked one.
    await createHtmlDocument({
      spaceId: "space",
      name: "Deck",
      html: "<h1>Deck</h1>",
      versionSource: "test",
      versionUpdatedBy: "test",
    })
    const open = await createLink("deck", {}, "html")
    const locked = await createLink("deck", { password }, "html")
    expect((await view(open.token)).headers.has(SHARE_PREVIEW_CARD_HEADER)).toBe(
      true
    )
    const policy = (await (await send("GET", "/api/shares/policy")).json()) as {
      policy: SharingPolicy
      revision: number
    }
    expect(
      (
        await send("PUT", "/api/shares/policy", {
          ...policy.policy,
          requirePassword: true,
        })
      ).status
    ).toBe(200)
    expect((await view(plain.token)).status).toBe(404)
    const page = await readDocumentPage({
      spaceId: "space",
      path: "plan",
      rawSourceAuthorized: false,
      annotationsAuthorized: false,
      sharingAuthorized: true,
    })
    expect(page?.kind === "document" ? page.sharing?.activeLinks : null).toBe(1)
    expect((await view(created.token)).status).toBe(401)
    const unlock = (value: string, token = created.token) =>
      app().request("/public/share/unlock", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-worktable-share-capability": token,
        },
        body: JSON.stringify({ password: value }),
      })
    const { ticket } = await (await unlock(password, locked.token)).json()
    const unlockedDeck = await view(locked.token, "/public/share", ticket)
    expect(unlockedDeck.status).toBe(200)
    expect(unlockedDeck.headers.has(SHARE_PREVIEW_CARD_HEADER)).toBe(false)
    expect((await unlock("wrong")).status).toBe(401)
    const response = await unlock(password)
    expect(response.status).toBe(200)
    const unlocked = (await response.json()) as {
      ticket: string
      maxAge: number
    }
    expect(unlocked.maxAge).toBeLessThanOrEqual(12 * 60 * 60)
    expect(
      (await view(created.token, "/public/share", unlocked.ticket)).status
    ).toBe(200)
    const changed = await send(
      "PATCH",
      `/api/shares/links/${created.link.id}`,
      { password: "replacement password" }
    )
    expect(changed.status).toBe(200)
    expect(
      (await view(created.token, "/public/share", unlocked.ticket)).status
    ).toBe(401)
    expect((await unlock(password)).status).toBe(401)
    const next = (await (await unlock("replacement password")).json()) as {
      ticket: string
    }
    const limited = await createLink("plan", { password })
    const wrong = spyOn(Bun.password, "verify").mockResolvedValue(false)
    try {
      for (let attempt = 0; attempt < 30; attempt++)
        expect((await unlock("wrong", limited.token)).status).toBe(401)
      const blocked = await unlock("wrong", limited.token)
      expect(blocked.status).toBe(429)
      expect(blocked.headers.get("Retry-After")).toMatch(/^[1-9][0-9]*$/)
      expect(blocked.headers.get("Cache-Control")).toContain("no-store")
      expect(wrong).toHaveBeenCalledTimes(30)
    } finally {
      wrong.mockRestore()
    }
    updateShareLink(created.link.id, { expiresAt: Date.now() - 1 })
    expect(
      (await view(created.token, "/public/share", next.ticket)).status
    ).toBe(410)
    revokeShareLink(created.link.id, "local:owner")
    expect(
      (await view(created.token, "/public/share", next.ticket)).status
    ).toBe(404)
  })

  it("opens several links to one document on their own, and revoking one leaves the rest", async () => {
    await writeDoc("space", "plan", "# Plan\n\nShared detail.")
    const acme = await createLink("plan", { label: "Acme" })
    const board = await createLink("plan", { label: "Board" })
    const target = { kind: "doc", spaceId: "space", path: "plan" }
    expect(
      (await send("POST", "/api/shares/links", { target }, agent)).status
    ).toBe(403)
    expect(acme.url).toMatch(
      /^https:\/\/share\.example\.test\/s\/ws_synthetic\/[A-Za-z0-9_-]{43}$/
    )
    expect(acme.link).toMatchObject({
      label: "Acme",
      level: "view",
      status: "active",
      path: "plan",
      tokenHint: acme.token.slice(-4),
      lastUsedAt: null,
    })

    for (const { token } of [acme, board]) {
      const page = await view(token)
      expect(page.status).toBe(200)
      expect(
        ((await page.json()) as { projectionHtml: string }).projectionHtml
      ).toContain("Shared detail.")
    }
    await writeDoc("space", "plan", "# Plan\n\nLatest save.")
    expect(await (await view(acme.token)).text()).toContain("Latest save.")

    const revoked = await send("DELETE", `/api/shares/links/${acme.link.id}`)
    expect(
      ((await revoked.json()) as { link: { status: string } }).link.status
    ).toBe("revoked")
    const gone = await view(acme.token)
    expect(gone.status).toBe(404)
    expect(await gone.text()).toBe("")
    expect((await view(board.token)).status).toBe(200)

    // A view notes its use in memory; the store hears of it when flushed.
    expect((await documentLinks("plan")).links[0]?.lastUsedAt).toBeNull()
    flushShareLinkUse()
    const listed = await documentLinks("plan")
    expect(listed.canCreate).toBe(true)
    expect(listed.links.map((link) => link.id)).toEqual([board.link.id])
    expect(Date.parse(listed.links[0]!.lastUsedAt!) % 60_000).toBe(0)
    // Its URL can be copied again later.
    expect(listed.links[0]?.url).toBe(board.url)

    updateShareLink(board.link.id, { expiresAt: Date.now() - 1 })
    expect((await view(board.token)).status).toBe(410)
    expect((await documentLinks("plan")).links[0]?.status).toBe("expired")

    // A view whose render outlasts a revoke is not sent.
    const late = await createLink("plan", { label: "Late" })
    const read = views.readShareLinkDocument
    const revokedWhileReading = spyOn(
      views,
      "readShareLinkDocument"
    ).mockImplementationOnce(async (...args) => {
      revokeShareLink(late.link.id, "local:owner")
      return read(...args)
    })
    expect((await view(late.token)).status).toBe(404)
    expect(revokedWhileReading).toHaveBeenCalledTimes(1)
    revokedWhileReading.mockRestore()

    // Nor one whose Doc is deleted while it renders, nor any view after.
    const doomed = await createLink("plan", { label: "Doomed" })
    const deletedWhileReading = spyOn(
      views,
      "readShareLinkDocument"
    ).mockImplementationOnce(async (...args) => {
      const document = await read(...args)
      await deleteRegisteredDocument({ spaceId: "space", path: "plan" })
      return document
    })
    try {
      expect((await view(doomed.token)).status).toBe(404)
      expect(deletedWhileReading).toHaveBeenCalledTimes(1)
    } finally {
      deletedWhileReading.mockRestore()
    }
    expect((await view(doomed.token)).status).toBe(404)
  })

  it("follows a Doc through renames and moves, and archiving ends its links for good", async () => {
    await writeDoc("space", "draft", "# Draft\n\nKept across moves.")
    const { token, link } = await createLink("draft")

    expect(
      (await renameDocAndSync("space", "draft", "notes/final")).error
    ).toBeNull()
    const moved = await view(token)
    expect(moved.status).toBe(200)
    expect(
      ((await moved.json()) as { projectionHtml: string }).projectionHtml
    ).toContain("Kept across moves.")
    expect((await documentLinks("notes/final")).links[0]).toMatchObject({
      id: link.id,
      path: "notes/final",
    })

    expect(
      (await setDocArchived("space", "notes/final", true)).error
    ).toBeNull()
    expect((await view(token)).status).toBe(404)
    expect(
      (await setDocArchived("space", "notes/final", false)).error
    ).toBeNull()
    expect((await view(token)).status).toBe(404)
    expect((await documentLinks("notes/final")).links).toEqual([])

    // So does archiving the Space.
    const again = await createLink("notes/final")
    expect((await setSpaceArchived("space", true)).error).toBeNull()
    expect((await view(again.token)).status).toBe(404)
    expect((await setSpaceArchived("space", false)).error).toBeNull()
    expect((await view(again.token)).status).toBe(404)
  })

  it("shows the images a shared Doc embeds from its Space, and a changed image at once", async () => {
    const previous = process.env["WORKTABLE_FILES"]
    process.env["WORKTABLE_FILES"] = "1"
    try {
      const docs = join(workspaceDir, "spaces", "space", "docs")
      await mkdir(join(docs, "spec"), { recursive: true })
      await writeFile(join(docs, "spec", "shot.png"), "first image")
      await writeFile(join(docs, "secret.png"), "not embedded")
      await writeFile(join(docs, "spec", "flow.png"), "reference image")
      await writeDoc(
        "space",
        "spec",
        "# Spec\n\n![Signup error](spec/shot.png)\n\n![The flow][flow]\n\n[Other](secret.png)\n\n[flow]: spec/flow.png"
      )
      const { token } = await createLink("spec")
      const projection = async () =>
        ((await (await view(token)).json()) as { projectionHtml: string })
          .projectionHtml

      const first = await projection()
      expect(first).toContain(
        `data:image/png;base64,${Buffer.from("first image").toString("base64")}`
      )
      // A reference-style image shows too.
      expect(first).toContain(Buffer.from("reference image").toString("base64"))
      // Only what the Doc embeds: a linked file is not placed in the page.
      expect(first).not.toContain(
        Buffer.from("not embedded").toString("base64")
      )

      // A new version of the image shows without the Doc changing; its new
      // size tells it apart even within the same millisecond.
      const shot = join(docs, "spec", "shot.png")
      const tick = new Date("2026-01-01T00:00:00Z")
      await writeFile(shot, "second image, longer")
      await utimes(shot, tick, tick)
      expect(await projection()).toContain(
        Buffer.from("second image, longer").toString("base64")
      )
      // An edit in place that keeps its size and time, as a write within one
      // tick of the file clock does, shows too: the page knows its bytes.
      await writeFile(shot, "second image, LONGER")
      await utimes(shot, tick, tick)
      expect(await projection()).toContain(
        Buffer.from("second image, LONGER").toString("base64")
      )
      // Archived, it leaves the page; restored, it shows again.
      const archive = (archived: boolean) =>
        setRegisteredDocumentArchived({
          spaceId: "space",
          path: "spec/shot.png",
          archived,
          archivedBy: "test",
        })
      await archive(true)
      expect(await projection()).not.toContain(
        Buffer.from("second image, LONGER").toString("base64")
      )
      await archive(false)
      expect(await projection()).toContain(
        Buffer.from("second image, LONGER").toString("base64")
      )

      // A rich Doc's image blocks show the same way.
      await writeDoc("space", "board", [
        {
          id: "image-1",
          type: "image",
          props: { url: "spec/shot.png", caption: "Shot", name: "shot.png" },
          children: [],
        },
      ])
      const rich = await createLink("board")
      expect(
        ((await (await view(rich.token)).json()) as { projectionHtml: string })
          .projectionHtml
      ).toContain(Buffer.from("second image, LONGER").toString("base64"))

      // A code example's image is code, never read; an image missing at first
      // shows once its file arrives; an image repeated past the page's budget
      // keeps the placeholder at every occurrence.
      await writeFile(join(docs, "big.png"), Buffer.alloc(1536 * 1024, 7))
      await writeFile(join(docs, "big2.png"), Buffer.alloc(1536 * 1024, 8))
      // Three images using one definition count three times.
      await writeDoc(
        "space",
        "notes",
        "# Notes\n\n~~~md\n![Example](secret.png)\n~~~\n\n![Later](later.png)\n\n![a](big.png) ![b](big.png) ![c](big.png)\n\n![d][big2] ![e][big2] ![f][big2]\n\n[big2]: big2.png\n"
      )
      noteSpaceChanged("space")
      const notes = await createLink("notes")
      const notesPage = async () =>
        ((await (await view(notes.token)).json()) as { projectionHtml: string })
          .projectionHtml
      const before = await notesPage()
      expect(before).not.toContain(
        Buffer.from("not embedded").toString("base64")
      )
      expect(before).not.toContain("data:image")
      await writeFile(join(docs, "later.png"), "later image")
      noteSpaceChanged("space")
      expect(await notesPage()).toContain(
        Buffer.from("later image").toString("base64")
      )
    } finally {
      if (previous === undefined) delete process.env["WORKTABLE_FILES"]
      else process.env["WORKTABLE_FILES"] = previous
    }
  })

  it("shows only the Space images an HTML Doc names, on static and live links", async () => {
    await useHtmlStorageV2()
    const policy = (await (await send("GET", "/api/shares/policy")).json())
      .policy as SharingPolicy
    expect(
      (await send("PUT", "/api/shares/policy", { ...policy, liveLinks: true }))
        .status
    ).toBe(200)
    const docs = join(workspaceDir, "spaces", "space", "docs")
    await mkdir(join(docs, "board", "img"), { recursive: true })
    await writeFile(join(docs, "board", "img", "shot.png"), "shot image")
    await writeFile(join(docs, "board", "img", "other.png"), "other image")
    noteSpaceChanged("space")
    const created = await createHtmlDocument({
      spaceId: "space",
      explicitId: "board/status",
      name: "Status",
      html: '<main><img src="img/shot.png" alt="Shot"><script>const later = "img/other.png"</script></main>',
      // Written by someone who can read the Space's files.
      spaceImages: true,
      versionSource: "test",
      versionUpdatedBy: "test",
    })
    expect(created.error).toBeUndefined()
    const frameOf = async (token: string) => {
      const outer = (await (await view(token)).json()) as {
        contentTicket: string
      }
      return (await view(outer.contentTicket, "/public/share/content")).text()
    }
    const shot = Buffer.from("shot image").toString("base64")
    const live = await createLink("board/status", { grant: { version: 1 } }, "html")
    const links = [await createLink("board/status", {}, "html"), live]
    for (const { token } of links) {
      const html = await frameOf(token)
      expect(html).toContain(`data:image/png;base64,${shot}`)
      expect(html).not.toContain(Buffer.from("other image").toString("base64"))
    }
    // Archived, it leaves both pages at their next view.
    await setRegisteredDocumentArchived({
      spaceId: "space",
      path: "board/img/shot.png",
      archived: true,
      archivedBy: "test",
    })
    for (const { token } of links) {
      expect(await frameOf(token)).not.toContain(shot)
    }
  })

  it("ends links when their document is removed or archived on disk, or the workspace is replaced", async () => {
    await writeDoc("space", "external", "# Original")
    await writeDoc("space", "shelved", "# Shelved")
    await writeDoc("space", "kept", "# Kept")
    const removed = await createLink("external")
    const shelved = await createLink("shelved")
    const kept = await createLink("kept")

    await rm(join(workspaceDir, "spaces", "space", "docs", "external.md"))
    await notifyWorkspaceChangeAndWaitOrThrow({
      type: "doc",
      spaceId: "space",
      docPath: "external",
    })
    await settleShareLinkReconciles()
    await writeDoc("space", "external", "# Replacement")
    expect((await view(removed.token)).status).toBe(404)

    // Archived by editing the metadata, then restored the same way.
    const metaPath = join(workspaceDir, "spaces", "space", "docs.meta.json")
    const before = existsSync(metaPath)
      ? await readFile(metaPath, "utf8")
      : JSON.stringify({ version: 1, docs: {} })
    const meta = JSON.parse(before) as {
      docs: Record<string, Record<string, unknown>>
    }
    meta.docs["shelved"] = {
      ...meta.docs["shelved"],
      archived: { archivedAt: new Date().toISOString(), archivedBy: "user" },
    }
    await writeFile(metaPath, JSON.stringify(meta))
    await notifyWorkspaceChangeAndWaitOrThrow({
      type: "documentCorpus",
      spaceId: "space",
    })
    await settleShareLinkReconciles()
    await writeFile(metaPath, before)
    await notifyWorkspaceChangeAndWaitOrThrow({
      type: "documentCorpus",
      spaceId: "space",
    })
    expect((await view(shelved.token)).status).toBe(404)
    expect((await view(kept.token)).status).toBe(200)

    // A Doc caught half-written is not removed: its link opens again.
    await writeDoc("space", "half", [])
    const half = await createLink("half")
    const halfPath = join(workspaceDir, "spaces", "space", "docs", "half.json")
    for (const [content, status] of [
      ["{", 404],
      ["[]\n", 200],
    ] as const) {
      await writeFile(halfPath, content)
      await notifyWorkspaceChangeAndWaitOrThrow({
        type: "doc",
        spaceId: "space",
        docPath: "half",
      })
      await settleShareLinkReconciles()
      expect((await view(half.token)).status).toBe(status)
    }

    await notifyWorkspaceChangeAndWaitOrThrow({ type: "workspaceReset" })
    expect((await view(kept.token)).status).toBe(404)
    const all = (await (
      await send("GET", "/api/shares/links/all?status=revoked")
    ).json()) as { links: Array<{ id: string }> }
    expect(all.links.map((link) => link.id).sort()).toEqual(
      [removed.link.id, shelved.link.id, kept.link.id, half.link.id].sort()
    )
  })

})

describe("moving today's links into links v2", () => {
  // This Worktable's file of today's links. Older releases kept every
  // Worktable's links in one shared file, which each Worktable empties of its
  // own links before reading them here.
  const v1File = () =>
    join(appDir, "document-shares", `${workspaceCacheKey()}.json`)

  /** A link as an earlier version makes it, in its file. */
  async function legacyLink(
    artifactKey: string,
    kind: "doc" | "html" = "doc"
  ): Promise<{ token: string; createdAt: string }> {
    return await createDocumentShare({ kind, spaceId: "space", artifactKey })
  }

  /** What an older binary reads from the file: strictly parsed, or it throws. */
  async function v1FileAsOlderBinaryReadsIt(token: string) {
    expect(JSON.parse(await readFile(v1File(), "utf8"))).toEqual({
      type: "worktable.document-shares",
      version: 1,
      shares: [],
    })
    return await resolveDocumentShare(token)
  }

  it("keeps their URLs working, drops links that open nothing, and leaves an empty file older binaries read", async () => {
    await useHtmlStorageV2()
    await writeDoc("space", "plan", "# Plan\n\nMoved over.")
    await writeDoc("space", "retired", "# Retired")
    await writeDoc("space", "removed", "# Removed")
    expect(
      (
        await createHtmlDocument({
          spaceId: "space",
          explicitId: "status",
          name: "Status board",
          html: "<main><h1>Operational</h1></main>",
          createdBy: "test",
          permissions: { network: false, records: {}, state: {} },
          versionSource: "test",
          versionUpdatedBy: "test",
        })
      ).error
    ).toBeUndefined()
    // Releases before that kept every Worktable's links in one file: this
    // Worktable takes its own from it and leaves the others'.
    await writeDoc("space", "older", "# Older")
    const older = {
      token: "L".repeat(43),
      kind: "doc",
      spaceId: "space",
      artifactKey: "older",
      workspaceEpoch: await getWorkspaceCollaborationEpoch(),
      createdAt: "2026-10-01T00:00:00.000Z",
    }
    const others = { ...older, token: "T".repeat(43), workspaceEpoch: "T".repeat(43) }
    const sharedFile = join(appDir, "document-shares.json")
    await writeFile(
      sharedFile,
      JSON.stringify({
        type: "worktable.document-shares",
        version: 1,
        shares: [older, others],
      })
    )
    const plan = await legacyLink("plan")
    const status = await legacyLink("status", "html")
    const retired = await legacyLink("retired")
    const removed = await legacyLink("removed")
    // Today's links outside Cloud end only when the watcher sees the change.
    expect((await setDocArchived("space", "retired", true)).error).toBeNull()
    await rm(join(workspaceDir, "spaces", "space", "docs", "removed.md"))
    // A link from before the workspace was last replaced opens nothing.
    const file = JSON.parse(await readFile(v1File(), "utf8"))
    file.shares.push({
      ...file.shares[0],
      token: "E".repeat(43),
      workspaceEpoch: "E".repeat(43),
    })
    await writeFile(v1File(), JSON.stringify(file))

    await drainV1ShareLinks()

    expect((await view(older.token)).status).toBe(200)
    expect((await view(others.token)).status).toBe(404)
    expect(JSON.parse(await readFile(sharedFile, "utf8")).shares).toEqual([others])
    expect(await v1FileAsOlderBinaryReadsIt(plan.token)).toBeNull()
    const moved = await documentLinks("plan")
    expect(moved.links).toHaveLength(1)
    // The same URL opens it, and whoever manages it can copy that URL again.
    expect(moved.links[0]).toMatchObject({
      label: "",
      status: "active",
      createdAt: plan.createdAt,
      tokenHint: plan.token.slice(-4),
      url: `${sharing.shareOrigin}/s/${sharing.workspaceId}/${plan.token}`,
    })
    expect(
      ((await (await view(plan.token)).json()) as { projectionHtml: string })
        .projectionHtml
    ).toContain("Moved over.")
    const outer = await view(status.token)
    expect(outer.status).toBe(200)
    const { contentTicket } = (await outer.json()) as { contentTicket: string }
    expect(
      await (await view(contentTicket, "/public/share/content")).text()
    ).toContain("Operational")
    for (const token of [retired.token, removed.token, "E".repeat(43)]) {
      expect((await view(token)).status).toBe(404)
    }
    const all = (await (await send("GET", "/api/shares/links/all")).json()) as {
      links: unknown[]
    }
    expect(all.links).toHaveLength(3)

    // Moved links follow their document.
    expect(
      (await renameDocAndSync("space", "plan", "notes/plan")).error
    ).toBeNull()
    expect((await view(plan.token)).status).toBe(200)
    expect((await documentLinks("notes/plan")).links).toHaveLength(1)
  })
})

describe("owner policy", () => {
  const target = { kind: "doc", spaceId: "space", path: "plan" }
  const DAY_MS = 86_400_000
  const inDays = (days: number) =>
    new Date(Date.now() + days * DAY_MS).toISOString()

  async function savePolicy(
    change: Partial<SharingPolicy>,
    identity?: TokenIdentity
  ): Promise<Response> {
    return await send(
      "PUT",
      "/api/shares/policy",
      { ...defaultSharingPolicy(), ...change },
      identity
    )
  }

  async function policyNow(): Promise<SharingPolicy> {
    const response = await send("GET", "/api/shares/policy")
    expect(response.status).toBe(200)
    return ((await response.json()) as { policy: SharingPolicy }).policy
  }

  async function activeOnPage(): Promise<number | undefined> {
    const page = await readDocumentPage({
      spaceId: "space",
      path: "plan",
      rawSourceAuthorized: false,
      annotationsAuthorized: false,
      sharingAuthorized: true,
    })
    return page?.kind === "document" ? page.sharing?.activeLinks : undefined
  }

  it("cuts existing links at their next view when tightened, and lets them open again when loosened", async () => {
    await writeDoc("space", "plan", "# Plan")
    // A link of the earlier format that views fall back to until it moves.
    const legacyToken = (
      await createDocumentShare({
        kind: "doc",
        spaceId: "space",
        artifactKey: "plan",
      })
    ).token
    const { token, link } = await createLink("plan")
    const dead = await (await view("not-a-token")).text()
    expect(await policyNow()).toEqual(defaultSharingPolicy())
    for (const identity of [agent, person(["docs:read"])]) {
      expect(
        (await send("GET", "/api/shares/policy", undefined, identity)).status
      ).toBe(403)
      expect((await savePolicy({ paused: true }, identity)).status).toBe(403)
    }

    const tightened: Array<[Partial<SharingPolicy>, ShareLinkBlockedBy]> = [
      [{ paused: true }, "paused"],
      [{ spaces: { mode: "selected", spaceIds: ["elsewhere"] } }, "space"],
    ]
    for (const [change, blockedBy] of tightened) {
      expect((await savePolicy(change)).status).toBe(200)
      const stopped = await view(token)
      expect(stopped.status).toBe(404)
      // Visitors can't tell a link the policy stops from any dead link.
      expect(await stopped.text()).toBe(dead)
      expect((await view(legacyToken)).status).toBe(404)
      expect(await documentLinks("plan")).toMatchObject({
        canCreate: false,
        createBlockedBy: blockedBy,
        links: [{ id: link.id, status: "blocked", blockedBy }],
      })
      expect(await activeOnPage()).toBe(0)
      expect((await send("POST", "/api/shares/links", { target })).status).toBe(
        403
      )

      expect((await savePolicy({})).status).toBe(200)
      expect((await view(token)).status).toBe(200)
      expect((await view(legacyToken)).status).toBe(200)
      expect(await activeOnPage()).toBe(1)
    }

    // The longest expiry ends links older than it, and new links must
    // expire within it.
    const createdAt = Date.now() - 10 * DAY_MS
    closeShareLinkStores()
    const db = new Database(shareLinksDatabasePath())
    db.query("UPDATE share_links SET created_at = ? WHERE id = ?").run(
      createdAt,
      link.id
    )
    db.close()
    expect((await savePolicy({ maxExpiryDays: 7 })).status).toBe(200)
    expect((await view(token)).status).toBe(410)
    expect((await documentLinks("plan")).links[0]).toMatchObject({
      status: "blocked",
      blockedBy: "expiry-cap",
      expiresAt: new Date(createdAt + 7 * DAY_MS).toISOString(),
    })
    for (const expiresAt of [null, inDays(30)]) {
      const refused = await send("POST", "/api/shares/links", {
        target,
        expiresAt,
      })
      expect(refused.status).toBe(400)
      expect(await refused.json()).toMatchObject({ code: "EXPIRY_TOO_LONG" })
    }
    expect(
      (
        await send("POST", "/api/shares/links", {
          target,
          expiresAt: inDays(7),
        })
      ).status
    ).toBe(201)

    expect((await savePolicy({ maxExpiryDays: 30 })).status).toBe(200)
    expect((await view(token)).status).toBe(200)

    // A save from a window still showing an older copy can't undo a pause.
    const { revision } = await (await send("GET", "/api/shares/policy")).json()
    expect((await savePolicy({ paused: true })).status).toBe(200)
    const stale = await app().request("/api/shares/policy", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "If-Match": `"${revision}"`,
      },
      body: JSON.stringify(defaultSharingPolicy()),
    })
    expect(stale.status).toBe(409)
    expect((await view(token)).status).toBe(404)
    expect((await savePolicy({})).status).toBe(200)
    expect((await view(token)).status).toBe(200)

    // A policy a later version wrote can't be checked, so every link closes.
    closeShareLinkStores()
    const later = new Database(shareLinksDatabasePath())
    later.exec("PRAGMA user_version = 2")
    later.close()
    expect((await view(token)).status).toBe(404)
    expect((await view(legacyToken)).status).toBe(404)
  })

  it("travels in operator backups, and comes back only onto a machine with no links store", async () => {
    await writeDoc("space", "plan", "# Plan")
    const { token, link: planLink } = await createLink("plan")
    expect((await savePolicy({ paused: true, maxExpiryDays: 30 })).status).toBe(
      200
    )
    const snapshots = await mkdtemp(join(tmpdir(), "worktable-share-backup-"))
    try {
      const captured = join(snapshots, "capture")
      const snapshot = await writeWorkspaceSnapshot(captured, {
        captureTeamState: true,
      })
      expect(snapshot.sharingPolicy).toMatchObject({
        paused: true,
        maxExpiryDays: 30,
      })
      // The links travel as one copy of their store, with each token only
      // hashed and sealed, never as itself.
      expect(snapshot.shareLinks).toBeDefined()
      const names = await readdir(captured, { recursive: true })
      expect(names.some((name) => name.includes("sharing.sqlite"))).toBe(true)
      const captureBytes = Buffer.concat(
        await Promise.all(
          names.map((name) =>
            readFile(join(captured, name)).catch(() => Buffer.alloc(0))
          )
        )
      )
      expect(captureBytes.length).toBeGreaterThan(0)
      expect(captureBytes.includes(Buffer.from(token))).toBe(false)
      expect(captureBytes.includes(Buffer.from(token, "base64url"))).toBe(false)
      // The owner loosens the policy after the backup.
      expect((await savePolicy({ maxExpiryDays: 90 })).status).toBe(200)

      const differentCapture = join(snapshots, "different-capture")
      const differentSnapshot = await writeWorkspaceSnapshot(differentCapture, {
        captureTeamState: true,
      })

      const recover = async (
        operationId: string,
        source = captured,
        selected = snapshot
      ) => {
        await cp(
          source,
          join(await operatorSnapshotDirectory(operationId), "download"),
          { recursive: true }
        )
        await rm(workspaceDir, { recursive: true, force: true })
        await recoverMissingWorkspaceSnapshot(
          operationId,
          selected.workspaceId,
          selected.sourceCheckpoint
        )
      }

      // A machine that still has its links store keeps its newer policy.
      await recover("recovery-with-store")
      expect((await policyNow()).paused).toBe(false)

      // A machine that lost everything gets its links and policy back.
      closeShareLinkStores()
      await rm(join(appDir, "sharing"), { recursive: true, force: true })
      // Publication can fail after the app-owned policy was prepared. That
      // unfinished store must take the next chosen snapshot, including after
      // process state is discarded; a published store must keep its policy.
      const originalRename = fsPromises.rename
      const publication = spyOn(fsPromises, "rename").mockImplementation(
        async (from, to) => {
          if (String(to) === workspaceDir)
            throw new Error("workspace publication failed")
          return originalRename(from, to)
        }
      )
      try {
        await expect(recover("recovery-publication-failed")).rejects.toThrow(
          "workspace publication failed"
        )
      } finally {
        publication.mockRestore()
      }
      expect(existsSync(workspaceDir)).toBe(false)
      closeShareLinkStores()
      await recover(
        "recovery-selected-next",
        differentCapture,
        differentSnapshot
      )
      expect(await policyNow()).toMatchObject({
        paused: false,
        maxExpiryDays: 90,
      })
      await recover("recovery-published-store-keeps-policy")
      expect(await policyNow()).toMatchObject({
        paused: false,
        maxExpiryDays: 90,
      })
      // A new machine has no editing state either, so a new collaboration
      // epoch: the restored links move to it.
      closeShareLinkStores()
      await rm(join(appDir, "sharing"), { recursive: true, force: true })
      const oldEpoch = await getWorkspaceCollaborationEpoch()
      expect(await rotateWorkspaceCollaborationEpoch()).not.toBe(oldEpoch)
      await recover("recovery-fresh-machine")
      expect(await policyNow()).toMatchObject({
        paused: true,
        maxExpiryDays: 30,
      })
      // The links belong to this machine's epoch, which links taking visitor
      // comments and linked serving require.
      const restored = new Database(shareLinksDatabasePath(), { readonly: true })
      expect(
        restored
          .query<{ workspace_epoch: string }, []>(
            "SELECT workspace_epoch FROM share_links"
          )
          .all()
          .map((row) => row.workspace_epoch)
      ).toEqual([await getWorkspaceCollaborationEpoch()])
      restored.close()
      // Sharing is paused in that policy; unpaused, the link opens again.
      expect((await savePolicy({ paused: false })).status).toBe(200)
      expect((await view(token)).status).toBe(200)
      // The drill checks the rebuilt copy against the backup it came from:
      // the link opens here, and one left on the old epoch would not.
      const linksOpen = async () =>
        (await runSelfTest({ backup: "recovery-fresh-machine" })).checks.find(
          (check) => check.name === "links-open"
        )
      expect(await linksOpen()).toMatchObject({ ok: true, checked: 1 })
      await rotateWorkspaceCollaborationEpoch()
      expect(await linksOpen()).toMatchObject({ ok: false, detail: "stale:1" })
      // A link the copy revoked, where the backup had it open, fails too.
      revokeShareLink(planLink.id, "local:owner")
      expect(await linksOpen()).toMatchObject({
        ok: false,
        detail: "revoked:1",
      })
      closeShareLinkStores()
      const unreadable = new Database(shareLinksDatabasePath())
      unreadable
        .query("UPDATE share_policy SET policy = ? WHERE id = 1")
        .run("{")
      unreadable.close()
      await expect(
        writeWorkspaceSnapshot(join(snapshots, "bad-policy"), {
          captureTeamState: true,
        })
      ).rejects.toThrow("Saved sharing policy is unreadable")
      expect(existsSync(join(snapshots, "bad-policy"))).toBe(false)
      closeShareLinkStores()
      const futureStore = new Database(shareLinksDatabasePath())
      futureStore.exec("PRAGMA user_version = 99")
      futureStore.close()
      await expect(
        writeWorkspaceSnapshot(join(snapshots, "future-policy"), {
          captureTeamState: true,
        })
      ).rejects.toThrow("unsupported version")
      expect(existsSync(join(snapshots, "future-policy"))).toBe(false)
    } finally {
      await rm(snapshots, { recursive: true, force: true })
    }
    // A backup copies share links in a child process, which starts the
    // server entry.
  }, 60_000)
})

describe("share link views", () => {
  const GATEWAY = "gateway-secret-for-views"
  const digest = (seed: string) =>
    createHash("sha256").update(seed).digest("hex")

  async function liveLink(): Promise<{ id: string; token: string }> {
    await useHtmlStorageV2()
    const policy = (await (await send("GET", "/api/shares/policy")).json())
      .policy as SharingPolicy
    expect(
      (await send("PUT", "/api/shares/policy", { ...policy, liveLinks: true }))
        .status
    ).toBe(200)
    const written = await createHtmlDocument({
      spaceId: "space",
      explicitId: "board/signals",
      name: "Signals",
      html: "<main><h1>Signals</h1></main>",
      versionSource: "test",
      versionUpdatedBy: "test",
    })
    expect(written.error).toBeUndefined()
    const created = await createLink(
      "board/signals",
      { grant: { version: 1 } },
      "html"
    )
    // Views count on Worktable Cloud, from the gateway.
    process.env["WORKTABLE_HOSTED"] = "1"
    process.env["WORKTABLE_GATEWAY_SECRET"] = GATEWAY
    return { id: created.link.id, token: created.token }
  }

  async function report(
    token: string,
    message: Record<string, unknown>,
    seen: Record<string, string> = {},
    gateway = GATEWAY
  ): Promise<Response> {
    const body = JSON.stringify(message)
    return await app().request("/public/share/visit", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": String(Buffer.byteLength(body)),
        "x-worktable-gateway": gateway,
        "x-worktable-share-capability": token,
        ...seen,
      },
      body,
    })
  }

  const start = (load: string, extra: Record<string, unknown> = {}) => ({
    kind: "start",
    load: load.padEnd(16, "x"),
    visible: 5,
    input: false,
    webdriver: false,
    ...extra,
  })

  it("keeps keyless visitors as a daily count once their digests are gone", async () => {
    const { id, token } = await liveLink()
    // Two visitors in a consent region, who get no key.
    for (const who of ["first", "second"]) {
      const reply = await report(token, start(who), {
        "x-worktable-view-day": digest(`visitor ${who}`),
      })
      expect((await reply.json()).counted).toBe(true)
    }
    const { shareViewSummaries, sweepShareViews } = await import(
      "./share-views.ts"
    )
    expect(shareViewSummaries([id]).get(id)?.people).toBe(2)
    const db = new Database(shareLinksDatabasePath())
    const digests = () =>
      db
        .query<{ n: number }, []>(
          "SELECT COUNT(*) AS n FROM share_views WHERE day_digest IS NOT NULL"
        )
        .get()!.n
    // Three days on, the digests are gone and the day keeps its count.
    sweepShareViews(Date.now() + 3 * 24 * 60 * 60 * 1000)
    expect(digests()).toBe(0)
    expect(shareViewSummaries([id]).get(id)?.people).toBe(2)
    // After 90 days nothing about the views is left.
    sweepShareViews(Date.now() + 91 * 24 * 60 * 60 * 1000)
    expect(shareViewSummaries([id]).get(id)).toBeUndefined()
    db.close()
  })

  it("counts people's views of a live link, not fetches, reloads, previews or automation", async () => {
    const { id, token } = await liveLink()
    const a = { "x-worktable-view-visitor": digest("browser a") }
    const b = { "x-worktable-view-visitor": digest("browser b") }

    // Only the gateway reports views.
    expect((await report(token, start("forged"), a, "wrong")).status).toBe(403)

    // A HEAD request and a chat app's preview fetch aren't someone opening it.
    await app().request("/public/share", {
      method: "HEAD",
      headers: { "x-worktable-share-capability": token },
    })
    await app().request("/public/share", {
      headers: {
        "x-worktable-share-capability": token,
        "x-worktable-view-preview": "slack",
      },
    })
    flushShareLinkUse()
    expect(getShareLink(id)?.lastUsedAt).toBeNull()

    const first = await report(token, start("a-first"), a)
    expect(await first.json()).toEqual({ counted: true, first: true })
    // A repeat, a later update and a reload within 30 minutes add no view.
    expect(await (await report(token, start("a-first"), a)).json()).toEqual({
      counted: false,
      first: false,
    })
    await report(
      token,
      { ...start("a-first"), kind: "update", visible: 240, input: true },
      a
    )
    expect(await (await report(token, start("a-reload"), a)).json()).toEqual({
      counted: false,
      first: false,
    })
    // A second browser counts, even from the same office on the same day.
    const day = { "x-worktable-view-day": digest("office today") }
    expect(
      (await (await report(token, start("b-first"), { ...b, ...day })).json())
        .counted
    ).toBe(true)
    // Do Not Track or GPC: a view with no identifier, never another person.
    expect((await (await report(token, start("private"))).json()).counted).toBe(
      true
    )
    // What looks automated is kept, but left out of the counts.
    await report(token, start("bot", { webdriver: true }), {
      "x-worktable-view-visitor": digest("headless"),
    })
    await report(token, start("scan", { visible: 6 }), {
      "x-worktable-view-visitor": digest("scanner"),
      "x-worktable-view-network": "cloud",
    })
    // A scanner's quick load never makes a real reader's view a reload.
    const proxied = {
      "x-worktable-view-visitor": digest("behind a proxy"),
      "x-worktable-view-network": "cloud",
    }
    await report(token, start("proxy-scan"), proxied)
    expect(
      (await (await report(token, start("proxy-read", { input: true }), proxied)).json())
        .counted
    ).toBe(true)
    // A preview is noted once per app and day, never as a view.
    for (let sent = 0; sent < 2; sent++)
      await report(token, { kind: "preview" }, {
        "x-worktable-view-preview": "slack",
      })

    const { shareViewSummaries } = await import("./share-views.ts")
    expect(shareViewSummaries([id]).get(id)).toEqual({
      views: 4,
      people: 3,
      lastViewAt: expect.any(Number),
      returning: 0,
      latest: { country: null, region: null, organization: null, source: null },
    })
    // Agents get the evidence without digests or names.
    const { htmlShareLinkViews } = await import("./mcp/share-link-views.ts")
    const forAgent = await htmlShareLinkViews("space", "board/signals")
    expect(forAgent).toHaveLength(1)
    expect(forAgent[0]).toMatchObject({ viewCount: 4, people: 3 })
    expect(JSON.stringify(forAgent)).not.toContain(digest("browser a"))
  })
})
