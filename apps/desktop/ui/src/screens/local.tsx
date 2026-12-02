import { Button } from "@worktable/ui/components/button"
import {
  BackButton,
  DisplayTitle,
  InlineMessage,
  PathWell,
} from "../components"
import type { CreateCandidate, Feedback } from "../drafts"
import { Page } from "../frame"
import type { BootstrapStatus } from "../native"

function compactPath(path: string, defaultPath?: string | null): string {
  if (defaultPath && path === defaultPath && path.endsWith("/Worktable"))
    return "~/Worktable"
  return path
}

export function LocalScreen({
  status,
  candidate,
  openFeedback,
  busy,
  direction,
  onBack,
  onUseExisting,
  onChangeLocation,
  onCreate,
  onOpenExisting,
}: {
  status: BootstrapStatus
  candidate: CreateCandidate
  openFeedback: Feedback
  busy: boolean
  direction: "forward" | "back" | "replace"
  onBack: () => void
  onUseExisting: () => void
  onChangeLocation: () => void
  onCreate: () => void
  onOpenExisting: () => void
}) {
  const existing = status.existingInstallation
  return (
    <Page layout="choice" direction={direction} labelledBy="local-title">
      <div className="mb-11 flex max-w-[660px] flex-col">
        <BackButton onClick={onBack} disabled={busy} />
        <DisplayTitle id="local-title">Set up Worktable</DisplayTitle>
      </div>

      {existing ? (
        <section
          aria-labelledby="existing-installation-title"
          className="-mt-3 mb-10.5 flex items-center justify-between gap-7 border-l-2 border-primary py-1 pl-4.5"
        >
          <div className="min-w-0">
            <h2
              id="existing-installation-title"
              className="text-[17px] font-[550] tracking-[-0.005em]"
            >
              Worktable is already set up
            </h2>
            <p className="mt-1.5 text-[13px] text-muted-foreground">
              “{existing.workspace.name}” is ready to open.
            </p>
            {existing.workspace.path ? (
              <code
                title={existing.workspace.path}
                className="mt-1.5 block max-w-[min(620px,62vw)] truncate font-mono text-[11px] text-reading-foreground"
              >
                {existing.workspace.path}
              </code>
            ) : null}
          </div>
          <Button onClick={onUseExisting} disabled={busy}>
            Open Worktable
          </Button>
        </section>
      ) : null}

      <div className="grid grid-cols-[minmax(0,1.35fr)_minmax(260px,0.65fr)] gap-11 max-[820px]:grid-cols-1">
        <section
          aria-labelledby="create-workspace-title"
          className="flex min-w-0 flex-col"
        >
          <h2
            id="create-workspace-title"
            className="text-[17px] font-[550] tracking-[-0.005em]"
          >
            Create a new Worktable
          </h2>
          <p className="mt-2 text-sm text-muted-foreground">
            Your content will be stored in the selected folder.
          </p>
          <PathWell
            className="mt-8"
            path={compactPath(candidate.path, status.defaultPath)}
            title={candidate.path}
          />
          <InlineMessage
            className="mt-2.5"
            message={candidate.feedback.message}
            tone={candidate.feedback.tone}
          />
          <div className="flex flex-wrap gap-2.5 pt-5.5">
            <Button
              variant="outline"
              onClick={onChangeLocation}
              disabled={busy}
            >
              Change location…
            </Button>
            <Button
              id="create-workspace"
              onClick={onCreate}
              disabled={busy || !candidate.valid || !candidate.path}
            >
              {candidate.intent === "open"
                ? "Open Worktable"
                : "Create Worktable"}
            </Button>
          </div>
        </section>

        <section
          aria-labelledby="open-workspace-title"
          className="flex min-w-0 flex-col border-l border-border pl-11 max-[820px]:border-l-0 max-[820px]:pl-0"
        >
          <h2
            id="open-workspace-title"
            className="text-[17px] font-[550] tracking-[-0.005em]"
          >
            Open a Worktable
          </h2>
          <p className="mt-2 text-sm text-muted-foreground">
            Choose a folder that already contains Worktable.
          </p>
          <div className="flex flex-wrap gap-2.5 pt-5.5">
            <Button variant="outline" onClick={onOpenExisting} disabled={busy}>
              Choose folder…
            </Button>
          </div>
          <InlineMessage
            className="mt-2.5"
            message={openFeedback.message}
            tone={openFeedback.tone}
          />
        </section>
      </div>
    </Page>
  )
}
