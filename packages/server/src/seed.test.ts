import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  ensureWorkspaceManifest,
  setWorkspaceRootOverride,
} from "./workspace.ts"
import { seedStarterWorkspace } from "./seed.ts"
import {
  listSpaces,
  readDoc,
  setPreparedSpaceBeforeManifestHookForTests,
} from "./store.ts"

let workspaceDir: string

beforeEach(() => {
  workspaceDir = mkdtempSync(join(tmpdir(), "worktable-seed-"))
  setWorkspaceRootOverride(workspaceDir)
  ensureWorkspaceManifest()
  mkdirSync(join(workspaceDir, "spaces"), { recursive: true })
})

afterEach(() => {
  setPreparedSpaceBeforeManifestHookForTests(null)
  setWorkspaceRootOverride(null)
  if (existsSync(workspaceDir))
    rmSync(workspaceDir, { recursive: true, force: true })
})

describe("starter workspace seeding", () => {
  it("removes only unchanged starter payload after a manifest collision", async () => {
    let reportPayloadMoved = () => {}
    let releaseManifest = () => {}
    const payloadMoved = new Promise<void>((resolve) => {
      reportPayloadMoved = resolve
    })
    const manifestGate = new Promise<void>((resolve) => {
      releaseManifest = resolve
    })
    setPreparedSpaceBeforeManifestHookForTests(async () => {
      reportPayloadMoved()
      await manifestGate
    })

    const seeding = seedStarterWorkspace()
    await payloadMoved
    const welcomeDir = join(workspaceDir, "spaces", "welcome")
    const now = new Date().toISOString()
    writeFileSync(
      join(welcomeDir, "space.json"),
      JSON.stringify({
        type: "worktable.space",
        version: 1,
        id: "welcome",
        name: "Synced Welcome",
        createdAt: now,
        updatedAt: now,
        createdBy: "sync",
        settings: {},
      })
    )
    writeFileSync(join(welcomeDir, "synced.txt"), "preserve me")
    const syncedDoc = [
      {
        id: "synced-note",
        type: "paragraph",
        props: {},
        content: [{ type: "text", text: "Synced content", styles: {} }],
        children: [],
      },
    ]
    writeFileSync(
      join(welcomeDir, "docs", "what-agents-can-make.json"),
      JSON.stringify(syncedDoc)
    )
    releaseManifest()

    expect(await seeding).toBe(false)
    expect(await listSpaces()).toEqual([
      expect.objectContaining({ id: "welcome", name: "Synced Welcome" }),
    ])
    expect(readFileSync(join(welcomeDir, "synced.txt"), "utf8")).toBe(
      "preserve me"
    )
    expect((await readDoc("welcome", "what-agents-can-make")).data).toEqual(syncedDoc)
    expect((await readDoc("welcome", "prompts-to-try")).data).toBeNull()
    expect(existsSync(join(welcomeDir, "widgets", "launch-board"))).toBe(false)
    expect(existsSync(join(welcomeDir, "records", "launch-plan"))).toBe(
      false
    )
  }, 15_000) // The first Rich Doc written in a process loads the editor.
})
