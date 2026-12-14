import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { LinkedHostReply } from "@worktable/hosted-contract"
import { permissionGroupsForLevel } from "@worktable/types"
import { setAppDirOverride } from "./app-storage.ts"
import { createAgentCredential } from "./agent-connection-store.ts"
import { addProgramToWorktables } from "./agent-move.ts"
import { cloudAgentListHeartbeat } from "./cloud-agent-list.ts"
import { getWorkspaceCollaborationEpoch } from "./collaboration-epoch.ts"
import { resetLinkedStatusForTests } from "./linked-runtime.ts"
import { setWorkspaceRootOverride, workspaceCacheKey } from "./workspace.ts"

const CLOUD = "https://cloud.example"
let appDir: string
let workspaceDir: string
const realFetch = globalThis.fetch

beforeEach(async () => {
  appDir = await mkdtemp(join(tmpdir(), "worktable-agent-move-app-"))
  workspaceDir = await mkdtemp(join(tmpdir(), "worktable-agent-move-ws-"))
  setAppDirOverride(appDir)
  setWorkspaceRootOverride(workspaceDir)
  resetLinkedStatusForTests()
})

afterEach(async () => {
  globalThis.fetch = realFetch
  setAppDirOverride(null)
  setWorkspaceRootOverride(null)
  await Promise.all([
    rm(appDir, { recursive: true, force: true }),
    rm(workspaceDir, { recursive: true, force: true }),
  ])
})

test("worktable login moves the agent that signs in with the program's own key", async () => {
  // This computer's Codex holds its key; another agent connected since.
  const mine = await createAgentCredential({ label: "codex", groups: permissionGroupsForLevel("edit") })
  const other = await createAgentCredential({ label: "claude-code", groups: permissionGroupsForLevel("edit") })
  // Codex was connected again since; the key this computer holds still works.
  const again = await createAgentCredential({ label: "codex", groups: permissionGroupsForLevel("edit") })
  expect(again.connection.id).toBe(mine.connection.id)
  // Linked and signed in to Cloud.
  const epoch = await getWorkspaceCollaborationEpoch()
  const linked = join(appDir, "linked", workspaceCacheKey())
  await mkdir(join(appDir, "linked"), { recursive: true })
  await writeFile(
    `${linked}.json`,
    JSON.stringify({
      version: 1,
      cloudOrigin: CLOUD,
      controlSecret: "a".repeat(64),
      workspaceEpoch: epoch,
      label: "Laptop",
      bootSequence: 1,
      disabled: false,
    })
  )
  await writeFile(
    `${linked}.account.json`,
    JSON.stringify({
      accessToken: "access",
      accessTokenExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      refreshToken: "refresh",
      user: { id: "owner" },
      cloudOrigin: CLOUD,
      workspaceEpoch: epoch,
    })
  )
  const sent: { url: string; body: { connectionId?: string } }[] = []
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url, body: JSON.parse(String(init.body)) })
    return new Response("{}")
  }) as unknown as typeof fetch

  // Until Cloud keeps the agent list there is nothing to move.
  expect(await addProgramToWorktables(mine.token, CLOUD)).toBeNull()
  await cloudAgentListHeartbeat().replied(
    LinkedHostReply.parse({
      state: "linked",
      publicOrigin: CLOUD,
      directAgents: true,
      membersRevision: "r1",
      members: [],
    })
  )
  expect(await addProgramToWorktables(mine.token, CLOUD)).toBe(true)
  expect(sent).toEqual([
    {
      url: `${CLOUD}/gateway/local/agent-move`,
      body: expect.objectContaining({ connectionId: mine.connection.id, platform: "codex" }),
    },
  ])
  // Signing in to another Cloud, or with a key that isn't an agent's here,
  // moves nothing.
  expect(await addProgramToWorktables(mine.token, "https://other.example")).toBeNull()
  expect(await addProgramToWorktables(`wt_${"0".repeat(12)}_${"x".repeat(43)}`, CLOUD)).toBeNull()
  expect(sent).toHaveLength(1)
  // The other agent's key moves that agent.
  expect(await addProgramToWorktables(other.token, CLOUD)).toBe(true)
  expect(sent[1]?.body.connectionId).toBe(other.connection.id)
  // Access set by hand stays here: Cloud can give it only a level.
  const custom = await createAgentCredential({ label: "cursor", groups: ["workspace-read", "export"] })
  expect(await addProgramToWorktables(custom.token, CLOUD)).toBeNull()
  expect(sent).toHaveLength(2)
})
