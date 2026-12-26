import { describe, expect, it } from "bun:test"
import type { DesktopUpdateRequest } from "./use-desktop-update"
import { describeDesktopUpdate } from "./use-desktop-update-requests"
import type { DesktopUpdateStatus } from "@/lib/desktop-updates"

const requestedAt = 1_791_605_530_400
const now = requestedAt + 5_000

function afterCheck(id: number): DesktopUpdateStatus {
  return {
    currentVersion: "0.1.21",
    state: "idle",
    availableVersion: null,
    notes: null,
    downloadedBytes: 0,
    totalBytes: null,
    canRestart: false,
    installsOnQuit: false,
    error: null,
    lastCheck: {
      id,
      checkedAt: 1_791_605_530,
      outcome: "current",
      message: null,
    },
    channel: "stable",
  }
}

function asked(checkId: number | null, open = true): DesktopUpdateRequest {
  return { open, checkId, requestedAt }
}

describe("the sidebar's Desktop update control", () => {
  it("shows downloads, a ready update and failed installs whenever they happen", () => {
    const update = { ...afterCheck(6), availableVersion: "0.1.22" }
    const quiet = asked(null, false)
    expect(
      describeDesktopUpdate(
        { ...update, state: "downloading", downloadedBytes: 40, totalBytes: 160 },
        quiet,
        now
      )
    ).toEqual({ kind: "downloading", version: "0.1.22", percent: 25 })
    expect(
      describeDesktopUpdate(
        { ...update, state: "downloading", downloadedBytes: 40 },
        quiet,
        now
      )
    ).toEqual({ kind: "downloading", version: "0.1.22", percent: null })
    expect(
      describeDesktopUpdate(
        { ...update, state: "ready", canRestart: true, installsOnQuit: true },
        quiet,
        now
      )
    ).toEqual({ kind: "ready", version: "0.1.22", installsOnQuit: true })
    expect(
      describeDesktopUpdate(
        { ...update, state: "error", error: "Could not install the update." },
        quiet,
        now
      )
    ).toEqual({
      kind: "failed",
      message: "Could not install the update.",
      canRetry: true,
    })
  })

  it("never calls a pending recovery up to date", () => {
    // A check during recovery finishes as "current" but recovery remains.
    expect(
      describeDesktopUpdate(
        {
          ...afterCheck(7),
          state: "recovery",
          error: "Could not finish updating from 0.1.21 to 0.1.22.",
        },
        asked(7),
        now
      )
    ).toEqual({
      kind: "failed",
      message: "Could not finish updating from 0.1.21 to 0.1.22.",
      canRetry: false,
    })
  })
})
