import { DesktopAgentOffer } from "@/components/desktop-agent-offer"
import { DesktopUpdateRequests } from "@/components/sidebar/desktop-update-requests"

/**
 * What only Worktable Desktop mounts in the shell: its offer to move agents,
 * and answers to its Check for Updates… and failed restarts.
 */
export function DesktopHosts() {
  return (
    <>
      <DesktopUpdateRequests />
      <DesktopAgentOffer />
    </>
  )
}
