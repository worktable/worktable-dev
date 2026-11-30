import { useEffect, useSyncExternalStore } from "react"
import {
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query"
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

export function desktopUpdateRequest(): DesktopUpdateRequest {
  return request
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

/**
 * Closes the popover. A requested check is done once it showed how it ended:
 * up to date, failed or ready. One still downloading keeps its request, so a
 * failed download still shows.
 */
export function closeDesktopUpdatePopover(
  status: DesktopUpdateStatus | null | undefined
): void {
  const ended =
    requestedCheckRecorded(status, request) &&
    (status?.lastCheck?.outcome !== "available" || status.state === "ready")
  updateRequest({ open: false, ...(ended ? { checkId: null } : {}) })
}

/**
 * Reads Desktop's status now, so whatever shows next reflects it rather
 * than the cache. `answering` tells Desktop the page took its request.
 *
 * This always makes its own read. Joining a poll already in flight would
 * return a status from before the request and never send `answering`, so
 * Desktop would also show its own dialog. The poll is cancelled so its older
 * result can't land on top of this one.
 */
export async function refreshDesktopUpdate(
  queryClient: QueryClient,
  { answering = false }: { answering?: boolean } = {}
): Promise<void> {
  await queryClient.cancelQueries({
    queryKey: DESKTOP_UPDATE_QUERY_KEY,
    exact: true,
  })
  const status = await getDesktopUpdateStatus({ answering })
  queryClient.setQueryData(DESKTOP_UPDATE_QUERY_KEY, status)
}

/**
 * Asks Desktop to check, and records the check it started or joined once
 * the status shows it, so nothing shows the request against a stale status.
 */
export async function requestDesktopUpdateCheck(
  queryClient: QueryClient,
  { answering = false }: { answering?: boolean } = {}
): Promise<void> {
  const checkId = await checkDesktopUpdates()
  await refreshDesktopUpdate(queryClient, { answering })
  noteDesktopCheckRequested(checkId)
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
    queryFn: () => getDesktopUpdateStatus(),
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
 * reports updates, only once the status it shows is fresh. If anything
 * fails, the page never answers and Desktop shows a dialog instead.
 * Mounted once in the shell.
 */
export function useDesktopUpdateCheckRequests(show: () => void): void {
  const queryClient = useQueryClient()
  const available = mayHaveDesktopUpdates()
  useEffect(() => {
    if (!available) return
    const answer = (work: Promise<void>) =>
      work.then(show, () => {
        // Unanswered: Desktop reports it in a native dialog.
      })
    const onCheck = () =>
      void answer(requestDesktopUpdateCheck(queryClient, { answering: true }))
    const onShow = () =>
      void answer(refreshDesktopUpdate(queryClient, { answering: true }))
    window.addEventListener(DESKTOP_UPDATE_CHECK_EVENT, onCheck)
    window.addEventListener(DESKTOP_UPDATE_SHOW_EVENT, onShow)
    return () => {
      window.removeEventListener(DESKTOP_UPDATE_CHECK_EVENT, onCheck)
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
