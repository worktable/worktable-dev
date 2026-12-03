import { ArrowUpRight } from "lucide-react"
import { shortReleaseNotes } from "@/lib/desktop-release-notes"
import { desktopReleaseUrl } from "@/lib/desktop-update-actions"

/** A release's first few changes, by name, and a link to all of them. */
export function DesktopReleaseHighlights({
  version,
  notes,
}: {
  version: string
  notes: string | null
}) {
  const highlights = shortReleaseNotes(notes)
  return (
    <>
      {highlights.length > 0 ? (
        <ul className="flex list-disc flex-col gap-1 pl-4 text-xs text-foreground/90">
          {highlights.map((highlight) => (
            <li key={highlight}>{highlight}</li>
          ))}
        </ul>
      ) : null}
      <a
        href={desktopReleaseUrl(version)}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-1 self-start text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
      >
        What’s new
        <ArrowUpRight aria-hidden className="size-3" />
      </a>
    </>
  )
}
