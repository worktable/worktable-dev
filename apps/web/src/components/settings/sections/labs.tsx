import { Button } from "@worktable/ui/components/button"
import { Skeleton } from "@worktable/ui/components/skeleton"
import { useDeploymentInfo } from "@/hooks/use-deployment-info"
import { useServerSettings } from "@/hooks/use-server-settings"
import { visibleExperiments } from "./experiments"

export function LabsSection() {
  const { data: deployment } = useDeploymentInfo()
  const settings = useServerSettings()
  if (!deployment) return null
  if (settings.isError)
    return (
      <div className="flex items-center justify-between gap-3 rounded-xl card-surface p-4">
        <p role="alert" className="text-sm text-destructive">
          Couldn’t load experiments.
        </p>
        <Button
          variant="outline"
          size="sm"
          disabled={settings.isFetching}
          onClick={() => void settings.refetch()}
        >
          Retry
        </Button>
      </div>
    )
  const experiments = visibleExperiments(deployment)
  return (
    <div className="divide-y divide-border rounded-xl card-surface px-4">
      {settings.data ? (
        experiments.map(({ id, Row }) => (
          <div key={id} className="py-4">
            <Row settings={settings.data} />
          </div>
        ))
      ) : (
        <div role="status" aria-label="Loading experiments">
          {experiments.map(({ id }) => (
            <div key={id} className="space-y-2 py-4">
              <Skeleton className="h-4 w-36" />
              <Skeleton className="h-4 w-4/5" />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
