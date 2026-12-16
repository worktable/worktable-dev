import { useId } from "react"
import { ChevronRight } from "lucide-react"
import { Button } from "@worktable/ui/components/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@worktable/ui/components/collapsible"
import { SettingRow } from "@worktable/ui/components/setting-row"
import { Skeleton } from "@worktable/ui/components/skeleton"
import { Switch } from "@worktable/ui/components/switch"
import { useServerSettings } from "@/hooks/use-server-settings"
import { useSettingsPatch } from "../use-settings-patch"

export function PreviewToolsRow() {
  const id = useId()
  const settings = useServerSettings()
  const patch = useSettingsPatch()
  if (settings.isError) {
    return (
      <div className="flex items-center justify-between gap-3">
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
  }
  if (!settings.data) {
    return (
      <div role="status" aria-label="Loading experiments" className="space-y-2">
        <Skeleton className="h-4 w-36" />
        <Skeleton className="h-4 w-4/5" />
      </div>
    )
  }

  const { previewTools, previewToolsOverride } = settings.data.agents
  const managed = previewToolsOverride != null
  const saving = patch.isPending || (patch.isError && settings.isFetching)
  return (
    <>
      <SettingRow
        htmlFor={id}
        label="Preview agent tools"
        description={
          <span id={`${id}-description`} className="block text-pretty">
            Give all agents on this server early access to MCP changes.
            Reconnect agents to refresh their tools.
            {managed && (
              <span className="mt-2 block">
                Set by{" "}
                <code className="inline-code-accent font-mono wrap-anywhere">
                  WORKTABLE_<wbr />MCP_<wbr />PREVIEW
                </code>{" "}
                on this server.
              </span>
            )}
          </span>
        }
      >
        <Switch
          id={id}
          aria-describedby={`${id}-description`}
          aria-busy={saving}
          checked={previewToolsOverride ?? previewTools}
          disabled={managed || saving}
          onCheckedChange={(value) =>
            patch.mutate({ agents: { previewTools: value } })
          }
        />
      </SettingRow>
      <span className="sr-only" role="status">
        {patch.isPending ? "Saving preview agent tools…" : ""}
      </span>
      <Collapsible className="mt-3 border-t border-border pt-2">
        <CollapsibleTrigger className="-ml-1.5 flex min-h-11 items-center gap-1.5 rounded-lg px-1.5 text-left text-sm font-medium text-muted-foreground hover:bg-surface-hover hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none sm:min-h-8 [&[data-panel-open]>svg]:rotate-90">
          <ChevronRight
            aria-hidden
            className="size-4 shrink-0 transition-transform motion-reduce:transition-none"
          />
          Codex and Claude Code setup
        </CollapsibleTrigger>
        <CollapsibleContent>
          <p className="pt-1 text-sm leading-relaxed text-muted-foreground">
            With previews on,{" "}
            <code className="inline-code-accent font-mono">
              worktable mcp setup
            </code>{" "}
            creates one entry for several Worktables. If you turn previews off,
            run setup again on the agent’s computer to restore separate entries.
          </p>
        </CollapsibleContent>
      </Collapsible>
    </>
  )
}
