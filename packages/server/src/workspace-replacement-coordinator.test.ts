import { afterEach, describe, expect, it } from "bun:test"
import {
  scheduleWorkspaceReplacement,
  setWorkspaceReplacementExecutor,
  type ScheduledWorkspaceReplacement,
} from "./workspace-replacement-coordinator.ts"

afterEach(() => {
  setWorkspaceReplacementExecutor(null)
})

function replacement(): ScheduledWorkspaceReplacement {
  return {
    stagingPath: "/tmp/staging",
    backupPath: "/tmp/backup",
    contentCheckpoint: "a".repeat(64),
    async onSucceeded() {},
    async onFailed() {},
  }
}

describe("workspace replacement coordination", () => {
  it("admits only one replacement until its callback settles", async () => {
    let first!: ScheduledWorkspaceReplacement
    let called!: () => void
    const executorCalled = new Promise<void>((resolve) => {
      called = resolve
    })
    setWorkspaceReplacementExecutor((scheduled) => {
      first = scheduled
      called()
    })

    scheduleWorkspaceReplacement(replacement())
    expect(() => scheduleWorkspaceReplacement(replacement())).toThrow(
      /already in progress/
    )
    await executorCalled
    await first.onSucceeded()

    let second!: ScheduledWorkspaceReplacement
    setWorkspaceReplacementExecutor((replacement) => {
      second = replacement
    })
    scheduleWorkspaceReplacement(replacement())
    await Promise.resolve()
    expect(second).toBeDefined()
    await second.onSucceeded()
  })
})
