import { useQuery } from "@tanstack/react-query"
import {
  getDesktopUpdateStatus,
  mayHaveDesktopUpdates,
  type DesktopUpdateStatus,
} from "@/lib/desktop-updates"

// Every page polls through this module, so it holds only the status query
// and the request it waits on. Desktop's update control, its request
// handling and how a status reads load with the control, in Desktop only
// (use-desktop-update-requests.ts).

export const DESKTOP_UPDATE_QUERY_KEY = ["desktop", "update"] as const

const ACTIVE_POLL_MS = 1_500
const IDLE_POLL_MS = 60_000
// A requested check whose result never arrives stops counting after this.
export const REQUESTED_CHECK_WINDOW_MS = 30_000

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

export function desktopUpdateRequest(): DesktopUpdateRequest {
  return request
}

export function updateDesktopUpdateRequest(
  next: Partial<DesktopUpdateRequest>
): void {
  request = { ...request, ...next }
  for (const listener of listeners) listener()
}

export function subscribeDesktopUpdateRequest(
  listener: () => void
): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function requestedCheckRecorded(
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
