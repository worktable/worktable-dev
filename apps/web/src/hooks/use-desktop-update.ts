import { useEffect, useSyncExternalStore } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import {
  DESKTOP_UPDATE_CHECK_EVENT,
  DESKTOP_UPDATE_SHOW_EVENT,
  checkDesktopUpdates,
  getDesktopUpdateStatus,
  mayHaveDesktopUpdates,
  type DesktopUpdateStatus,
} from "@/lib/desktop-updates"

export const DESKTOP_UPDATE_QUERY_KEY = ["desktop", "update"] as const

const ACTIVE_POLL_MS = 1_500
const IDLE_POLL_MS = 60_000
// A requested check whose result never arrives stops counting after this.
const REQUESTED_CHECK_WINDOW_MS = 30_000

/**
 * The sidebar popover, and the check someone asked for: its result shows
 * there, while automatic checks stay silent. Desktop numbers each check, so
 * a later automatic one, even in the same second, never answers a request.
 */
export interface DesktopUpdateRequest {
  open: boolean
  checkId: number | null
  requestedAt: number
}

let request: DesktopUpdateRequest = { open: false, checkId: null, requestedAt: 0 }
const listeners = new Set<() => void>()

function updateRequest(next: Partial<DesktopUpdateRequest>): void {
  request = { ...request, ...next }
  for (const listener of listeners) listener()
}

/** Call with the id Desktop gave the check this app asked for. */
export function noteDesktopCheckRequested(
  checkId: number | null,
  now = Date.now()
): void {
  updateRequest({ checkId, requestedAt: now })
}

export function useDesktopUpdateRequest(): DesktopUpdateRequest {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => request,
    () => request
  )
}

export function setDesktopUpdatePopoverOpen(open: boolean): void {
  if (request.open !== open) updateRequest({ open })
}

/** Closes the popover; a requested check whose result it showed is done. */
export function closeDesktopUpdatePopover(
  status: DesktopUpdateStatus | null | undefined
): void {
  updateRequest({
    open: false,
    ...(requestedCheckRecorded(status, request) ? { checkId: null } : {}),
  })
}

function requestedCheckRecorded(
  status: DesktopUpdateStatus | null | undefined,
  current: DesktopUpdateRequest
): boolean {
  return current.checkId !== null && status?.lastCheck?.id === current.checkId
}

export function awaitingRequestedCheck(
  status: DesktopUpdateStatus | null | undefined,
  current: DesktopUpdateRequest = request,
  now = Date.now()
): boolean {
  return (
    current.checkId !== null &&
    now - current.requestedAt <= REQUESTED_CHECK_WINDOW_MS &&
    !requestedCheckRecorded(status, current)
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
      // An error (asked before the connection was ready) keeps asking slowly.
      query.state.data === null
        ? false
        : inProgress(query.state.data) ||
            awaitingRequestedCheck(query.state.data)
          ? ACTIVE_POLL_MS
          : IDLE_POLL_MS,
    refetchOnWindowFocus: "always",
  })
}

/**
 * Desktop's Check for Updates… asks the page to check and show it; Desktop's
 * failed restart asks it to show the update. `show` opens wherever the page
 * reports updates. Mounted once in the shell.
 */
export function useDesktopUpdateCheckRequests(show: () => void): void {
  const queryClient = useQueryClient()
  const available = mayHaveDesktopUpdates()
  useEffect(() => {
    if (!available) return
    const refresh = () =>
      queryClient.invalidateQueries({
        queryKey: DESKTOP_UPDATE_QUERY_KEY,
        exact: true,
      })
    const onCheck = async () => {
      try {
        // Starting the check tells Desktop the page took the request.
        noteDesktopCheckRequested(await checkDesktopUpdates())
      } catch {
        // Desktop reports it in a native dialog instead.
        return
      }
      void refresh()
      show()
    }
    const onShow = () => {
      void refresh()
      show()
    }
    const onCheckEvent = () => void onCheck()
    window.addEventListener(DESKTOP_UPDATE_CHECK_EVENT, onCheckEvent)
    window.addEventListener(DESKTOP_UPDATE_SHOW_EVENT, onShow)
    return () => {
      window.removeEventListener(DESKTOP_UPDATE_CHECK_EVENT, onCheckEvent)
      window.removeEventListener(DESKTOP_UPDATE_SHOW_EVENT, onShow)
    }
  }, [available, queryClient, show])
}

export type DesktopUpdateView =
  | { kind: "hidden" }
  | { kind: "checking" }
  | { kind: "current"; version: string }
  | { kind: "downloading"; version: string | null; percent: number | null }
  | { kind: "ready"; version: string; installsOnQuit: boolean }
  | { kind: "installing"; version: string | null }
  /** `canRetry` is false while Desktop recovers from a failed install. */
  | { kind: "failed"; message: string | null; canRetry: boolean }

/**
 * What the sidebar's update control shows. Automatic checks stay silent: a
 * check's outcome shows only when someone asked for it, and "up to date"
 * only while the popover is open.
 */
export function describeDesktopUpdate(
  status: DesktopUpdateStatus | null | undefined,
  current: DesktopUpdateRequest,
  now = Date.now()
): DesktopUpdateView {
  if (!status) return { kind: "hidden" }
  const version = status.availableVersion
  // A failed install is waiting on its recovery screen; a check won't fix it.
  if (status.state === "recovery") {
    return { kind: "failed", message: status.error, canRetry: false }
  }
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
  if (status.state === "error") {
    return { kind: "failed", message: status.error, canRetry: true }
  }
  const requested = requestedCheckRecorded(status, current)
  if (requested && status.lastCheck?.outcome === "failed") {
    return { kind: "failed", message: status.lastCheck.message, canRetry: true }
  }
  if (!current.open) return { kind: "hidden" }
  if (
    status.state === "checking" ||
    awaitingRequestedCheck(status, current, now)
  ) {
    return { kind: "checking" }
  }
  if (requested && status.lastCheck?.outcome === "current") {
    return { kind: "current", version: status.currentVersion }
  }
  return { kind: "hidden" }
}
