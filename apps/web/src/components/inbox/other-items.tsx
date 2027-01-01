import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Suspense, lazy, useRef, useState, useSyncExternalStore } from "react"
import {
  VISITOR_COMMENT_MAX_LENGTH,
  type AccessLevel,
  type GuestPanel,
  type PendingItem,
  type ThreadLocation,
} from "@worktable/types"
import { Button } from "@worktable/ui/components/button"
import { toast } from "@worktable/ui/components/sonner"
import { Composer } from "@/components/composer"
import { LEVELS } from "@/lib/access-levels"
import { Asks, Context, ItemFrame } from "@/components/inbox/item-frame"
import { Choice } from "@/components/inbox/question-card"
import type { GuestAction } from "@/components/threads/use-thread-guests"
import { dropPending, pendingKey } from "@/lib/activity"
import { closedHere, holdSend } from "@/lib/held-send"
import { HttpError, fetchJSON } from "@/lib/http"
import { useChangeSharing } from "@/lib/space-sharing"
import { itemWords } from "@/lib/inbox-words"
import { useActorName } from "@/lib/queries"
import { updateShareLink } from "@/lib/share-link-management-api"
import { settleFailedThreadAsk } from "@/lib/thread-chat-api"
import { threadBase } from "@/lib/threads-api"
import { visitorCommentsQueryKey } from "@/lib/visitor-comment-events"
import {
  finishVisitorComment,
  getVisitorComments,
  replyToVisitor,
} from "@/lib/visitor-comments-api"

/** The item of one kind, also where two kinds share a shape. */
type Kind<K extends PendingItem["kind"], I = PendingItem> = I extends {
  kind: PendingItem["kind"]
}
  ? K extends I["kind"]
    ? I
    : never
  : never

const GuestRow = lazy(() => import("@/components/threads/thread-guest-row"))
const locationOf = (item: { spaceId: string | null }): ThreadLocation =>
  item.spaceId
    ? { kind: "space", spaceId: item.spaceId }
    : { kind: "worktable" }

/** Closes an item with one tap: held for Undo, then sent. */
function useClose(item: PendingItem, onUndone: () => void) {
  const queryClient = useQueryClient()
  const closes = [pendingKey(item)]
  return (said: string, send: () => Promise<unknown>) =>
    holdSend({
      closes,
      undone: onUndone,
      said,
      send: async () => {
        try {
          await send()
        } catch (error) {
          // Settled somewhere else since: it is closed all the same.
          if (!(error instanceof HttpError && error.status === 404)) throw error
        }
        await dropPending(queryClient, closes)
      },
    })
}

/** A message of the reader's that its agent never finished. */
export function Undelivered({
  item,
  onUndone,
}: {
  item: Kind<"deliveryFailed">
  onUndone: () => void
}) {
  const close = useClose(item, onUndone)
  const settle = (action: "retry" | "withdraw") => () =>
    settleFailedThreadAsk(
      locationOf(item),
      item.threadId,
      item.messageId!,
      item.identityId!,
      action
    )
  const { title } = itemWords(item, (actor) => actor.name ?? "")
  return (
    <ItemFrame
      item={item}
      aside={{
        label: "Dismiss",
        run: () => close("Dismissed", settle("withdraw")),
      }}
      footer={
        <Button
          size="lg"
          className="w-full"
          onClick={() => close(`Sent to ${item.agentName}`, settle("retry"))}
        >
          Send Again
        </Button>
      }
    >
      <Asks>{title}</Asks>
      {item.unconfirmed && (
        <Context>
          {item.agentName} started on this, then went quiet. Some of it may
          already be done.
        </Context>
      )}
      {item.excerpt && (
        <p className="mt-4 rounded-2xl card-surface p-3.5 text-[0.9375rem] leading-[1.45rem] break-words whitespace-pre-line text-foreground">
          {item.excerpt}
        </p>
      )}
      <div className="h-4" />
    </ItemFrame>
  )
}

/** A member's agent asking to join: choosing its access lets it in. */
export function JoinRequest({
  item,
  onUndone,
}: {
  item: Kind<"agentJoinRequest">
  onUndone: () => void
}) {
  const queryClient = useQueryClient()
  const close = useClose(item, onUndone)
  const path = `/api/agent-connections/${encodeURIComponent(item.agentId)}`
  const settle = async (init: RequestInit, action = "") => {
    await fetchJSON(path + action, { ...init, keepalive: true })
    void queryClient.invalidateQueries({ queryKey: ["agent-connections"] })
  }
  const add = (level: AccessLevel) =>
    close(`Added ${item.agentName}`, () =>
      settle({ method: "POST", body: JSON.stringify({ level }) }, "/approve")
    )
  const { title } = itemWords(item, (actor) => actor.name ?? "")
  return (
    <ItemFrame
      item={item}
      aside={{
        label: "Decline",
        run: () =>
          close(`Declined ${item.agentName}`, () =>
            settle({ method: "DELETE" })
          ),
      }}
    >
      <Asks>{title}</Asks>
      <Context>Choose what it can do.</Context>
      <div className="min-h-5 flex-1 md:flex-none" />
      <div className="flex flex-col gap-2">
        {LEVELS.map((level) => (
          <Choice
            key={level.value}
            label={level.label}
            note={level.detail}
            onChoose={() => add(level.value)}
          />
        ))}
      </div>
    </ItemFrame>
  )
}

/** Someone with a shared Space's link, after the first person used it. */
export function SpaceGuestRequest({
  item,
  onUndone,
}: {
  item: Kind<"spaceGuest">
  onUndone: () => void
}) {
  const changeSharing = useChangeSharing(item.spaceId)
  const close = useClose(item, onUndone)
  const decide = (status: "joined" | "removed") => () =>
    changeSharing({ action: "guest", guestId: item.guestId, status })
  const { title } = itemWords(item, (actor) => actor.name ?? "")
  return (
    <ItemFrame
      item={item}
      aside={{
        label: "Decline",
        run: () =>
          close(
            `Declined ${item.guestName} for ${item.spaceName}`,
            decide("removed")
          ),
      }}
      footer={
        <Button
          size="lg"
          className="w-full"
          onClick={() =>
            close(
              `Added ${item.guestName} to ${item.spaceName}`,
              decide("joined")
            )
          }
        >
          Approve
        </Button>
      }
    >
      <Asks>{title}</Asks>
      {item.guestEmail && <Context>{item.guestEmail}</Context>}
      <Context>
        Once in, they and their agents can see and change everything.
      </Context>
      <div className="h-4" />
    </ItemFrame>
  )
}

/** A shared Space no guest has been in for a month. Asked once. */
export function SpaceQuiet({
  item,
  onUndone,
}: {
  item: Kind<"spaceQuiet">
  onUndone: () => void
}) {
  const changeSharing = useChangeSharing(item.spaceId)
  const close = useClose(item, onUndone)
  const { title } = itemWords(item, (actor) => actor.name ?? "")
  return (
    <ItemFrame
      item={item}
      aside={{
        label: "Stop Sharing",
        run: () =>
          close(`Stopped sharing ${item.spaceName}`, () =>
            changeSharing({ action: "stop" })
          ),
      }}
      footer={
        <Button
          size="lg"
          className="w-full"
          onClick={() =>
            close(`Still sharing ${item.spaceName}`, () =>
              changeSharing({ action: "keep" })
            )
          }
        >
          Keep Sharing
        </Button>
      }
    >
      <Asks>{title}</Asks>
      <Context>No guest has been there for a month.</Context>
    </ItemFrame>
  )
}

/** What an item is about couldn't be read. */
function Unread({ what, retry }: { what: string; retry: () => void }) {
  return (
    <>
      <Context>Couldn’t load {what}.</Context>
      <Button variant="outline" className="mt-4 self-start" onClick={retry}>
        Try Again
      </Button>
    </>
  )
}

/** Unsent replies, kept while the app is open: Undo and Back find them. */
const replies = new Map<string, string>()

/** What visitors wrote on a link, one at a time. */
export function VisitorComments({
  item,
  onUndone,
}: {
  item: Kind<"visitorComments">
  onUndone: () => void
}) {
  const queryClient = useQueryClient()
  const closed = useSyncExternalStore(closedHere.subscribe, closedHere.get)
  const queryKey = visitorCommentsQueryKey(item.spaceId, item.documentId)
  const list = useQuery({
    queryKey,
    queryFn: () => getVisitorComments(item.spaceId, item.documentId),
  })
  // The oldest first, as they were asked.
  const waiting = (list.data?.comments ?? [])
    .filter(
      (comment) =>
        comment.linkId === item.linkId &&
        comment.status === "new" &&
        comment.body &&
        !closed.has(comment.id)
    )
    .reverse()
  const comment = waiting[0]
  const [, redraw] = useState(0)
  const box = useRef<HTMLTextAreaElement>(null)
  if (list.isError && !list.data)
    return (
      <ItemFrame item={item}>
        <Unread what="these comments" retry={() => void list.refetch()} />
      </ItemFrame>
    )
  if (!comment) return <ItemFrame item={item}></ItemFrame>
  const name = comment.visitorName ?? "Visitor"
  const close = (said: string, send: () => Promise<unknown>) => {
    // The last one takes the item with it.
    const closes = [
      comment.id,
      ...(waiting.length > 1 ? [] : [pendingKey(item)]),
    ]
    holdSend({
      closes,
      said,
      undone: onUndone,
      send: async () => {
        try {
          await send()
        } catch (error) {
          if (!(error instanceof HttpError && error.status === 404)) throw error
        }
        replies.delete(comment.id)
        await queryClient.invalidateQueries({ queryKey, exact: true })
        await dropPending(queryClient, closes)
      },
    })
  }
  return (
    <ItemFrame
      item={item}
      aside={{
        label: "Done",
        run: () =>
          close("Done", () =>
            finishVisitorComment(item.spaceId, comment.id, false)
          ),
      }}
      footer={
        <Composer
          ref={box}
          layout="chat"
          placement="inline"
          value={replies.get(comment.id) ?? ""}
          onChange={(text) => {
            replies.set(comment.id, text)
            redraw((count) => count + 1)
          }}
          onSubmit={() => {
            const body = replies.get(comment.id)?.trim()
            if (body)
              close(`Sent to ${name}`, () =>
                replyToVisitor(item.spaceId, comment.id, body)
              )
          }}
          pending={false}
          maxLength={VISITOR_COMMENT_MAX_LENGTH}
          placeholder={`Reply to ${name}`}
          label="Write a reply"
          sendLabel="Send reply"
        />
      }
    >
      <div
        key={comment.id}
        className="animate-in duration-200 fade-in-0 slide-in-from-right-6 motion-reduce:animate-none"
      >
        <p className="mt-5 flex items-baseline gap-2 text-[0.8125rem] text-muted-foreground">
          <span className="font-semibold text-foreground">{name}</span>
          {waiting.length > 1 && (
            <span>{waiting.length - 1} more after this</span>
          )}
        </p>
        <p className="mt-1 text-[1.0625rem] leading-[1.65rem] break-words whitespace-pre-line text-foreground">
          {comment.body}
        </p>
      </div>
      <div className="h-4" />
    </ItemFrame>
  )
}

/** A link that stopped taking comments after a burst of them. */
export function PausedComments({
  item,
  onUndone,
}: {
  item: Kind<"visitorCommentsPaused">
  onUndone: () => void
}) {
  const close = useClose(item, onUndone)
  const accept = (acceptComments: boolean) => () =>
    updateShareLink(item.linkId, { comments: { acceptComments } })
  return (
    <ItemFrame item={item}>
      <Asks>Take comments again?</Asks>
      <Context>
        Many came at once on this link, so Worktable paused new ones.
      </Context>
      <div className="min-h-5 flex-1 md:flex-none" />
      <div className="flex flex-col gap-2">
        <Choice
          label="Take Comments"
          note="People with the link can comment again"
          onChoose={() => close("Taking comments", accept(true))}
        />
        <Choice
          label="Keep Them Off"
          note="The link still opens"
          onChoose={() => close("Comments off", accept(false))}
        />
      </div>
    </ItemFrame>
  )
}

/** What a guest in a shared thread waits to have let through. */
export function GuestReviews({ item }: { item: Kind<"threadRequest"> }) {
  const nameOf = useActorName()
  const queryClient = useQueryClient()
  const queryKey = ["thread-guests", item.threadId]
  const files = `${threadBase(locationOf(item))}/${item.threadId}`
  const request = (body: object) =>
    fetchJSON<GuestPanel>(`${files}/guests`, {
      method: "POST",
      body: JSON.stringify(body),
    })
  const panel = useQuery({ queryKey, queryFn: () => request({ op: "list" }) })
  const act: GuestAction = async (op, inv, fields) => {
    try {
      const result = await request({
        op,
        id: inv?.id,
        version: inv?.version,
        ...fields,
      })
      queryClient.setQueryData(queryKey, result)
      await dropPending(queryClient, [])
      return result
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Couldn’t update sharing."
      )
      void panel.refetch()
    }
  }
  const live = (panel.data?.invitations ?? []).filter(
    (inv) => !inv.ended && !inv.paused
  )
  return (
    <ItemFrame item={item}>
      <Asks>{itemWords(item, nameOf).title}</Asks>
      {panel.isError && !panel.data && (
        <Unread what="this reply" retry={() => void panel.refetch()} />
      )}
      <Suspense>
        {live.flatMap((inv) => [
          ...(inv.waiting || inv.asking !== undefined
            ? [<GuestRow key={inv.id} files={files} act={act} inv={inv} />]
            : []),
          ...inv.posts
            .filter((post) => post.request && !post.decision)
            .map((post) => (
              <GuestRow
                key={post.id}
                files={files}
                act={act}
                inv={inv}
                post={post}
              />
            )),
        ])}
      </Suspense>
    </ItemFrame>
  )
}
