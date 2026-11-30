import { useEffect, useSyncExternalStore } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import {
  DESKTOP_UPDATE_CHECK_EVENT,
  getDesktopUpdateStatus,
  mayHaveDesktopUpdates,
  type DesktopUpdateStatus,
} from "@/lib/desktop-updates"

export const DESKTOP_UPDATE_QUERY_KEY = ["desktop", "update"] as const

const ACTIVE_POLL_MS = 1_500
const IDLE_POLL_MS = 60_000
const REQUESTED_CHECK_WINDOW_MS = 30_000

// Desktop starts a requested check after the command returns, so the first
// read can still say "idle". Poll quickly until a newer check is recorded.
let checkRequestedAt = 0

/** Call when the app asks Desktop to check, before the command is sent. */
export function noteDesktopCheckRequested(now = Date.now()): void {
  checkRequestedAt = now
}

export function awaitingRequestedCheck(
  status: DesktopUpdateStatus | null | undefined,
  now = Date.now(),
  requestedAt = checkRequestedAt
): boolean {
  if (!requestedAt || now - requestedAt > REQUESTED_CHECK_WINDOW_MS) {
    return false
  }
  return !requestedCheckRecorded(status, requestedAt)
}

function requestedCheckRecorded(
  status: DesktopUpdateStatus | null | undefined,
  requestedAt: number
): boolean {
  // Desktop records check times in whole seconds.
  return (
    requestedAt > 0 &&
    (status?.lastCheck?.checkedAt ?? 0) >= Math.floor(requestedAt / 1000)
  )
}

function inProgress(status: DesktopUpdateStatus | null | undefined): boolean {
  return (
    status?.state === "checking" ||
    status?.state === "downloading" ||
    status?.state === "installing"
  )
}

/**
 * Worktable Desktop's own update, when this page is a Desktop local or Cloud
 * page. `data` is null everywhere else, so callers fall back to the server's
 * update controls. Polls quickly only while a check or download is running.
 */
export function useDesktopUpdate() {
  const available = mayHaveDesktopUpdates()
  return useQuery({
    queryKey: DESKTOP_UPDATE_QUERY_KEY,
    queryFn: getDesktopUpdateStatus,
    enabled: available,
    retry: false,
    refetchInterval: (query) =>
      // Null: this page has no Desktop updates, and won't until it reloads.
      query.state.data === null
        ? false
        : inProgress(query.state.data) ||
            awaitingRequestedCheck(query.state.data)
          ? ACTIVE_POLL_MS
          : IDLE_POLL_MS,
    refetchOnWindowFocus: "always",
  })
}

// ── The sidebar's update popover ─────────────────────────────

let popoverOpen = false
const popoverListeners = new Set<() => void>()

export function setDesktopUpdatePopoverOpen(open: boolean): void {
  if (popoverOpen === open) return
  popoverOpen = open
  for (const listener of popoverListeners) listener()
}

export function useDesktopUpdatePopoverOpen(): boolean {
  return useSyncExternalStore(
    (listener) => {
      popoverListeners.add(listener)
      return () => popoverListeners.delete(listener)
    },
    () => popoverOpen,
    () => false
  )
}

/**
 * Desktop's Check for Updates… starts a check and asks the page to show it.
 * `show` opens wherever the page reports updates. Mounted once in the shell.
 */
export function useDesktopUpdateCheckRequests(show: () => void): void {
  const queryClient = useQueryClient()
  const available = mayHaveDesktopUpdates()
  useEffect(() => {
    if (!available) return
    const onRequest = () => {
      noteDesktopCheckRequested()
      void queryClient.invalidateQueries({
        queryKey: DESKTOP_UPDATE_QUERY_KEY,
        exact: true,
      })
      show()
    }
    window.addEventListener(DESKTOP_UPDATE_CHECK_EVENT, onRequest)
    return () => window.removeEventListener(DESKTOP_UPDATE_CHECK_EVENT, onRequest)
  }, [available, queryClient, show])
}

export type DesktopUpdateView =
  | { kind: "hidden" }
  | { kind: "checking" }
  | { kind: "current"; version: string }
  | { kind: "downloading"; version: string | null; percent: number | null }
  | { kind: "ready"; version: string; installsOnQuit: boolean }
  | { kind: "installing"; version: string | null }
  | { kind: "failed"; message: string | null }

/**
 * What the sidebar's update control shows. Automatic checks stay silent: a
 * check's outcome shows only when someone asked for it, and "up to date"
 * only while the popover is open.
 */
export function describeDesktopUpdate(
  status: DesktopUpdateStatus | null | undefined,
  open: boolean,
  requestedAt = checkRequestedAt,
  now = Date.now()
): DesktopUpdateView {
  if (!status) return { kind: "hidden" }
  const version = status.availableVersion
  if (status.state === "installing") return { kind: "installing", version }
  if (status.canRestart && version) {
    return { kind: "ready", version, installsOnQuit: status.installsOnQuit }
  }
  if (status.state === "downloading") {
    const percent = status.totalBytes
      ? Math.min(
          100,
          Math.floor((status.downloadedBytes / status.totalBytes) * 100)
        )
      : null
    return { kind: "downloading", version, percent }
  }
  if (status.state === "error") return { kind: "failed", message: status.error }
  const requested = requestedCheckRecorded(status, requestedAt)
  if (requested && status.lastCheck?.outcome === "failed") {
    return { kind: "failed", message: status.lastCheck.message }
  }
  if (!open) return { kind: "hidden" }
  if (status.state === "checking" || awaitingRequestedCheck(status, now, requestedAt)) {
    return { kind: "checking" }
  }
  if (requested && status.lastCheck?.outcome === "current") {
    return { kind: "current", version: status.currentVersion }
  }
  return { kind: "hidden" }
}
