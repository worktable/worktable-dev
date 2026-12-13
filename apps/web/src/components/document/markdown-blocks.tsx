import {
  Suspense,
  createContext,
  isValidElement,
  lazy,
  useContext,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react"
import type { Components } from "react-markdown"
import { AlertTriangle } from "lucide-react"
import { useScrollFadeX } from "@/hooks/use-scroll-fade-x"
import { useTheme } from "@/components/theme-provider"
import { viewableImage } from "@/lib/viewable-images"
import { CodeBlock } from "./code-block"
import { DocDetails, DocSummary } from "./doc-details"
import "@/styles/document-controls.css"
/** Inside a link, an image keeps the link's click and focus. */
export const InLink = createContext(false)
/**
 * A Doc's image, which opens in the viewer. Once it has loaded as one the
 * viewer shows, it takes focus too, so the keyboard can open it.
 */
export function ViewableImage({ onLoad, ...props }: ComponentProps<"img">) {
  const inLink = useContext(InLink)
  const [openable, setOpenable] = useState(false)
  return (
    <img
      {...props}
      data-viewable=""
      tabIndex={openable && !inLink ? 0 : undefined}
      onLoad={(event) => {
        onLoad?.(event)
        setOpenable(viewableImage(event.currentTarget) !== null)
      }}
    />
  )
}

const MermaidRenderer = lazy(() =>
  import("../editor/worktable-mermaid-renderer").then((module) => ({
    default: module.WorktableMermaidRenderer,
  }))
)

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

function Diagram({ source }: { source: string }) {
  const { resolvedTheme } = useTheme()
  return (
    <Suspense
      fallback={<div className="min-h-24 animate-pulse rounded-lg bg-muted" />}
    >
      <MermaidRenderer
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
    </Suspense>
  )
}
export const MarkdownPre: NonNullable<Components["pre"]> = ({
  node,
  children,
  ...props
}) => {
  void node
  const child = Array.isArray(children) ? children[0] : children
  const childProps = isValidElement<{
    className?: string
    children?: ReactNode
  }>(child)
    ? child.props
    : undefined
  const language = childProps?.className?.match(
    /(?:^|\s)language-(mermaid|mmd)(?:\s|$)/i
  )
  if (language) {
    const source = String(childProps?.children ?? "").replace(/\n$/, "")
    return <Diagram source={source} />
  }
  void props
  const code = childProps?.className?.match(/(?:^|\s)language-([\w+#.-]+)/)
  return <CodeBlock language={code?.[1]}>{children}</CodeBlock>
}
