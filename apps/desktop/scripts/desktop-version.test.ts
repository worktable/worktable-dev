import { describe, expect, test } from "bun:test"
import { resolveDesktopVersion } from "./desktop-version"

const commit = "abc1234".padEnd(40, "0")

describe("Desktop build version", () => {
  test("is the prepared release unless a beta build of this commit is named", () => {
    const base = { configVersion: "0.1.23", commit }
    expect(resolveDesktopVersion({ ...base, buildVersion: undefined })).toBe(
      "0.1.23"
    )
    expect(resolveDesktopVersion({ ...base, buildVersion: "0.1.23" })).toBe(
      "0.1.23"
    )
    expect(
      resolveDesktopVersion({ ...base, buildVersion: "0.1.24-dev.140+abc1234" })
    ).toBe("0.1.24-dev.140+abc1234")
    for (const buildVersion of [
      "0.1.24",
      "0.1.24-dev.140+fffffff",
      "0.1.24-beta.1",
    ]) {
      expect(() => resolveDesktopVersion({ ...base, buildVersion })).toThrow(
        "WORKTABLE_VERSION"
      )
    }
  })
})
