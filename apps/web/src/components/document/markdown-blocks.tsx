import {
  Suspense,
  isValidElement,
  lazy,
  useContext,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react"
import type { Components } from "react-markdown"
import { viewableImage } from "@/lib/viewable-images"
import { InLink } from "./markdown-link-context"
import { CodeBlock } from "./code-block"
import "@/styles/document-controls.css"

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

const Diagram = lazy(() => import("./markdown-diagram"))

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
  void props
  const code = childProps?.className?.match(/(?:^|\s)language-([\w+#.-]+)/)
  return <CodeBlock language={code?.[1]}>{children}</CodeBlock>
}
