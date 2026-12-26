import { describe, expect, it } from "bun:test"
import {
  drainWorkspaceChanges,
  notifyWorkspaceChangeAndWaitOrThrow,
  onWorkspaceChange,
} from "./workspace-events.ts"

describe("workspace event lifecycle", () => {
  it("surfaces synchronous and asynchronous failures to strict lifecycle callers", async () => {
    const synchronousError = new Error("synchronous reset failure")
    const asynchronousError = new Error("asynchronous reset failure")
    const offSync = onWorkspaceChange((event) => {
      if (event.type === "workspaceReset") throw synchronousError
    })
    const offAsync = onWorkspaceChange(async (event) => {
      if (event.type === "workspaceReset") throw asynchronousError
    })

    try {
      const rejection = await notifyWorkspaceChangeAndWaitOrThrow({
        type: "workspaceReset",
      }).catch((error) => error)
      expect(rejection).toBeInstanceOf(AggregateError)
      expect((rejection as AggregateError).errors).toEqual([
        synchronousError,
        asynchronousError,
      ])
    } finally {
      offSync()
      offAsync()
      await drainWorkspaceChanges()
    }
  })
})
