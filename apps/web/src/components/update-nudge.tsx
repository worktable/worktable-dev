import { useEffect } from "react"
import { toast } from "@worktable/ui/components/sonner"
import { useUpdateAvailability } from "@/hooks/use-update-availability"
import { useDesktopUpdate } from "@/hooks/use-desktop-update"
import { mayHaveDesktopUpdates } from "@/lib/desktop-updates"
import { openSettings } from "@/lib/settings-open"
import {
  announceUpdateWhenVisible,
  seenUpdateVersion,
} from "@/lib/update-notification"

/**
 * One-time toast when a newer Worktable server release is known. Desktop's
 * own updates show in the sidebar's update control instead. Rides the passive
 * (cache-only) availability signal, so it never triggers a network check; the
 * action jumps straight to Settings → System, where the actual update runs.
 * Renders nothing — mounted once in the app shell.
 */
export function UpdateNudge() {
  const available = useUpdateAvailability()
  const latest = available?.latest ?? null
  const fresh = available?.checkStatus === "fresh"
  // A page Desktop updates itself never offers the server's update. In
  // Desktop, wait to hear whose page this is: a status means Desktop's own
  // (local or Cloud), null means a self-hosted server's. Until Desktop
  // answers, or while its status can't be read, say nothing.
  const desktopStatus = useDesktopUpdate().data
  const serverUpdates = !mayHaveDesktopUpdates() || desktopStatus === null
  useEffect(() => {
    if (!serverUpdates || !latest || !fresh || seenUpdateVersion() === latest) {
      return
    }

    return announceUpdateWhenVisible(latest, () => {
      toast.info(`Worktable ${latest} is available`, {
        id: "update-nudge",
        duration: 15_000,
        description: "Review it in Settings when you're ready.",
        action: {
          label: "Review update",
          onClick: () => openSettings("system"),
        },
      })
    })
  }, [fresh, latest, serverUpdates])

  return null
}
