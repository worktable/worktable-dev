import { Progress as ProgressPrimitive } from "@base-ui/react/progress"
import { Button } from "@worktable/ui/components/button"
import {
  ProgressIndicator,
  ProgressTrack,
} from "@worktable/ui/components/progress"
import { cn } from "@worktable/ui/lib/utils"
import { AlertMark, BrandMark, DisplayTitle, StateTitle } from "../components"
import { Page } from "../frame"
import type { UpdaterStatus } from "../native"

const titles: Record<string, string> = {
  checking: "Checking for updates",
  downloading: "Update Worktable",
  ready: "Update ready",
  installing: "Update Worktable",
  error: "Update incomplete",
  recovery: "Recover Worktable",
}

function formatBytes(value: number | undefined): string {
  if (!value || !Number.isFinite(value) || value <= 0) return "0 B"
  const units = ["B", "KB", "MB", "GB"]
  let amount = value
  let unit = 0
  while (amount >= 1024 && unit < units.length - 1) {
    amount /= 1024
    unit += 1
  }
  return `${amount >= 10 || unit === 0 ? amount.toFixed(0) : amount.toFixed(1)} ${units[unit]}`
}

function DownloadProgress({ status }: { status: UpdaterStatus }) {
  const total = status.totalBytes ?? 0
  const installing = status.state === "installing"
  const value =
    total > 0
      ? Math.min(100, Math.round(((status.downloadedBytes ?? 0) / total) * 100))
      : null
  const label =
    total > 0
      ? `${formatBytes(status.downloadedBytes)} of ${formatBytes(total)}`
      : installing
        ? "The app will restart when installation is complete."
        : formatBytes(status.downloadedBytes)
  return (
    <ProgressPrimitive.Root
      value={value}
      aria-label="Update download"
      getAriaValueText={(formatted) =>
        formatted ?? (installing ? "Installing" : "Downloading")
      }
      className="mt-7.5 w-[min(100%,440px)]"
    >
      <ProgressTrack className="h-1.5 bg-surface-tint">
        <ProgressIndicator
          className={cn("rounded-full", value === null && "progress-travel")}
        />
      </ProgressTrack>
      <p className="mt-2.5 min-h-5 text-xs text-muted-foreground">{label}</p>
    </ProgressPrimitive.Root>
  )
}

export function UpdateScreen({
  status,
  busy,
  error,
  direction,
  onInstall,
  onRetry,
  onDismiss,
  onDownload,
}: {
  status: UpdaterStatus
  busy: boolean
  /** A failure from the last action taken here. */
  error: string
  direction: "forward" | "back" | "replace"
  onInstall: () => void
  onRetry: () => void
  onDismiss: () => void
  onDownload: () => void
}) {
  const intervention = status.state === "error" || status.state === "recovery"
  const title = titles[status.state] ?? "Update Worktable"
  const message = error || status.message || ""
  const version = status.availableVersion
    ? `${status.currentVersion} → ${status.availableVersion}`
    : ""
  const notes = status.notes?.trim()
  const previousVersion = status.recovery?.fromVersion
  const showProgress = ["downloading", "installing"].includes(status.state)
  // Returning leads only when nothing is under way and it is the one thing
  // left to do.
  const dismissLeads =
    !status.canInstall &&
    !intervention &&
    !showProgress &&
    status.state !== "checking"

  return (
    <Page layout="focused" direction={direction} labelledBy="update-title">
      <div
        className={cn(
          "flex flex-col",
          intervention
            ? "w-[min(100%,540px)] items-start text-left"
            : "w-[min(100%,620px)] items-center"
        )}
      >
        {intervention ? (
          <>
            <AlertMark />
            <StateTitle id="update-title">{title}</StateTitle>
          </>
        ) : (
          <>
            <BrandMark className="mb-6" />
            <DisplayTitle
              id="update-title"
              className="max-w-[580px] text-[clamp(34px,4vw,46px)]"
            >
              {title}
            </DisplayTitle>
          </>
        )}
        <p
          role="status"
          aria-live="polite"
          className={cn(
            "max-w-[580px] text-base leading-[1.65] text-pretty text-reading-foreground",
            intervention ? "mt-3.5" : "mt-4.5"
          )}
        >
          {message}
        </p>
        {version ? (
          <p className="mt-4.5 font-mono text-[13px] font-medium text-code-accent">
            {version}
          </p>
        ) : null}
        {showProgress ? <DownloadProgress status={status} /> : null}
        {notes ? (
          <div className="mt-7.5 w-[min(100%,520px)] rounded-2xl card-surface px-5.5 py-5 text-left">
            <p className="mb-2 text-[11px] font-semibold tracking-[0.16em] text-primary-text uppercase">
              What’s new
            </p>
            <p className="leading-[1.65] whitespace-pre-wrap text-reading-foreground">
              {notes}
            </p>
          </div>
        ) : null}
        <div
          className={cn(
            "flex flex-wrap gap-2.5",
            intervention ? "mt-6.5" : "mt-7.5 justify-center"
          )}
        >
          {status.canInstall ? (
            <Button onClick={onInstall} disabled={busy}>
              Restart now
            </Button>
          ) : null}
          {intervention ? (
            <Button onClick={onRetry} disabled={busy}>
              Try again
            </Button>
          ) : null}
          {status.canDismiss ? (
            <Button
              variant={dismissLeads ? "default" : "outline"}
              onClick={onDismiss}
              disabled={busy}
            >
              {status.state === "ready" ? "Later" : "Return to Worktable"}
            </Button>
          ) : null}
        </div>
        {intervention && previousVersion ? (
          <Button
            variant="link"
            className="mt-4 -ml-1 h-auto px-1 py-1 text-[13px] underline underline-offset-3"
            onClick={onDownload}
            disabled={busy}
          >
            Download Worktable {previousVersion}
          </Button>
        ) : null}
      </div>
    </Page>
  )
}
