import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { setAppDirOverride } from "./app-storage.ts"
import { operatorSnapshotDirectory } from "./operator-snapshot.ts"
import { writeSpace } from "./store.ts"
import {
  ensureWorkspaceManifest,
  setWorkspaceRootOverride,
  workspaceCacheKey,
} from "./workspace.ts"
import {
  inspectWorkspaceSnapshot,
  writeWorkspaceSnapshot,
} from "./workspace-snapshot.ts"
import { recoverMissingWorkspaceSnapshot } from "./workspace-snapshot-restore.ts"
import {
  restoreCredentials,
  restoreWorktableStores,
} from "./worktable-store-backup.ts"
import {
  createToken,
  listTokens,
  revokeToken,
  tokenIdFromToken,
  verifyToken,
} from "./token-store.ts"
import { runSelfTest } from "./self-test.ts"
import {
  getServerSettings,
  invalidateServerSettingsCache,
  updateServerSettings,
} from "./settings-store.ts"
import { setOwnerPassword, verifyOwnerPassword } from "./session-store.ts"
import { createAgentCredential, findAppAgent } from "./agent-connection-store.ts"

let scratch: string

async function put(appDir: string, path: string, text: string) {
  await mkdir(dirname(join(appDir, path)), { recursive: true })
  await writeFile(join(appDir, path), text)
}

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), "worktable-store-backup-"))
})

afterEach(async () => {
  setAppDirOverride(null)
  setWorkspaceRootOverride(null)
  await rm(scratch, { recursive: true, force: true })
})

describe("the Worktable's own stores in a backup", () => {
  it("come back on a rebuilt machine under its key there, and nothing else does", async () => {
    // The machine that dies.
    const oldApp = join(scratch, "old-app")
    const oldRoot = join(scratch, "old", "workspace")
    await mkdir(oldRoot, { recursive: true })
    setAppDirOverride(oldApp)
    setWorkspaceRootOverride(oldRoot)
    ensureWorkspaceManifest()
    const now = new Date().toISOString()
    await writeSpace({
      type: "worktable.space",
      version: 1,
      id: "space",
      name: "Space",
      createdAt: now,
      updatedAt: now,
      createdBy: "test",
      settings: {},
    })
    const key = workspaceCacheKey()
    const own = {
      [`activity/${key}/space.jsonl`]: '{"kind":"edit"}\n',
      [`pending/${key}.json`]: '{"read":["doc_a"]}',
      [`cloud-tasks/${key}.json`]: '{"wake":"https://agent.example"}',
      [`participants/${key}.preferences.json`]: '{"pins":["space"]}',
      [`participants/${key}.photos/person.png`]: "png bytes",
    }
    for (const [path, text] of Object.entries(own)) await put(oldApp, path, text)
    // Not carried: another Worktable's state on the same machine, deleted
    // items, rebuildable state, and the participant list Team state carries.
    await put(oldApp, "pending/0123456789abcdef.json", '{"other":true}')
    await put(oldApp, `trash/${key}/doc.json`, "deleted")
    await put(oldApp, `yjs/${key}/space/doc.bin`, "editing state")
    await put(oldApp, `participants/${key}.json`, '{"bindings":[]}')
    // Nor a writer's lock or temporary file, which come and go mid-write.
    await put(oldApp, `cloud-tasks/${key}.json.lock`, "lock")
    await put(oldApp, `cloud-tasks/${key}.json.1b2c.tmp`, "half written")

    const captured = join(scratch, "captured")
    const snapshot = await writeWorkspaceSnapshot(captured, {
      captureTeamState: true,
    })
    expect(
      snapshot.worktableStores?.files.map((file) => file.path).sort()
    ).toEqual([
      "activity/@/space.jsonl",
      "cloud-tasks/@.json",
      "participants/@.photos/person.png",
      "participants/@.preferences.json",
      "pending/@.json",
    ])

    // A new machine: a fresh app folder, and the workspace at another path,
    // so another cache key.
    const newApp = join(scratch, "new-app")
    const newRoot = join(scratch, "new", "workspace")
    await mkdir(dirname(newRoot), { recursive: true })
    setAppDirOverride(newApp)
    setWorkspaceRootOverride(newRoot)
    const newKey = workspaceCacheKey()
    expect(newKey).not.toBe(key)
    // Something this machine already had, which no recovery wrote.
    await put(newApp, `grok-bots/${newKey}.json`, '{"local":true}')
    const download = join(await operatorSnapshotDirectory("rebuild-stores"), "download")
    await cp(captured, download, { recursive: true })

    // A carried file that changed after the backup is refused.
    const tampered = join(download, "app", "stores", "pending", "@.json")
    const original = await readFile(tampered)
    await writeFile(tampered, '{"read":[]}')
    await expect(
      inspectWorkspaceSnapshot(download, {
        workspaceId: snapshot.workspaceId,
        sourceCheckpoint: snapshot.sourceCheckpoint,
      })
    ).rejects.toThrow("does not match")
    await writeFile(tampered, original)

    await recoverMissingWorkspaceSnapshot(
      "rebuild-stores",
      snapshot.workspaceId,
      snapshot.sourceCheckpoint
    )
    for (const [path, text] of Object.entries(own))
      expect(
        await readFile(join(newApp, path.replace(key, newKey)), "utf8")
      ).toBe(text)
    for (const path of [
      "pending/0123456789abcdef.json",
      `trash/${newKey}/doc.json`,
      `yjs/${newKey}/space/doc.bin`,
      `cloud-tasks/${newKey}.json.lock`,
    ])
      await expect(readFile(join(newApp, path))).rejects.toThrow()
  })

  it("leave nothing from an abandoned recovery when another snapshot is chosen", async () => {
    const app = join(scratch, "app")
    const root = join(scratch, "machine", "workspace")
    await mkdir(root, { recursive: true })
    setAppDirOverride(app)
    setWorkspaceRootOverride(root)
    ensureWorkspaceManifest()
    const key = workspaceCacheKey()
    await put(app, `cloud-tasks/${key}.json`, '{"wake":"old"}')
    const first = join(scratch, "first")
    const withTasks = await writeWorkspaceSnapshot(first, { captureTeamState: true })
    await rm(join(app, "cloud-tasks"), { recursive: true })
    await put(app, `pending/${key}.json`, '{"read":[]}')
    const second = join(scratch, "second")
    const withoutTasks = await writeWorkspaceSnapshot(second, {
      captureTeamState: true,
    })
    expect(withoutTasks.worktableStores?.files.map((f) => f.path)).toEqual([
      "pending/@.json",
    ])
    await rm(join(app, "pending"), { recursive: true })
    await put(app, `grok-bots/${key}.json`, '{"local":true}')

    // The first recovery writes its stores, then fails before going live.
    await restoreWorktableStores(first, withTasks.worktableStores!)
    expect(await readFile(join(app, `cloud-tasks/${key}.json`), "utf8")).toBe(
      '{"wake":"old"}'
    )
    // The retry takes the other snapshot.
    await restoreWorktableStores(second, withoutTasks.worktableStores!)
    await expect(readFile(join(app, `cloud-tasks/${key}.json`))).rejects.toThrow()
    expect(await readFile(join(app, `pending/${key}.json`), "utf8")).toBe(
      '{"read":[]}'
    )
    // What the machine had before any recovery stays.
    expect(await readFile(join(app, `grok-bots/${key}.json`), "utf8")).toBe(
      '{"local":true}'
    )
  })

  it("keep agents connected and the owner signed in on a rebuilt machine, and none of an abandoned recovery's", async () => {
    const oldApp = join(scratch, "old-app")
    const oldRoot = join(scratch, "old", "workspace")
    await mkdir(oldRoot, { recursive: true })
    setAppDirOverride(oldApp)
    setWorkspaceRootOverride(oldRoot)
    invalidateServerSettingsCache()
    ensureWorkspaceManifest()
    const { token } = await createToken({ scopes: ["*"], agent: "codex" })
    // Another Worktable's credential on the same machine stays behind.
    await createToken({ scopes: ["*"], workspace: join(scratch, "other") })
    await setOwnerPassword("correct horse battery")
    // An app set up outside pairing, whose connection id is made from the
    // Worktable's path.
    await createAgentCredential({ label: "codex" })
    await updateServerSettings({
      editor: { spellcheck: true },
      network: { publicUrl: "https://old-machine.example" },
    })
    const captured = join(scratch, "captured")
    const snapshot = await writeWorkspaceSnapshot(captured, {
      captureTeamState: true,
    })
    expect(snapshot.credentials).toBeDefined()

    const newApp = join(scratch, "new-app")
    const newRoot = join(scratch, "new", "workspace")
    await mkdir(dirname(newRoot), { recursive: true })
    setAppDirOverride(newApp)
    setWorkspaceRootOverride(newRoot)
    invalidateServerSettingsCache()
    const download = join(
      await operatorSnapshotDirectory("rebuild-credentials"),
      "download"
    )
    await cp(captured, download, { recursive: true })
    await recoverMissingWorkspaceSnapshot(
      "rebuild-credentials",
      snapshot.workspaceId,
      snapshot.sourceCheckpoint
    )
    // The agent's credential works here, filed under the new path.
    expect((await verifyToken(token))?.workspace).toBe(newRoot)
    // As the drill sees it, checking the copy against its backup; a
    // credential the copy no longer accepts fails it.
    const agentsAccepted = async () =>
      (await runSelfTest({ backup: "rebuild-credentials" })).checks.find(
        (check) => check.name === "agents-accepted"
      )
    expect(await agentsAccepted()).toMatchObject({ ok: true, checked: 2 })
    await revokeToken(tokenIdFromToken(token)!)
    expect(await agentsAccepted()).toMatchObject({
      ok: false,
      detail: "credential:1",
    })
    expect(
      new Set((await listTokens()).map((row) => row.workspace))
    ).toEqual(new Set([newRoot]))
    expect(await verifyOwnerPassword("correct horse battery")).toBe(true)
    invalidateServerSettingsCache()
    expect(getServerSettings().editor.spellcheck).toBe(true)
    // The old machine's public address is the old machine's.
    expect(getServerSettings().network.publicUrl).toBeNull()
    // The app is found at the new path, and reconnecting it works.
    expect(await findAppAgent("codex")).not.toBeNull()
    expect((await createAgentCredential({ label: "codex" })).token).toBeTruthy()

    // A recovery that put credentials back, then failed before going live,
    // leaves none when the retry takes a backup without them.
    const app = join(scratch, "retry-app")
    const root = join(scratch, "retry", "workspace")
    await mkdir(dirname(root), { recursive: true })
    setAppDirOverride(app)
    setWorkspaceRootOverride(root)
    invalidateServerSettingsCache()
    await restoreCredentials(captured, snapshot.credentials!)
    expect(await verifyToken(token)).not.toBeNull()
    expect(await verifyOwnerPassword("correct horse battery")).toBe(true)
    await restoreCredentials(captured, null)
    expect(await verifyToken(token)).toBeNull()
    // Nor the owner's sign-in or settings it put in place.
    expect(await verifyOwnerPassword("correct horse battery")).toBe(false)
    invalidateServerSettingsCache()
    expect(getServerSettings().editor.spellcheck).toBe(false)
  }, 60_000)
})
