import { Link } from "@tanstack/react-router"
import { PinOff } from "lucide-react"
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react"
import type { ActivityActor, HomeRunDoc } from "@worktable/types"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@worktable/ui/components/dropdown-menu"
import { cn } from "@worktable/ui/lib/utils"
import { DocumentFormatIcon } from "@/components/document-format-icon"
import { Tip } from "@/components/home/home-cards"
import { ActorAvatar } from "@/components/home/home-latest"
import { useTheme } from "@/components/theme-provider"
import { shortWhen } from "@/lib/activity-format"
import { leave } from "@worktable/ui/lib/motion"
import { useActorName } from "@/lib/queries"
import { spaceAccessKey } from "@/lib/team-access"
import { BASE_URL } from "@/lib/http"
import { htmlDocumentApiPath } from "@/lib/html-document-api-path"

// ── Previews ───────────────────────────────────────────────

const PREVIEW_WIDTH = 1100
const PREVIEW_HEIGHT = 688

// Previews load one at a time, and only once the rest of the page has
// settled, so a row of pinned pages never competes with the page itself.
let previewTurns: Promise<void> = Promise.resolve()

function whenIdle(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof window.requestIdleCallback === "function") {
      window.requestIdleCallback(() => resolve(), { timeout: 1500 })
    } else {
      window.setTimeout(resolve, 300)
    }
  })
}

/**
 * The page itself, drawn small. It cannot be clicked or focused. It waits
 * for its tile to come on screen and for its turn, and shows the doc's icon
 * until it has loaded.
 */
function PagePreview({
  spaceId,
  path,
  revision,
  tint,
  children,
}: {
  spaceId: string
  path: string
  revision: string
  tint: CSSProperties
  /** The doc's icon, shown until the page has loaded. */
  children: ReactNode
}) {
  const { resolvedTheme } = useTheme()
  const frame = useRef<HTMLSpanElement>(null)
  const done = useRef<(() => void) | null>(null)
  const [scale, setScale] = useState<number | null>(null)
  const [turn, setTurn] = useState(false)
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    const element = frame.current
    if (!element) return
    // Wide enough to fill the frame, and tall enough.
    const fit = () =>
      setScale(
        Math.max(
          element.clientWidth / PREVIEW_WIDTH,
          element.clientHeight / PREVIEW_HEIGHT
        )
      )
    // The observer also reports the first size, without a layout of its own.
    const resize = new ResizeObserver(fit)
    resize.observe(element)
    let gone = false
    const seen = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return
        seen.disconnect()
        previewTurns = previewTurns.then(whenIdle).then(
          () =>
            new Promise<void>((next) => {
              if (gone) return next()
              done.current = next
              setTurn(true)
              // A page that never finishes must not hold the others back.
              window.setTimeout(next, 4000)
            })
        )
      },
      { rootMargin: "200px" }
    )
    seen.observe(element)
    return () => {
      gone = true
      resize.disconnect()
      seen.disconnect()
      done.current?.()
    }
  }, [])
  const accessKey = spaceAccessKey(spaceId)
  const src = `${BASE_URL}${htmlDocumentApiPath(spaceId, path)}/content?theme=${resolvedTheme}&rev=${encodeURIComponent(revision)}${
    accessKey ? `&a=${encodeURIComponent(accessKey)}` : ""
  }`
  return (
    <span
      ref={frame}
      aria-hidden
      // Above the tile's link, so it must let clicks through to it.
      className="pointer-events-none relative flex size-full items-center justify-center overflow-hidden rounded-lg"
      style={loaded ? undefined : tint}
    >
      {!loaded && children}
      {turn && scale !== null && (
        <iframe
          src={src}
          title=""
          tabIndex={-1}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          onLoad={() => {
            setLoaded(true)
            done.current?.()
          }}
          className={cn(
            "pointer-events-none absolute top-0 left-0 origin-top-left border-0 bg-background transition-opacity duration-300",
            loaded ? "opacity-100" : "opacity-0"
          )}
          style={{
            width: PREVIEW_WIDTH,
            height: PREVIEW_HEIGHT,
            transform: `scale(${scale})`,
          }}
        />
      )}
      {loaded && (
        <span className="pointer-events-none absolute inset-0 rounded-lg border border-card-border" />
      )}
    </span>
  )
}

/** The pictures this tab has shown, which the browser keeps for good. */
const shownPictures = new Set<string>()

/**
 * A picture of an item at one version, drawn by the server: the first page
 * of a PDF, an image, a drawing. The browser keeps it for good, since its
 * address names the version. The icon shows until it has loaded, and stays
 * when there is none.
 */
function ItemPicture({
  spaceId,
  path,
  version,
  themed,
  tint,
  children,
}: {
  spaceId: string
  path: string
  version: string
  /** Whether it is drawn in the app's theme, as a drawing is. */
  themed: boolean
  tint: CSSProperties
  /** The item's icon, shown until the picture has loaded. */
  children: ReactNode
}) {
  const { resolvedTheme } = useTheme()
  const accessKey = spaceAccessKey(spaceId)
  const src = `${BASE_URL}/api/spaces/${encodeURIComponent(spaceId)}/documents/picture?path=${encodeURIComponent(path)}&v=${encodeURIComponent(version)}${
    themed ? `&theme=${resolvedTheme === "dark" ? "dark" : "light"}` : ""
  }${accessKey ? `&a=${encodeURIComponent(accessKey)}` : ""}`
  // Which picture has loaded: a new version or theme shows the icon again
  // until its own picture loads, and keeps it when that one has none.
  // A picture this tab has already shown appears on the tile's first
  // frame, as the rest of a revisited page does; only a new one fades in.
  const [shownBefore] = useState(() => shownPictures.has(src))
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null)
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const loaded =
    failedSrc !== src && (loadedSrc === src || shownPictures.has(src))
  return (
    <span
      aria-hidden
      className="pointer-events-none relative flex size-full items-center justify-center overflow-hidden rounded-lg"
      style={loaded ? undefined : tint}
    >
      {!loaded && children}
      <img
        src={src}
        alt=""
        draggable={false}
        onLoad={() => {
          shownPictures.add(src)
          setLoadedSrc(src)
          // One that failed before and loads now replaces the icon.
          setFailedSrc(null)
        }}
        onError={() => {
          // One the browser no longer has, and can't get, shows the icon.
          shownPictures.delete(src)
          setFailedSrc(src)
        }}
        className={cn(
          "absolute inset-0 size-full object-cover object-top",
          !shownBefore && "transition-opacity duration-300",
          loaded ? "opacity-100" : "opacity-0"
        )}
      />
      {loaded && (
        <span className="absolute inset-0 rounded-lg border border-card-border" />
      )}
    </span>
  )
}

// ── A doc as a card ────────────────────────────────────────

interface CardDoc {
  spaceId: string
  path: string
  title: string
  formatId?: string
  /** The content revision; a page without one shows its title. */
  revision?: string
  /** For a file or drawing, the version its picture is of. */
  picture?: string
}

/** Whether a doc has something to show besides its title. */
function hasPreview(doc: CardDoc): boolean {
  return Boolean(
    (doc.formatId === "worktable.html" && doc.revision) || doc.picture
  )
}

function Preview({ doc, tint }: { doc: CardDoc; tint: CSSProperties }) {
  const icon = (
    <DocumentFormatIcon
      formatId={doc.formatId}
      name={doc.path}
      className="size-5 stroke-[1.6]"
    />
  )
  return doc.formatId === "worktable.html" && doc.revision ? (
    <PagePreview
      spaceId={doc.spaceId}
      path={doc.path}
      revision={doc.revision}
      tint={tint}
    >
      {icon}
    </PagePreview>
  ) : (
    <ItemPicture
      spaceId={doc.spaceId}
      path={doc.path}
      version={doc.picture!}
      themed={doc.formatId === "worktable.quickdraw"}
      tint={tint}
    >
      {icon}
    </ItemPicture>
  )
}

/** Who made or changed it, by their picture, and when. */
export function CardByline({
  actor,
  created,
  at,
  named = false,
}: {
  actor?: ActivityActor
  created?: boolean
  at: string
  /** With room for it, the name too; otherwise pointing at it says it. */
  named?: boolean
}) {
  const nameOf = useActorName()
  const verb = created ? "created" : "edited"
  const full = `${actor ? `${nameOf(actor)} ${verb}` : verb} · ${new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`
  return (
    <span
      title={full.charAt(0).toUpperCase() + full.slice(1)}
      className="flex min-w-0 items-center gap-1.5"
    >
      {actor && <ActorAvatar actor={actor} className="size-4 text-[0.5rem]" />}
      {named && actor && (
        <>
          <span className="min-w-0 truncate">{nameOf(actor)}</span>
          <span aria-hidden>·</span>
        </>
      )}
      <span className={actor ? "shrink-0" : "min-w-0 truncate"}>
        {!actor && (created ? "Created " : "Edited ")}
        {shortWhen(at)}
      </span>
    </span>
  )
}

/** The rest of a sitting, behind its first doc's card. */
function MoreDocs({
  spaceId,
  docs,
  uncounted,
}: {
  spaceId: string
  docs: HomeRunDoc[]
  uncounted: number
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="relative flex h-6 shrink-0 cursor-pointer items-center rounded-full border border-card-border bg-card px-2 text-xs font-medium text-foreground tabular-nums outline-none before:absolute before:-inset-2 hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-surface-hover">
        {docs.length + uncounted} More
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="max-h-80 w-72 overflow-y-auto"
      >
        {docs.map((doc) => (
          <DropdownMenuItem
            key={doc.path}
            render={
              <Link
                to="/spaces/$spaceId/documents/$"
                params={{ spaceId, _splat: doc.path }}
              />
            }
          >
            <DocumentFormatIcon
              formatId={doc.formatId}
              name={doc.path}
              className="mr-2 size-3.5 shrink-0 text-muted-foreground"
            />
            <span className="min-w-0 truncate">{doc.title}</span>
          </DropdownMenuItem>
        ))}
        {uncounted > 0 && (
          <p className="px-2 py-1.5 text-xs text-muted-foreground">
            And {uncounted} more
          </p>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * A doc on a shelf. A page, drawing or file shows itself; a doc made of
 * words shows its title, large, where the picture would be.
 */
export function DocCard({
  doc,
  tint,
  place,
  byline,
  more,
  uncounted = 0,
  disabled,
  onUnpin,
  className,
}: {
  doc: CardDoc
  /** The Space's soft color and ink, while a preview loads. */
  tint: CSSProperties
  /** Where it lives, when the shelf does not already say. */
  place?: ReactNode
  byline?: ReactNode
  /** The rest of the sitting this doc was made or changed in. */
  more?: HomeRunDoc[]
  uncounted?: number
  /** An archived or missing doc: shown, not opened. */
  disabled?: string
  onUnpin?: Unpin
  className?: string
}) {
  const others = (more?.length ?? 0) + uncounted > 0 && (
    <MoreDocs spaceId={doc.spaceId} docs={more ?? []} uncounted={uncounted} />
  )
  // A file is its picture or its kind; its name is no headline.
  const pictured = !disabled && hasPreview(doc)
  const preview = pictured || doc.formatId === "worktable.file"
  return (
    <PinMenu onUnpin={onUnpin}>
      <div
        className={cn(
          "group relative flex h-46 min-w-0 press-tile flex-col rounded-xl card-surface-interactive card-surface",
          preview ? "p-2 pb-3" : "p-3.5 pb-3",
          className
        )}
      >
        {!disabled && (
          <Link
            to="/spaces/$spaceId/documents/$"
            params={{ spaceId: doc.spaceId, _splat: doc.path }}
            draggable={false}
            className="absolute inset-0 rounded-xl outline-none [-webkit-touch-callout:none] focus-visible:ring-2 focus-visible:ring-ring"
            aria-label={doc.title}
          />
        )}
        {preview ? (
          <>
            <span className="pointer-events-none min-h-0 flex-1">
              {pictured ? (
                <Preview doc={doc} tint={tint} />
              ) : (
                <span
                  className="flex size-full items-center justify-center rounded-lg"
                  style={tint}
                >
                  <DocumentFormatIcon
                    formatId={doc.formatId}
                    name={doc.path}
                    className="size-5 stroke-[1.6]"
                  />
                </span>
              )}
            </span>
            <span className="pointer-events-none mt-2.5 line-clamp-2 px-1 text-[0.8125rem] leading-[1.125rem] font-medium text-foreground">
              {doc.title}
            </span>
          </>
        ) : (
          <>
            {place && (
              <span className="mb-1.5 flex h-5 min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                {place}
              </span>
            )}
            <span className="pointer-events-none line-clamp-3 font-display text-[1.0625rem] leading-6 font-semibold text-foreground">
              {doc.title}
            </span>
          </>
        )}
        <span
          className={cn(
            "mt-auto flex h-6 min-w-0 items-center justify-between gap-1.5 pt-1 text-xs text-muted-foreground",
            preview && "px-1"
          )}
        >
          {/* Over the link so it can say its full date; the card still opens. */}
          <span className="flex min-w-0 items-center gap-1.5">
            {disabled ?? byline}
          </span>
          {others}
        </span>
        {onUnpin && <UnpinButton onUnpin={onUnpin} />}
      </div>
    </PinMenu>
  )
}

export function DocCardsSkeleton({
  count,
  className,
}: {
  count: number
  className?: string
}) {
  return (
    <div className={className}>
      {Array.from({ length: count }).map((_, index) => (
        <div key={index} className="h-46 animate-pulse rounded-xl bg-muted" />
      ))}
    </div>
  )
}

// ── Pins ───────────────────────────────────────────────────

/** Settles once the pin is gone, or could not be removed. */
type Unpin = () => Promise<unknown>

/** The pin closes up, or the whole section with the last one. */
async function unpinFrom(pin: HTMLElement | null, unpin: Unpin) {
  const last = pin?.parentElement?.childElementCount === 1
  const back = await leave(
    last ? pin.closest("section") : pin,
    last ? "height" : "width"
  )
  await unpin()
  // Once the list without it has rendered; a pin still there comes back.
  window.setTimeout(back, 150)
}

/** Shown on hover where a pointer can hover, and by keyboard. */
function UnpinButton({ onUnpin }: { onUnpin: Unpin }) {
  return (
    <span className="absolute top-2 right-2 hidden opacity-0 transition-opacity group-hover:opacity-100 has-[:focus-visible]:opacity-100 [@media(hover:hover)]:flex">
      <Tip label="Unpin">
        <button
          type="button"
          aria-label="Unpin"
          onClick={(event) =>
            void unpinFrom(event.currentTarget.closest("[data-pin]"), onUnpin)
          }
          className="flex size-7 cursor-pointer items-center justify-center rounded-md border border-card-border bg-card text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <PinOff className="size-3.5" />
        </button>
      </Tip>
    </span>
  )
}

/** How long a finger rests before it means the menu. */
const HOLD_MS = 450

/**
 * Unpin where nothing hovers: press and hold a pin, or right-click it, for
 * its menu.
 */
function PinMenu({
  onUnpin,
  children,
}: {
  onUnpin?: Unpin
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const start = useRef({ x: 0, y: 0 })
  const held = useRef(false)
  const pin = useRef<HTMLDivElement>(null)
  const clear = () => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
  }
  /** The tap that follows a lifted finger belongs to the hold, not the menu. */
  const lift = () => {
    clear()
    if (held.current) setTimeout(() => (held.current = false), 300)
  }
  useEffect(() => clear, [])
  if (!onUnpin) return children
  return (
    <div ref={pin} data-pin className="relative min-w-0 shrink-0">
      <div
        onPointerDown={(event) => {
          held.current = false
          if (event.pointerType === "mouse") return
          start.current = { x: event.clientX, y: event.clientY }
          clear()
          timer.current = setTimeout(() => {
            held.current = true
            setOpen(true)
          }, HOLD_MS)
        }}
        onPointerMove={(event) => {
          const { x, y } = start.current
          if (Math.hypot(event.clientX - x, event.clientY - y) > 8) clear()
        }}
        onPointerUp={lift}
        onPointerCancel={lift}
        onContextMenu={(event) => {
          event.preventDefault()
          clear()
          setOpen(true)
        }}
        // The finger that opened the menu does not also open the doc.
        onClickCapture={(event) => {
          if (!held.current) return
          held.current = false
          event.preventDefault()
          event.stopPropagation()
        }}
      >
        {children}
      </div>
      <DropdownMenu
        open={open}
        onOpenChange={(next) => {
          if (next || !held.current) setOpen(next)
        }}
      >
        <DropdownMenuTrigger
          tabIndex={-1}
          aria-hidden
          className="pointer-events-none absolute inset-x-0 bottom-0 h-0"
        />
        <DropdownMenuContent align="start" className="w-40">
          <DropdownMenuItem
            onClick={() => void unpinFrom(pin.current, onUnpin)}
          >
            <PinOff className="mr-2 size-4" />
            Unpin
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

/** A pin where room is short: a small picture, or its icon, and its title. */
export function PinChip({
  doc,
  tint,
  disabled,
  onUnpin,
}: {
  doc: CardDoc
  tint: CSSProperties
  disabled?: string
  onUnpin?: Unpin
}) {
  return (
    <PinMenu onUnpin={onUnpin}>
      <div className="group relative flex h-[3.25rem] min-w-0 press-tile items-center gap-2.5 rounded-xl card-surface-interactive card-surface py-1.5 pr-3 pl-1.5">
        {!disabled && (
          <Link
            to="/spaces/$spaceId/documents/$"
            params={{ spaceId: doc.spaceId, _splat: doc.path }}
            draggable={false}
            className="absolute inset-0 rounded-xl outline-none [-webkit-touch-callout:none] focus-visible:ring-2 focus-visible:ring-ring"
            aria-label={doc.title}
          />
        )}
        <span className="pointer-events-none h-10 w-[3.4rem] shrink-0 overflow-hidden rounded-md">
          {!disabled && hasPreview(doc) ? (
            <Preview doc={doc} tint={tint} />
          ) : (
            <span
              className="flex size-full items-center justify-center rounded-md"
              style={tint}
            >
              <DocumentFormatIcon
                formatId={doc.formatId}
                name={doc.path}
                className="size-4"
              />
            </span>
          )}
        </span>
        <span className="pointer-events-none min-w-0 text-[0.8125rem] leading-[1.0625rem]">
          <span
            className={cn(
              "font-medium text-foreground",
              disabled ? "line-clamp-1" : "line-clamp-2"
            )}
          >
            {doc.title}
          </span>
          {disabled && (
            <span className="text-xs text-muted-foreground">{disabled}</span>
          )}
        </span>
        {onUnpin && <UnpinButton onUnpin={onUnpin} />}
      </div>
    </PinMenu>
  )
}
