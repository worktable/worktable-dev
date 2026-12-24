import { ChevronRight } from "lucide-react"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@worktable/ui/components/collapsible"
import type { ServerSettings } from "@/lib/system-api"
import { LabSwitch } from "./lab-switch"

export function PreviewToolsRow({ settings }: { settings: ServerSettings }) {
  return (
    <>
      <LabSwitch
        label="Preview agent tools"
        description="Give all agents on this server early access to MCP changes. Reconnect agents to refresh their tools."
        checked={settings.agents.previewTools}
        override={settings.agents.previewToolsOverride}
        variable={
          <>
            WORKTABLE_
            <wbr />
            MCP_
            <wbr />
            PREVIEW
          </>
        }
        change={(previewTools) => ({ agents: { previewTools } })}
      />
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
