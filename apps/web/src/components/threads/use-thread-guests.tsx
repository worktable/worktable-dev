import { lazy, Suspense, useCallback, useState, type ReactNode } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Button } from "@worktable/ui/components/button"
import { toast } from "@worktable/ui/components/sonner"
import type {
  GuestInvitation,
  GuestPanel,
  ThreadLocation,
  ThreadReadResult,
} from "@worktable/types"
import { threadBase } from "@/lib/threads-api"
import { fetchJSON } from "@/lib/http"

const guestUI = {
  Dialog: lazy(() => import("./thread-share-dialog")),
  Row: lazy(() => import("./thread-guest-row")),
}
export type GuestAction = (
  op: string,
  inv?: GuestInvitation,
  fields?: Record<string, unknown>
) => Promise<GuestPanel | undefined>

export function useThreadGuests(
  location: ThreadLocation,
  threadId: string | undefined,
  read?: ThreadReadResult
) {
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
      if (
        op !== "file" &&
        op !== "preview" &&
        op !== "view" &&
        op !== "choices"
      ) {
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
  const rows: { at: number; id: string; node: ReactNode }[] = []
  let pending = 0
  const invitations = panel.data?.invitations ?? []
  const active = invitations.filter((i) => !i.ended && !i.paused)
  const replies = new Set<string>()
  for (const inv of invitations) {
    const live = active.includes(inv)
    if (live && inv.waiting) pending++
    rows.push({
      id: inv.id,
      at: inv.createdAt,
      node: (
        <Suspense>
          <guestUI.Row inv={inv} act={act} />
        </Suspense>
      ),
    })
    for (const post of inv.posts) {
      if (live && post.request && !post.decision) pending++
      const state =
        post.forwarded && !post.reply
          ? read?.activities.find(
              (a) =>
                a.messageId === post.forwarded && a.identityId === post.request
            )?.state
          : undefined
      const status =
        state === "working" || state === "receiving"
          ? "Working…"
          : state === "failed"
            ? "Couldn’t get a reply"
            : post.status
      rows.push({
        id: inv.id + post.id,
        at: post.at,
        node: (
          <Suspense>
            <guestUI.Row
              inv={inv}
              act={act}
              post={status === post.status ? post : { ...post, status }}
            />
          </Suspense>
        ),
      })
      if (post.reply && !replies.has(post.reply.id)) {
        replies.add(post.reply.id)
        const answer = read?.thread.messages.find(
          (m) => m.id === post.reply?.id
        )
        if (live && !post.reply.decision) pending++
        if (answer)
          rows.push({
            id: inv.id + answer.id,
            at: Date.parse(answer.createdAt),
            node: (
              <Suspense>
                <guestUI.Row inv={inv} act={act} post={post} answer={answer} />
              </Suspense>
            ),
          })
      }
    }
  }
  rows.sort((a, b) => a.at - b.at)
  return {
    show,
    rows,
    header: (
      <>
        {active.length > 0 && (
          <div className="mx-auto flex w-full max-w-3xl items-center gap-2 px-4 py-1 text-xs text-muted-foreground">
            <span className="min-w-0 flex-1 truncate">
              {active.map((i) => i.name ?? "Invited guest").join(", ")} ·{" "}
              {active.length === 1 ? "Guest" : "Guests"}
            </span>
            {pending > 0 && (
              <Button
                size="xs"
                variant="secondary"
                onClick={() =>
                  document
                    .querySelector("[data-guest-review]")
                    ?.scrollIntoView({ block: "center" })
                }
              >
                {pending} to review
              </Button>
            )}
            <Button size="xs" variant="ghost" onClick={() => show()}>
              Manage access
            </Button>
          </div>
        )}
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
