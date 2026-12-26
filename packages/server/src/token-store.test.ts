import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import fc from "fast-check"
import { setAppDirOverride } from "./app-storage.ts"
import { setWorkspaceRootOverride } from "./workspace.ts"
import {
  createToken,
  verifyToken,
} from "./token-store.ts"

let appDir: string
let workspaceDir: string

beforeEach(() => {
  appDir = mkdtempSync(join(tmpdir(), "worktable-app-"))
  workspaceDir = mkdtempSync(join(tmpdir(), "worktable-ws-"))
  setAppDirOverride(appDir)
  setWorkspaceRootOverride(workspaceDir)
})

afterEach(() => {
  setAppDirOverride(null)
  setWorkspaceRootOverride(null)
  for (const dir of [appDir, workspaceDir]) {
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true })
  }
})

describe("token store", () => {
  it("tokens are bound to the workspace they were minted for", async () => {
    const { token } = await createToken({ scopes: ["*"] })
    expect(await verifyToken(token)).not.toBeNull()

    const otherWorkspace = mkdtempSync(join(tmpdir(), "worktable-ws2-"))
    try {
      setWorkspaceRootOverride(otherWorkspace)
      expect(await verifyToken(token)).toBeNull()
    } finally {
      setWorkspaceRootOverride(workspaceDir)
      rmSync(otherWorkspace, { recursive: true, force: true })
    }
  })

  it("property: well-formed tokens with wrong secrets never verify, and the secret is not on disk", async () => {
    const { metadata, token } = await createToken({ scopes: ["*"] })
    const base64urlChar = fc.constantFrom(
      ..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
    )
    await fc.assert(
      fc.asyncProperty(
        fc.array(base64urlChar, { minLength: 43, maxLength: 43 }),
        async (chars) => {
          const forged = `wt_${metadata.id}_${chars.join("")}`
          expect(await verifyToken(forged)).toBeNull()
        }
      ),
      { numRuns: 100 }
    )
    expect(await readFile(join(appDir, "tokens.json"), "utf8")).not.toContain(
      token.split("_").slice(2).join("_")
    )
  })
})
