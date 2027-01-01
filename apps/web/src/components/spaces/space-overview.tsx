import type { SpaceView } from "@/lib/api"
import { SharedWith } from "./share-space-action"
import type { SpaceDialog } from "./space-dialog-host"
import { SpaceOptions } from "./space-options"
import { getSpaceArchiveInfo } from "@/lib/spaces"
import { SpaceIcon } from "@/components/spaces/space-icon"
import { Link, useNavigate, useSearch } from "@tanstack/react-router"
import {
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"
import {
  ArrowRight,
  ChevronRight,
  FileText,
  Folder,
  Plus,
  SearchX,
} from "lucide-react"
import { useQueryClient } from "@tanstack/react-query"
import type {
  DocumentSummary,
  HomeFeed,
  ResolvedStartHerePin,
  WithContentRevision,
  WithPicture,
} from "@worktable/types"
import { recognitionColor } from "@worktable/types/recognition"
import { Button } from "@worktable/ui/components/button"
import { toast } from "@worktable/ui/components/sonner"
import { cn } from "@worktable/ui/lib/utils"
import { EmptyPlace } from "@worktable/ui/components/empty-place"
import { FadeRow } from "@worktable/ui/components/fade-row"
import { ArchivingLine, ArchivingSection } from "@/components/home/archiving"
import { SwipeTabs } from "@worktable/ui/components/swipe-tabs"
import {
  CardByline,
  DocCard,
  DocCardsSkeleton,
  PinChip,
} from "@/components/home/doc-card"
import { sectionHeading } from "@/components/home/home-cards"
import { LatestRuns, LatestSkeleton } from "@/components/home/home-latest"
import { PageWithActivity } from "@/components/home/page-with-activity"
import { PendingSection } from "@/components/home/home-sections"
import { DocumentFormatIcon } from "@/components/document-format-icon"
import {
  FileRow,
  FileRows,
  FileRowsSkeleton,
  FileTable,
  FindField,
  RecordChips,
} from "@/components/spaces/file-rows"
import { useIsMobile } from "@/hooks/use-mobile"
import { useHomeFeed } from "@/lib/home"
import { leadDoc } from "@/lib/latest-docs"
import { recognitionChip } from "@/lib/recognition"
import { SpaceNewMenu } from "@/components/spaces/space-new-menu"
import { activityQueryKeys } from "@/lib/activity"
import { useDocuments } from "@/lib/documents-queries"
import { setPins } from "@/lib/lifetime"
import { spaceQueryOptions, useRecordCollections } from "@/lib/queries"
import {
  currentDocuments,
  editorOf,
  folderFacts,
  folderLabel,
  newestDocuments,
  spaceFiles,
  topFolder,
  shelfCards,
  type ShelfCard,
} from "@/lib/space-files"
import { spaceTab } from "@/lib/space-tab"
import { MemberWelcome } from "@/components/getting-started/member-welcome"

// Space Home's page. Documents open inside the same Space layout without it,
// so it loads only when a Space's own page shows.

const SpaceThreads = lazy(() => import("./space-threads"))

/** Shelves above the file list. */
const SHELVES = 2
/** Cards on a shelf, as many as the widest page fits. */
const SHELF_CARDS = 5
/** Cards at the top of Latest on a phone. */
const PHONE_CARDS = 4
/** Docs a search on a phone lists. */
const FOUND_ROWS = 50

const shelfGrid =
  "grid grid-cols-2 gap-3.5 @min-[34rem]/page:grid-cols-3 @min-[44rem]/page:grid-cols-4 @min-[60rem]/page:grid-cols-5 [&>:nth-child(5)]:hidden @min-[60rem]/page:[&>:nth-child(5)]:flex @max-[44rem]/page:@min-[34rem]/page:[&>:nth-child(4)]:hidden"

export function SpaceOverview({
  spaceId,
  space,
  spaceName,
  pins,
  onRetryPins,
  guestThreads,
  guestEnd,
  canEdit,
}: {
  spaceId: string
  space: SpaceView | undefined
  /** Undefined only until the Space list or details arrive. */
  spaceName: string | undefined
  /** Undefined while the Space's details load. */
  pins: WithPicture<WithContentRevision<ResolvedStartHerePin>>[] | undefined
  /** Set when the details failed, so the pins show a retry. */
  onRetryPins?: () => void
  guestThreads?: ReactNode
  guestEnd?: ReactNode
  canEdit: boolean
}) {
  const queryClient = useQueryClient()
  const isMobile = useIsMobile()
  const { data: documentItems, isPending: documentsPending } =
    useDocuments(spaceId)
  const { data: collections } = useRecordCollections(spaceId)
  const feed = useHomeFeed({ spaceId }, !guestThreads)

  const documents = useMemo(
    () => currentDocuments(documentItems),
    [documentItems]
  )
  const facts = useMemo(() => folderFacts(documents), [documents])
  const revisions = useMemo(
    () =>
      new Map(
        documents.map((document: WithContentRevision<DocumentSummary>) => [
          document.path,
          document.revision,
        ])
      ),
    [documents]
  )
  const files = useMemo(
    () => spaceFiles(documents, facts, feed.data),
    [documents, facts, feed.data]
  )
  const runs = feed.data?.runs ?? []
  const places = (feed.data?.places ?? []).filter(
    (place) => facts.has(place.id) && place.runs.length > 0
  )
  const temporary = documents
    .filter((document) => document.lifetime === "temporary")
    .map((document) => ({ spaceId, document }))
  const shownPins = pins ?? []
  // The Space list already says how many pins to expect while they load.
  const savedPins: unknown = space?.settings?.["startHere"]
  const expectedPins = !pins && Array.isArray(savedPins) ? savedPins.length : 0
  const tint = recognitionChip(
    recognitionColor(space?.settings?.color, spaceId)
  )
  // A shelf mixes sittings with docs from the list, so it waits for both.
  const loading = feed.isPending || documentsPending

  // A save sends the whole list, so saves run one at a time, and each sends
  // the pins last shown without any being removed: two quick unpins both hold.
  const unpinning = useRef({
    paths: new Set<string>(),
    pins: shownPins,
    saves: Promise.resolve(),
  })
  useEffect(() => {
    const state = unpinning.current
    state.pins = pins ?? []
    for (const path of [...state.paths]) {
      if (!state.pins.some((pin) => pin.path === path)) state.paths.delete(path)
    }
  }, [pins])
  const unpin = (path: string) => {
    const state = unpinning.current
    state.paths.add(path)
    state.saves = state.saves.then(async () => {
      try {
        await setPins(
          spaceId,
          state.pins
            .filter((pin) => !state.paths.has(pin.path))
            .map((pin) => ({
              path: pin.path,
              ...(pin.note ? { note: pin.note } : {}),
            }))
        )
        await Promise.all([
          queryClient.invalidateQueries({
            queryKey: spaceQueryOptions(spaceId).queryKey,
            exact: true,
          }),
          queryClient.invalidateQueries({ queryKey: activityQueryKeys.all }),
        ])
      } catch (error) {
        state.paths.delete(path)
        console.error("Failed to unpin:", error)
        toast.error("Couldn’t unpin. Try again.")
      }
    })
    return state.saves
  }

  const card = (
    item: ShelfCard,
    options: { named?: boolean; place?: boolean; className?: string } = {}
  ) => {
    const folder = options.place ? topFolder(item.doc.path) : null
    return (
      <DocCard
        key={item.doc.path}
        doc={{
          spaceId,
          path: item.doc.path,
          title: item.doc.title,
          formatId:
            "format" in item.doc ? item.doc.format.id : item.doc.formatId,
          revision: revisions.get(item.doc.path),
        }}
        tint={tint}
        place={folder ? <FolderPlace folder={folder} /> : undefined}
        byline={
          item.at && (
            <CardByline
              actor={item.actor}
              created={item.created}
              at={item.at}
              named={options.named}
            />
          )
        }
        more={item.more}
        uncounted={item.uncounted}
        className={options.className}
      />
    )
  }

  const [dialog, setDialog] = useState<SpaceDialog | null>(null)
  const options = space && (
    <SpaceOptions space={space} open={dialog} setOpen={setDialog} />
  )
  const sharedWith = space && !getSpaceArchiveInfo(space) && (
    <SharedWith
      spaceId={spaceId}
      max={isMobile ? 2 : 4}
      onOpen={() => setDialog("share")}
    />
  )
  const header = (
    <header className="flex items-start justify-between gap-4">
      {spaceName === undefined ? (
        <div className="h-[2.1rem] w-56 animate-pulse rounded-lg bg-muted sm:h-10" />
      ) : (
        <div className="flex min-w-0 items-center gap-3">
          {space && <SpaceIcon space={space} size="lg" />}
          <h1
            data-perf="space-title"
            className="min-w-0 font-sans text-[1.65rem] leading-tight font-semibold tracking-tight text-foreground sm:text-[2rem]"
          >
            {spaceName}
          </h1>
        </div>
      )}
      <div className="flex shrink-0 items-center gap-2">
        {sharedWith}
        {canEdit && (
          <SpaceNewMenu
            spaceId={spaceId}
            trigger={
              <Button size="sm" className="shrink-0">
                <Plus className="size-4" />
                New
              </Button>
            }
          />
        )}
      </div>
    </header>
  )

  const pinned =
    expectedPins > 0 && !onRetryPins ? (
      <div aria-hidden className="flex gap-3 overflow-hidden pt-9">
        {Array.from({ length: expectedPins }).map((_, index) => (
          <div
            key={index}
            className="h-[3.25rem] w-[11.5rem] shrink-0 animate-pulse rounded-xl bg-muted"
          />
        ))}
      </div>
    ) : shownPins.length > 0 || onRetryPins ? (
      <section aria-label="Pinned" className="min-w-0">
        <h2 className={cn(sectionHeading, "mb-3")}>Pinned</h2>
        {!pins && onRetryPins ? (
          <p className="text-sm text-muted-foreground">
            Couldn’t load pins.{" "}
            <button
              type="button"
              className="text-primary-text hover:underline"
              onClick={onRetryPins}
            >
              Try again
            </button>
          </p>
        ) : (
          <FadeRow bleed={isMobile} className="[&>*]:w-[11.5rem]">
            {shownPins.map((pin) => (
              <PinChip
                key={pin.path}
                doc={{
                  spaceId,
                  path: pin.path,
                  title: pin.title ?? pin.path,
                  formatId: pin.format?.id,
                  revision: pin.revision,
                  picture: pin.picture,
                }}
                tint={tint}
                disabled={
                  pin.status === "active"
                    ? undefined
                    : pin.status === "archived"
                      ? "Archived"
                      : "Missing"
                }
                onUnpin={canEdit ? () => unpin(pin.path) : undefined}
              />
            ))}
          </FadeRow>
        )}
      </section>
    ) : null

  const feedError = feed.isError && !feed.data && (
    <p className="text-sm text-muted-foreground">
      Couldn’t load the latest work.{" "}
      <button
        type="button"
        className="text-primary-text hover:underline"
        onClick={() => void feed.refetch()}
      >
        Try again
      </button>
    </p>
  )
  const nothing = (
    <EmptyPlace
      icon={FileText}
      title="Nothing here yet"
      description="What you and your agents make shows up here."
    />
  )
  const allActivity = (
    <Link
      to="/activity"
      search={{ spaceId }}
      className="inline-flex min-h-8 items-center gap-1 text-[0.8125rem] text-muted-foreground hover:text-foreground"
    >
      All Activity
      <ArrowRight className="size-3.5" />
    </Link>
  )
  const records = (collections?.length ?? 0) > 0 && (
    <section aria-labelledby="records-heading" className="min-w-0">
      <h2 id="records-heading" className={cn(sectionHeading, "mb-2.5")}>
        Records
      </h2>
      <RecordChips spaceId={spaceId} collections={collections ?? []} />
    </section>
  )

  if (guestThreads) {
    return (
      <div className="mx-auto max-w-3xl space-y-7 px-4 pt-4 pb-8 sm:px-8 sm:pt-8">
        {pinned}
        {guestThreads}
        <section aria-label="Files">
          <h2 className={cn(sectionHeading, "mb-3")}>Files</h2>
          {documentsPending ? (
            <FileRowsSkeleton />
          ) : files.length ? (
            <FileRows spaceId={spaceId} files={files} />
          ) : (
            <EmptyPlace icon={Folder} title="No files yet" />
          )}
        </section>
        {records}
        {guestEnd}
      </div>
    )
  }

  if (isMobile) {
    return (
      <div className="@container/page space-y-9 px-4 pb-8">
        <h1 className="sr-only" data-perf="space-title">
          {spaceName}
        </h1>
        {options}
        <MemberWelcome spaceId={spaceId} />
        <PhoneTabs
          actions={
            <div className="flex items-center">
              {sharedWith}
              {canEdit && (
                <SpaceNewMenu
                  spaceId={spaceId}
                  trigger={
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label="New"
                      className="mr-2 size-11 text-primary-text"
                    >
                      <Plus className="size-4" />
                    </Button>
                  }
                />
              )}
            </div>
          }
          latest={
            <>
              <PendingSection spaceId={spaceId} />
              {pinned}
              <section
                aria-labelledby="latest-heading"
                data-perf="recent"
                className="min-w-0"
              >
                <h2 id="latest-heading" className="sr-only">
                  Latest
                </h2>
                {loading ? (
                  <DocCardsSkeleton
                    count={1}
                    className="[&>*]:h-40 [&>*]:w-60"
                  />
                ) : (
                  feedError ||
                  (documents.length === 0 ? (
                    nothing
                  ) : (
                    <FadeRow bleed>
                      {shelfCards(runs, documents, feed.data, PHONE_CARDS).map(
                        (item) =>
                          card(item, {
                            named: true,
                            place: true,
                            className: "h-40 w-60",
                          })
                      )}
                    </FadeRow>
                  ))
                )}
                {(runs.length > PHONE_CARDS || loading) && (
                  <div className="mt-4">
                    {loading ? (
                      <LatestSkeleton />
                    ) : (
                      <LatestRuns
                        runs={runs.slice(PHONE_CARDS)}
                        place={(run) => {
                          const folder = topFolder(leadDoc(run)?.path ?? "")
                          return folder ? <FolderPlace folder={folder} /> : null
                        }}
                      />
                    )}
                  </div>
                )}
              </section>
              {runs.length > 0 && allActivity}
              <ArchivingLine items={temporary} />
            </>
          }
          files={
            <>
              <PhoneFiles
                spaceId={spaceId}
                spaceName={spaceName ?? ""}
                documents={documents}
                feed={feed.data}
                loading={documentsPending}
                list={<FileRows spaceId={spaceId} files={files} />}
              />
              {records}
            </>
          }
          threads={<SpaceThreads spaceId={spaceId} />}
        />
      </div>
    )
  }

  // Work at the top of the Space has no folder to sit under, so while it is
  // the newest, or no folder is active, the first shelf is all of it.
  const lead = runs[0]?.docs[0]
  const latestShelf = places.length === 0 || (lead && !topFolder(lead.path))
  const shelves = places.slice(0, latestShelf ? SHELVES - 1 : SHELVES)

  return (
    <PageWithActivity
      wide
      spaceId={spaceId}
      className="xl:h-auto xl:min-h-0 xl:flex-1"
    >
      {header}
      {options}
      <MemberWelcome spaceId={spaceId} />
      <PendingSection spaceId={spaceId} />
      {pinned}
      <section
        aria-label="Latest"
        data-perf="recent"
        className="min-w-0 space-y-9"
      >
        {loading ? (
          <div>
            <div className="mb-3 h-6 w-32 animate-pulse rounded-md bg-muted" />
            <DocCardsSkeleton count={SHELF_CARDS} className={shelfGrid} />
          </div>
        ) : (
          feedError ||
          (documents.length === 0 ? (
            nothing
          ) : (
            <>
              {latestShelf && (
                <div>
                  <h2 className={cn(sectionHeading, "mb-3")}>Latest</h2>
                  <div className={shelfGrid}>
                    {shelfCards(runs, documents, feed.data, SHELF_CARDS).map(
                      (item) => card(item, { place: true })
                    )}
                  </div>
                </div>
              )}
              {shelves.map((place) => (
                <div key={place.id}>
                  <h2 className="mb-3">
                    <Link
                      to="/spaces/$spaceId/folders/$"
                      params={{ spaceId, _splat: place.id }}
                      className={cn(
                        sectionHeading,
                        "group inline-flex max-w-full items-center gap-2 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      )}
                    >
                      <Folder className="size-[1.125rem] shrink-0 text-primary/60" />
                      <span className="min-w-0 truncate group-hover:text-primary-text">
                        {folderLabel(place.id)}
                      </span>
                      <span className="text-xs font-normal text-muted-foreground tabular-nums">
                        {facts.get(place.id)?.count}
                      </span>
                      <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
                    </Link>
                  </h2>
                  <div className={shelfGrid}>
                    {shelfCards(
                      place.runs,
                      documents.filter((document) =>
                        document.path.startsWith(`${place.id}/`)
                      ),
                      feed.data,
                      SHELF_CARDS
                    ).map((item) => card(item))}
                  </div>
                </div>
              ))}
            </>
          ))
        )}
      </section>

      {files.length > 0 && (
        <section aria-labelledby="files-heading" className="min-w-0">
          <h2 id="files-heading" className={cn(sectionHeading, "mb-1")}>
            All Files
          </h2>
          <FileTable spaceId={spaceId} files={files} places={places} />
        </section>
      )}

      <div className="grid items-start gap-x-10 gap-y-9 empty:hidden @min-[54rem]/page:has-[>:nth-child(2)]:grid-cols-[minmax(0,1fr)_17.5rem]">
        {records}
        <ArchivingSection items={temporary} />
      </div>
    </PageWithActivity>
  )
}

/** The folder a doc is in, under its title. */
function FolderPlace({ folder }: { folder: string }) {
  return (
    <>
      <Folder className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate">{folderLabel(folder)}</span>
    </>
  )
}

/**
 * On a phone, Space Home is three pages side by side. The address keeps
 * which, so coming back from a doc returns to it.
 */
function PhoneTabs({
  actions,
  latest,
  files,
  threads,
}: {
  actions: ReactNode
  latest: ReactNode
  files: ReactNode
  threads: ReactNode
}) {
  const tab = useSearch({
    from: "/spaces/$spaceId",
    select: (search) => search.tab,
  })
  const navigate = useNavigate()
  return (
    <SwipeTabs
      label="Space"
      actions={tab !== "threads" && actions}
      value={tab ?? "latest"}
      onValueChange={(value) =>
        void navigate({
          to: ".",
          search: spaceTab(value),
          replace: true,
          resetScroll: false,
        })
      }
      pageClassName="space-y-8 pt-4"
      tabs={[
        { value: "latest", label: "Latest", content: latest },
        { value: "files", label: "Files", content: files },
        {
          value: "threads",
          label: "Threads",
          content: <Suspense fallback={<LatestSkeleton />}>{threads}</Suspense>,
        },
      ]}
    />
  )
}

/** Files on a phone: the Space's folders, or the docs someone looks for. */
function PhoneFiles({
  spaceId,
  spaceName,
  documents,
  feed,
  loading,
  list,
}: {
  spaceId: string
  spaceName: string
  documents: DocumentSummary[]
  feed: HomeFeed | undefined
  loading: boolean
  /** Everything at the top of the Space. */
  list: ReactNode
}) {
  const [query, setQuery] = useState("")
  const wanted = query.trim().toLowerCase()
  const found = wanted
    ? newestDocuments(
        documents.filter((document) =>
          document.title.toLowerCase().includes(wanted)
        )
      ).slice(0, FOUND_ROWS)
    : null
  // A folder is the likely next tap, so its page is ready for it.
  useEffect(() => void import("@/components/spaces/folder-page"), [])
  if (loading) return <FileRowsSkeleton />
  if (documents.length === 0) {
    return <EmptyPlace icon={Folder} title="No files yet" />
  }
  return (
    <div className="space-y-2">
      <FindField
        label={`Find in ${spaceName}`}
        value={query}
        onChange={setQuery}
      />
      {!found ? (
        list
      ) : found.length === 0 ? (
        <EmptyPlace icon={SearchX} title="Nothing found" />
      ) : (
        <ul className="divide-y divide-border/60">
          {found.map((document) => {
            const slash = document.path.lastIndexOf("/")
            return (
              <li key={document.path}>
                <FileRow
                  spaceId={spaceId}
                  path={document.path}
                  name={document.title}
                  icon={
                    <DocumentFormatIcon
                      formatId={document.format.id}
                      name={document.path}
                      className="size-[1.125rem] shrink-0 text-muted-foreground"
                    />
                  }
                  location={
                    slash === -1
                      ? undefined
                      : document.path
                          .slice(0, slash)
                          .split("/")
                          .map(folderLabel)
                          .join(" / ")
                  }
                  actor={editorOf(feed?.editors, document.path)}
                  at={document.updatedAt ? Date.parse(document.updatedAt) : 0}
                />
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
