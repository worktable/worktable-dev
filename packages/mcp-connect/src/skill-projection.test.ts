import { afterEach, describe, expect, it } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync, readdirSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  applySkillProjection,
  getSkillProjectionStatus,
  previewSkillProjection,
  removeOwnedSkillProjectionsForUninstall,
  type SkillProjectionEnvironment,
  type SkillProjectionOperation,
  type SkillProjectionRequest,
} from "./skill-projection.ts"
import type { SkillProjectionTargetId } from "@worktable/types"

const roots: string[] = []

function fixture(): {
  root: string
  env: SkillProjectionEnvironment
} {
  const root = mkdtempSync(join(tmpdir(), "worktable-skill-projection-"))
  roots.push(root)
  const sourceDir = join(root, "source")
  for (const [name, body] of [
    ["worktable-docs", "# Worktable docs\n"],
    ["worktable-records", "# Worktable records\n"],
  ]) {
    mkdirSync(join(sourceDir, name), { recursive: true })
    writeFileSync(join(sourceDir, name, "SKILL.md"), body)
  }
  const env = {
    homeDir: join(root, "home"),
    appDataDir: join(root, "app-data"),
    sourceDir,
    sourceVersion: "1.0.0",
  }
  mkdirSync(env.homeDir, { recursive: true })
  return { root, env }
}

function request(
  operation: SkillProjectionOperation,
  targetId: SkillProjectionTargetId = "agents"
): SkillProjectionRequest {
  return { operation, targetId }
}

function apply(
  operation: SkillProjectionOperation,
  env: SkillProjectionEnvironment,
  targetId: SkillProjectionTargetId = "agents"
) {
  const next = request(operation, targetId)
  const preview = previewSkillProjection(next, env)
  return applySkillProjection(next, preview.planId, env)
}

function targetRoot(
  env: SkillProjectionEnvironment,
  targetId: SkillProjectionTargetId
): string {
  return join(
    env.homeDir,
    targetId === "claude" ? ".claude" : ".agents",
    "skills"
  )
}

function skillFile(
  env: SkillProjectionEnvironment,
  targetId: SkillProjectionTargetId,
  skill: string
): string {
  return join(targetRoot(env, targetId), skill, "SKILL.md")
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe("target-based projection lifecycle", () => {
  it("refuses unmanaged same-name directories", () => {
    const { env } = fixture()
    const unmanaged = skillFile(env, "agents", "worktable-docs")
    mkdirSync(join(unmanaged, ".."), { recursive: true })
    writeFileSync(unmanaged, "# Mine\n")

    const status = getSkillProjectionStatus({ targetId: "agents" }, env)
    expect(status.state).toBe("conflict")
    expect(status.allowedOperations).toEqual([])
    expect(() => apply("install", env)).toThrow(/doesn.t manage/i)
    expect(readFileSync(unmanaged, "utf8")).toBe("# Mine\n")
  })

  it("preserves local edits during remove and drops only exact ownership", () => {
    const { env } = fixture()
    apply("install", env)
    const edited = skillFile(env, "agents", "worktable-docs")
    writeFileSync(edited, "# My local edit\n")

    const status = getSkillProjectionStatus({ targetId: "agents" }, env)
    expect(status.state).toBe("locally-modified")
    expect(status.allowedOperations).toEqual(["remove"])

    apply("remove", env)
    expect(readFileSync(edited, "utf8")).toBe("# My local edit\n")
    expect(
      existsSync(join(targetRoot(env, "agents"), "worktable-records"))
    ).toBe(false)
    expect(getSkillProjectionStatus({ targetId: "agents" }, env).state).toBe(
      "conflict"
    )
  })
})

describe("uninstall", () => {
  it("rejects a symlinked app-data root before uninstall can follow it", () => {
    const { root, env } = fixture()
    apply("install", env, "agents")
    const linkedAppData = join(root, "linked-app-data")
    renameSync(env.appDataDir, linkedAppData)
    writeFileSync(join(linkedAppData, "keep.txt"), "keep\n")
    symlinkSync(linkedAppData, env.appDataDir)

    expect(() => removeOwnedSkillProjectionsForUninstall(env)).toThrow(
      /cannot safely remove a linked or non-directory app-data root/i
    )
    expect(readFileSync(join(linkedAppData, "keep.txt"), "utf8")).toBe("keep\n")
    expect(
      readFileSync(skillFile(env, "agents", "worktable-docs"), "utf8")
    ).toBe("# Worktable docs\n")
  })
})

describe("uninstall and legacy-state safety", () => {
  it("removes exact-owned paths and preserves changed or missing paths", () => {
    const { env } = fixture()
    apply("install", env, "agents")
    apply("install", env, "claude")
    const edited = skillFile(env, "agents", "worktable-docs")
    writeFileSync(edited, "# Keep me\n")
    rmSync(join(targetRoot(env, "agents"), "worktable-records"), {
      recursive: true,
    })

    const result = removeOwnedSkillProjectionsForUninstall(env)

    expect(readFileSync(edited, "utf8")).toBe("# Keep me\n")
    expect(existsSync(targetRoot(env, "claude"))).toBe(true)
    expect(readdirSync(targetRoot(env, "claude"))).toEqual([])
    expect(result.preserved).toEqual([
      expect.objectContaining({
        targetId: "agents",
        modifiedSkillPaths: [join(targetRoot(env, "agents"), "worktable-docs")],
        missingSkillPaths: [
          join(targetRoot(env, "agents"), "worktable-records"),
        ],
      }),
    ])
    expect(result.removed.some((entry) => entry.targetId === "claude")).toBe(
      true
    )
  })
})
