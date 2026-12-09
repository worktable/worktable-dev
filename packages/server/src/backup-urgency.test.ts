import { afterEach, beforeEach, expect, it } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setAppDirOverride } from "./app-storage.ts"
import { onRevocation } from "./backup-urgency.ts"
import { createToken, revokeToken, rotateAgentToken } from "./token-store.ts"
import { setWorkspaceRootOverride } from "./workspace.ts"

let scratch: string
beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), "worktable-urgency-"))
  setAppDirOverride(join(scratch, "app"))
  setWorkspaceRootOverride(join(scratch, "workspace"))
})
afterEach(async () => {
  setAppDirOverride(null)
  setWorkspaceRootOverride(null)
  await rm(scratch, { recursive: true, force: true })
})

it("makes the next backup due at once when a credential is revoked or replaced", async () => {
  let revocations = 0
  const stop = onRevocation(() => {
    revocations += 1
  })
  try {
    const { metadata } = await createToken({ scopes: ["*"] })
    expect(revocations).toBe(0)
    await revokeToken(metadata.id)
    expect(revocations).toBe(1)
    // Rotating an agent's credential retires the one it had.
    await rotateAgentToken({ agent: "codex", scopes: ["*"] })
    expect(revocations).toBe(1)
    await rotateAgentToken({ agent: "codex", scopes: ["*"] })
    expect(revocations).toBe(2)
  } finally {
    stop()
  }
})
