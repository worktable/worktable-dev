import { afterEach, beforeEach, expect, it } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setActivityObserver } from "./activity-log.ts"
import { setAppDirOverride } from "./app-storage.ts"
import {
  observeActivityForSetup,
} from "./personal-setup.ts"
import { parsePersonalSetup } from "./personal-setup-shape.ts"
import {
  prepareWorkspaceTarget,
  setWorkspaceRootOverride,
} from "./workspace.ts"

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "worktable-setup-"))
  setAppDirOverride(join(root, "app"))
  setWorkspaceRootOverride(join(root, "workspace"))
  prepareWorkspaceTarget(join(root, "workspace"), "create")
  setActivityObserver(observeActivityForSetup)
})

afterEach(async () => {
  setActivityObserver(null)
  setAppDirOverride(null)
  setWorkspaceRootOverride(null)
  await rm(root, { recursive: true, force: true })
})

it("keeps stored progress when an earlier version listed other items", () => {
  const at = "2026-10-01T00:00:00.000Z"
  expect(
    parsePersonalSetup({
      audience: "team",
      items: { "connect-agent": { at }, "ask-review": { at } },
      watch: { since: at },
    })
  ).toEqual({ items: { "connect-agent": { at } } })
})
