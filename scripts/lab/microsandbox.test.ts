import { describe, expect, test } from "bun:test"
import {
  ownedSandboxNames,
  removeOwnedSandboxes,
  type SandboxSystem,
} from "./microsandbox.ts"

function fakeSystem(outputs: string[] = []): {
  system: SandboxSystem
  calls: string[][]
} {
  const calls: string[][] = []
  return {
    calls,
    system: {
      owner: () => "atlas-code",
      run(command, args) {
        calls.push([command, ...args])
        return outputs.shift() ?? ""
      },
    },
  }
}

describe("owned sandbox lifecycle", () => {
  test("lists only the complete ownership label set", () => {
    const { system, calls } = fakeSystem(["one\ntwo\n"])
    expect(ownedSandboxNames("stopped", system)).toEqual(["one", "two"])
    expect(calls[0]).toEqual([
      "msb",
      "ls",
      "-q",
      "--label",
      "app=worktable",
      "--label",
      "purpose=manual-lab",
      "--label",
      "owner=atlas-code",
      "--stopped",
    ])
  })

  test("stopped cleanup uses enumerated owned names rather than a broad label deletion", () => {
    const { system, calls } = fakeSystem(["one\ntwo\n", ""])
    removeOwnedSandboxes({ state: "stopped" }, system)
    expect(calls[0]).toContain("--stopped")
    expect(calls[1]).toEqual(["msb", "rm", "--force", "one", "two"])
  })
})
