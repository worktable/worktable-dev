import { useRef } from "react"
import { useQuery } from "@tanstack/react-query"
import { CornerUpLeft } from "lucide-react"
import {
  type ThreadLocation,
  type ThreadMember,
  type ThreadSharedItem,
} from "@worktable/types"
import { Button } from "@worktable/ui/components/button"
import { Spinner } from "@worktable/ui/components/spinner"
import { threadBase } from "@/lib/threads-api"
import { fetchJSON } from "@/lib/http"
import { useLoadedThreadBlocks } from "@/lib/thread-blocks"
import { ImageViewControl } from "@/components/viewer/image-view-control"
import { ThreadAttachment } from "./thread-attachment"
import { ThreadDocLink } from "./thread-markdown"

export interface SharedFilesProps {
  location: ThreadLocation
  threadId: string
  newestId?: string
  members: ThreadMember[]
  onJump: (messageId: string) => void
}

export function ThreadSharedFiles({
  location,
  threadId,
  newestId,
  members,
  onJump,
}: SharedFilesProps) {
  const path = threadBase(location) + "/" + encodeURIComponent(threadId)
  const files = useQuery({
    queryKey: ["threads", "shared", path, newestId],
    queryFn: ({ signal }) =>
      fetchJSON<ThreadSharedItem[]>(path + "/shared", { signal }),
    staleTime: Infinity,
  })
  const frameRef = useRef<HTMLDivElement>(null)
  const blocks = useLoadedThreadBlocks()
  if (files.isError)
    return (
      <div className="flex items-center justify-between gap-3 py-3 text-sm">
        Couldn’t load shared files.
        <Button
          size="sm"
          variant="outline"
          onClick={() => void files.refetch()}
        >
          Try again
        </Button>
      </div>
    )
  if (!files.data) return <Spinner className="mx-auto my-5" />
  if (!files.data.length)
    return (
      <p className="py-3 text-sm text-muted-foreground">
        No files or Docs shared yet.
      </p>
    )
  return (
    <div ref={frameRef}>
      <ImageViewControl frameRef={frameRef} openOnClick showButton={!!blocks} />
      <ul className="divide-y divide-border/60">
        {files.data.map((item) => {
          const author = members.find(
            (member) => member.id === item.authorMemberId
          )?.name
          const date = new Date(item.createdAt).toLocaleDateString([], {
            month: "short",
            day: "numeric",
            year: "numeric",
          })
          const name = item.kind === "file" ? item.file.name : item.title
          return (
            <li
              key={
                item.kind === "file"
                  ? item.file.id
                  : item.spaceId + "/" + item.documentId
              }
              className="flex min-w-0 flex-col items-start gap-1 py-3 text-sm"
            >
              {item.kind === "file" ? (
                <ThreadAttachment
                  compact
                  file={item.file}
                  path={path + "/files/" + item.file.id}
                />
              ) : (
                <ThreadDocLink doc={item}>{item.title}</ThreadDocLink>
              )}
              <button
                type="button"
                className="flex min-h-9 max-w-full items-center gap-1.5 rounded-md text-xs text-muted-foreground hover:text-primary-text focus-visible:ring-2 focus-visible:ring-ring"
                aria-label={`Go to message sharing ${name}`}
                onClick={() => onJump(item.messageId)}
              >
                <CornerUpLeft className="size-3.5 shrink-0" />
                <span className="truncate">{author}</span>
                <span className="shrink-0">· {date}</span>
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
