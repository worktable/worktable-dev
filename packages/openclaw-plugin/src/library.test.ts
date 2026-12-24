import { afterEach, describe, expect, it } from "bun:test"
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { LibrarySkillFolder, librarySkillsFrom, startLibrary } from "./library.js"

const folders: string[] = []
afterEach(async () => {
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })))
})

describe("the team's Library skills as OpenClaw skills", () => {
  it("keeps a pointer per skill by when to use it, drops removed ones, and changes nothing when Worktable can't answer", async () => {
    const root = await mkdtemp(join(tmpdir(), "worktable-library-"))
    folders.push(root)
    const folder = join(root, "library")
    const answers: Array<Record<string, unknown> | Error> = [
      {
        skills: [
          { name: "release-checklist", description: "Use when shipping a release.", library: "Worktable" },
          { name: "Not A Name", description: "x" },
          { name: "only-by-request", description: "On demand", use: "requested" },
          // A name two libraries share lists once per library, each read from its own.
          { name: "pay-guide", description: "Use when paying.", library: "Space: Ops", read: { library: "space", spaceId: "ops" } },
          { name: "pay-guide", description: "Use when paying.", library: "Yours", read: { library: "agent" } },
          // Never in place of another skill, even one with the name a shared one would get.
          { name: "pay-guide", description: "Use when paying.", library: "Space: Ops", read: { library: "space", spaceId: "east" } },
          { name: "pay-guide-yours", description: "Use when paying yourself.", library: "Worktable" },
        ],
      },
      new Error("unreachable"),
      { skills: [] },
    ]
    const skills = new LibrarySkillFolder(folder, async () => {
      const answer = answers.shift()!
      if (answer instanceof Error) throw answer
      return librarySkillsFrom(answer)
    })

    expect(await skills.refresh()).toBe(true)
    const listed = await readFile(join(folder, "release-checklist", "SKILL.md"), "utf8")
    expect(listed).toContain('description: "Use when shipping a release."')
    expect(listed).toContain('worktable_skills_read tool (name: "release-checklist")')
    const shared = await readFile(join(folder, "pay-guide-space-ops", "SKILL.md"), "utf8")
    expect(shared).toContain('(name: "pay-guide", library: "space", spaceId: "ops")')
    expect((await readdir(folder)).sort()).toEqual([
      "pay-guide-space-ops",
      "pay-guide-space-ops-east",
      "pay-guide-yours",
      "pay-guide-yours-2",
      "release-checklist",
    ])
    expect(await readFile(join(folder, "pay-guide-yours-2", "SKILL.md"), "utf8")).toContain('library: "agent"')

    expect(await skills.refresh()).toBe(false)
    expect(await readdir(folder)).toHaveLength(5)

    expect(await skills.refresh()).toBe(true)
    expect(await readdir(folder)).toEqual([])
  })

  it("keeps another Worktable's skills in its own folder, named for it and read through its own server", async () => {
    const root = await mkdtemp(join(tmpdir(), "worktable-library-"))
    folders.push(root)
    let closed = 0
    let routed: string | undefined
    const library = startLibrary(
      { accountId: "acme-team", mcpServer: "worktable-acme-team" },
      async () => ({
        librarySkills: async () => ({
          skills: [{ name: "release-checklist", description: "Use when shipping a release." }],
        }),
        close: async () => {
          closed += 1
        },
      }),
      { OPENCLAW_STATE_DIR: root },
      () => routed
    )
    library.stop()
    // One refresh run to the end, rather than waiting on the background one.
    expect(await library.refresh()).toBe(true)
    expect(closed).toBeGreaterThan(0)
    const folder = join(root, "plugins", "worktable", "library-acme-team")
    const file = join(folder, "release-checklist-acme-team", "SKILL.md")
    const listed = await readFile(file, "utf8")
    expect(listed).toContain("name: release-checklist-acme-team")
    expect(listed).toContain(
      'worktable_skills_read tool of the worktable-acme-team server (name: "release-checklist")'
    )

    // Through the one worktable entry (agent previews), the pointer names its Worktable.
    routed = "p3x8w2ra"
    expect(await library.refresh()).toBe(true)
    const through = await readFile(file, "utf8")
    expect(through).toContain('worktable_skills_read tool (name: "release-checklist", worktable: "@p3x8w2ra")')
    expect(through).not.toContain("worktable-acme-team server")
  })
})
