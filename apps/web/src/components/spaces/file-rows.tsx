import { Link } from "@tanstack/react-router"
import { Database, Folder, Search } from "lucide-react"
import { useDeferredValue, useState, type ReactNode } from "react"
import type { ActivityActor } from "@worktable/types"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@worktable/ui/components/input-group"
import { cn } from "@worktable/ui/lib/utils"
import { DocumentFormatIcon } from "@/components/document-format-icon"
import { ActorAvatar, When } from "@/components/home/home-latest"
import { Faces } from "@/components/home/space-groups"
import { Tracker } from "@/components/home/home-cards"
import { useActorName } from "@/lib/queries"
import type { HomePlace } from "@worktable/types"
import { sortFiles, type FileSort, type SpaceFile } from "@/lib/space-files"

/** Rows shown before the rest wait behind Show All. */
const FILE_ROWS = 60
/** Rows of the table drawn with the page, enough to fill a screen. */
const FIRST_ROWS = 24

/** A row's whole width opens its folder or doc. */
function RowLink({
  spaceId,
  file,
  wide = false,
}: {
  spaceId: string
  file: Pick<SpaceFile, "path" | "name" | "count">
  /** Past the row's own edges, where the row has no room at its sides. */
  wide?: boolean
}) {
  const className = cn(
    "absolute inset-0 rounded-lg press-row outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
    wide && "-inset-x-2"
  )
  return file.count !== undefined ? (
    <Link
      to="/spaces/$spaceId/folders/$"
      params={{ spaceId, _splat: file.path }}
      aria-label={file.name}
      className={className}
    />
  ) : (
    <Link
      to="/spaces/$spaceId/documents/$"
      params={{ spaceId, _splat: file.path }}
      aria-label={file.name}
      className={className}
    />
  )
}

function ShowAll({ count, onClick }: { count: number; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="mt-1 flex h-10 items-center px-2.5 text-[0.8125rem] text-muted-foreground hover:text-foreground"
    >
      Show All {count}
    </button>
  )
}

const tableColumns =
  "grid grid-cols-[minmax(0,1fr)_5rem] items-center gap-x-6 px-2.5 @min-[44rem]/page:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)_5rem] @min-[54rem]/page:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)_11.25rem_5rem]"

/** Everything at the top of a Space, on a screen with room for columns. */
export function FileTable({
  spaceId,
  files,
  places,
}: {
  spaceId: string
  files: SpaceFile[]
  places: HomePlace[]
}) {
  const nameOf = useActorName()
  const [sort, setSort] = useState<FileSort>("name")
  const [all, setAll] = useState(false)
  const active = new Map(places.map((place) => [place.id, place]))
  const sorted = sortFiles(files, sort)
  const shown = all ? sorted : sorted.slice(0, FILE_ROWS)
  // The rows further down come right after the page is on screen.
  const drawn = useDeferredValue(shown.length, FIRST_ROWS)
  const heading = (value: FileSort, label: string, className?: string) => (
    <button
      type="button"
      aria-pressed={sort === value}
      onClick={() => setSort(value)}
      className={cn(
        "flex h-8 cursor-pointer items-center gap-1 rounded-md outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:text-foreground",
        className
      )}
    >
      {label}
      <span
        aria-hidden
        className={cn("text-[0.625rem]", sort !== value && "invisible")}
      >
        ↓
      </span>
    </button>
  )
  return (
    <div>
      <div
        className={cn(
          tableColumns,
          "border-b border-border text-xs text-muted-foreground"
        )}
      >
        {heading("name", "Name", "justify-self-start")}
        <span className="hidden @min-[44rem]/page:block">Last Change</span>
        <span className="hidden @min-[54rem]/page:block">Last 14 Days</span>
        {heading("when", "When", "-mr-3.5 justify-self-end")}
      </div>
      <ul
        className="pt-1"
        // As tall as every row, each h-10, so the page never changes height.
        style={{ minHeight: `${shown.length * 2.5 + 0.25}rem` }}
      >
        {shown.slice(0, drawn).map((file) => {
          const place = file.document ? undefined : active.get(file.path)
          const actor = file.actors[0]
          return (
            <li
              key={`${file.document ? "d" : "f"}:${file.path}`}
              className={cn(
                tableColumns,
                "relative h-10 rounded-lg transition-colors has-[a:hover]:bg-surface-hover"
              )}
            >
              <RowLink spaceId={spaceId} file={file} />
              <span className="flex min-w-0 items-center gap-2.5">
                <FileIcon file={file} />
                <span className="min-w-0 truncate text-[0.9375rem] font-medium text-foreground">
                  {file.name}
                </span>
                {file.count !== undefined && (
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                    {file.count}
                  </span>
                )}
              </span>
              <span className="hidden min-w-0 items-center gap-2.5 text-[0.8125rem] text-muted-foreground @min-[44rem]/page:flex">
                <Faces actors={file.actors} />
                <span className="min-w-0 truncate">
                  {file.lastTitle ?? (actor ? `${nameOf(actor)} edited` : "")}
                </span>
              </span>
              <span className="hidden @min-[54rem]/page:block">
                {place && (
                  // Over the row's link, so each day can say what it holds.
                  <Tracker days={place.days} who={place.who} className="z-10" />
                )}
              </span>
              <span className="justify-self-end">
                {file.at > 0 && <When at={new Date(file.at).toISOString()} />}
              </span>
            </li>
          )
        })}
      </ul>
      {!all && sorted.length > FILE_ROWS && (
        <ShowAll count={sorted.length} onClick={() => setAll(true)} />
      )}
    </div>
  )
}

function FileIcon({ file }: { file: SpaceFile }) {
  return file.document ? (
    <DocumentFormatIcon
      formatId={file.document.format.id}
      name={file.path}
      className="size-[1.125rem] shrink-0 text-muted-foreground"
    />
  ) : (
    <Folder className="size-[1.125rem] shrink-0 text-primary/60" />
  )
}

/** One folder or doc on a phone: what it is, who last changed it, and when. */
export function FileRow({
  spaceId,
  path,
  name,
  icon,
  count,
  location,
  actor,
  at,
  trailing,
}: {
  spaceId: string
  path: string
  name: string
  icon: ReactNode
  /** Set for a folder: how many docs it holds. */
  count?: number
  /** Where a found doc lives. */
  location?: string
  actor?: ActivityActor
  at: number
  /** Its own controls, over the row's link. */
  trailing?: ReactNode
}) {
  return (
    <div className="relative flex min-h-[3.25rem] min-w-0 items-center gap-3 py-1.5">
      <RowLink spaceId={spaceId} file={{ path, name, count }} wide />
      {icon}
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="line-clamp-2 min-w-0 text-[0.9375rem] leading-5 font-medium [overflow-wrap:anywhere] text-foreground">
            {name}
          </span>
          {count !== undefined && (
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
              {count}
            </span>
          )}
        </span>
        {location && (
          <span className="block truncate text-xs text-muted-foreground">
            {location}
          </span>
        )}
      </span>
      {actor && (
        <ActorAvatar actor={actor} className="size-5 text-[0.5625rem]" />
      )}
      <span className="min-w-12 shrink-0 text-right">
        {at > 0 && <When at={new Date(at).toISOString()} />}
      </span>
      {trailing && (
        <span className="relative -mr-2 flex shrink-0">{trailing}</span>
      )}
    </div>
  )
}

/** A Space's folders and loose docs on a phone. */
export function FileRows({
  spaceId,
  files,
}: {
  spaceId: string
  files: SpaceFile[]
}) {
  const [all, setAll] = useState(false)
  const sorted = sortFiles(files, "name")
  return (
    <>
      <ul className="divide-y divide-border/60">
        {(all ? sorted : sorted.slice(0, FILE_ROWS)).map((file) => (
          <li key={`${file.document ? "d" : "f"}:${file.path}`}>
            <FileRow
              spaceId={spaceId}
              path={file.path}
              name={file.name}
              icon={<FileIcon file={file} />}
              count={file.count}
              actor={file.actors[0]}
              at={file.at}
            />
          </li>
        ))}
      </ul>
      {!all && sorted.length > FILE_ROWS && (
        <ShowAll count={sorted.length} onClick={() => setAll(true)} />
      )}
    </>
  )
}

/** The find field and rows of a folder that is on its way. */
export function FileRowsSkeleton() {
  return (
    <div aria-hidden className="animate-pulse">
      <div className="mb-2 h-11 rounded-xl bg-muted" />
      <div className="divide-y divide-border/60">
        {["w-2/5", "w-3/5", "w-1/3", "w-1/2", "w-2/5", "w-1/2"].map(
          (width, index) => (
            <div key={index} className="flex h-[3.25rem] items-center gap-3">
              <div className="size-[1.125rem] rounded bg-muted" />
              <div className={cn("h-3.5 rounded bg-muted", width)} />
              <div className="ml-auto size-5 rounded-full bg-muted" />
            </div>
          )
        )}
      </div>
    </div>
  )
}

/** Narrows a list to what someone types. */
export function FindField({
  label,
  value,
  onChange,
}: {
  label: string
  value: string
  onChange: (value: string) => void
}) {
  return (
    <InputGroup className="h-11 rounded-xl bg-card">
      <InputGroupAddon>
        <Search />
      </InputGroupAddon>
      <InputGroupInput
        type="search"
        enterKeyHint="search"
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="text-base"
      />
    </InputGroup>
  )
}

/** The Space's Records, each opening its table. */
export function RecordChips({
  spaceId,
  collections,
}: {
  spaceId: string
  collections: readonly { id: string; name: string; count: number }[]
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {collections.map((collection) => (
        <Link
          key={collection.id}
          to="/spaces/$spaceId/records/$"
          params={{ spaceId, _splat: collection.id }}
          className="inline-flex h-9 max-w-full press-tile items-center gap-2 rounded-lg border border-border px-3 text-[0.8125rem] text-foreground hover:border-foreground/15 hover:bg-surface-hover"
        >
          <Database className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 truncate">{collection.name}</span>
          <span className="shrink-0 text-muted-foreground tabular-nums">
            {collection.count}
          </span>
        </Link>
      ))}
    </div>
  )
}
