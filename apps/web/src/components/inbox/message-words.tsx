import type { ThreadLocation } from "@worktable/types"
import {
  ThreadMarkdown,
  ThreadMarkdownProvider,
} from "@/components/threads/thread-markdown"

const nobody: string[] = []

/** A thread's message as the thread shows it, with its pictures and files. */
export default function MessageWords({
  location,
  threadId,
  messageId,
  body,
}: {
  location: ThreadLocation
  threadId: string
  messageId: string
  body: string
}) {
  return (
    <ThreadMarkdownProvider
      location={location}
      threadId={threadId}
      mentionNames={nobody}
    >
      <ThreadMarkdown messageId={messageId} body={body} />
    </ThreadMarkdownProvider>
  )
}
