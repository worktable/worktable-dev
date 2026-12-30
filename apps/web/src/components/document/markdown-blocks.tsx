import { isSvgLanguage } from "@worktable/types/markdown"
import { Suspense, isValidElement, lazy, type ReactNode } from "react"
import { CodeBlock } from "./code-block"
import { SvgBlock } from "./svg-block"
import "@/styles/document-controls.css"

const Diagram = lazy(() => import("./markdown-diagram"))

/** A Markdown code block: a drawing for Mermaid and SVG, otherwise code. */
export function MarkdownPre({ children }: { children?: ReactNode }) {
  const child = Array.isArray(children) ? children[0] : children
  const childProps = isValidElement<{
    className?: string
    children?: ReactNode
  }>(child)
    ? child.props
    : undefined
  const code = childProps?.className?.match(/(?:^|\s)language-([\w+#.-]+)/)
  const source = String(childProps?.children ?? "").replace(/\n$/, "")
  if (isSvgLanguage(code?.[1])) return <SvgBlock source={source} />
  if (/^(?:mermaid|mmd)$/i.test(code?.[1] ?? "")) {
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
  return <CodeBlock language={code?.[1]}>{children}</CodeBlock>
}
