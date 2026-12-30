import { cn } from "@worktable/ui/lib/utils"
import { LockKeyhole } from "lucide-react"
import { lazy, Suspense, useCallback, useState, type ReactNode } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { PrivateComposer, type GuestReply } from "./thread-private-composer"
import { toast } from "@worktable/ui/components/sonner"
import type {
  GuestInvitation,
  GuestPanel,
  GuestQuestion,
  ThreadLocation,
  ThreadReadResult,
} from "@worktable/types"
import { threadBase } from "@/lib/threads-api"
import { fetchJSON } from "@/lib/http"

const guestUI = {
  Dialog: lazy(() => import("./thread-share-dialog")),
  Answer: lazy(async () => ({
    default: (await import("./thread-guest-row")).ShareAnswer,
  })),
  Row: lazy(() => import("./thread-guest-row")),
}
export type GuestAction = (
  op: string,
  inv?: GuestInvitation,
  fields?: Record<string, unknown>
) => Promise<GuestPanel | undefined>

export interface GuestTimelineRow {
  at: number
  id: string
  forwarded?: string
  replyTo?: {
    id: string
    own: boolean
    privatePost?: { name: string; body: string }
  }
  render: (delivery?: ReactNode, quote?: ReactNode) => ReactNode
}
export interface GuestAnswer {
  footer: ReactNode
  replyTo: string
  onReply?: () => void
}

/** "Ana", "Ana and Pat", "Ana and 2 guests"; nothing with no guests. Someone
 *  invited twice is named once. */
function guestNames(invitations: GuestInvitation[]): string | undefined {
  const names = [...new Set(invitations.flatMap((inv) => inv.name ?? []))]
  const unnamed = invitations.filter((inv) => !inv.name).length
  if (unnamed) names.push(unnamed === 1 ? "a guest" : unnamed + " guests")
  const last = names.pop()
  return names.length ? names.join(", ") + " and " + last : last
}

export function useThreadGuests(
  location: ThreadLocation,
  threadId: string | undefined,
  read?: ThreadReadResult
) {
  const [reply, setReply] = useState<GuestReply>()
  const [selection, setSelection] = useState<string>()
  const [open, setOpen] = useState(false)
  const [created, setCreated] = useState(false)
  const queryClient = useQueryClient()
  const key = ["thread-guests", threadId]
  const request = (body: object) =>
    fetchJSON<GuestPanel>(threadBase(location) + "/" + threadId + "/guests", {
      method: "POST",
      body: JSON.stringify(body),
    })
  const panel = useQuery({
    queryKey: key,
    queryFn: () => request({ op: "list" }),
    enabled: !!threadId && (open || created || !!read?.hasGuests),
    retry: false,
  })
  const act: GuestAction = async (op, inv, fields) => {
    try {
      const result = await request({
        op,
        id: inv?.id,
        version: inv?.version,
        ...fields,
      })
      if (op !== "preview" && op !== "view" && op !== "choices") {
        await queryClient.cancelQueries({ queryKey: key })
        const { link, ...safe } = result
        queryClient.setQueryData(key, safe)
        if (link) setCreated(true)
      }
      return result
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn’t update sharing.")
      void panel.refetch()
    }
  }
  const show = useCallback((text?: string) => {
    setSelection(text)
    setOpen(true)
  }, [])
  const rows: GuestTimelineRow[] = []
  const footers = new Map<string, GuestAnswer>()
  const pending: string[] = []
  const replyProps = (inv: GuestInvitation, id: string, reviewId?: string) => ({
    replying: reply?.invId === inv.id && reply.target === id,
    onReply:
      reply || !inv.name
        ? undefined
        : () =>
            setReply({
              invId: inv.id,
              name: inv.name ?? "Guest",
              target: id,
              reviewId,
            }),
  })
  const files = threadBase(location) + "/" + threadId
  const invitations = panel.data?.invitations ?? []
  const active = invitations.filter((i) => !i.ended && !i.paused)
  for (const message of read?.thread.messages ?? []) {
    if (read?.thread.guestAudience?.[message.id] !== "private") continue
    footers.set(message.id, {
      replyTo: "",
      footer: (
        <span
          className={cn(
            "mt-1 flex items-center gap-1 text-xs text-muted-foreground",
            message.authorMemberId === read?.viewerMemberId && "justify-end"
          )}
          title="Hidden from guests"
        >
          <LockKeyhole className="size-3" />
          Private
        </span>
      ),
    })
  }
  for (const inv of invitations) {
    const live = active.includes(inv)
    if (live && (inv.waiting || inv.asking !== undefined)) pending.push("guest_" + inv.id)
    rows.push({
      id: inv.id,
      at: inv.createdAt,
      render: () => (
        <Suspense>
          <guestUI.Row
            files={files}
            inv={inv}
            act={act}
            {...replyProps(inv, inv.id)}
          />
        </Suspense>
      ),
    })
    const privatePosts = new Map(inv.posts.map((post) => [post.id, post]))
    const activity = (post: GuestQuestion) =>
      post.forwarded && !post.reply
        ? read?.activities.find(
            (a) =>
              a.messageId === post.forwarded && a.identityId === post.request
          )
        : undefined
    // Said once, on the newest message that waits for it.
    const waits = [...inv.posts]
      .reverse()
      .find((post) => activity(post)?.error?.code === "GUEST_MESSAGE_WAITS")
    for (const post of inv.posts) {
      const target = post.inReplyTo
        ? privatePosts.get(post.inReplyTo)
        : undefined
      const waiting = live && post.request && !post.decision
      if (waiting) pending.push("guest_" + post.id)
      const state = activity(post)?.state
      const status = state === "failed" ? "Couldn’t get a reply" : post.status
      // An owner's shared question already has an ordinary thread row.
      if (post.kind !== "person" || !post.forwarded)
        rows.push({
          id: inv.id + post.id,
          at: post.at,
          forwarded: post.forwarded,
          replyTo: post.inReplyTo
            ? {
                id: post.inReplyTo,
                own: post.kind === "person",
                privatePost: target
                  ? {
                      name: target.name,
                      body: target.body || target.files[0]?.name || "",
                    }
                  : post.inReplyTo === inv.id
                    ? { name: "You", body: inv.note }
                    : undefined,
              }
            : undefined,
          render: (delivery, quote) => (
            <Suspense>
              <guestUI.Row
                files={files}
                inv={inv}
                act={act}
                blocked={
                  post === waits
                    ? `Update ${post.agent}’s Worktable plugin so it can read messages from guests.`
                    : undefined
                }
                delivery={delivery}
                quote={quote}
                {...replyProps(inv, post.id, waiting ? post.id : undefined)}
                post={status === post.status ? post : { ...post, status }}
              />
            </Suspense>
          ),
        })
      const answer = post.reply
      if (!answer || footers.has(answer.id)) continue
      if (post.review === "off" && answer.decision === "released") continue
      if (!live || inv.waiting || !inv.name) continue
      const { replying, onReply } = replyProps(inv, answer.id)
      footers.set(answer.id, {
        footer: (
          <Suspense>
            <guestUI.Answer
              inv={inv}
              act={act}
              answer={answer}
              replying={replying}
            />
          </Suspense>
        ),
        onReply: answer.decision === "released" ? undefined : onReply,
        replyTo: inv.name,
      })
    }
  }
  // Messages in the thread that some guests haven't been shown.
  const unseen = new Map<string, GuestInvitation[]>()
  for (const inv of active)
    for (const { id } of inv.held)
      if (!footers.has(id)) unseen.set(id, [...(unseen.get(id) ?? []), inv])
  for (const [id, by] of unseen)
    footers.set(id, {
      replyTo: "",
      footer: (
        <Suspense>
          <div className="flex flex-wrap justify-end">
            {by.map((inv) => (
              <guestUI.Answer
                key={inv.id}
                inv={inv}
                act={act}
                answer={inv.held.find((m) => m.id === id)!}
              />
            ))}
          </div>
        </Suspense>
      ),
    })
  rows.sort((a, b) => a.at - b.at)
  return {
    show,
    rows,
    footers,
    nextReview: pending[0],
    /** Who sees what is said here from now on, besides the thread. */
    audience: guestNames(active),
    loading: !!read?.hasGuests && !panel.data,
    retry:
      read?.hasGuests && !panel.data && panel.isError
        ? () => void panel.refetch()
        : undefined,
    privateComposer: reply && (
      <PrivateComposer
        reply={reply}
        inv={invitations.find((i) => i.id === reply.invId)}
        act={act}
        close={() => setReply(undefined)}
      />
    ),
    header: (
      <>
        {open && (
          <Suspense>
            <guestUI.Dialog
              panel={panel.data}
              failed={panel.isError}
              act={act}
              selection={selection}
              close={() => setOpen(false)}
            />
          </Suspense>
        )}
      </>
    ),
  }
}
