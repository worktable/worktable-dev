import { useRef, type ReactNode } from "react"
import type { ThreadLocation } from "@worktable/types"
import {
  ThreadMarkdown,
  ThreadMarkdownProvider,
} from "@/components/threads/thread-markdown"
import { ImageViewControl } from "@/components/viewer/image-view-control"

const nobody: string[] = []

/** A thread's message as the thread shows it, with its pictures and files. */
export default function MessageWords({
  location,
  threadId,
  messageId,
  body,
  footer,
}: {
  location: ThreadLocation
  threadId: string
  messageId: string
  body: string
  /** Stays under its pictures while one is open. */
  footer?: (close: () => void) => ReactNode
}) {
  const frame = useRef<HTMLDivElement>(null)
  return (
    <ThreadMarkdownProvider
      location={location}
      threadId={threadId}
      mentionNames={nobody}
    >
      <div ref={frame} className="relative">
        <ThreadMarkdown messageId={messageId} body={body} />
        <ImageViewControl
          frameRef={frame}
          openOnClick
          showButton={false}
          footer={footer}
        />
      </div>
    </ThreadMarkdownProvider>
  )
}
