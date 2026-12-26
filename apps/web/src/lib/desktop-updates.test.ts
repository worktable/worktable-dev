import { afterEach, describe, expect, it } from "bun:test"
import { getDesktopUpdateStatus } from "./desktop-updates"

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
})
