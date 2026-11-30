import { useCallback } from "react"
import {
  setDesktopUpdatePopoverOpen,
  useDesktopUpdateCheckRequests,
} from "@/hooks/use-desktop-update"
import { useSidebar } from "@/hooks/use-sidebar"
import { openSettings } from "@/lib/settings-open"

/**
 * Desktop's Check for Updates… opens the sidebar's update popover, or
 * Settings → System while the sidebar is closed. Mounted once in the shell.
 */
export function DesktopUpdateRequests() {
  const { open: sidebarOpen } = useSidebar()
  const show = useCallback(() => {
    if (sidebarOpen) setDesktopUpdatePopoverOpen(true)
    else openSettings("system")
  }, [sidebarOpen])
  useDesktopUpdateCheckRequests(show)
  return null
}
