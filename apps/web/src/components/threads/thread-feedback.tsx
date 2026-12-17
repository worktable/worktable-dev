import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type Ref,
} from "react"
import { CornerUpLeft, MessageSquarePlus, X } from "lucide-react"
import { Button } from "@worktable/ui/components/button"
import { Textarea } from "@worktable/ui/components/textarea"
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@worktable/ui/components/responsive-dialog"
import type { ThreadMessage, ConversationIdentity } from "@worktable/types"
import { createClientId } from "@/lib/client-id"
import type { DraftComment } from "@/lib/thread-content"

export type AddComment = (message: ThreadMessage, quote: string) => void

/** Only offer text belonging to one message. Leave native selection and
 * copy intact, including while a phone's selection handles are moving. */
function selectedPassage() {
  const selection = window.getSelection()
  if (!selection?.rangeCount || selection.isCollapsed) return
  const range = selection.getRangeAt(0)
  const node = range.commonAncestorContainer
  const body = (
    node instanceof Element ? node : node.parentElement
  )?.closest<HTMLElement>("[data-thread-body]")
  const id = body?.dataset.threadBody
  const quote = selection.toString().trim()
  if (!id || !quote) return
  return { id, quote }
}

/** One editor per conversation. The draft owns the comments, even when
 * their original messages have scrolled out of the rendered transcript. */
export function ThreadFeedback({
  ref,
  onShare,
  comments = [],
  messages,
  identities,
  onChange,
  onJump,
  pending,
}: {
  onShare?: (quote: string) => void
  ref: Ref<AddComment>
  comments?: DraftComment[]
  messages: ThreadMessage[]
  identities: ConversationIdentity[]
  onChange: (next: DraftComment[]) => void
  onJump: (id: string) => void
  pending: boolean
}) {
  const [selection, setSelection] =
    useState<ReturnType<typeof selectedPassage>>()
  const [open, setOpen] = useState(false)
  const focus = useRef<string | null>(null)
  useEffect(() => {
    const update = () => setSelection(selectedPassage())
    document.addEventListener("selectionchange", update)
    return () => document.removeEventListener("selectionchange", update)
  }, [])
  const add: AddComment = (message, quote) => {
    if (pending) return
    const key = createClientId("comment")
    const author =
      identities.find((identity) => identity.id === message.authorIdentityId)
        ?.name ?? "Message"
    window.getSelection()?.removeAllRanges()
    setSelection(undefined)
    onChange([
      ...comments,
      { key, author, messageId: message.id, quote, text: "" },
    ])
    focus.current = key
    setOpen(true)
  }
  useImperativeHandle(ref, () => add)
  const close = () => {
    focus.current = null
    setOpen(false)
    const saved = comments.filter((item) => item.text.trim())
    if (saved.length !== comments.length) onChange(saved)
  }
  const selected =
    selection && messages.find((message) => message.id === selection.id)
  return (
    <>
      {selected && selection && !open && !pending && (
        <div className="relative z-10 mx-auto w-full max-w-3xl">
          <div className="overlay-floating absolute bottom-2 left-1/2 flex -translate-x-1/2 rounded-full bg-popover px-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-11 rounded-full"
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => add(selected, selection.quote)}
            >
              <MessageSquarePlus />
              Add comment
            </Button>
            {onShare && (
              <Button
                size="sm"
                variant="ghost"
                className="h-11 rounded-full"
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => {
                  onShare(selection.quote)
                  window.getSelection()?.removeAllRanges()
                }}
              >
                Share selection
              </Button>
            )}
          </div>
        </div>
      )}
      {comments.length > 0 && (
        <div className="mx-auto w-full max-w-3xl px-4 sm:px-6">
          <Button
            className="h-10 rounded-full"
            variant="secondary"
            size="sm"
            disabled={pending}
            onClick={() => setOpen(true)}
          >
            <MessageSquarePlus />
            {comments.length} {comments.length === 1 ? "comment" : "comments"}
            <span className="text-muted-foreground">Review</span>
          </Button>
        </div>
      )}
      <ResponsiveDialog
        open={open}
        onOpenChange={(next) => (next ? setOpen(true) : close())}
        keyboardFriendly
      >
        <ResponsiveDialogContent className="thread-feedback-dialog sm:max-w-lg">
          <ResponsiveDialogHeader>
            <ResponsiveDialogTitle>Comments</ResponsiveDialogTitle>
          </ResponsiveDialogHeader>
          <ResponsiveDialogBody className="pt-0">
            {comments.map((item, index) => (
              <div key={item.key} className="space-y-2">
                <div className="flex items-start gap-2">
                  <button
                    type="button"
                    className="min-w-0 flex-1 rounded-md bg-surface-inset px-3 py-2 text-start text-sm hover:bg-surface-hover"
                    onClick={() => {
                      close()
                      onJump(item.messageId)
                    }}
                  >
                    <span className="flex items-center gap-1.5 font-medium text-primary-text">
                      <CornerUpLeft className="size-3.5" />
                      {item.author}
                    </span>
                    <span className="line-clamp-3 wrap-anywhere whitespace-pre-wrap text-muted-foreground">
                      {item.quote}
                    </span>
                  </button>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={`Remove comment ${index + 1}`}
                    onClick={() => {
                      onChange(
                        comments.filter((other) => other.key !== item.key)
                      )
                      if (comments.length === 1) setOpen(false)
                    }}
                  >
                    <X />
                  </Button>
                </div>
                <Textarea
                  aria-label={`Comment ${index + 1}`}
                  rows={2}
                  placeholder="Add a comment…"
                  value={item.text}
                  ref={(node) => {
                    if (node && focus.current === item.key) {
                      focus.current = null
                      requestAnimationFrame(() => {
                        if (node.isConnected) {
                          node.focus()
                          node.scrollIntoView({ block: "nearest" })
                        }
                      })
                    }
                  }}
                  onChange={(event) =>
                    onChange(
                      comments.map((other) =>
                        other.key === item.key
                          ? { ...other, text: event.target.value }
                          : other
                      )
                    )
                  }
                />
              </div>
            ))}
          </ResponsiveDialogBody>
          <ResponsiveDialogFooter>
            <Button
              onClick={close}
              disabled={comments.some((item) => !item.text.trim())}
            >
              Done
            </Button>
          </ResponsiveDialogFooter>
        </ResponsiveDialogContent>
      </ResponsiveDialog>
    </>
  )
}
