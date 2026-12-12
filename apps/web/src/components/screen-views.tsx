import { useEffect } from "react"
import { useRouterState } from "@tanstack/react-router"
import { useDeploymentInfo } from "@/hooks/use-deployment-info"

/** Notes each screen a person shows on Cloud; nothing elsewhere. */
export function ScreenViews({ settingsOpen }: { settingsOpen: boolean }) {
  const cloud = useDeploymentInfo().data?.capabilities.analyticsChoice === true
  const routeId = useRouterState({ select: (state) => state.matches.at(-1)?.routeId })
  useEffect(() => {
    if (!cloud) return
    // Keep optional reporting off the render path and out of local builds' startup.
    const at = Date.now()
    void import("@/lib/screen-views")
      .then(({ noteScreen, screenOfRoute }) => {
        noteScreen(settingsOpen ? "settings" : screenOfRoute(routeId), at)
      })
      .catch(() => undefined)
  }, [cloud, routeId, settingsOpen])
  return null
}
