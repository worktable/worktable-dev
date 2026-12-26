import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { nanoid } from "nanoid"
import { handleOfId } from "@worktable/mcp-router"
import { ThreadMessageIdSchema } from "@worktable/types"
import { ensureWorkspaceManifest, setWorkspaceRootOverride } from "./workspace.ts"
import { newWorktableId, worktableLabel } from "./worktable-handle.ts"

describe("Worktable handles", () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "worktable-handle-"))
    setWorkspaceRootOverride(root)
    ensureWorkspaceManifest()
  })

  afterEach(async () => {
    delete process.env["WORKTABLE_HANDLE_IDS"]
    delete process.env["WORKTABLE_MCP_PREVIEW"]
    setWorkspaceRootOverride(null)
    await rm(root, { recursive: true, force: true })
  })

  it("gives new ids their Worktable's handle once agent previews are on", () => {
    expect(newWorktableId("thr", nanoid(16))).toMatch(/^thr_[A-Za-z0-9_-]{16}$/)
    process.env["WORKTABLE_HANDLE_IDS"] = "1"
    expect(handleOfId(newWorktableId("thr", nanoid(16)))).toBe(worktableLabel()!.handle)
    delete process.env["WORKTABLE_HANDLE_IDS"]

    // A Cloud Worktable that Cloud's router may route to.
    process.env["WORKTABLE_HOSTED"] = "1"
    process.env["WORKTABLE_CLOUD_ROUTED"] = "1"
    expect(handleOfId(newWorktableId("thr", nanoid(16)))).toBe(worktableLabel()!.handle)
    delete process.env["WORKTABLE_CLOUD_ROUTED"]
    expect(newWorktableId("thr", nanoid(16))).toMatch(/^thr_[A-Za-z0-9_-]{16}$/)
    delete process.env["WORKTABLE_HOSTED"]

    process.env["WORKTABLE_MCP_PREVIEW"] = "1"
    const { handle } = worktableLabel()!
    const made = {
      thr: newWorktableId("thr", nanoid(16)),
      msg: newWorktableId("msg", nanoid(16)),
      ann: newWorktableId("ann", nanoid(12)),
      lease: newWorktableId("lease", "a".repeat(24)),
    }
    for (const [kind, id] of Object.entries(made)) {
      expect(id.startsWith(`${kind}_${handle}_`)).toBe(true)
      expect(handleOfId(id)).toBe(handle)
    }
    // Still accepted wherever the released ids are.
    expect(made.thr).toMatch(/^thr_[A-Za-z0-9_-]{12,}$/)
    expect(made.lease).toMatch(/^lease_[A-Za-z0-9_-]{12,}$/)
    expect(ThreadMessageIdSchema.safeParse(made.msg).success).toBe(true)
  })
})
