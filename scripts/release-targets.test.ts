import { describe, expect, test } from "bun:test"
import {
  parseReleaseProfile,
  selectReleaseTargets,
  skillInstallerArtifact,
} from "./release-targets.ts"

describe("release target profiles", () => {
  test("keeps the public release complete by default", () => {
    expect(parseReleaseProfile([])).toBe("full")
    const selection = selectReleaseTargets({
      profile: "full",
      platform: "linux",
      arch: "x64",
    })
    expect(selection.cli.map((target) => target.artifact)).toEqual([
      "worktable-darwin-arm64.tar.gz",
      "worktable-darwin-x64.tar.gz",
      "worktable-linux-x64.tar.gz",
      "worktable-linux-arm64.tar.gz",
    ])
    expect(selection.server.map((target) => target.artifact)).toEqual([
      "worktable-server-linux-x64.tar.gz",
    ])
    expect(selection.cli.map(skillInstallerArtifact)).toEqual([
      "worktable-skills-darwin-arm64.tar.gz",
      "worktable-skills-darwin-x64.tar.gz",
      "worktable-skills-linux-x64.tar.gz",
      "worktable-skills-linux-arm64.tar.gz",
    ])
  })
})
