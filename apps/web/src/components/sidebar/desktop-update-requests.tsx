import {
  setDesktopUpdatePopoverOpen,
  useDesktopUpdateCheckRequests,
} from "@/hooks/use-desktop-update-requests"
import { useSidebar } from "@/hooks/use-sidebar"
import { useStableCallback } from "@/hooks/use-stable-callback"
import { openSettings } from "@/lib/settings-open"

/**
 * Desktop's Check for Updates… opens the sidebar's update popover, or
 * Settings → System while the sidebar is closed. Mounted once in the shell.
 */
export function DesktopUpdateRequests() {
  const { open: sidebarOpen } = useSidebar()
  // A request shows once its status read finishes: by then the sidebar may
  // have opened or closed, so this reads it then.
  const show = useStableCallback(() => {
    if (sidebarOpen) setDesktopUpdatePopoverOpen(true)
    else openSettings("system")
  })
  useDesktopUpdateCheckRequests(show)
  return null
}
