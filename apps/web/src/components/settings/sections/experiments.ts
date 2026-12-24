import type { ComponentType } from "react"
import type { DeploymentInfo, ServerSettings } from "@/lib/system-api"
import { MediaPlayerRow, SharedThreadsRow } from "./feature-labs"
import { PreviewToolsRow } from "./preview-tools"

const ownerOfThisInstall = ({ mode, capabilities }: DeploymentInfo) =>
  mode === "self-managed" && capabilities.manageAgentPreviews === true

// Each experiment owns its setting and how it takes effect. Navigation and
// the panel use the same list so the last experiment can graduate cleanly.
const experiments: {
  id: string
  available: (deployment: DeploymentInfo) => boolean
  Row: ComponentType<{ settings: ServerSettings }>
}[] = [
  {
    id: "shared-threads",
    available: ownerOfThisInstall,
    Row: SharedThreadsRow,
  },
  {
    id: "media-player",
    available: ownerOfThisInstall,
    Row: MediaPlayerRow,
  },
  {
    id: "agent-tools",
    available: ownerOfThisInstall,
    Row: PreviewToolsRow,
  },
]

export function visibleExperiments(deployment: DeploymentInfo) {
  return experiments.filter((experiment) => experiment.available(deployment))
}
