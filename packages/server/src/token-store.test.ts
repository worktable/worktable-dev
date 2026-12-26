import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, rmdirSync, rmSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import fc from "fast-check"
import { setAppDirOverride } from "./app-storage.ts"
import { setWorkspaceRootOverride } from "./workspace.ts"
import {
  createToken,
  finalizeAgentTokenRotation,
  hasScope,
  listTokens,
  rotateAgentToken,
  verifyToken,
} from "./token-store.ts"

let appDir: string
let workspaceDir: string

async function waitForFiles(paths: string[]): Promise<void> {
  // Starting fresh Bun processes can take more than two seconds while the
  // canonical subprocess lanes are running in parallel. Wait for the explicit
  // readiness handshake rather than treating scheduler latency as a token-lock
  // failure.
  const deadline = Date.now() + 10_000
  while (paths.some((path) => !existsSync(path)) && Date.now() < deadline) {
    // test-policy: external-readiness-backoff
    await Bun.sleep(5)
  }
  expect(paths.filter((path) => !existsSync(path))).toEqual([])
}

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
  it("gives a token made from a choice of access what that access grants now", async () => {
    // Read workspace, as minted before documents:* joined the group. A token
    // minted with chosen scopes keeps exactly those.
    const august = [
      "annotations:read",
      "docs:read",
      "records:read",
      "search:read",
      "widgets:read",
      "workspace:export",
    ]
    const chosen = ["docs:read", "records:*"]
    const grouped = await createToken({ scopes: august, agent: "openclaw" })
    const exact = await createToken({ scopes: chosen, agent: "cli" })
    for (const scopes of [
      (await verifyToken(grouped.token))?.scopes,
      (await listTokens()).find((token) => token.id === grouped.metadata.id)
        ?.scopes,
    ])
      expect(scopes).toContain("documents:read")
    expect((await verifyToken(exact.token))?.scopes).toEqual(chosen)
  })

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

  it("never persists or lists the secret", async () => {
    const { token } = await createToken({ scopes: ["*"] })
    const match = /^wt_[0-9a-f]{12}_([A-Za-z0-9_-]{43})$/.exec(token)
    expect(match).not.toBeNull()
    const secret = match![1]!

    const onDisk = await readFile(join(appDir, "tokens.json"), "utf8")
    expect(onDisk).not.toContain(secret)

    const listed = await listTokens()
    expect(JSON.stringify(listed)).not.toContain(secret)
    expect(listed[0]).not.toHaveProperty("secretHash")
  })

  it("serializes token mutations across Worktable processes", async () => {
    const lockDir = join(appDir, "tokens.json.lock")
    mkdirSync(lockDir)
    const moduleUrl = new URL("./token-store.ts", import.meta.url).href
    const spawnMint = (agent: string) => {
      const readyPath = join(appDir, `${agent}.ready`)
      return {
        readyPath,
        child: Bun.spawn({
          cmd: [
            process.execPath,
            "-e",
            `
            import { writeFileSync } from "node:fs";
            import { createToken } from ${JSON.stringify(moduleUrl)};
            writeFileSync(process.env.READY_PATH, "ready");
            const result = await createToken({
              scopes: ["docs:read"],
              agent: ${JSON.stringify(agent)}
            });
            console.log(result.metadata.id);
          `,
          ],
          cwd: process.cwd(),
          env: {
            ...process.env,
            WORKTABLE_APP_DIR: appDir,
            WORKTABLE_WORKSPACE: workspaceDir,
            READY_PATH: readyPath,
          },
          stdout: "pipe",
          stderr: "pipe",
        }),
      }
    }
    const spawned = [spawnMint("process-a"), spawnMint("process-b")]
    const minters = spawned.map(({ child }) => child)
    let exited = 0
    for (const minter of minters) {
      void minter.exited.then(() => {
        exited += 1
      })
    }

    try {
      await waitForFiles(spawned.map(({ readyPath }) => readyPath))
      expect(exited).toBe(0)
    } finally {
      if (existsSync(lockDir)) rmdirSync(lockDir)
    }

    expect(await Promise.all(minters.map((minter) => minter.exited))).toEqual([
      0, 0,
    ])
    expect(
      await Promise.all(
        minters.map((minter) => new Response(minter.stderr).text())
      )
    ).toEqual(["", ""])
    expect(
      (await listTokens())
        .filter((token) => !token.revokedAt)
        .map((token) => token.agent)
        .sort()
    ).toEqual(["process-a", "process-b"])
  }, 15_000)

  it("property: well-formed tokens with wrong secrets never verify", async () => {
    const { metadata } = await createToken({ scopes: ["*"] })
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
  })
})

describe("scopes", () => {
  it("property: prefix wildcards grant exactly their resource", () => {
    const ident = fc.stringMatching(/^[a-z][a-z0-9_-]{0,10}$/)
    fc.assert(
      fc.property(ident, ident, ident, (resource, action, otherResource) => {
        fc.pre(resource !== otherResource)
        expect(hasScope([`${resource}:*`], `${resource}:${action}`)).toBe(true)
        expect(hasScope([`${resource}:*`], `${otherResource}:${action}`)).toBe(
          false
        )
      }),
      { numRuns: 200 }
    )
  })
})

describe("finalizeAgentTokenRotation", () => {
  it("preserves newer same-label credentials when an older pairing completes late", async () => {
    const previous = await createToken({
      scopes: ["docs:*"],
      agent: "codex@devbox",
    })
    const delayedWinner = await createToken({
      scopes: ["docs:*", "search:read"],
      agent: "codex@devbox",
    })
    const newer = await createToken({
      scopes: ["docs:*", "search:read"],
      agent: "codex@devbox",
    })

    expect(await finalizeAgentTokenRotation(delayedWinner.metadata.id)).toBe(
      true
    )
    expect(await verifyToken(previous.token)).toBeNull()
    expect(await verifyToken(delayedWinner.token)).not.toBeNull()
    expect(await verifyToken(newer.token)).not.toBeNull()
  })
})

describe("rotation workspace scoping", () => {
  it("leaves same-label tokens of OTHER workspaces untouched", async () => {
    const inA = await createToken({ scopes: ["docs:*"], agent: "codex@devbox" })

    const workspaceB = mkdtempSync(join(tmpdir(), "worktable-ws-b-"))
    try {
      setWorkspaceRootOverride(workspaceB)
      await rotateAgentToken({ scopes: ["docs:*"], agent: "codex@devbox" })

      // Back in workspace A, its token still verifies.
      setWorkspaceRootOverride(workspaceDir)
      expect(await verifyToken(inA.token)).not.toBeNull()
    } finally {
      setWorkspaceRootOverride(workspaceDir)
      rmSync(workspaceB, { recursive: true, force: true })
    }
  })
})
