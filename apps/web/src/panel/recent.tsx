import { useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { TruncatedText } from "@worktable/ui/components/truncated-text"
import { DocumentFormatIcon } from "@/components/document-format-icon"
import { useSetPageMeta } from "@/hooks/use-page-meta"
import { documentRoute } from "@/lib/document-views"
import { recentQueryOptions } from "@/lib/lifetime"
import { useEffect } from "react"

/** Where the panel opens with no page named: the ones changed last. */
export function RecentPages() {
  const setPageMeta = useSetPageMeta()
  useEffect(() => {
    setPageMeta({ titleOverride: "Recent" })
    return () => setPageMeta(null)
  }, [setPageMeta])
  const recent = useQuery(
    recentQueryOptions({ sort: "updated", includeTemporary: true, limit: 50 })
  )
  if (recent.isPending) return null
  const items = recent.data?.items ?? []
  if (items.length === 0) {
    return (
      <p className="p-6 text-center text-sm text-muted-foreground">
        {recent.isError ? "Couldn’t load your pages." : "No pages yet."}
      </p>
    )
  }
  return (
    <nav aria-label="Recent" className="mx-auto w-full max-w-3xl p-2 sm:p-4">
      {items.map(({ spaceId, spaceName, document }) => (
        <Link
          key={`${spaceId}/${document.path}`}
          {...documentRoute(spaceId, document.path)}
          className="flex h-9 min-w-0 items-center gap-2 rounded-md px-3 text-sm text-foreground/80 transition-colors hover:bg-surface-hover hover:text-foreground"
        >
          <DocumentFormatIcon
            formatId={document.format.id}
            name={document.path.split("/").pop()}
            className="size-4 shrink-0 text-muted-foreground/60"
          />
          <TruncatedText text={document.title} className="min-w-0 flex-1" />
          <TruncatedText
            text={spaceName}
            className="max-w-[40%] shrink-0 text-xs text-muted-foreground/70"
          />
        </Link>
      ))}
    </nav>
  )
}
