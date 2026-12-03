import {
  useEffect,
  useReducer,
  useRef,
  type ReactNode,
  type RefObject,
} from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import {
  Check,
  Loader2,
  RefreshCw,
  RotateCw,
  TriangleAlert,
} from "lucide-react"
import { Button } from "@worktable/ui/components/button"
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@worktable/ui/components/popover"
import { cn } from "@worktable/ui/lib/utils"
import {
  DESKTOP_UPDATE_QUERY_KEY,
  REQUESTED_CHECK_WINDOW_MS,
  useDesktopUpdate,
  type DesktopUpdateRequest,
} from "@/hooks/use-desktop-update"
import {
  closeDesktopUpdatePopover,
  describeDesktopUpdate,
  requestDesktopUpdateCheck,
  setDesktopUpdatePopoverOpen,
  useDesktopUpdateRequest,
  type DesktopUpdateView,
} from "@/hooks/use-desktop-update-requests"
import { DesktopReleaseHighlights } from "@/components/sidebar/desktop-release-highlights"
import { restartDesktopToUpdate } from "@/lib/desktop-update-actions"

/**
 * Worktable Desktop's own update, in the sidebar footer. Hidden while there
 * is nothing to do; quiet while it downloads; "Restart to update" once it
 * is ready. The popover holds the version, what's new and the one action.
 */
export function DesktopUpdateControl() {
  const desktopUpdate = useDesktopUpdate()
  // A status Desktop can no longer confirm offers nothing to act on, so a
  // failed read hides the control; Settings → System shows the error.
  const status = desktopUpdate.isError ? undefined : desktopUpdate.data
  const request = useDesktopUpdateRequest()
  useRequestDeadline(request)
  const open = request.open
  const view = describeDesktopUpdate(status, request)
  // Opening lands on the popover's one action, not the link before it.
  const actionRef = useRef<HTMLButtonElement>(null)
  const queryClient = useQueryClient()
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: DESKTOP_UPDATE_QUERY_KEY,
      exact: true,
    })
  const retry = useMutation({
    mutationFn: () => requestDesktopUpdateCheck(queryClient),
    onSettled: refresh,
  })
  const restart = useMutation({
    mutationFn: restartDesktopToUpdate,
    onSettled: refresh,
  })

  // Nothing left to show: close, so a later download doesn't open it unasked.
  const hidden = view.kind === "hidden"
  useEffect(() => {
    if (hidden && open) closeDesktopUpdatePopover(status)
  }, [hidden, open, status])
  // An action's error describes the state it failed in, not a later one.
  const statusKey = `${status?.state}:${status?.lastCheck?.id ?? ""}`
  const { reset: resetRetry } = retry
  const { reset: resetRestart } = restart
  useEffect(() => {
    resetRetry()
    resetRestart()
  }, [statusKey, resetRetry, resetRestart])

  if (hidden) return null
  const shown: DesktopUpdateView =
    restart.isPending && view.kind === "ready"
      ? { kind: "installing", version: view.version }
      : view
  const actionError =
    (restart.error instanceof Error && restart.error.message) ||
    (retry.error instanceof Error && retry.error.message) ||
    null

  return (
    <Popover
      open={open}
      onOpenChange={(next) =>
        next
          ? setDesktopUpdatePopoverOpen(true)
          : closeDesktopUpdatePopover(status)
      }
    >
      <PopoverTrigger
        render={
          <button
            type="button"
            className={cn(
              "flex h-9 w-full min-w-0 items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] transition-colors duration-180 hover:bg-sidebar-hover data-[popup-open]:bg-sidebar-accent",
              shown.kind === "ready"
                ? "text-sidebar-foreground"
                : "text-sidebar-item-foreground"
            )}
          />
        }
      >
        <ControlIcon view={shown} />
        <span className="min-w-0 flex-1 truncate">{controlLabel(shown)}</span>
        <ControlDetail view={shown} />
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        sideOffset={6}
        initialFocus={actionRef}
        // As wide as the update row it opens from, so it lines up with the
        // sidebar whatever its width.
        className="w-(--anchor-width) gap-3 p-3"
      >
        <PopoverBody
          view={shown}
          actionRef={actionRef}
          notes={status?.notes ?? null}
          actionError={actionError}
          onRestart={() => restart.mutate()}
          onRetry={() => retry.mutate()}
          retrying={retry.isPending}
        />
      </PopoverContent>
    </Popover>
  )
}

/**
 * A requested check stops counting at its deadline. Polls that return the
 * same status don't re-render, so re-render once at the deadline.
 */
function useRequestDeadline({
  checkId,
  requestedAt,
}: DesktopUpdateRequest): void {
  const [, rerender] = useReducer((tick: number) => tick + 1, 0)
  useEffect(() => {
    if (checkId === null) return
    const remaining = requestedAt + REQUESTED_CHECK_WINDOW_MS - Date.now()
    if (remaining <= 0) return
    const timer = setTimeout(rerender, remaining + 1)
    return () => clearTimeout(timer)
  }, [checkId, requestedAt])
}

function controlLabel(view: DesktopUpdateView): string {
  switch (view.kind) {
    case "checking":
      return "Checking for updates…"
    case "current":
      return "Up to date"
    case "downloading":
      return "Downloading update"
    case "ready":
      return "Restart to update"
    case "installing":
      return "Installing update…"
    case "failed":
      return "Could not update"
    case "hidden":
      return ""
  }
}

function ControlIcon({ view }: { view: DesktopUpdateView }) {
  const className = "size-4 shrink-0"
  switch (view.kind) {
    case "downloading":
      return <ProgressRing percent={view.percent} />
    case "ready":
      return <RotateCw className={cn(className, "text-sidebar-primary")} />
    case "current":
      return <Check className={cn(className, "text-sidebar-foreground/50")} />
    case "failed":
      return (
        <TriangleAlert
          className={cn(className, "text-sidebar-foreground/50")}
        />
      )
    default:
      return (
        <Loader2
          className={cn(className, "animate-spin text-sidebar-foreground/50")}
        />
      )
  }
}

function ControlDetail({ view }: { view: DesktopUpdateView }) {
  const text =
    view.kind === "downloading" && view.percent !== null
      ? `${view.percent}%`
      : view.kind === "ready"
        ? view.version
        : null
  if (!text) return null
  return (
    <span className="shrink-0 text-xs text-sidebar-foreground/50 tabular-nums">
      {text}
    </span>
  )
}

/** A small ring that fills as the download arrives; spins until its size is known. */
function ProgressRing({ percent }: { percent: number | null }) {
  const radius = 6
  const circumference = 2 * Math.PI * radius
  return (
    <svg
      aria-hidden
      viewBox="0 0 16 16"
      className={cn(
        "size-4 shrink-0 -rotate-90",
        percent === null && "animate-spin"
      )}
    >
      <circle
        cx="8"
        cy="8"
        r={radius}
        fill="none"
        strokeWidth="2"
        className="stroke-sidebar-foreground/15"
      />
      <circle
        cx="8"
        cy="8"
        r={radius}
        fill="none"
        strokeWidth="2"
        strokeLinecap="round"
        strokeDasharray={circumference}
        strokeDashoffset={circumference * (1 - (percent ?? 25) / 100)}
        className="stroke-sidebar-foreground/60 transition-[stroke-dashoffset] duration-300"
      />
    </svg>
  )
}

function PopoverBody({
  view,
  actionRef,
  notes,
  actionError,
  onRestart,
  onRetry,
  retrying,
}: {
  view: DesktopUpdateView
  actionRef: RefObject<HTMLButtonElement | null>
  notes: string | null
  actionError: string | null
  onRestart: () => void
  onRetry: () => void
  retrying: boolean
}) {
  switch (view.kind) {
    case "checking":
      return <Header title="Checking for updates…" />
    case "current":
      return (
        <Header
          title="You’re up to date"
          detail={`Worktable ${view.version}`}
        />
      )
    case "downloading":
      return (
        <Header
          title={
            view.version
              ? `Downloading Worktable ${view.version}`
              : "Downloading update"
          }
          detail={view.percent === null ? null : `${view.percent}%`}
        >
          <div className="h-1 w-full overflow-hidden rounded-full bg-surface-inset">
            <div
              className={cn(
                "h-full rounded-full bg-primary transition-[width] duration-300",
                view.percent === null && "w-1/4 animate-pulse"
              )}
              style={
                view.percent === null
                  ? undefined
                  : { width: `${view.percent}%` }
              }
            />
          </div>
        </Header>
      )
    case "installing":
      return (
        <Header
          title={
            view.version
              ? `Installing Worktable ${view.version}…`
              : "Installing update…"
          }
          detail="Worktable restarts when it finishes."
        />
      )
    case "ready":
      return (
        <ReadyBody
          view={view}
          actionRef={actionRef}
          notes={notes}
          actionError={actionError}
          onRestart={onRestart}
        />
      )
    case "failed":
      return (
        <>
          <Header
            title="Could not update Worktable"
            detail={actionError ?? view.message ?? "Try again in a moment."}
          />
          {view.canRetry ? (
            <Button
              ref={actionRef}
              type="button"
              variant="outline"
              size="sm"
              className="self-start"
              onClick={onRetry}
              disabled={retrying}
            >
              <RefreshCw className={cn("size-4", retrying && "animate-spin")} />
              Retry
            </Button>
          ) : null}
        </>
      )
    case "hidden":
      return null
  }
}

function ReadyBody({
  view,
  actionRef,
  notes,
  actionError,
  onRestart,
}: {
  view: Extract<DesktopUpdateView, { kind: "ready" }>
  actionRef: RefObject<HTMLButtonElement | null>
  notes: string | null
  actionError: string | null
  onRestart: () => void
}) {
  return (
    <>
      <Header
        title={`Worktable ${view.version} is ready`}
        detail={
          view.installsOnQuit
            ? "Restart now, or it updates when you quit."
            : null
        }
      />
      <DesktopReleaseHighlights version={view.version} notes={notes} />
      {actionError ? (
        <p role="alert" className="text-xs text-destructive">
          {actionError}
        </p>
      ) : null}
      <Button
        ref={actionRef}
        type="button"
        size="sm"
        className="self-start"
        onClick={onRestart}
      >
        Restart
      </Button>
    </>
  )
}

function Header({
  title,
  detail,
  children,
}: {
  title: string
  detail?: string | null
  children?: ReactNode
}) {
  return (
    <PopoverHeader className="gap-1.5" aria-live="polite">
      <PopoverTitle>{title}</PopoverTitle>
      {detail ? (
        <PopoverDescription className="text-xs">{detail}</PopoverDescription>
      ) : null}
      {children}
    </PopoverHeader>
  )
}
