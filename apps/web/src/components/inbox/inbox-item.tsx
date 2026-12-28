import { Link } from "@tanstack/react-router"
import {
  CircleAlert,
  FileText,
  Library as LibraryIcon,
  ListChecks,
  MessageSquareText,
} from "lucide-react"
import type { ReactNode } from "react"
import type { ActivityActor, PendingItem } from "@worktable/types"
import { COMMENT_HASH_PREFIX } from "@worktable/types/constants"
import { cn } from "@worktable/ui/lib/utils"
import { ThreadLink } from "@/components/home/activity-feed"
import { ActorAvatar } from "@/components/home/home-latest"
import { shortWhen } from "@/lib/activity-format"
import { itemWords } from "@/lib/inbox-words"
import { openSettings } from "@/lib/settings-open"
import { threadExcerpt } from "@/lib/thread-presentation"

export function ItemAvatar({
  item,
  actor,
  className,
}: {
  item: PendingItem
  actor?: ActivityActor
  className?: string
}) {
  if (actor)
    return (
      <ActorAvatar
        actor={actor}
        className={cn("size-9 shrink-0 text-xs", className)}
      />
    )
  const Icon =
    item.kind === "deliveryFailed"
      ? CircleAlert
      : item.kind === "skillProposal"
        ? LibraryIcon
        : MessageSquareText
  return (
    <span
      className={cn(
        "flex size-9 shrink-0 items-center justify-center rounded-full bg-surface-tint",
        item.kind === "deliveryFailed"
          ? "text-destructive"
          : "text-muted-foreground",
        className
      )}
    >
      <Icon className="size-4" />
    </span>
  )
}

/** A row's insides: who and where, then what they ask. */
export function ItemSummary({
  item,
  nameOf,
}: {
  item: PendingItem
  nameOf: (actor: ActivityActor) => string
}) {
  const words = itemWords(item, nameOf)
  const set = item.kind === "threadRequest" ? item.question : undefined
  const several = set && set.questions.length > 1
  const link = set?.questions[0]!.link
  const Icon = several ? ListChecks : FileText
  return (
    <>
      <ItemAvatar item={item} actor={words.actor} />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-1.5 text-[0.8125rem] leading-[1.125rem] text-muted-foreground">
          <span className="max-w-[60%] shrink-0 truncate font-semibold text-foreground">
            {words.who}
          </span>
          <span className="min-w-0 flex-1 truncate">{words.place}</span>
          <span className="shrink-0">{shortWhen(item.at)}</span>
        </span>
        <span className="mt-0.5 line-clamp-2 text-[0.9375rem] leading-[1.3125rem] font-medium break-words text-foreground">
          {threadExcerpt(words.title, 280)}
        </span>
        {(several || link) && (
          <span className="mt-0.5 flex items-center gap-1.5 text-[0.8125rem] leading-[1.125rem] text-muted-foreground">
            <Icon aria-hidden className="size-3.5 shrink-0" />
            <span className="truncate">
              {several ? `${set.questions.length} questions` : link!.title}
            </span>
          </span>
        )}
      </span>
    </>
  )
}

/** Opens an item where it lives. */
export function ItemLink({
  item,
  className,
  children,
}: {
  item: PendingItem
  className?: string
  children: ReactNode
}) {
  switch (item.kind) {
    // Approved or declined where agents are managed.
    case "agentJoinRequest":
      return (
        <button
          type="button"
          onClick={() => openSettings("agents", item.agentId)}
          className={cn("cursor-pointer text-left", className)}
        >
          {children}
        </button>
      )
    case "skillProposal":
      return (
        <Link
          to="/library/$"
          params={{ _splat: item.entryId }}
          className={className}
        >
          {children}
        </Link>
      )
    case "threadRequest":
    case "deliveryFailed":
      return (
        <ThreadLink
          spaceId={item.spaceId}
          threadId={item.threadId}
          messageId={item.kind === "threadRequest" ? item.messageId : undefined}
          className={className}
        >
          {children}
        </ThreadLink>
      )
    default:
      return (
        <Link
          to="/spaces/$spaceId/documents/$"
          params={{ spaceId: item.spaceId, _splat: item.docPath }}
          hash={
            item.kind === "commentRequest"
              ? `${COMMENT_HASH_PREFIX}${item.annotationId}`
              : "visitors"
          }
          className={className}
        >
          {children}
        </Link>
      )
  }
}
