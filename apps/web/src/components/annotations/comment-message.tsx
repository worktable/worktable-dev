import type { ReactNode } from "react"
import type { AnnotationAuthor } from "@worktable/types"
import { cn } from "@worktable/ui/lib/utils"
import { ThreadParticipantAvatar } from "@/components/identity-icons"
import { ThreadMarkdown } from "@/components/threads/thread-markdown"
import { RelativeTime } from "@/lib/time"
import { authorName } from "./comment-author"

/** The person's or agent's avatar, as in a Thread. */
export function CommentAvatar({
  author,
  className,
}: {
  author: AnnotationAuthor
  className?: string
}) {
  return (
    <ThreadParticipantAvatar
      participant={
        author.type === "system"
          ? undefined
          : {
              id: author.id,
              kind: author.type === "agent" ? "agent" : "human",
              name: authorName(author),
            }
      }
      className={cn("size-6 text-[0.625rem]", className)}
    />
  )
}

/**
 * One message on a comment: the comment itself or a reply. People and agents
 * read the same, as in a Thread, and Markdown agents write shows as Markdown.
 */
export function CommentMessage({
  id,
  author,
  body,
  createdAt,
  title,
  passage,
  onSelectPassage,
  children,
}: {
  id: string
  author: AnnotationAuthor
  body: string
  createdAt: string
  title?: string
  /** The quoted passage, between the author and the message. */
  passage?: ReactNode
  onSelectPassage?: () => void
  /** Under the message, such as who it was sent to. */
  children?: ReactNode
}) {
  return (
    <div
      className={cn(
        "min-w-0",
        passage && "grid gap-1.5",
        onSelectPassage &&
          "-mx-2 cursor-pointer rounded-lg px-2 py-1 hover:bg-surface-hover has-[[data-select-passage]:focus-visible]:ring-2 has-[[data-select-passage]:focus-visible]:ring-ring"
      )}
      onClick={onSelectPassage && ((event) => {
        const { target, currentTarget } = event
        if (event.defaultPrevented || !(target instanceof Element) || !currentTarget.contains(target)) return
        // The quote button handles keyboard activation. Links, other actions
        // and selecting the message text keep their own behavior.
        if (target.closest("a, button, input, select, textarea, summary, [role=button], [role=link]")) return
        if (!window.getSelection()?.isCollapsed) return
        onSelectPassage()
      })}
    >
      <div className={cn("flex min-w-0 items-center gap-2", passage ? "min-h-6" : "min-h-7")}>
        <CommentAvatar author={author} />
        <span className="min-w-0 truncate text-sm/6 font-medium text-foreground">
          {authorName(author)}
        </span>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          <RelativeTime iso={createdAt} />
        </span>
      </div>
      {passage && <div className="min-w-0 ps-8">{passage}</div>}
      <div className="min-w-0 ps-8">
        {title && (
          <h3 className="mb-1 text-sm font-medium text-foreground">{title}</h3>
        )}
        <div
          // The panel's size, a step under a Thread's.
          className="[&_.typeset-thread]:[--typeset-leading:1.55] [&_.typeset-thread]:[--typeset-size:0.875rem]"
        >
          <ThreadMarkdown messageId={id} body={body} />
        </div>
        {children}
      </div>
    </div>
  )
}
