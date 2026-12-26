import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { resolveDesktopDmgPath } from "./release-paths"

const roots: string[] = []

function temporaryDirectory(): string {
  const root = mkdtempSync(join(tmpdir(), "worktable-desktop-release-paths-"))
  roots.push(root)
  return root
}

afterEach(() => {
  while (roots.length > 0) {
    rmSync(roots.pop()!, { recursive: true, force: true })
  }
})

describe("Desktop release artifact paths", () => {
  test("refuses missing or ambiguous release DMGs", () => {
    const missing = join(temporaryDirectory(), "missing")
    expect(() => resolveDesktopDmgPath(undefined, {}, missing)).toThrow(
      "Desktop DMG directory is missing"
    )

    const ambiguous = temporaryDirectory()
    mkdirSync(ambiguous, { recursive: true })
    writeFileSync(join(ambiguous, "Worktable_1.dmg"), "one")
    writeFileSync(join(ambiguous, "Worktable_2.dmg"), "two")
    expect(() => resolveDesktopDmgPath(undefined, {}, ambiguous)).toThrow(
      "Expected exactly one Desktop DMG"
    )
  })
})
