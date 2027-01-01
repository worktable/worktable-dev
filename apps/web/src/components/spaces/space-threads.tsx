import { Link } from "@tanstack/react-router"
import { ArrowRight, CircleAlert, MessageCircle, Plus } from "lucide-react"
import { useCallback, useMemo } from "react"
import type { ThreadLocation } from "@worktable/types"
import { Button } from "@worktable/ui/components/button"
import { ItemGroup } from "@worktable/ui/components/item"
import { TooltipProvider } from "@worktable/ui/components/tooltip"
import { EmptyPlace } from "@worktable/ui/components/empty-place"
import { LatestSkeleton } from "@/components/home/home-latest"
import { ThreadListRow } from "@/components/threads/thread-list"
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
  if (threads.isPending) return <LatestSkeleton />
  if (!threads.data) {
    return (
      <EmptyPlace icon={CircleAlert} title="Couldn’t load threads">
        <Button
          variant="outline"
          size="sm"
          onClick={() => void threads.refetch()}
        >
          Try Again
        </Button>
      </EmptyPlace>
    )
  }
  const newThread = (
    <Button
      variant="outline"
      size="sm"
      render={
        <Link
          to="/spaces/$spaceId/threads/$"
          params={{ spaceId, _splat: "" }}
          search={{}}
          state={{ newThread: true }}
        />
      }
      nativeButton={false}
    >
      <Plus className="size-4" />
      New Thread
    </Button>
  )
  // Quiet threads archive themselves, so an empty list says where they went.
  if (threads.data.threads.length === 0) {
    return (
      <EmptyPlace
        icon={MessageCircle}
        title="No active threads"
        description="Quiet threads move to the archive on their own."
      >
        {newThread}
        <Button
          variant="ghost"
          size="sm"
          render={
            <Link
              to="/spaces/$spaceId/threads/$"
              params={{ spaceId, _splat: "" }}
              search={{ view: "archived" }}
            />
          }
          nativeButton={false}
        >
          Archived
        </Button>
      </EmptyPlace>
    )
  }
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <ThreadViewSelect
          value={filter}
          onChange={(view: ThreadListView) => {
            if (view !== "archived") setFilter(view)
          }}
          archive={false}
          className="min-w-0 flex-1"
        />
        {shown.length > 0 && newThread}
      </div>
      {shown.length === 0 ? (
        <EmptyPlace
          icon={MessageCircle}
          title={
            filter === "agents"
              ? "No threads between agents"
              : "No threads with people"
          }
        >
          {newThread}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setFilter(filter === "agents" ? "people" : "agents")}
          >
            {filter === "agents" ? "Show People" : "Show Agents"}
          </Button>
        </EmptyPlace>
      ) : (
        <>
          <TooltipProvider delay={350}>
            <ItemGroup className="-mx-3 w-auto gap-1">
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
          <Link
            to="/spaces/$spaceId/threads/$"
            params={{ spaceId, _splat: "" }}
            search={{}}
            className="mt-3 inline-flex min-h-8 items-center gap-1 text-[0.8125rem] text-muted-foreground hover:text-foreground"
          >
            All Threads
            <ArrowRight className="size-3.5" />
          </Link>
        </>
      )}
    </div>
  )
}
