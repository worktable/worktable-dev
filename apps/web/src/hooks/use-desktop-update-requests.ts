import { useEffect, useSyncExternalStore } from "react"
import { useQueryClient, type QueryClient } from "@tanstack/react-query"
import {
  DESKTOP_UPDATE_QUERY_KEY,
  awaitingRequestedCheck,
  desktopUpdateRequest,
  requestedCheckRecorded,
  subscribeDesktopUpdateRequest,
  updateDesktopUpdateRequest,
  type DesktopUpdateRequest,
} from "@/hooks/use-desktop-update"
import {
  DESKTOP_UPDATE_CHECK_EVENT,
  DESKTOP_UPDATE_SHOW_EVENT,
  checkDesktopUpdates,
  setDesktopUpdateChannel,
} from "@/lib/desktop-update-actions"
import {
  getDesktopUpdateStatus,
  mayHaveDesktopUpdates,
  type DesktopUpdateChannel,
  type DesktopUpdateStatus,
} from "@/lib/desktop-updates"

// Desktop's update control and its requests. Loaded with the control, in
// Desktop only; the status query itself lives in use-desktop-update.ts.

/** Call with the id Desktop gave the check this app asked for. */
export function noteDesktopCheckRequested(
  checkId: number | null,
  now = Date.now()
): void {
  updateDesktopUpdateRequest({ checkId, requestedAt: now })
}

let requestSequence = 0

/**
 * Starts asking for a check. The returned call records the check Desktop
 * gave it, unless a later request started since: an older response that
 * arrives last never replaces a newer request.
 */
export function claimDesktopCheckRequest(): (checkId: number | null) => void {
  const sequence = ++requestSequence
  return (checkId) => {
    if (sequence === requestSequence) noteDesktopCheckRequested(checkId)
  }
}

export function useDesktopUpdateRequest(): DesktopUpdateRequest {
  return useSyncExternalStore(
    subscribeDesktopUpdateRequest,
    desktopUpdateRequest,
    desktopUpdateRequest
  )
}

export function setDesktopUpdatePopoverOpen(open: boolean): void {
  if (desktopUpdateRequest().open !== open) updateDesktopUpdateRequest({ open })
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
    requestedCheckRecorded(status, desktopUpdateRequest()) &&
    (status?.lastCheck?.outcome !== "available" || status.state === "ready")
  updateDesktopUpdateRequest({ open: false, ...(ended ? { checkId: null } : {}) })
}

let refreshSequence = 0
let latestRefresh: Promise<void> = Promise.resolve()

/**
 * Reads Desktop's status now, so whatever shows next reflects it rather
 * than the cache. `answering` tells Desktop the page took its request.
 *
 * This always makes its own read. Joining a poll already in flight would
 * return a status from before the request and never send `answering`, so
 * Desktop would also show its own dialog. Cancelling the query stops only
 * its own poll from landing; another refresh's read can still be in flight,
 * so only the newest refresh writes. An older one that replies later waits
 * for the newest instead, so whatever it opens shows the fresh status.
 */
export function refreshDesktopUpdate(
  queryClient: QueryClient,
  { answering = false }: { answering?: boolean } = {}
): Promise<void> {
  const sequence = ++refreshSequence
  const refresh = (async () => {
    await queryClient.cancelQueries({
      queryKey: DESKTOP_UPDATE_QUERY_KEY,
      exact: true,
    })
    const status = await getDesktopUpdateStatus({ answering })
    if (sequence === refreshSequence) {
      queryClient.setQueryData(DESKTOP_UPDATE_QUERY_KEY, status)
    } else {
      // A newer refresh owns the cache. If it fails, the cache keeps the
      // last status written.
      await latestRefresh.catch(() => {})
    }
  })()
  latestRefresh = refresh
  return refresh
}

/**
 * Asks Desktop to check, and records the check it started or joined once
 * the status shows it, so nothing shows the request against a stale status.
 */
export async function requestDesktopUpdateCheck(
  queryClient: QueryClient,
  { answering = false }: { answering?: boolean } = {}
): Promise<void> {
  const record = claimDesktopCheckRequest()
  const checkId = await checkDesktopUpdates()
  // The check runs whether or not the status read works, so its result
  // still shows; a failed read only keeps the popover closed.
  try {
    await refreshDesktopUpdate(queryClient, { answering })
  } finally {
    record(checkId)
  }
}

/** Follows `channel`; Desktop checks it at once, which counts as a request. */
export async function changeDesktopUpdateChannel(
  queryClient: QueryClient,
  channel: DesktopUpdateChannel
): Promise<void> {
  const record = claimDesktopCheckRequest()
  let checkId: number | null = null
  try {
    checkId = await setDesktopUpdateChannel(channel)
  } finally {
    // Even when its check could not start, the channel may have changed:
    // show what Desktop now follows, then the error.
    try {
      await refreshDesktopUpdate(queryClient)
    } finally {
      record(checkId)
    }
  }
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
