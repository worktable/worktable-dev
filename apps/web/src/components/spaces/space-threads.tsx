import { Link } from "@tanstack/react-router"
import { ArrowRight } from "lucide-react"
import { useCallback, useMemo } from "react"
import type { ThreadLocation } from "@worktable/types"
import { ItemGroup } from "@worktable/ui/components/item"
import { TooltipProvider } from "@worktable/ui/components/tooltip"
import {
  ThreadListRow,
  ThreadListSkeleton,
} from "@/components/threads/thread-list"
import { ThreadViewSelect } from "@/components/threads/thread-view-select"
import { threadsInView, useThreadListFilter } from "@/lib/thread-lifetime"
import { useThreads } from "@/lib/threads-queries"
import type { ThreadListView } from "@/lib/thread-list-view"

/** Threads shown before the Space's own Threads page takes over. */
const THREAD_ROWS = 30

/** A Space's threads, on its Home on a phone. */
export default function SpaceThreads({ spaceId }: { spaceId: string }) {
  const threads = useThreads({ kind: "space", spaceId })
  const [filter, setFilter] = useThreadListFilter()
  const shown = useMemo(
    () => threadsInView(threads.data?.threads ?? [], filter),
    [threads.data, filter]
  )
  const threadLink = useCallback(
    (_: ThreadLocation, threadId: string) => ({
      to: "/spaces/$spaceId/threads/$" as const,
      params: { spaceId, _splat: threadId },
      search: {},
    }),
    [spaceId]
  )
  if (threads.isPending) return <ThreadListSkeleton />
  if (!threads.data) {
    return (
      <p className="text-sm text-muted-foreground">
        Couldn’t load threads.{" "}
        <button
          type="button"
          className="text-primary-text hover:underline"
          onClick={() => void threads.refetch()}
        >
          Try again
        </button>
      </p>
    )
  }
  // Quiet threads archive themselves, so an empty list says where they went.
  const quiet = threads.data.threads.length === 0
  return (
    <div>
      {!quiet && (
        <ThreadViewSelect
          value={filter}
          onChange={(view: ThreadListView) => {
            if (view !== "archived") setFilter(view)
          }}
          archive={false}
          className="mb-3 w-full"
        />
      )}
      {shown.length === 0 ? (
        <p className="py-2 text-sm text-muted-foreground">
          {quiet ? "No current threads." : "Nothing here yet."}
          {filter === "people" && !quiet && (
            <button
              type="button"
              className="ml-2 text-primary-text hover:underline"
              onClick={() => setFilter("agents")}
            >
              Show Agents
            </button>
          )}
        </p>
      ) : (
        <TooltipProvider delay={350}>
          <ItemGroup className="-mx-3 gap-1">
            {shown.slice(0, THREAD_ROWS).map((thread) => (
              <ThreadListRow
                key={thread.id}
                thread={thread}
                active={false}
                location={null}
                threadLink={threadLink}
              />
            ))}
          </ItemGroup>
        </TooltipProvider>
      )}
      <Link
        to="/spaces/$spaceId/threads/$"
        params={{ spaceId, _splat: "" }}
        search={quiet ? { view: "archived" } : {}}
        className="mt-3 inline-flex min-h-8 items-center gap-1 text-[0.8125rem] text-muted-foreground hover:text-foreground"
      >
        {quiet ? "Archived Threads" : "All Threads"}
        <ArrowRight className="size-3.5" />
      </Link>
    </div>
  )
}
