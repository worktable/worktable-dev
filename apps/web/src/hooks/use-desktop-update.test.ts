import { afterEach, describe, expect, it } from "bun:test"
import { QueryClient } from "@tanstack/react-query"
import {
  DESKTOP_UPDATE_QUERY_KEY,
  awaitingRequestedCheck,
  desktopUpdateRequest,
  type DesktopUpdateRequest,
} from "./use-desktop-update"
import {
  claimDesktopCheckRequest,
  closeDesktopUpdatePopover,
  refreshDesktopUpdate,
  describeDesktopUpdate,
  noteDesktopCheckRequested,
  requestDesktopUpdateCheck,
  setDesktopUpdatePopoverOpen,
} from "./use-desktop-update-requests"
import type { DesktopUpdateStatus } from "@/lib/desktop-updates"

const requestedAt = 1_791_605_530_400
const now = requestedAt + 5_000

function afterCheck(
  id: number,
  outcome: "current" | "failed" = "current"
): DesktopUpdateStatus {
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
      // Every check here lands in the same second: ids, not times, tell
      // them apart.
      checkedAt: 1_791_605_530,
      outcome,
      message: outcome === "failed" ? "Offline" : null,
    },
    channel: "stable",
  }
}

function asked(checkId: number | null, open = true): DesktopUpdateRequest {
  return { open, checkId, requestedAt }
}

describe("the sidebar's Desktop update control", () => {
  it("waits for the check it asked for, which a joined check answers", () => {
    // Requested check 7 (started or joined) while check 6's result shows.
    expect(awaitingRequestedCheck(afterCheck(6), asked(7), now)).toBe(true)
    expect(describeDesktopUpdate(afterCheck(6), asked(7), now)).toEqual({
      kind: "checking",
    })
    expect(awaitingRequestedCheck(afterCheck(7), asked(7), now)).toBe(false)
    expect(describeDesktopUpdate(afterCheck(7), asked(7), now)).toEqual({
      kind: "current",
      version: "0.1.21",
    })
    // A lost result stops counting after a while.
    expect(
      awaitingRequestedCheck(afterCheck(6), asked(7), requestedAt + 30_001)
    ).toBe(false)
  })

  it("keeps automatic checks silent, even right after a requested one", () => {
    expect(
      describeDesktopUpdate(afterCheck(8, "failed"), asked(null, false), now)
    ).toEqual({ kind: "hidden" })
    // Check 8 ran on its own after requested check 7.
    expect(
      describeDesktopUpdate(afterCheck(8, "failed"), asked(7, false), now)
    ).toEqual({ kind: "hidden" })
    expect(
      describeDesktopUpdate(afterCheck(7, "failed"), asked(7, false), now)
    ).toEqual({ kind: "failed", message: "Offline", canRetry: true })
    expect(
      describeDesktopUpdate(
        { ...afterCheck(6), state: "checking" },
        asked(null, false),
        now
      )
    ).toEqual({ kind: "hidden" })
  })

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

describe("a requested Desktop check", () => {
  interface TestGlobal {
    __TAURI__?: {
      core: { invoke: (command: string, args?: unknown) => Promise<unknown> }
    }
  }
  const desktop = globalThis as typeof globalThis & TestGlobal
  afterEach(() => {
    delete desktop.__TAURI__
    noteDesktopCheckRequested(null)
    setDesktopUpdatePopoverOpen(false)
  })

  it("reads fresh status, answering Desktop, even while a poll is running", async () => {
    const calls: [string, unknown][] = []
    const checking = { ...afterCheck(6), state: "checking" }
    desktop.__TAURI__ = {
      core: {
        invoke: async (command, args) => {
          calls.push([command, args])
          return command === "desktop_workspace_check_for_updates"
            ? { checkId: 7 }
            : { schemaVersion: 1, ...checking }
        },
      },
    }
    const queryClient = new QueryClient()
    // The cache still holds an older status, and a poll from before the
    // request is still in flight.
    queryClient.setQueryData(DESKTOP_UPDATE_QUERY_KEY, afterCheck(6))
    let finishStalePoll: (status: DesktopUpdateStatus) => void = () => {}
    const stalePoll = queryClient
      .fetchQuery({
        queryKey: DESKTOP_UPDATE_QUERY_KEY,
        queryFn: () =>
          new Promise<DesktopUpdateStatus>((resolve) => {
            finishStalePoll = resolve
          }),
      })
      .catch(() => null)
    await requestDesktopUpdateCheck(queryClient, { answering: true })
    // The old poll answers last; its status must not replace the fresh one.
    finishStalePoll(afterCheck(6))
    await stalePoll
    expect(calls).toEqual([
      ["desktop_workspace_check_for_updates", undefined],
      ["desktop_workspace_update_status", { answering: true }],
    ])
    const fresh = queryClient.getQueryData<DesktopUpdateStatus>(
      DESKTOP_UPDATE_QUERY_KEY
    )
    expect(fresh?.state).toBe("checking")
    setDesktopUpdatePopoverOpen(true)
    expect(describeDesktopUpdate(fresh, desktopUpdateRequest())).toEqual({
      kind: "checking",
    })
  })

  it("keeps the check it started when the status can't be read", async () => {
    desktop.__TAURI__ = {
      core: {
        invoke: async (command) => {
          if (command === "desktop_workspace_check_for_updates") {
            return { checkId: 9 }
          }
          throw new Error("Desktop updates are not available on this page yet")
        },
      },
    }
    await expect(
      requestDesktopUpdateCheck(new QueryClient())
    ).rejects.toThrow("not available")
    // Check 9 runs anyway, so its result still shows when it lands.
    expect(desktopUpdateRequest().checkId).toBe(9)
  })

  it("keeps the newest status when an older read replies last", async () => {
    const replies: ((value: unknown) => void)[] = []
    desktop.__TAURI__ = {
      core: {
        invoke: () => new Promise((resolve) => replies.push(resolve)),
      },
    }
    const queryClient = new QueryClient()
    const older = refreshDesktopUpdate(queryClient)
    const newer = refreshDesktopUpdate(queryClient)
    await waitForReplies(replies, 2)
    replies[1]({ schemaVersion: 1, ...afterCheck(8) })
    await newer
    replies[0]({ schemaVersion: 1, ...afterCheck(7) })
    await older
    expect(
      queryClient.getQueryData<DesktopUpdateStatus>(DESKTOP_UPDATE_QUERY_KEY)
        ?.lastCheck?.id
    ).toBe(8)
  })

  it("never lets an older response replace a newer request", () => {
    const fromMenu = claimDesktopCheckRequest()
    const fromSettings = claimDesktopCheckRequest()
    fromSettings(8)
    fromMenu(7)
    expect(desktopUpdateRequest().checkId).toBe(8)
  })

  it("stays requested until it shows how it ended", () => {
    noteDesktopCheckRequested(7)
    const downloading = {
      ...afterCheck(7),
      state: "downloading" as const,
      availableVersion: "0.1.22",
      lastCheck: {
        id: 7,
        checkedAt: 1_791_605_530,
        outcome: "available" as const,
        message: null,
      },
    }
    // Closed mid-download: a failed download still shows afterwards.
    closeDesktopUpdatePopover(downloading)
    expect(
      describeDesktopUpdate(afterCheck(7, "failed"), desktopUpdateRequest())
    ).toEqual({ kind: "failed", message: "Offline", canRetry: true })
    // Closed after showing the failure: done.
    closeDesktopUpdatePopover(afterCheck(7, "failed"))
    expect(
      describeDesktopUpdate(afterCheck(7, "failed"), desktopUpdateRequest())
    ).toEqual({ kind: "hidden" })
  })
})

/** Lets the reads already started reach the fake Desktop. */
async function waitForReplies(replies: unknown[], count: number) {
  while (replies.length < count) await Promise.resolve()
}
