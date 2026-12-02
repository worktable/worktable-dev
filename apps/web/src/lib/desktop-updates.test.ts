import { afterEach, describe, expect, it } from "bun:test"
import { getDesktopUpdateStatus } from "./desktop-updates"
import { checkDesktopUpdates } from "./desktop-update-actions"

interface TestGlobal {
  __TAURI__?: {
    core: { invoke: (command: string, args?: unknown) => Promise<unknown> }
  }
}

const desktopGlobal = globalThis as typeof globalThis & TestGlobal

function respond(value: unknown) {
  desktopGlobal.__TAURI__ = { core: { invoke: async () => value } }
}

const readyStatus = {
  schemaVersion: 1,
  currentVersion: "0.1.21",
  state: "ready",
  availableVersion: "0.1.22",
  notes: "Added\n\n• Background updates.",
  downloadedBytes: 155_000_000,
  totalBytes: 155_000_000,
  canRestart: true,
  installsOnQuit: true,
  error: null,
  lastCheck: {
    id: 3,
    checkedAt: 1_791_605_530,
    outcome: "available",
    message: null,
  },
  channel: "beta",
}

afterEach(() => {
  delete desktopGlobal.__TAURI__
})

describe("Desktop update bridge", () => {
  it("is absent outside Desktop and on pages Desktop refuses", async () => {
    expect(await getDesktopUpdateStatus()).toBeNull()
    for (const message of [
      "native update command requires the active Desktop workspace and origin",
      "native update command needs a local or Worktable Cloud page",
      "desktop_workspace_update_status not allowed. Permissions associated with this command do not allow this invocation.",
    ]) {
      desktopGlobal.__TAURI__ = {
        core: {
          invoke: async () => {
            throw new Error(message)
          },
        },
      }
      expect(await getDesktopUpdateStatus()).toBeNull()
    }
    // Asked before the connection was ready: not "no Desktop", so the page
    // asks again later.
    desktopGlobal.__TAURI__ = {
      core: {
        invoke: async () => {
          throw new Error("Desktop updates are not available on this page yet")
        },
      },
    }
    await expect(getDesktopUpdateStatus()).rejects.toThrow("not available")
  })

  it("reads a ready update and the last check", async () => {
    respond(readyStatus)
    expect(await getDesktopUpdateStatus()).toEqual({
      currentVersion: "0.1.21",
      state: "ready",
      availableVersion: "0.1.22",
      notes: "Added\n\n• Background updates.",
      downloadedBytes: 155_000_000,
      totalBytes: 155_000_000,
      canRestart: true,
      installsOnQuit: true,
      error: null,
      lastCheck: {
        id: 3,
        checkedAt: 1_791_605_530,
        outcome: "available",
        message: null,
      },
      channel: "beta",
    })
    // An older Desktop leaves out what it didn't report yet.
    const older: Record<string, unknown> = { ...readyStatus }
    delete older.channel
    delete older.installsOnQuit
    delete older.error
    respond(older)
    const olderStatus = await getDesktopUpdateStatus()
    expect(olderStatus?.channel).toBeNull()
    expect(olderStatus?.installsOnQuit).toBe(false)
    expect(olderStatus?.error).toBeNull()
  })

  it("rejects a status it does not understand instead of guessing", async () => {
    for (const status of [
      { ...readyStatus, schemaVersion: 2 },
      { ...readyStatus, state: "paused" },
      { ...readyStatus, canRestart: "yes" },
      { ...readyStatus, channel: "nightly" },
      { ...readyStatus, error: 42 },
      {
        ...readyStatus,
        lastCheck: { checkedAt: 1, outcome: "maybe", message: null },
      },
    ]) {
      respond(status)
      await expect(getDesktopUpdateStatus()).rejects.toThrow("invalid update")
    }
  })

  it("keeps Desktop's reason when a command is refused", async () => {
    desktopGlobal.__TAURI__ = {
      core: {
        invoke: async () => {
          // Desktop rejects with its message as a plain string.
          throw "Wait for the current update to finish, then try again."
        },
      },
    }
    const refused = await checkDesktopUpdates().catch((error: unknown) => error)
    expect(refused).toBeInstanceOf(Error)
    expect((refused as Error).message).toBe(
      "Wait for the current update to finish, then try again."
    )
  })
})
