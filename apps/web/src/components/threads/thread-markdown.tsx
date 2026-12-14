import { ImageViewControl } from "@/components/viewer/image-view-control"
import { threadFileFromHref } from "@worktable/types"
import { FileText } from "lucide-react"
import { threadBase } from "@/lib/threads-api"
import { ThreadAttachment } from "./thread-attachment"
import {
  Children,
  cloneElement,
  createContext,
  isValidElement,
  lazy,
  memo,
  Suspense,
  useState,
  useRef,
  useContext,
  useMemo,
  type ReactElement,
  type ReactNode,
} from "react"
import Markdown, { defaultUrlTransform, type Components } from "react-markdown"
import remarkGfm from "remark-gfm"
import type { ThreadLocation } from "@worktable/types"

import { DocTable } from "@/components/document/doc-table"
import { InLink } from "@/components/document/markdown-link-context"
import {
  MarkdownPre,
  ViewableImage,
} from "@/components/document/markdown-blocks"
import { externalLinkProps, worktableLinkOrigins } from "@/lib/external-links"
import { BASE_URL, fetchJSON } from "@/lib/http"
import { useNavigate } from "@tanstack/react-router"
import { toast } from "@worktable/ui/components/sonner"
import { documentRoute } from "@/lib/document-views"
import { renderThreadLinkHref } from "@/lib/thread-links"
import { threadMentionSegments } from "@/lib/thread-mentions"

interface ThreadMarkdownSettings {
  threadId?: string
  location: ThreadLocation
  mentionNames: string[]
  worktableOrigins: string[]
}

const ThreadMarkdownContext = createContext<ThreadMarkdownSettings>({
  location: { kind: "worktable" },
  mentionNames: [],
  worktableOrigins: [],
})

/**
 * What a message's Markdown depends on besides its text: links resolve
 * against the thread's location and mentions of these names are highlighted.
 * Parsed messages are cached without them, so a change here re-renders the
 * links and paragraphs without parsing again.
 */
export function ThreadMarkdownProvider({
  threadId,
  location,
  mentionNames,
  children,
}: {
  threadId?: string
  location: ThreadLocation
  mentionNames: string[]
  children: ReactNode
}) {
  const worktableOrigins = useMemo(() => {
    if (typeof window === "undefined") return []
    return worktableLinkOrigins(window.location.origin, BASE_URL)
  }, [])
  const settings = useMemo(
    () => ({ threadId, location, mentionNames, worktableOrigins }),
    [threadId, location, mentionNames, worktableOrigins]
  )
  return (
    <ThreadMarkdownContext.Provider value={settings}>
      {children}
    </ThreadMarkdownContext.Provider>
  )
}

function ThreadDocLink({
  path,
  children,
}: {
  path: string
  children: ReactNode
}) {
  const navigate = useNavigate()
  return (
    <a
      className="inline-flex max-w-full items-center gap-1 rounded-md bg-surface-inset px-1 align-middle"
      href={BASE_URL + path}
      onClick={async (event) => {
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        )
          return
        event.preventDefault()
        const link = event.currentTarget
        try {
          const doc = await fetchJSON<{ spaceId: string; path: string }>(
            path + "&format=json"
          )
          if (link.isConnected)
            await navigate(documentRoute(doc.spaceId, doc.path))
        } catch {
          if (link.isConnected)
            toast.error(
              "Couldn’t open this Doc. It may have been removed or you may no longer have access."
            )
        }
      }}
    >
      <FileText className="size-3.5 shrink-0" />
      <span className="truncate">{children}</span>
    </a>
  )
}

const ContentViewer = lazy(() => import("@/components/viewer/content-viewer"))

// A thread has no wider reading pane. Expand its tables over the thread.
function ThreadTable({ children }: { children?: ReactNode }) {
  const [open, setOpen] = useState(false)
  const frameRef = useRef<HTMLDivElement>(null)
  return (
    <>
      <DocTable onExpand={() => setOpen(true)}>{children}</DocTable>
      {open && (
        <Suspense fallback={null}>
          <ContentViewer fallbackTitle="Table" onOpenChange={setOpen}>
            <div
              ref={frameRef}
              className="worktable-markdown typeset-thread min-h-0 overflow-auto p-4"
            >
              <ImageViewControl frameRef={frameRef} openOnClick />
              <table>{children}</table>
            </div>
          </ContentViewer>
        </Suspense>
      )}
    </>
  )
}

const remarkPlugins = [remarkGfm]

const components: Components = {
  p: function ThreadParagraph({ node, children, ...props }) {
    void node
    const { mentionNames } = useContext(ThreadMarkdownContext)
    return (
      <p {...props}>{highlightThreadMentionChildren(children, mentionNames)}</p>
    )
  },
  li: function ThreadListItem({ node, children, ...props }) {
    void node
    const { mentionNames } = useContext(ThreadMarkdownContext)
    return (
      <li {...props}>
        {highlightThreadMentionChildren(children, mentionNames)}
      </li>
    )
  },
  a: function ThreadLink({ node, href = "", children, ...props }) {
    void node
    const { threadId, location, worktableOrigins } = useContext(
      ThreadMarkdownContext
    )
    const file = threadFileFromHref(href)
    if (file && threadId)
      return (
        <ThreadAttachment
          file={file}
          path={
            threadBase(location) +
            "/" +
            encodeURIComponent(threadId) +
            "/files/" +
            file.id
          }
        />
      )
    const doc = href.match(
      /^\/spaces\/([a-zA-Z0-9_-]+)\/documents\/[^?]+\?wtRef=([a-zA-Z0-9_-]+)$/
    )
    if (doc)
      return (
        <ThreadDocLink
          path={`/api/spaces/${doc[1]}/documents/reference?id=${doc[2]}`}
        >
          {children}
        </ThreadDocLink>
      )
    const renderedHref = renderThreadLinkHref(location, href, worktableOrigins)
    return renderedHref ? (
      <a
        {...props}
        href={renderedHref}
        {...externalLinkProps(renderedHref, worktableOrigins)}
      >
        <InLink value>{children}</InLink>
      </a>
    ) : (
      <span title="This Space-relative link has no Worktable location">
        {children}
      </span>
    )
  },
  pre: MarkdownPre,
  img: ({ src, alt, title }) => (
    <ViewableImage loading="lazy" src={src} alt={alt} title={title} />
  ),
  table: ThreadTable,
}

/** Parsed messages, most recently used last. */
const parsedMessages = new Map<
  string,
  { body: string; element: ReactElement }
>()
const PARSED_MESSAGE_LIMIT = 500

/**
 * A message's Markdown as React elements, parsed once per message text:
 * reopening a thread, or rendering a row again, reuses the result.
 */
function parseThreadMarkdown(messageId: string, body: string): ReactElement {
  const cached = parsedMessages.get(messageId)
  if (cached) parsedMessages.delete(messageId)
  if (cached?.body === body) {
    parsedMessages.set(messageId, cached)
    return cached.element
  }
  // Markdown is react-markdown's synchronous renderer; it uses no hooks, so
  // calling it returns the elements it would render.
  const element = Markdown({
    children: body,
    remarkPlugins,
    urlTransform: defaultUrlTransform,
    components,
  })
  parsedMessages.set(messageId, { body, element })
  if (parsedMessages.size > PARSED_MESSAGE_LIMIT) {
    parsedMessages.delete(parsedMessages.keys().next().value!)
  }
  return element
}

export const ThreadMarkdown = memo(function ThreadMarkdown({
  messageId,
  body,
}: {
  messageId: string
  body: string
}) {
  return (
    <div className="typeset typeset-thread">
      {parseThreadMarkdown(messageId, body)}
    </div>
  )
})

function highlightThreadMentionChildren(
  children: ReactNode,
  names: string[]
): ReactNode {
  return Children.map(children, (child) => {
    if (typeof child === "string") {
      return threadMentionSegments(child, names).map((segment, index) => (
        <span
          key={`${index}:${segment.text}`}
          className={
            segment.mention
              ? "rounded-sm bg-primary/10 px-0.5 text-primary-text"
              : undefined
          }
        >
          {segment.text}
        </span>
      ))
    }
    if (!isValidElement<{ children?: ReactNode }>(child)) return child
    if (
      typeof child.type === "string" &&
      (child.type === "a" || child.type === "code" || child.type === "pre")
    ) {
      return child
    }
    if (child.type === components.a) return child
    if (child.props.children === undefined) return child
    return cloneElement(
      child,
      undefined,
      highlightThreadMentionChildren(child.props.children, names)
    )
  })
}
