import { Clock3 } from "lucide-react"
import { lazy, Suspense, useState } from "react"
import { formatArchiveDate } from "@/lib/lifetime"

// Keep the positioning code off the sidebar's startup path.
const TemporaryMarkTooltip = lazy(() => import("./temporary-mark-tooltip"))

/** Within this long of its date, a temporary doc's clock turns amber. */
const SOON_MS = 2 * 86_400_000

function archivesSoon(archiveOn: string | undefined): boolean {
  const at = archiveOn ? Date.parse(archiveOn) : Number.NaN
  return !Number.isNaN(at) && at - Date.now() < SOON_MS
}

/**
 * A temporary document's clock, at the end of its row. Pointing at it says
 * when the document archives; it turns amber when that is close.
 */
export function TemporaryMark({
  archiveOn,
  className = "",
}: {
  archiveOn?: string
  className?: string
}) {
  const soon = archivesSoon(archiveOn)
  const label = archiveOn ? `Archives ${formatArchiveDate(archiveOn)}` : "Temporary"
  const [anchor, setAnchor] = useState<HTMLSpanElement | null>(null)
  const close = () => setAnchor(null)
  return (
    <span
      className={`flex size-6 shrink-0 items-center justify-center ${className}`}
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse") setAnchor(event.currentTarget)
      }}
      onPointerLeave={close}
      onPointerDown={close}
    >
      <Clock3
        aria-label={label}
        className={`size-3.5 ${soon ? "text-warning" : "text-sidebar-foreground/30"}`}
      />
      {anchor && (
        <Suspense fallback={null}>
          <TemporaryMarkTooltip anchor={anchor} label={label} onClose={close} />
        </Suspense>
      )}
    </span>
  )
}
