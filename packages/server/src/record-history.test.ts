import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import type { RecordChange } from "@worktable/types"
import { Hono } from "hono"
import { existsSync } from "node:fs"
import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { drainActivity, listActivity, runAsActivityActor } from "./activity-log.ts"
import { setAppDirOverride } from "./app-storage.ts"
import { ownerIdentity } from "./auth.ts"
import {
  MAX_HISTORY_BYTES,
  MAX_VALUE_BYTES,
  pruneRecordHistories,
  recordHistoryPath,
} from "./record-history.ts"
import {
  batchRecordActivity,
  createRecord,
  readRecordChanges,
  setRecordArchive,
  updateRecord,
} from "./record-store.ts"
import { recordsRouter } from "./routes/records.ts"
import {
  invalidateServerSettingsCache,
  updateServerSettings,
} from "./settings-store.ts"
import { spacesRouter } from "./routes/spaces.ts"
import type { RequestPrincipal } from "./token-store.ts"
import { ensureWorkspaceManifest, setWorkspaceRootOverride } from "./workspace.ts"

const DAY_MS = 24 * 60 * 60 * 1000

const agent: RequestPrincipal = {
  id: "local-token:codex",
  type: "agent",
  displayName: "Codex",
  authorizedBy: "local:owner",
}

let root = ""
let appDir = ""

/** The app as a signed-in person uses it. */
function app(): Hono {
  const server = new Hono()
  server.use("*", async (c, next) => {
    c.set("identity", ownerIdentity())
    return next()
  })
  server.use("*", (c, next) =>
    runAsActivityActor(c.get("identity").principal, next)
  )
  server.route("/api/spaces", spacesRouter)
  server.route("/api/spaces/:spaceId/records", recordsRouter)
  return server
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown
): Promise<{ status: number; json: T }> {
  const response = await app().fetch(
    new Request(`http://localhost${path}`, {
      method,
      ...(body === undefined
        ? {}
        : {
            body: JSON.stringify(body),
            headers: { "Content-Type": "application/json" },
          }),
    })
  )
  return { status: response.status, json: (await response.json()) as T }
}

const queue = "/api/spaces/outreach/records/queue"

async function history(recordId: string): Promise<RecordChange[]> {
  const { json } = await request<{ changes: RecordChange[] }>(
    "GET",
    `${queue}/${recordId}/history`
  )
  return json.changes
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "worktable-record-history-"))
  appDir = await mkdtemp(join(tmpdir(), "worktable-record-history-app-"))
  setWorkspaceRootOverride(root)
  setAppDirOverride(appDir)
  invalidateServerSettingsCache()
  ensureWorkspaceManifest()
  await request("POST", "/api/spaces", { name: "Outreach" })
  await request("POST", "/api/spaces/outreach/records", {
    id: "queue",
    name: "Queue",
    fields: {
      title: { type: "string" },
      status: { type: "string" },
      final_text: { type: "text" },
    },
  })
})

afterEach(async () => {
  await drainActivity()
  setWorkspaceRootOverride(null)
  setAppDirOverride(null)
  invalidateServerSettingsCache()
  await Promise.all([
    rm(root, { recursive: true, force: true }),
    rm(appDir, { recursive: true, force: true }),
  ])
})

describe("record history", () => {
  it("keeps who changed what and what it replaced", async () => {
    // An agent drafts a reply.
    await runAsActivityActor(agent, () =>
      createRecord("outreach", "queue", {
        id: "reply-1",
        data: { title: "Reply to a thread", status: "pending" },
        createdBy: agent.id,
      })
    )
    // The person approves it on a page, with their own wording.
    await runAsActivityActor(ownerIdentity().principal, () =>
      updateRecord("outreach", "queue", "reply-1", {
        data: { status: "approved", final_text: "Written by hand" },
        updatedBy: "widget:board",
      })
    )
    // The agent writes over both, then saves the same values again.
    for (let pass = 0; pass < 2; pass += 1) {
      await runAsActivityActor(agent, () =>
        updateRecord("outreach", "queue", "reply-1", {
          data: { status: "pending", final_text: "Polished" },
          updatedBy: agent.id,
        })
      )
    }
    // The person archives it, saying why, and brings it back.
    await request("POST", `${queue}/reply-1/archive`, { reason: "Duplicate" })
    await request("POST", `${queue}/reply-1/restore`)

    const changes = await history("reply-1")
    expect(
      changes.map((change) => ({
        kind: change.kind,
        by: change.by.kind,
        ...(change.page ? { page: change.page } : {}),
        ...(change.reason ? { reason: change.reason } : {}),
        ...(change.fields ? { fields: change.fields } : {}),
      }))
    ).toEqual([
      { kind: "restored", by: "person" },
      { kind: "archived", by: "person", reason: "Duplicate" },
      {
        kind: "changed",
        by: "agent",
        fields: {
          status: { before: "approved", after: "pending" },
          final_text: { before: "Written by hand", after: "Polished" },
        },
      },
      {
        kind: "changed",
        by: "person",
        page: "board",
        // The title did not change; the text had no value before.
        fields: {
          status: { before: "pending", after: "approved" },
          final_text: { after: "Written by hand" },
        },
      },
      { kind: "added", by: "agent" },
    ])
    expect(changes[2]?.by).toMatchObject({ id: agent.id, name: "Codex" })

    // A crash can cut a line short. It costs that line, never the next change.
    const path = recordHistoryPath("outreach", "queue", "reply-1")!
    await appendFile(path, '\n{"id":"cut sho')
    await request("PATCH", `${queue}/reply-1`, { data: { status: "posted" } })
    const afterCrash = await history("reply-1")
    expect(afterCrash).toHaveLength(changes.length + 1)
    expect(afterCrash[0]?.fields).toEqual({
      status: { before: "pending", after: "posted" },
    })

    // History is the record's: no record, no history, and a deleted record
    // takes its history with it.
    expect(
      (await request("GET", `${queue}/no-such-record/history`)).status
    ).toBe(404)
    expect(existsSync(path)).toBe(true)
    await request("DELETE", `${queue}/reply-1`)
    expect(existsSync(path)).toBe(false)
  })

  it("undoes one change as a new change, and never over a newer one", async () => {
    await runAsActivityActor(agent, () =>
      createRecord("outreach", "queue", {
        id: "reply-1",
        data: { title: "Reply to a thread", status: "pending" },
        createdBy: agent.id,
      })
    )
    await runAsActivityActor(agent, () =>
      updateRecord("outreach", "queue", "reply-1", {
        data: { status: "approved", final_text: "Polished" },
        updatedBy: agent.id,
      })
    )
    const agentChange = (await history("reply-1"))[0]!
    // The person retitles it; that field is not the agent's change.
    await request("PATCH", `${queue}/reply-1`, { data: { title: "Edited title" } })
    const undo = (changeId: string) =>
      request<{ record?: { data: Record<string, unknown>; archive: unknown }; error?: string }>(
        "POST",
        `${queue}/reply-1/history/${changeId}/undo`
      )

    // Undo puts back what the change replaced, removes what it added, and
    // leaves the rest.
    const undone = await undo(agentChange.id)
    expect(undone.status).toBe(200)
    expect(undone.json.record?.data).toEqual({ title: "Edited title", status: "pending" })
    const [undoChange] = await history("reply-1")
    expect(undoChange).toMatchObject({
      kind: "changed",
      by: { kind: "person" },
      undoes: agentChange.id,
      fields: {
        status: { before: "approved", after: "pending" },
        final_text: { before: "Polished" },
      },
    })
    // The undo is a change like any other, and can be undone.
    expect((await undo(undoChange!.id)).json.record?.data).toEqual({
      title: "Edited title",
      status: "approved",
      final_text: "Polished",
    })

    // Once a value it set changes again, it stays as it is and says who.
    const redo = (await history("reply-1"))[0]!
    await runAsActivityActor(agent, () =>
      updateRecord("outreach", "queue", "reply-1", {
        data: { status: "posted" },
        updatedBy: agent.id,
      })
    )
    const refused = await undo(redo.id)
    expect(refused.status).toBe(409)
    expect(refused.json.error).toBe("Codex changed status since, so this change can't be undone.")
    // Nothing of it went back, not even the value no one touched.
    const { json } = await request<{ record: { data: Record<string, unknown> } }>("GET", `${queue}/reply-1`)
    expect(json.record.data).toMatchObject({ status: "posted", final_text: "Polished" })

    // Changed and changed back is still changed since: the undo would write
    // over a newer decision.
    // Status is "posted" now; set back to "approved", it holds what the
    // change left, yet the undo is still refused.
    await runAsActivityActor(agent, () =>
      updateRecord("outreach", "queue", "reply-1", { data: { status: "approved" }, updatedBy: agent.id })
    )
    expect((await undo(redo.id)).status).toBe(409)

    // An archive undoes to a restore, and an added record is not undone yet.
    await request("POST", `${queue}/reply-1/archive`, { reason: "Duplicate" })
    const archive = (await history("reply-1"))[0]!
    expect((await undo(archive.id)).json.record?.archive).toBeNull()
    expect((await undo(archive.id)).status).toBe(409)
    const added = (await history("reply-1")).at(-1)!
    expect(added.kind).toBe("added")
    expect((await undo(added.id)).status).toBe(409)
  })

  it("stays bounded: a value too large is not kept, and a history loses its oldest changes first", async () => {
    await runAsActivityActor(agent, () =>
      createRecord("outreach", "queue", {
        id: "big",
        data: { title: "Big", final_text: "short" },
        createdBy: agent.id,
      })
    )
    const write = (final_text: string, status?: string) =>
      runAsActivityActor(agent, () =>
        updateRecord("outreach", "queue", "big", {
          data: { final_text, ...(status ? { status } : {}) },
          updatedBy: agent.id,
        })
      )
    // Past the size a value is kept at, the change says only that.
    await write("x".repeat(MAX_VALUE_BYTES + 1), "pending")
    expect((await history("big"))[0]?.fields).toEqual({
      final_text: { before: "short", afterTooLarge: true },
      status: { after: "pending" },
    })

    // Values just under that size fill a history in a few changes. It stays
    // within its size, keeps the newest, and still reads whole.
    const nearly = (letter: string) => letter.repeat(MAX_VALUE_BYTES - 16)
    for (const letter of "abcdefghijkl") await write(nearly(letter))
    const path = recordHistoryPath("outreach", "queue", "big")!
    expect((await stat(path)).size).toBeLessThanOrEqual(MAX_HISTORY_BYTES)
    const kept = await history("big")
    expect(kept.length).toBeGreaterThan(1)
    expect(kept.length).toBeLessThan(14)
    expect(kept[0]?.fields?.final_text?.after).toBe(nearly("l"))

    // A read returns a page, and says how many there are.
    const page = await request<{ changes: RecordChange[]; total: number }>(
      "GET",
      `${queue}/big/history?limit=2`
    )
    expect(page.json.changes).toHaveLength(2)
    expect(page.json.total).toBe(kept.length)
    // The next page is the changes older than the last one of this page,
    // through to the oldest; a change no longer kept has none older.
    const older = await request<{ changes: RecordChange[] }>(
      "GET",
      `${queue}/big/history?limit=500&before=${page.json.changes[1]!.id}`
    )
    expect(older.json.changes.map((change) => change.id)).toEqual(
      kept.slice(2).map((change) => change.id)
    )
    expect(
      (
        await request<{ changes: RecordChange[] }>(
          "GET",
          `${queue}/big/history?before=rch_gone`
        )
      ).json.changes
    ).toEqual([])

    // Nothing a change holds escapes the bound. A reason far too long is
    // clipped, and a change to more fields than fit says only that; neither
    // costs the changes kept before it.
    const before = (await history("big")).length
    await request("POST", `${queue}/big/archive`, {
      reason: "r".repeat(1_400_000),
    })
    await request("POST", `${queue}/big/restore`)
    const manyFields = Object.fromEntries(
      Array.from({ length: 6000 }, (_, index) => [
        `field_${String(index).padStart(4, "0")}_${"k".repeat(48)}`,
        index,
      ])
    )
    await runAsActivityActor(agent, () =>
      updateRecord("outreach", "queue", "big", {
        data: manyFields,
        updatedBy: agent.id,
      })
    )
    const bounded = await history("big")
    expect(bounded[0]).toMatchObject({ kind: "changed", detailTooLarge: true })
    expect(bounded[0]?.fields).toBeUndefined()
    expect(bounded[2]?.kind).toBe("archived")
    expect(bounded[2]?.reason).toHaveLength(2048)
    expect((await stat(path)).size).toBeLessThanOrEqual(MAX_HISTORY_BYTES)
    // The history was full, so the oldest made room; none of the rest went.
    expect(bounded.length).toBeGreaterThanOrEqual(before - 1)

    // A history something outside Worktable left far larger still reads,
    // from its newest end.
    const junk = `\n${JSON.stringify({ junk: "y".repeat(1024) })}`
    await writeFile(path, junk.repeat(4096))
    // The sweep rewrites a history only from all of it, so it leaves this.
    const oversized = (await stat(path)).size
    await pruneRecordHistories(
      { mode: "age", maxAgeDays: 30 },
      () => true,
      Date.now() + 40 * DAY_MS
    )
    expect((await stat(path)).size).toBe(oversized)
    await write("after the junk")
    expect((await history("big"))[0]?.fields?.final_text?.after).toBe(
      "after the junk"
    )
    expect((await stat(path)).size).toBeLessThanOrEqual(MAX_HISTORY_BYTES)

    // History is written inside the workspace folder and nowhere else: with
    // a link where a collection's history folder would be, the Record is
    // written, no change is kept, and nothing lands where the link points.
    const outside = await mkdtemp(join(tmpdir(), "worktable-record-history-out-"))
    try {
      await request("POST", "/api/spaces/outreach/records", {
        id: "linked",
        name: "Linked",
        fields: { title: { type: "string" } },
      })
      await mkdir(join(root, "versions", "outreach", "records"), { recursive: true })
      await symlink(outside, join(root, "versions", "outreach", "records", "linked"))
      const made = await createRecord("outreach", "linked", {
        id: "one",
        data: { title: "One" },
      })
      expect(made.created).toBe(true)
      expect(await readdir(outside)).toEqual([])
      expect((await readRecordChanges("outreach", "linked", "one")).data).toEqual([])
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })

  it("opens an Activity line to the records it covers and what its actor changed in them", async () => {
    const asAgent = <T>(work: () => Promise<T>) =>
      runAsActivityActor(agent, work)
    for (const id of ["a", "b", "c"]) {
      await createRecord("outreach", "queue", { id, data: { title: id, status: "pending" } })
    }
    // The agent approves two in one call and one more alone; a person skips a third.
    await asAgent(() =>
      batchRecordActivity(async () => {
        for (const id of ["a", "b"]) {
          await updateRecord("outreach", "queue", id, { data: { status: "approved" }, updatedBy: agent.id })
        }
      })
    )
    await asAgent(() => updateRecord("outreach", "queue", "a", { data: { final_text: "Done" }, updatedBy: agent.id }))
    await request("PATCH", `${queue}/c`, { data: { status: "skipped" } })
    await drainActivity()

    // Its lines combine into one for the day, naming every record they touched.
    const { entries } = await listActivity({ visibleSpaces: new Set(["outreach"]), includeRecords: true, includeThreads: false, includeComments: false, limit: 20 })
    const line = entries.find((entry) => entry.action === "records.updated" && entry.actor.id === agent.id)!
    expect(line.count).toBe(3)
    expect([...(line.records ?? [])].sort()).toEqual(["a", "b"])
    expect(line.calls).toHaveLength(2)

    // Opened, it lists those records with the changes that actor made between its first and last event.
    const { status, json } = await request<{ records: Array<{ id: string; changes: RecordChange[] }> }>(
      "POST",
      `${queue}/changes`,
      { records: line.records, calls: line.calls }
    )
    expect(status).toBe(200)
    const byId = Object.fromEntries(json.records.map((record) => [record.id, record.changes]))
    expect(byId.a!.map((change) => Object.keys(change.fields ?? {}))).toEqual([["final_text"], ["status"]])
    expect(byId.b!.map((change) => change.fields?.status?.after)).toEqual(["approved"])
    // The person's change to another record is not the agent's line.
    expect(byId.c).toBeUndefined()
  })

  it("reverts an Activity line's records together, leaving any changed since", async () => {
    for (const id of ["a", "b", "c"]) {
      await createRecord("outreach", "queue", { id, data: { title: id, status: "pending" } })
    }
    // The agent approves all three in one call, and archives one of them.
    await runAsActivityActor(agent, () =>
      batchRecordActivity(async () => {
        for (const id of ["a", "b", "c"]) {
          await updateRecord("outreach", "queue", id, { data: { status: "approved", final_text: `Reply ${id}` }, updatedBy: agent.id })
        }
      })
    )
    await runAsActivityActor(agent, () => setRecordArchive("outreach", "queue", "b", { archivedBy: agent.id }))
    // The person changes one of them since.
    await request("PATCH", `${queue}/c`, { data: { status: "posted" } })
    await drainActivity()
    const read = async () =>
      (await listActivity({ visibleSpaces: new Set(["outreach"]), includeRecords: true, includeThreads: false, includeComments: false, limit: 20 })).entries
    const lines = (await read()).filter((entry) => entry.actor.id === agent.id)
    const records = [...new Set(lines.flatMap((entry) => entry.records ?? []))]
    const calls = lines.flatMap((entry) => entry.calls ?? [])
    const revert = (dryRun: boolean) =>
      request<{ records: Array<{ id: string; reverted?: boolean; left?: string; changes: RecordChange[] }> }>(
        "POST",
        `${queue}/revert`,
        { records: records.map((id) => ({ id, calls })), dryRun }
      )

    // Asked first, it says what goes back and what is left, and writes nothing.
    const preview = Object.fromEntries((await revert(true)).json.records.map((item) => [item.id, item]))
    expect(preview.a!.changes[0]!.fields).toEqual({
      status: { before: "approved", after: "pending" },
      final_text: { before: "Reply a" },
    })
    expect(preview.b!.changes.map((change) => change.kind)).toEqual(["changed", "restored"])
    expect(preview.c!.left).toBe("You changed status since, so this change can't be undone.")
    const { json: still } = await request<{ record: { data: Record<string, unknown> } }>("GET", `${queue}/a`)
    expect(still.record.data["status"]).toBe("approved")

    // Then each goes back whole, as one line that says whose changes it put back.
    const done = Object.fromEntries((await revert(false)).json.records.map((item) => [item.id, item]))
    expect([done.a!.reverted, done.b!.reverted, done.c!.reverted]).toEqual([true, true, undefined])
    const record = async (id: string) =>
      (await request<{ record: { data: Record<string, unknown>; archive: unknown } }>("GET", `${queue}/${id}`)).json.record
    expect((await record("a")).data).toEqual({ title: "a", status: "pending" })
    expect((await record("b")).archive).toBeNull()
    expect((await record("c")).data["status"]).toBe("posted")
    expect((await history("a"))[0]).toMatchObject({ by: { kind: "person" }, undoes: expect.any(String) })
    await drainActivity()
    const reverted = (await read()).find((entry) => entry.reverted)
    expect(reverted).toMatchObject({ action: "records.updated", count: 2, reverted: { of: { id: agent.id } } })
    expect([...(reverted!.records ?? [])].sort()).toEqual(["a", "b"])

    // Changed on disk between two of the changes picked: that change kept
    // nothing, so the chain from one to the next is broken, and it stays.
    await createRecord("outreach", "queue", { id: "d", data: { title: "d", status: "pending" } })
    const agentCall = async (status: string) => {
      await runAsActivityActor(agent, () => updateRecord("outreach", "queue", "d", { data: { status }, updatedBy: agent.id }))
      return (await history("d"))[0]!.call!
    }
    const first = await agentCall("approved")
    const file = join(root, "spaces", "outreach", "records", "queue", "d.yaml")
    await writeFile(file, (await readFile(file, "utf8")).replace('status: "approved"', 'status: "held"'))
    const second = await agentCall("posted")
    const { json: gap } = await request<{ records: Array<{ reverted?: boolean; left?: string }> }>(
      "POST",
      `${queue}/revert`,
      { records: [{ id: "d", calls: [first, second] }] }
    )
    expect(gap.records[0]).toMatchObject({ left: "Someone changed status since, so this change can't be undone." })
    expect((await record("d")).data["status"]).toBe("posted")

    // Changes that cancel out put nothing back, and say nothing.
    await createRecord("outreach", "queue", { id: "e", data: { title: "e", status: "pending" } })
    const there = await (async () => {
      await runAsActivityActor(agent, () => updateRecord("outreach", "queue", "e", { data: { status: "approved" }, updatedBy: agent.id }))
      return (await history("e"))[0]!.id
    })()
    await runAsActivityActor(agent, () => updateRecord("outreach", "queue", "e", { data: { status: "pending" }, updatedBy: agent.id }))
    const back = (await history("e"))[0]!.id
    const kept = (await history("e")).length
    const { json: none } = await request<{ records: Array<{ reverted?: boolean; changes: RecordChange[] }> }>(
      "POST",
      `${queue}/revert`,
      { records: [{ id: "e", changes: [there, back] }] }
    )
    expect(none.records[0]).toMatchObject({ changes: [] })
    expect(none.records[0]!.reverted).toBeUndefined()
    expect(await history("e")).toHaveLength(kept)
  })

  it("marks the records one call changed, and holds history to the retention policy", async () => {
    const asAgent = <T>(work: () => Promise<T>) =>
      runAsActivityActor(agent, work)
    await asAgent(() =>
      batchRecordActivity(async () => {
        for (const id of ["a", "b"]) {
          await createRecord("outreach", "queue", {
            id,
            data: { title: id, status: "pending" },
            createdBy: agent.id,
          })
        }
      })
    )
    const read = async (id: string) =>
      (await readRecordChanges("outreach", "queue", id)).data ?? []
    const [a, b] = [await read("a"), await read("b")]
    expect(a[0]?.call).toBeTruthy()
    expect(b[0]?.call).toBe(a[0]?.call)

    // Keeping the newest two per item prunes as changes are written.
    await updateServerSettings({
      history: { retention: { mode: "count", maxPerDoc: 2 } },
    })
    for (const status of ["approved", "posted", "seen"]) {
      await asAgent(() =>
        updateRecord("outreach", "queue", "a", {
          data: { status },
          updatedBy: agent.id,
        })
      )
    }
    // A change made alone is its own call.
    const [last, before] = await read("a")
    expect(last?.call).toBeTruthy()
    expect(last?.call).not.toBe(before?.call)

    expect((await read("a")).map((change) => change.fields?.status?.after)).toEqual(
      ["seen", "posted"]
    )
    // The sweep under the same policy finds nothing more to remove.
    expect(
      (await pruneRecordHistories({ mode: "count", maxPerDoc: 2 })).changesRemoved
    ).toBe(0)

    // Past the window, a record keeps how it came to be as it is, and what a
    // record that is gone left behind goes.
    await rm(join(root, "spaces", "outreach", "records", "queue", "b.yaml"))
    const later = Date.now() + 40 * DAY_MS
    // A sweep whose policy changes under it removes nothing more.
    let asked = 0
    expect(
      (
        await pruneRecordHistories(
          { mode: "age", maxAgeDays: 30 },
          () => (asked += 1) === 1,
          later
        )
      ).changesRemoved
    ).toBe(0)
    const pruned = await pruneRecordHistories(
      { mode: "age", maxAgeDays: 30 },
      () => true,
      later
    )
    expect(pruned.changesRemoved).toBe(2)
    expect((await read("a")).map((change) => change.fields?.status?.after)).toEqual(
      ["seen"]
    )
    expect(existsSync(recordHistoryPath("outreach", "queue", "b")!)).toBe(false)
    // Nothing more to remove: a second pass changes nothing.
    expect(
      (await pruneRecordHistories({ mode: "age", maxAgeDays: 30 }, () => true, later))
        .changesRemoved
    ).toBe(0)
    // Keeping everything walks nothing.
    expect((await pruneRecordHistories({ mode: "all" })).changesRemoved).toBe(0)
  })
})
