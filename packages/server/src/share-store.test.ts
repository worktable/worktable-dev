import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setAppDirOverride } from "./app-storage.ts"
import { getWorkspaceCollaborationEpoch } from "./collaboration-epoch.ts"
import {
  getDocumentShare,
  invalidateAllDocumentShares,
  resolveDocumentShare,
} from "./share-store.ts"
import { setWorkspaceRootOverride } from "./workspace.ts"

let appDir: string
let workspaceDir: string

const doc = {
  kind: "doc" as const,
  spaceId: "spc_abcdefghijkl",
  artifactKey: "notes/launch-plan",
}

beforeEach(async () => {
  appDir = await mkdtemp(join(tmpdir(), "worktable-document-shares-app-"))
  workspaceDir = await mkdtemp(
    join(tmpdir(), "worktable-document-shares-workspace-")
  )
  setAppDirOverride(appDir)
  setWorkspaceRootOverride(workspaceDir)
})

afterEach(async () => {
  setAppDirOverride(null)
  setWorkspaceRootOverride(null)
  await Promise.all([
    rm(appDir, { recursive: true, force: true }),
    rm(workspaceDir, { recursive: true, force: true }),
  ])
})

describe("document share store", () => {
  it("moves links from the shared file of older releases to their own Worktable", async () => {
    const otherWorkspace = await mkdtemp(
      join(tmpdir(), "worktable-document-shares-other-")
    )
    try {
      const myEpoch = await getWorkspaceCollaborationEpoch()
      setWorkspaceRootOverride(otherWorkspace)
      const theirEpoch = await getWorkspaceCollaborationEpoch()
      setWorkspaceRootOverride(workspaceDir)
      const stored = (token: string, workspaceEpoch: string) => ({
        token,
        ...doc,
        workspaceEpoch,
        createdAt: "2026-10-01T00:00:00.000Z",
      })
      const mine = "M".repeat(43)
      const theirs = "T".repeat(43)
      const legacyPath = join(appDir, "document-shares.json")
      await writeFile(
        legacyPath,
        JSON.stringify({
          type: "worktable.document-shares",
          version: 1,
          shares: [stored(mine, myEpoch), stored(theirs, theirEpoch)],
        }),
        "utf8"
      )

      expect((await resolveDocumentShare(mine))?.token).toBe(mine)
      expect(await resolveDocumentShare(theirs)).toBeNull()
      // Dropping this Worktable's links leaves the other's waiting for it.
      await invalidateAllDocumentShares()
      expect(await resolveDocumentShare(mine)).toBeNull()

      setWorkspaceRootOverride(otherWorkspace)
      expect((await resolveDocumentShare(theirs))?.token).toBe(theirs)
      expect((await getDocumentShare(doc))?.token).toBe(theirs)
      // An older release still reads a valid file, with nothing left to serve.
      expect(JSON.parse(await readFile(legacyPath, "utf8"))).toEqual({
        type: "worktable.document-shares",
        version: 1,
        shares: [],
      })
    } finally {
      await rm(otherWorkspace, { recursive: true, force: true })
    }
  })
})
