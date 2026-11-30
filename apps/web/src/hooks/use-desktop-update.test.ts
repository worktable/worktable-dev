import { describe, expect, it } from "bun:test"
import {
  awaitingRequestedCheck,
  describeDesktopUpdate,
} from "./use-desktop-update"
import type { DesktopUpdateStatus } from "@/lib/desktop-updates"

const requestedAt = 1_791_605_530_400

function checkedAt(seconds: number): DesktopUpdateStatus {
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
    lastCheck: { checkedAt: seconds, outcome: "current", message: null },
    channel: "stable",
  }
}

describe("requested Desktop update checks", () => {
  it("keeps polling quickly until the requested check is recorded", () => {
    const now = requestedAt + 2_000
    expect(awaitingRequestedCheck(null, now, requestedAt)).toBe(true)
    expect(
      awaitingRequestedCheck(checkedAt(1_791_605_400), now, requestedAt)
    ).toBe(true)
    // Desktop's whole-second timestamp for a check started in the same second.
    expect(
      awaitingRequestedCheck(checkedAt(1_791_605_530), now, requestedAt)
    ).toBe(false)
  })

  it("stops waiting when nothing was requested or the window passed", () => {
    expect(awaitingRequestedCheck(null, requestedAt, 0)).toBe(false)
    expect(
      awaitingRequestedCheck(null, requestedAt + 30_001, requestedAt)
    ).toBe(false)
  })
})

describe("the sidebar's Desktop update control", () => {
  const now = requestedAt + 5_000
  const failed = (seconds: number): DesktopUpdateStatus => ({
    ...checkedAt(seconds),
    lastCheck: { checkedAt: seconds, outcome: "failed", message: "Offline" },
  })

  it("stays hidden for checks nobody asked for", () => {
    expect(describeDesktopUpdate(failed(1_791_605_400), false, 0, now)).toEqual(
      { kind: "hidden" }
    )
    expect(
      describeDesktopUpdate(
        { ...checkedAt(1_791_605_400), state: "checking" },
        false,
        0,
        now
      )
    ).toEqual({ kind: "hidden" })
  })

  it("reports a requested check: progress and up to date while open, failure until the next check", () => {
    expect(
      describeDesktopUpdate(checkedAt(1_791_605_400), true, requestedAt, now)
    ).toEqual({ kind: "checking" })
    expect(
      describeDesktopUpdate(checkedAt(1_791_605_531), true, requestedAt, now)
    ).toEqual({ kind: "current", version: "0.1.21" })
    expect(
      describeDesktopUpdate(checkedAt(1_791_605_531), false, requestedAt, now)
    ).toEqual({ kind: "hidden" })
    expect(
      describeDesktopUpdate(failed(1_791_605_531), false, requestedAt, now)
    ).toEqual({ kind: "failed", message: "Offline" })
  })

  it("shows downloads, a ready update and a failed install whenever they happen", () => {
    const update = { ...checkedAt(1_791_605_400), availableVersion: "0.1.22" }
    expect(
      describeDesktopUpdate(
        {
          ...update,
          state: "downloading",
          downloadedBytes: 40,
          totalBytes: 160,
        },
        false,
        0,
        now
      )
    ).toEqual({ kind: "downloading", version: "0.1.22", percent: 25 })
    expect(
      describeDesktopUpdate(
        { ...update, state: "downloading", downloadedBytes: 40 },
        false,
        0,
        now
      )
    ).toEqual({ kind: "downloading", version: "0.1.22", percent: null })
    expect(
      describeDesktopUpdate(
        { ...update, state: "ready", canRestart: true, installsOnQuit: true },
        false,
        0,
        now
      )
    ).toEqual({ kind: "ready", version: "0.1.22", installsOnQuit: true })
    expect(
      describeDesktopUpdate(
        { ...update, state: "error", error: "Could not install the update." },
        false,
        0,
        now
      )
    ).toEqual({ kind: "failed", message: "Could not install the update." })
  })
})
