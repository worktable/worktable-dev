import { useJumpToMessage } from "@/lib/message-openings"
import { threadFileFromHref, threadDocFromHref } from "@worktable/types"
import { CornerUpLeft, FileText } from "lucide-react"
import { threadBase } from "@/lib/threads-api"
import { ThreadAttachment } from "./thread-attachment"
import {
  Children,
  cloneElement,
  createContext,
  isValidElement,
  memo,
  useContext,
  useMemo,
  type ReactElement,
  type ReactNode,
} from "react"
import Markdown, { defaultUrlTransform, type Components } from "react-markdown"
import remarkGfm from "remark-gfm"
import type { ThreadLocation } from "@worktable/types"

import { InLink } from "@/components/document/markdown-link-context"
import { useThreadBlocks } from "@/lib/thread-blocks"
import { ThreadImage } from "./thread-image"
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

export function ThreadDocLink({
  doc,
  children,
}: {
  doc: { spaceId: string; documentId: string }
  children: ReactNode
}) {
  const path = `/api/spaces/${doc.spaceId}/documents/reference?id=${doc.documentId}`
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

const messageHref = /^#msg_[A-Za-z0-9_-]{12,}$/

function SourceMessageLink({
  id,
  children,
}: {
  id: string
  children: ReactNode
}) {
  const jump = useJumpToMessage()
  return (
    <button
      type="button"
      className="thread-source-link inline-flex max-w-full items-center gap-1.5 text-start align-middle font-medium text-primary-text not-italic hover:underline"
      title="Go to original message"
      onClick={() => jump(id)}
    >
      <CornerUpLeft className="size-3.5 shrink-0" aria-hidden="true" />
      <span className="min-w-0 wrap-anywhere">{children}</span>
    </button>
  )
}

const remarkPlugins = [remarkGfm]

const components: Components = {
  blockquote: function ThreadQuote({ node, ...props }) {
    // commentMarkdown puts the author link alone on the first line. Markdown
    // folds that newline into the paragraph, so keep the attribution distinct.
    const first = node?.children.find((child) => child.type === "element")
    const [link, passage] = first?.tagName === "p" ? first.children : []
    const comment =
      link?.type === "element" &&
      link.tagName === "a" &&
      messageHref.test(String(link.properties.href)) &&
      (!passage || (passage.type === "text" && passage.value.startsWith("\n")))
    return (
      <blockquote
        {...props}
        className={comment ? "quoted thread-comment-quote leading-5" : undefined}
      />
    )
  },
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
    if (messageHref.test(href))
      return (
        <SourceMessageLink id={href.slice(1)}>{children}</SourceMessageLink>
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
    const doc = threadDocFromHref(href)
    if (doc) return <ThreadDocLink doc={doc}>{children}</ThreadDocLink>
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
  // Code and tables draw plain until their blocks are in. A thread read
  // waits for them when it has any (withThreadBlocks), so this shows only
  // for a message that arrives later.
  pre: function ThreadCode({ node, children, ...props }) {
    const blocks = useThreadBlocks()
    void node
    return blocks ? (
      <blocks.MarkdownPre>{children}</blocks.MarkdownPre>
    ) : (
      <pre {...props}>{children}</pre>
    )
  },
  img: ({ src, alt, title }) => (
    <ThreadImage loading="lazy" src={src} alt={alt} title={title} />
  ),
  table: function ThreadTableBlock({ node, children, ...props }) {
    void node
    const blocks = useThreadBlocks()
    return blocks ? (
      <blocks.ThreadTable>{children}</blocks.ThreadTable>
    ) : (
      <table {...props}>{children}</table>
    )
  },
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
    <div data-thread-body={messageId} className="typeset typeset-thread">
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
