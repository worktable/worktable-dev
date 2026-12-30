import { lazy, Suspense } from "react"
import { Link } from "@tanstack/react-router"
import { ChevronLeft } from "lucide-react"
import { Button } from "@worktable/ui/components/button"
import { useBreadcrumbs } from "@/hooks/use-breadcrumbs"
import { usePageMeta } from "@/hooks/use-page-meta"
import { WorktableAppIcon } from "./worktable-app-icon"

export function MobileLeading() {
  const back = usePageMeta()?.backToList
  return back ? (
    <Button
      variant="ghost"
      size="icon"
      aria-label={back.label}
      onClick={back.onClick}
    >
      <ChevronLeft className="size-5" />
    </Button>
  ) : (
    <Link
      to="/"
      aria-label="Worktable home"
      className="flex size-11 shrink-0 items-center justify-center"
    >
      <WorktableAppIcon className="size-7" />
    </Link>
  )
}

// Keep the title and Back available while the narrow screen's menu loads.
const PageMenu = lazy(() => import("@/components/page-menu"))

export function MobileTitle() {
  const crumbs = useBreadcrumbs()
  // Panes that title themselves leave the header to name their location.
  const title =
    [...crumbs].reverse().find((crumb) => !crumb.mobileHidden) ?? crumbs[0]
  if (!title) return null
  return (
    <Suspense
      fallback={
        <div className="truncate text-sm font-medium">{title.label}</div>
      }
    >
      <PageMenu crumbs={crumbs} title={title.label} />
    </Suspense>
  )
}
