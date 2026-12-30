import { useLayoutEffect, useRef, useState } from "react"
import type { GuestInvitation } from "@worktable/types"
import { randomUUID } from "@/lib/client-id"
import { threadExcerpt } from "@/lib/thread-presentation"
import { Composer } from "../composer"
import type { GuestAction } from "./use-thread-guests"

export interface GuestReply {
  invId: string
  name: string
  target: string
  reviewId?: string
}

// A private response borrows the thread's dock, never its draft, attachments,
// mention targets or submit handler. Cancelling restores the ordinary draft.
export function PrivateComposer({
  reply,
  inv,
  act,
  close,
}: {
  reply: GuestReply
  inv?: GuestInvitation
  act: GuestAction
  close: () => void
}) {
  const editor = useRef<HTMLTextAreaElement>(null)
  const [text, setText] = useState("")
  const [sending, setSending] = useState(false)
  const id = useRef<string | null>(null)
  useLayoutEffect(() => {
    editor.current?.focus()
  }, [])
  const target = inv?.posts.find((p) => p.id === reply.target)
  const available =
    inv && !inv.ended && !inv.paused && !inv.waiting && inv.name === reply.name
  const submit = async () => {
    if (!available || sending || !text.trim()) return
    setSending(true)
    id.current ??= randomUUID()
    try {
      if (
        await act("reply", inv, {
          ids: [id.current],
          body: text,
          inReplyTo: target?.id,
          reviewId: reply.reviewId,
        })
      )
        close()
    } finally {
      setSending(false)
    }
  }
  return (
    <Composer
      ref={editor}
      layout="chat"
      maxLength={12000}
      label={"Message " + reply.name}
      sendLabel={"Send to " + reply.name}
      placeholder={"Message " + reply.name + "…"}
      value={text}
      onChange={(value) => {
        id.current = null
        setText(value)
      }}
      pending={sending}
      disabled={sending}
      canSubmit={!!available}
      error={!available ? "This guest can’t receive messages." : undefined}
      replyContext={{
        authorName: reply.name,
        private: true,
        excerpt: target
          ? threadExcerpt(target.body, 120) || target.files[0]?.name
          : undefined,
      }}
      onClearReply={sending ? undefined : close}
      onSubmit={() => void submit()}
    />
  )
}
