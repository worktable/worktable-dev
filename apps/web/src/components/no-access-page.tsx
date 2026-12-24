import { useEffect } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { Button } from "@worktable/ui/components/button"
import { ThemeProvider } from "./theme-provider"
import { WorktableAppIcon } from "./worktable-app-icon"
import { onBrowserLogout } from "@/lib/auth-events"
import { leavePage } from "@/lib/leave-page"
import type { NoAccess } from "@/lib/no-access"

/** Sign in as someone else, then come back to this same link. */
function switchAccount(): void {
  const here = encodeURIComponent(
    window.location.pathname + window.location.search + window.location.hash
  )
  leavePage(`/login?switch_account=1&return_to=${here}`)
}

/** What someone sees at a Worktable their account is not a member of. */
export function NoAccessPage({ email }: NoAccess) {
  const queryClient = useQueryClient()
  // Nothing of the Worktable stays in this tab once it refuses the account.
  useEffect(() => queryClient.clear(), [queryClient])
  // Signed out or switched in another tab: ask again as whoever that leaves.
  useEffect(() => onBrowserLogout(() => window.location.reload()), [])
  // Desktop signs in and out itself.
  const desktop = document.documentElement.hasAttribute("data-worktable-desktop")
  return (
    <ThemeProvider>
      <main className="flex min-h-dvh items-center justify-center bg-background p-6 text-foreground">
        <div className="flex max-w-md flex-col items-center text-center">
          <WorktableAppIcon className="mb-4 size-12" />
          <h1 className="text-lg font-semibold">
            You don’t have access to this Worktable
          </h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            Ask an owner to invite you, or switch to an account that has access.
          </p>
          {email && (
            <p className="mt-3 text-xs break-all text-muted-foreground">
              Signed in as {email}
            </p>
          )}
          <div className="mt-6 flex flex-wrap justify-center gap-2">
            {!desktop && <Button onClick={switchAccount}>Switch Account</Button>}
            <Button variant="outline" onClick={() => leavePage("/")}>
              Your Worktables
            </Button>
          </div>
        </div>
      </main>
    </ThemeProvider>
  )
}
