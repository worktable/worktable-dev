import {
  Check,
  Download,
  FileText,
  LockKeyhole,
  Send,
  TriangleAlert,
  UserRound,
  Users,
} from "lucide-react"
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
  ResponsiveDialogBody,
} from "@worktable/ui/components/responsive-dialog"
import { useMessageReveal } from "./use-message-reveal"
import { GuestMarkdown } from "./guest-markdown"
import { ThreadReplyButton } from "./thread-reply-button"
import {
  ConversationMessage,
  MessageActions,
} from "@worktable/ui/components/conversation"
import { cn } from "@worktable/ui/lib/utils"
import { useEffect, useState, type ReactNode } from "react"
import { Button } from "@worktable/ui/components/button"
import { Checkbox } from "@worktable/ui/components/checkbox"
import type {
  GuestInvitation,
  GuestQuestion,
  ThreadFile,
} from "@worktable/types"
import type { GuestAction } from "./use-thread-guests"

interface Props {
  act: GuestAction
  inv: GuestInvitation
  post?: GuestQuestion
  /** Its agent can't take a guest's message yet, and why. */
  blocked?: string
  delivery?: ReactNode
  quote?: ReactNode
  onReply?: () => void
  replying?: boolean
}

export default function GuestRow({
  act,
  inv,
  post,
  blocked,
  delivery,
  quote,
  onReply,
  replying,
}: Props) {
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [selected, setSelected] = useState<string[]>()
  const [busy, setBusy] = useState(false)
  const { active, rowRef, toggleOnTap } = useMessageReveal()
  const live = !inv.paused && !inv.ended
  const name = inv.name ?? "Guest"
  const own = post?.kind === "person"
  const waiting =
    live && (post ? !!post.request && !post.decision : !!inv.waiting)
  const group =
    waiting && post
      ? inv.posts.filter(
          (p) =>
            p.request === post.request &&
            !p.decision &&
            p.review === post.review
        )
      : []
  const send = async (op: string, ids: string[] = []) => {
    setBusy(true)
    try {
      if (await act(op, inv, { ids })) setSelected(undefined)
    } finally {
      setBusy(false)
    }
  }
  const replyButton = onReply && live && inv.name && !inv.waiting && !own && (
    <ThreadReplyButton
      label={post ? "Reply privately to " + name : "Message " + name}
      onClick={onReply}
      disabled={busy}
    />
  )
  const approval = waiting && post && !replying && (
    <div className="mt-0.5 min-w-0">
      {selected && (
        <div className="grid gap-2 py-2">
          {group.map((p) => (
            <label key={p.id} className="flex items-start gap-2">
              <Checkbox
                checked={selected.includes(p.id)}
                onCheckedChange={(yes) =>
                  setSelected(
                    yes
                      ? [...selected, p.id]
                      : selected.filter((id) => id !== p.id)
                  )
                }
              />
              <span>
                {p.body} {p.files.map((f) => f.name).join(", ")}
              </span>
            </label>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-end gap-1">
        {group.length > 1 && !selected && (
          <Button
            variant="ghost"
            size="xs"
            className="mr-auto"
            disabled={busy}
            onClick={() => setSelected([post.id])}
          >
            Review together
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          className="text-muted-foreground max-sm:h-10"
          disabled={busy}
          onClick={() =>
            selected ? setSelected(undefined) : void send("decline", [post.id])
          }
        >
          {selected ? "Cancel" : "Decline"}
        </Button>
        <Button
          variant="link"
          size="sm"
          className="px-2 max-sm:h-10"
          disabled={busy || selected?.length === 0}
          onClick={() => void send("send", selected ?? [post.id])}
        >
          {selected ? "Approve " + selected.length : "Approve"}
        </Button>
      </div>
    </div>
  )
  const timestamp = post && (
    <time
      className="message-reveal shrink-0 text-xs font-normal text-muted-foreground/75 tabular-nums"
      dateTime={new Date(post.at).toISOString()}
    >
      {new Date(post.at).toLocaleTimeString([], {
        hour: "numeric",
        minute: "2-digit",
      })}
    </time>
  )
  const status =
    post && !own
      ? !post.request || post.decision === "declined"
        ? "Private"
        : waiting
          ? "For " + post.agent
          : post.reply
            ? undefined
            : post.status
      : undefined
  return (
    <section
      ref={(node) => {
        if (!node || !waiting) return
        const target = new URLSearchParams(window.location.search).get(
          "message"
        )
        if (
          target === "guest_" + (post?.id ?? inv.id) &&
          !node.dataset.opened
        ) {
          node.dataset.opened = "yes"
          node.scrollIntoView({ block: "center" })
        }
      }}
      data-guest-post={post?.id ?? inv.id}
      data-guest-review={waiting ? "" : undefined}
      className="mt-4 min-w-0 wrap-anywhere"
    >
      {post ? (
        <ConversationMessage
          own={own}
          ref={rowRef}
          data-active={active || undefined}
          onClick={toggleOnTap}
          actions={
            replyButton && <MessageActions>{replyButton}</MessageActions>
          }
          avatar={
            <span className="grid size-7 place-items-center rounded-full bg-surface-tint text-muted-foreground">
              <UserRound className="size-4" />
            </span>
          }
          author={own ? <span className="sr-only">You</span> : post.name}
          time={
            <>
              {delivery ? (
                <button
                  type="button"
                  className="shrink-0 hover:underline"
                  aria-label={"Message details for " + post.name}
                  onClick={() => setDetailsOpen(true)}
                >
                  {timestamp}
                </button>
              ) : (
                timestamp
              )}
              {status && (
                <span className="flex min-w-0 items-center gap-1 truncate">
                  {status === "Private" ? (
                    <>
                      <LockKeyhole className="size-3" />
                      <span className="sr-only">Private</span>
                    </>
                  ) : (
                    status
                  )}
                </span>
              )}
            </>
          }
          footer={
            own ? (
              <span className="mt-1 flex items-center justify-end gap-1 text-xs text-muted-foreground">
                <LockKeyhole className="size-3" />
                Only {name}
              </span>
            ) : blocked ? (
              <span className="mt-1 flex gap-1.5 text-xs text-muted-foreground">
                <TriangleAlert className="mt-px size-3.5 shrink-0" />
                {blocked}
              </span>
            ) : (
              approval
            )
          }
        >
          {quote}
          {post.body && <GuestMarkdown body={post.body} />}
          {post.files.map((file) => (
            <Attachment key={file.id} inv={inv} act={act} file={file} />
          ))}
        </ConversationMessage>
      ) : (
        <div
          data-slot="message"
          className="relative"
          ref={rowRef}
          data-active={active || undefined}
          onClick={toggleOnTap}
        >
          <div
            className={cn(
              "flex items-center gap-2",
              !waiting && "text-xs text-muted-foreground"
            )}
          >
            <Users className="size-4 shrink-0" />
            <span className="min-w-0 font-medium">
              {inv.ended
                ? "Sharing ended"
                : inv.paused
                  ? "Sharing paused"
                  : inv.waiting
                    ? name + " wants to join"
                    : inv.name
                      ? "Shared with " + name
                      : "Invitation sent"}
            </span>
            {replyButton && <MessageActions>{replyButton}</MessageActions>}
          </div>
          {inv.note && (
            <div className="pl-6 text-muted-foreground">
              <GuestMarkdown body={inv.note} />
            </div>
          )}
          {waiting && (
            <div className="flex items-center gap-1 pl-4">
              <Button
                size="sm"
                variant="link"
                disabled={busy}
                onClick={() => void send("approve")}
              >
                <Check />
                Let in
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => void send("revoke")}
              >
                Decline
              </Button>
            </div>
          )}
        </div>
      )}
      {delivery && detailsOpen && (
        <ResponsiveDialog open onOpenChange={setDetailsOpen}>
          <ResponsiveDialogContent className="sm:max-w-lg">
            <ResponsiveDialogHeader>
              <ResponsiveDialogTitle>Message details</ResponsiveDialogTitle>
            </ResponsiveDialogHeader>
            <ResponsiveDialogBody>{delivery}</ResponsiveDialogBody>
          </ResponsiveDialogContent>
        </ResponsiveDialog>
      )}
    </section>
  )
}
/** A message in the thread a guest hasn't been shown, and the way to share it. */
export function ShareAnswer({
  act,
  inv,
  answer,
  replying,
}: {
  act: GuestAction
  inv: GuestInvitation
  answer: NonNullable<GuestQuestion["reply"]>
  replying?: boolean
}) {
  const [busy, setBusy] = useState(false)
  if (replying) return null
  if (answer.decision === "released")
    return (
      <div className="mt-1 flex items-center justify-end gap-1 text-xs text-muted-foreground">
        <Check className="size-3" /> Shared with {inv.name}
      </div>
    )
  return (
    <div className="flex justify-end">
      <Button
        variant="link"
        size="sm"
        className="min-w-0 px-2 max-sm:h-10"
        disabled={busy}
        onClick={async () => {
          setBusy(true)
          try {
            await act("release", inv, {
              ids: [answer.id],
              fingerprint: answer.version,
            })
          } finally {
            setBusy(false)
          }
        }}
      >
        <Send />
        <span className="truncate">Share with {inv.name ?? "guest"}</span>
      </Button>
    </div>
  )
}
function Attachment({
  act,
  inv,
  file,
}: {
  act: GuestAction
  inv: GuestInvitation
  file: ThreadFile
}) {
  const [url, setUrl] = useState("")
  const [text, setText] = useState("")
  useEffect(
    () => () => {
      if (url) URL.revokeObjectURL(url)
    },
    [url]
  )
  const image = /\.(png|jpg|jpeg|gif|webp)$/i.exec(file.name)?.[1]
  async function load() {
    const response = await act("file", inv, { ids: [file.id] })
    if (response?.data === undefined) return
    const bytes = Uint8Array.from(atob(response.data), (c) => c.charCodeAt(0))
    if (/\.(txt|md|csv)$/i.test(file.name))
      setText(new TextDecoder().decode(bytes.slice(0, 65536)))
    setUrl(
      URL.createObjectURL(
        new Blob([bytes], {
          type: image
            ? "image/" + (image === "jpg" ? "jpeg" : image)
            : "application/octet-stream",
        })
      )
    )
  }
  return url ? (
    <div className="space-y-1">
      {image && (
        <img src={url} alt={file.name} className="max-h-64 rounded-xl" />
      )}
      {text && (
        <pre className="max-h-64 overflow-auto rounded-lg bg-surface-inset p-3 text-xs">
          {text}
        </pre>
      )}
      <a
        className="inline-flex max-w-full items-center gap-1.5 text-sm text-primary-text hover:underline"
        download={file.name}
        href={url}
      >
        <Download className="size-4 shrink-0" />
        <span className="truncate">
          <span className="sr-only">Download </span>
          {file.name}
        </span>
      </a>
    </div>
  ) : (
    <Button
      variant="outline"
      size="xs"
      className="max-w-full"
      onClick={() => void load()}
    >
      <FileText />
      <span className="truncate">{file.name}</span>
    </Button>
  )
}
