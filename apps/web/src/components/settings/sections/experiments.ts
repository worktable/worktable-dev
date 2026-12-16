import type { ComponentType } from "react"
import type { DeploymentInfo } from "@/lib/system-api"
import { PreviewToolsRow } from "./preview-tools"

// Each experiment owns its setting and how it takes effect. Navigation and
// the panel use the same list so the last experiment can graduate cleanly.
const experiments: {
  id: string
  available: (deployment: DeploymentInfo) => boolean
  Row: ComponentType
}[] = [
  {
    id: "agent-tools",
    available: ({ mode, capabilities }) =>
      mode === "self-managed" && capabilities.manageAgentPreviews === true,
    Row: PreviewToolsRow,
  },
]

export function visibleExperiments(deployment: DeploymentInfo) {
  return experiments.filter((experiment) => experiment.available(deployment))
}
