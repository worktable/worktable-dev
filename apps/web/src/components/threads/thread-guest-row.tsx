import { useEffect, useState } from "react"
import { Button } from "@worktable/ui/components/button"
import { Textarea } from "@worktable/ui/components/textarea"
import { Checkbox } from "@worktable/ui/components/checkbox"
import type {
  GuestInvitation,
  GuestQuestion,
  ThreadFile,
  ThreadMessage,
} from "@worktable/types"
import type { GuestAction } from "./use-thread-guests"

interface Props {
  act: GuestAction
  inv: GuestInvitation
  post?: GuestQuestion
  answer?: ThreadMessage
}
export default function GuestRow({ act, inv, post, answer }: Props) {
  const [reply, setReply] = useState<string>()
  const [selected, setSelected] = useState<string[]>()
  const [busy, setBusy] = useState(false)
  const live = !inv.paused && !inv.ended
  const waiting = !!(
    live &&
    (answer
      ? !post?.reply?.decision
      : post
        ? post.request && !post.decision
        : inv.waiting)
  )
  const send = async (op: string, ids: string[] = [], body?: string) => {
    setBusy(true)
    try {
      if (
        await act(op, inv, {
          ids,
          body,
          fingerprint: answer ? post?.reply?.version : undefined,
        })
      ) {
        setSelected(undefined)
        if (op === "reply") setReply(undefined)
      }
    } finally {
      setBusy(false)
    }
  }
  const name = inv.name ?? "Guest"
  const group = inv.posts.filter(
    (p) =>
      p.request === post?.request && !p.decision && p.review === post?.review
  )
  const pending = post?.reply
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
      data-guest-review={waiting ? "" : undefined}
      className={
        "my-4 space-y-2 rounded-2xl border p-3 text-sm wrap-anywhere " +
        (waiting ? "border-dashed border-foreground/40" : "border-border")
      }
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <strong>
          {answer
            ? "Reply for " + name
            : post
              ? post.name +
                (post.kind === "guest" ? " · Guest" : " · Only " + name)
              : inv.ended
                ? "Sharing ended"
                : inv.paused
                  ? "Sharing paused"
                  : inv.waiting
                    ? name + " wants to join"
                    : name + " · Shared from here"}
        </strong>
        <span className="text-xs text-muted-foreground">
          {answer
            ? pending?.decision === "released"
              ? "Shared"
              : pending?.decision === "private"
                ? "Kept private"
                : "Only visible in the original thread"
            : (post?.status ??
              (post
                ? "Private exchange"
                : new Date(inv.createdAt).toLocaleDateString()))}
        </span>
      </div>
      {!answer && (
        <p className="whitespace-pre-wrap">{post?.body ?? inv.note}</p>
      )}
      {!answer &&
        post?.files.map((file) => (
          <Attachment key={file.id} inv={inv} act={act} file={file} />
        ))}
      {waiting && !post && (
        <div className="flex gap-2">
          <Button
            size="xs"
            disabled={busy}
            onClick={() => void send("approve")}
          >
            Let in
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={busy}
            onClick={() => void send("revoke")}
          >
            Decline
          </Button>
        </div>
      )}
      {waiting && post && !answer && (
        <>
          {selected && (
            <div className="space-y-2">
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
          <div className="flex flex-wrap gap-2">
            <Button
              size="xs"
              disabled={busy || selected?.length === 0}
              onClick={() => void send("send", selected ?? [post.id])}
            >
              Send {selected ? selected.length + " " : ""}to {post.agent}
            </Button>
            {group.length > 1 && !selected && (
              <Button
                variant="outline"
                size="xs"
                onClick={() => setSelected([post.id])}
              >
                Review together
              </Button>
            )}
            <Button
              variant="ghost"
              size="xs"
              disabled={busy}
              onClick={() =>
                selected
                  ? setSelected(undefined)
                  : void send("decline", [post.id])
              }
            >
              {selected ? "Cancel" : "Keep between us"}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Sending adds this to the thread for all members and agents.
          </p>
        </>
      )}
      {live && name && (
        <div className="flex flex-wrap gap-2">
          {answer && waiting && (
            <>
              <Button
                size="xs"
                disabled={busy}
                onClick={() => void send("release", [answer.id])}
              >
                Share with {name}
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => void send("private", [answer.id])}
              >
                Keep private
              </Button>
            </>
          )}
          {inv.name &&
            !inv.waiting &&
            (!post || answer || post.kind === "guest") &&
            reply === undefined && (
              <Button size="xs" variant="ghost" onClick={() => setReply("")}>
                {answer ? "Reply yourself" : "Message " + name}
              </Button>
            )}
        </div>
      )}
      {reply !== undefined && live && (
        <div className="space-y-2">
          <Textarea
            autoFocus
            aria-label={"Message " + name}
            placeholder={"Only " + name + " can read this"}
            value={reply}
            onChange={(e) => setReply(e.target.value)}
          />
          <Button
            size="xs"
            disabled={busy || !reply.trim()}
            onClick={() => void send("reply", [crypto.randomUUID()], reply)}
          >
            Send to {name}
          </Button>
          <Button size="xs" variant="ghost" onClick={() => setReply(undefined)}>
            Cancel
          </Button>
        </div>
      )}
    </section>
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
    <div>
      {image && (
        <img src={url} alt={file.name} className="max-h-64 rounded-xl" />
      )}
      {text && <pre className="max-h-64 overflow-auto text-xs">{text}</pre>}
      <a className="underline" download={file.name} href={url}>
        Download {file.name}
      </a>
    </div>
  ) : (
    <Button
      variant="outline"
      size="xs"
      className="max-w-full"
      onClick={() => void load()}
    >
      <span className="truncate">{file.name}</span>
    </Button>
  )
}
