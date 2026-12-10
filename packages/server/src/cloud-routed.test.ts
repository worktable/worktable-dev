import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setAppDirOverride } from "./app-storage.ts"
import {
  forgetProfileForTests,
  profileWithin,
  startWorktableProfileReporter,
  worktableProfile,
  type WorktableProfile,
} from "./cloud-routed.ts"
import { getSpacesBaseDir, writeSpace } from "./store.ts"
import { ensureWorkspaceManifest, setWorkspaceRootOverride, writeWorkspaceManifest } from "./workspace.ts"
import { notifyWorkspaceChange } from "./workspace-events.ts"
import { worktableLabel } from "./worktable-handle.ts"

const ENV = {
  WORKTABLE_HOSTED: "1",
  WORKTABLE_CLOUD_ROUTED: "1",
  WORKTABLE_PROFILE_REPORT_URL: "https://control.example.test/runtime/worktable-profile",
  WORKTABLE_PROFILE_RUNTIME_ID: "runtime_1",
  WORKTABLE_GATEWAY_SECRET: "gateway-secret-for-tests-0123456789abcdef",
  WORKTABLE_VERSION: "0.1.99",
}

let root = ""

async function space(id: string, name: string) {
  const now = new Date().toISOString()
  await writeSpace({ type: "worktable.space", version: 1, id, name, createdAt: now, updatedAt: now, createdBy: "test", settings: {} })
}

/** Resolves once `count` reports have been posted. */
function recorder(fail = 0) {
  const posted: WorktableProfile[] = []
  let failing = fail
  const waiters: Array<{ count: number; resolve: () => void }> = []
  return {
    posted,
    post: async (profile: WorktableProfile) => {
      if (failing-- > 0) throw new Error("refused")
      posted.push(profile)
      for (const waiter of waiters) if (posted.length >= waiter.count) waiter.resolve()
    },
    until: (count: number) =>
      posted.length >= count ? Promise.resolve() : new Promise<void>((resolve) => waiters.push({ count, resolve })),
  }
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "worktable-cloud-routed-"))
  setWorkspaceRootOverride(join(root, "workspace"))
  setAppDirOverride(join(root, "app"))
  ensureWorkspaceManifest()
  forgetProfileForTests()
  await space("general", "General")
  Object.assign(process.env, ENV)
})

afterEach(async () => {
  for (const key of Object.keys(ENV)) delete process.env[key]
  setWorkspaceRootOverride(null)
  setAppDirOverride(null)
  await rm(root, { recursive: true, force: true })
})

test("reports the Worktable's handle and Spaces at start, and again when a Space is made", async () => {
  const reports = recorder()
  const stop = startWorktableProfileReporter({ post: reports.post, settleMs: 5 })
  try {
    await reports.until(1)
    const { handle, name } = worktableLabel()!
    expect(reports.posted[0]).toEqual({
      handle,
      name,
      kind: "personal",
      version: "0.1.99",
      spaces: [{ id: "general", name: "General" }],
    })

    // The watcher reports the new Space's manifest; one report follows.
    await space("sales", "Sales")
    notifyWorkspaceChange({ type: "space", spaceId: "sales" })
    notifyWorkspaceChange({ type: "space", spaceId: "sales" })
    await reports.until(2)
    expect(reports.posted[1]!.spaces).toEqual([
      { id: "general", name: "General" },
      { id: "sales", name: "Sales" },
    ])

    // A Space change that changes nothing Cloud routes by sends nothing:
    // the next report is the next real change.
    notifyWorkspaceChange({ type: "space", spaceId: "general" })
    await space("ops", "Ops")
    notifyWorkspaceChange({ type: "space", spaceId: "ops" })
    await reports.until(3)
    expect(reports.posted).toHaveLength(3)
    expect(reports.posted[2]!.spaces.map((entry) => entry.id)).toEqual(["general", "ops", "sales"])

    // A rename writes the manifest alone; it is reported too.
    writeWorkspaceManifest({ ...ensureWorkspaceManifest(), name: "Renamed" })
    await reports.until(4)
    expect(reports.posted[3]!.name).toBe("Renamed")
  } finally {
    await stop()
  }
})

test("retries a refused report", async () => {
  const reports = recorder(2)
  const stop = startWorktableProfileReporter({ post: reports.post, settleMs: 5, retryMs: [5] })
  try {
    await reports.until(1)
    expect(reports.posted[0]!.spaces).toEqual([{ id: "general", name: "General" }])
  } finally {
    await stop()
  }
})

test("reports nothing without routing or a place to report to", async () => {
  const reports = recorder()
  for (const off of ["WORKTABLE_CLOUD_ROUTED", "WORKTABLE_PROFILE_REPORT_URL"]) {
    Object.assign(process.env, ENV)
    delete process.env[off]
    // Off, the reporter starts nothing that could report later.
    const stop = startWorktableProfileReporter({ post: reports.post, settleMs: 0 })
    notifyWorkspaceChange({ type: "space", spaceId: "general" })
    await stop()
  }
  expect(reports.posted).toEqual([])
})

test("a profile for a heartbeat leaves out Spaces past its size", () => {
  const profile: WorktableProfile = {
    handle: "k7q2m9xd",
    name: "Notes",
    kind: "personal",
    version: "0.1.99",
    spaces: Array.from({ length: 400 }, (_, index) => ({ id: `space-${index}`, name: "x".repeat(150) })),
  }
  const within = profileWithin(profile, 32 * 1024)
  expect(new TextEncoder().encode(JSON.stringify(within)).length).toBeLessThanOrEqual(32 * 1024)
  expect(within.spaces.length).toBeGreaterThan(100)
  expect(within.spaces).toEqual(profile.spaces.slice(0, within.spaces.length))
  const small = { ...profile, spaces: profile.spaces.slice(0, 3) }
  expect(profileWithin(small, 32 * 1024)).toBe(small)
})

test("a Space id longer than Cloud takes is left out, and Spaces that can't be read aren't reported as none", async () => {
  // As an imported package can leave one; Worktable itself makes none so long.
  const base = getSpacesBaseDir()
  const long = "x".repeat(201)
  await mkdir(join(base, long), { recursive: true })
  await writeFile(join(base, long, "space.json"), JSON.stringify({ id: long, name: "Too long" }))
  forgetProfileForTests()
  const reports = recorder()
  const stop = startWorktableProfileReporter({ post: reports.post, settleMs: 5, retryMs: [5] })
  try {
    await reports.until(1)
    expect(reports.posted[0]!.spaces.map((entry) => entry.id)).toEqual(["general"])
  } finally {
    await stop()
  }
  // The Spaces folder is a file: no answer, so nothing is reported.
  await rm(base, { recursive: true, force: true })
  await writeFile(base, "")
  forgetProfileForTests()
  expect(await worktableProfile()).toBeNull()
})
