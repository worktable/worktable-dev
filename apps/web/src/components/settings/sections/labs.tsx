import { useDeploymentInfo } from "@/hooks/use-deployment-info"
import { visibleExperiments } from "./experiments"

export function LabsSection() {
  const { data } = useDeploymentInfo()
  if (!data) return null
  return (
    <div className="divide-y divide-border rounded-xl card-surface px-4">
      {visibleExperiments(data).map(({ id, Row }) => (
        <div key={id} className="py-4">
          <Row />
        </div>
      ))}
    </div>
  )
}
