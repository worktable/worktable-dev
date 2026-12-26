import { afterEach, describe, expect, it } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  removeProjectedSkills,
  setUpSkills,
  type CommandResult,
  type SkillPluginDependencies,
} from "./skill-plugin.ts"
import {
  applySkillProjection,
  previewSkillProjection,
} from "./skill-projection.ts"

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** A home with skills copied the way install-skills copies them. */
function homeWithCopiedSkills(): { env: NodeJS.ProcessEnv; skills: string } {
  const root = mkdtempSync(join(tmpdir(), "worktable-skill-plugin-"))
  roots.push(root)
  const sourceDir = join(root, "release", "skills")
  mkdirSync(join(sourceDir, "worktable-library"), { recursive: true })
  writeFileSync(join(sourceDir, "worktable-library", "SKILL.md"), "# Library\n")
  const env = {
    WORKTABLE_SKILL_HOME: join(root, "home"),
    WORKTABLE_APP_DIR: join(root, "app"),
  }
  mkdirSync(env.WORKTABLE_SKILL_HOME, { recursive: true })
  const projection = {
    homeDir: env.WORKTABLE_SKILL_HOME,
    appDataDir: env.WORKTABLE_APP_DIR,
    sourceDir,
    sourceVersion: "1.0.0",
  }
  const request = { targetId: "claude" as const, operation: "install" as const }
  applySkillProjection(
    request,
    previewSkillProjection(request, projection).planId,
    projection
  )
  return { env, skills: join(env.WORKTABLE_SKILL_HOME, ".claude", "skills") }
}

const ok = (stdout = ""): CommandResult => ({ status: 0, stdout, stderr: "" })

/** Claude Code's CLI, keeping its installed plugins in memory. */
function fakeCli(): { run: SkillPluginDependencies["run"]; calls: string[] } {
  const installed = new Set<string>()
  const calls: string[] = []
  const run = (_command: string, args: string[]): CommandResult => {
    calls.push(args.join(" "))
    if (args[1] === "list")
      return ok(JSON.stringify([...installed].map((name) => ({ id: `${name}@worktable` }))))
    if (args[1] === "marketplace") return ok(JSON.stringify({ marketplaceName: "worktable" }))
    installed.add(args[2]!.split("@")[0]!)
    return ok(JSON.stringify({ outcome: "ok" }))
  }
  return { run, calls }
}

describe("Worktable's skills for a connected coding agent", () => {
  it("installs Worktable Skills from the chosen marketplace, removes earlier copies, and runs again as already installed", async () => {
    const home = homeWithCopiedSkills()
    expect(existsSync(join(home.skills, "worktable-library"))).toBe(true)
    const cli = fakeCli()
    const dependencies = {
      run: cli.run,
      env: { WORKTABLE_PLUGIN_MARKETPLACE: "/mirror/worktable-plugin" },
      removeProjectedSkills: (target: "claude" | "agents") =>
        removeProjectedSkills(target, home.env),
      projectSkills: async () => {
        throw new Error("must not copy when the plugin installs")
      },
    }

    const first = await setUpSkills("claude-code", dependencies)
    expect(first.outcome).toEqual({ via: "plugin", alreadyInstalled: false })
    expect(cli.calls).toContain(
      "plugin install worktable-skills --marketplace /mirror/worktable-plugin --json"
    )
    expect(existsSync(join(home.skills, "worktable-library"))).toBe(false)
    expect(first.lines.join("\n")).toContain("Worktable skills plugin installed")
    expect(first.restartHint).toContain("/reload-plugins")

    cli.calls.length = 0
    const again = await setUpSkills("claude-code", dependencies)
    expect(again.outcome).toEqual({ via: "plugin", alreadyInstalled: true })
    expect(cli.calls).toEqual(["plugin list --json"])
  })
})
