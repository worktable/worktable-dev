import { Button } from "@worktable/ui/components/button"
import { Disclosure } from "@worktable/ui/components/disclosure"
import { AlertMark, PathWell, StateTitle } from "../components"
import { Page } from "../frame"
import type { Provider } from "../native"
import type { RecoveryAction, RecoveryPlan } from "../views"

function actionLabel(action: RecoveryAction, provider: Provider): string {
  switch (action) {
    case "checkForUpdates":
      return "Check for updates"
    case "retry":
      return "Try again"
    case "signIn":
      return "Sign in"
    case "restart":
      return "Restart local service"
    case "repair":
      return "Repair Worktable"
    case "changeConnection":
      return "Change connection"
    case "chooseAnother":
      return "Choose another Worktable"
    case "resetSetup":
      return "Reset Desktop setup"
    case "openLogs":
      return "Open logs"
    case "locate":
      return "Find moved Worktable…"
    case "remove":
      return provider === "selfHosted"
        ? "Forget this server"
        : provider === "cloud"
          ? "Remove Cloud connection"
          : "Remove this Worktable"
  }
}

const titles: Record<Provider, string> = {
  local: "Could not open Worktable",
  selfHosted: "Could not connect",
  cloud: "Could not sign in",
}

export function RecoveryScreen({
  provider,
  message,
  path,
  plan,
  busy,
  direction,
  moreOpen,
  onMoreOpenChange,
  onAction,
}: {
  provider: Provider
  message: string
  path: string
  plan: RecoveryPlan
  busy: boolean
  direction: "forward" | "back" | "replace"
  moreOpen: boolean
  onMoreOpenChange: (open: boolean) => void
  onAction: (action: RecoveryAction) => void
}) {
  const button = (
    action: RecoveryAction,
    variant: "default" | "outline" | "ghost",
    className?: string
  ) => (
    <Button
      key={action}
      variant={variant}
      className={className}
      disabled={busy}
      onClick={() => onAction(action)}
    >
      {actionLabel(action, provider)}
    </Button>
  )

  return (
    <Page layout="focused" direction={direction} labelledBy="recovery-title">
      <div className="flex w-[min(100%,540px)] flex-col items-start text-left">
        <AlertMark />
        <StateTitle id="recovery-title">{titles[provider]}</StateTitle>
        <p
          role="alert"
          className="mt-3.5 max-w-[520px] text-base leading-[1.65] text-pretty text-reading-foreground"
        >
          {message}
        </p>
        {path ? <PathWell className="mt-5.5 w-full" path={path} /> : null}
        {plan.primary || plan.secondary.length > 0 ? (
          <div className="mt-6.5 flex flex-wrap items-center gap-2.5">
            {plan.primary ? button(plan.primary, "default") : null}
            {plan.secondary.map((action) =>
              action === "remove"
                ? button(action, "ghost", "text-muted-foreground")
                : button(action, "outline")
            )}
          </div>
        ) : null}
        {plan.utilities.length > 0 ? (
          <Disclosure
            title="More options"
            className="mt-5"
            open={moreOpen}
            onOpenChange={onMoreOpenChange}
          >
            <div className="flex flex-col items-start gap-0.5 pl-4">
              {plan.utilities.map((action) =>
                button(
                  action,
                  "ghost",
                  "h-8 px-2 text-[13px] text-muted-foreground hover:text-foreground"
                )
              )}
            </div>
          </Disclosure>
        ) : null}
      </div>
    </Page>
  )
}
