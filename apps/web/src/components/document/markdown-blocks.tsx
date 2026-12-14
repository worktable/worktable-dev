import { Suspense, isValidElement, lazy, type ReactNode } from "react"
import { CodeBlock } from "./code-block"
import "@/styles/document-controls.css"

const Diagram = lazy(() => import("./markdown-diagram"))

/** A Markdown code block: a diagram for Mermaid, otherwise code. */
export function MarkdownPre({ children }: { children?: ReactNode }) {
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
    return (
      <Suspense
        fallback={
          <div className="min-h-24 animate-pulse rounded-lg bg-muted" />
        }
      >
        <Diagram source={source} />
      </Suspense>
    )
  }
  const code = childProps?.className?.match(/(?:^|\s)language-([\w+#.-]+)/)
  return <CodeBlock language={code?.[1]}>{children}</CodeBlock>
}
