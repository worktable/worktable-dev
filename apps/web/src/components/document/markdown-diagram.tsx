import { AlertTriangle } from "lucide-react"
import { useScrollFadeX } from "@/hooks/use-scroll-fade-x"
import { useTheme } from "@/components/theme-provider"
import { DocDetails, DocSummary } from "./doc-details"
import { WorktableMermaidRenderer } from "../editor/worktable-mermaid-renderer"

function ScrollableMermaidSource({ source }: { source: string }) {
  const fade = useScrollFadeX<HTMLPreElement>()
  return (
    <pre
      ref={fade}
      className="scroll-fade-x mt-2 overflow-auto rounded-md bg-muted p-3 text-foreground"
    >
      <code>{source}</code>
    </pre>
  )
}

export default function MarkdownDiagram({ source }: { source: string }) {
  const { resolvedTheme } = useTheme()
  return (
    <WorktableMermaidRenderer
      name="markdown"
      chart={source}
      themeMode={resolvedTheme}
      errorFallback={
        <div className="rounded-lg bg-destructive/10 p-4 text-sm text-destructive">
          <div className="flex items-center gap-2 font-medium">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            Diagram could not be rendered
          </div>
          <div className="mt-3 text-xs">
            <DocDetails>
              <DocSummary>View diagram source</DocSummary>
              <ScrollableMermaidSource source={source} />
            </DocDetails>
          </div>
        </div>
      }
    />
  )
}
