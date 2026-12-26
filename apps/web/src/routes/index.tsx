import { lazy, Suspense, useEffect, useSyncExternalStore } from "react"
import { createFileRoute, Link } from "@tanstack/react-router"
import { ArrowRight } from "lucide-react"
import { toast } from "@worktable/ui/components/sonner"
import { cn } from "@worktable/ui/lib/utils"
import { WorktableAppIcon } from "@/components/worktable-app-icon"
import { ArchivingLine, ArchivingSection } from "@/components/home/archiving"
import {
  CardByline,
  DocCard,
  DocCardsSkeleton,
  PinChip,
} from "@/components/home/doc-card"
import { sectionHeading } from "@/components/home/home-cards"
import { LatestRuns, LatestSkeleton } from "@/components/home/home-latest"
import { HomeNewMenu } from "@/components/home/home-new-menu"
import { PendingSection } from "@/components/home/home-sections"
import { PageWithActivity } from "@/components/home/page-with-activity"
import { SpaceGroups, useNewRuns } from "@/components/home/space-groups"
import { SpacesRail } from "@/components/home/spaces-rail"
import { SpaceIcon } from "@/components/spaces/space-icon"
import type { HomePin } from "@worktable/types"
import { useIsMobile } from "@/hooks/use-mobile"
import type { SpaceView } from "@/lib/api"
import { useHomeFeed, useHomePins } from "@/lib/home"
import { useSpaces, useWorkspace } from "@/lib/queries"
import { recognitionChip } from "@/lib/recognition"
import {
  useDocumentSharingAvailable,
  useHelpEnabled,
} from "@/hooks/use-deployment-info"
import { isGettingStartedSpace, usePersonalSetup } from "@/lib/setup"
import { getSpaceArchiveInfo } from "@/lib/spaces"
import { recognitionColor } from "@worktable/types/recognition"

export const Route = createFileRoute("/")({
  component: HomePage,
})

// Next Steps shows only with help on (Preview), so it and the help it
// carries load only then.
const loadTryNext = () => import("@/components/home/try-next")
const TryNext = lazy(loadTryNext)

/** Spaces whose newest work shows; Activity has the rest. */
const SPACE_GROUPS = 6
const PHONE_SPACE_GROUPS = 4

/** Columns for a shelf of pins, so a few fill it and many make even rows. */
function pinColumns(count: number): string {
  return cn(
    // One sideways row where a grid would push what's new off the screen.
    "-mx-4 no-scrollbar flex gap-3.5 overflow-x-auto px-4 pb-1 [&>*]:w-44 [&>*]:shrink-0",
    "@min-[34rem]/page:mx-0 @min-[34rem]/page:grid @min-[34rem]/page:grid-cols-3 @min-[34rem]/page:overflow-visible @min-[34rem]/page:px-0 @min-[34rem]/page:pb-0 @min-[34rem]/page:[&>*]:w-auto",
    count === 6
      ? "@min-[54rem]/page:grid-cols-3 @min-[66rem]/page:grid-cols-6"
      : count === 7 || count === 8
        ? "@min-[44rem]/page:grid-cols-4"
        : "@min-[44rem]/page:grid-cols-4 @min-[54rem]/page:grid-cols-5"
  )
}

function EmptyState() {
  return (
    <div className="flex flex-col items-center justify-center py-24 text-center">
      <WorktableAppIcon className="mb-5 size-14" />
      <h2 className="text-base font-medium text-foreground">
        Welcome to Worktable
      </h2>
      <p className="mt-1.5 max-w-sm text-sm leading-relaxed text-muted-foreground">
        Create documents in the sidebar, or ask an AI agent to create a visual
        HTML doc.
      </p>
    </div>
  )
}

const noChange = () => () => {}

// How many pins Home showed last time, so a cold load holds their place
// instead of moving the page when they arrive.
const PIN_COUNT_KEY = "worktable-home-pins"

function rememberedPinCount(): number {
  try {
    return Math.max(
      0,
      Math.min(8, Number(localStorage.getItem(PIN_COUNT_KEY)) || 0)
    )
  } catch {
    return 0
  }
}

function greetingNow(): string {
  const hour = new Date().getHours()
  return hour >= 5 && hour < 12
    ? "Good morning"
    : hour >= 12 && hour < 18
      ? "Good afternoon"
      : "Good evening"
}

function todayNow(): string {
  return new Date().toLocaleDateString(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
  })
}

/**
 * A greeting for the reader's time of day. The prerendered page has none,
 * since the server does not know the reader's clock.
 */
function useGreeting(name: string | undefined): string | null {
  const part = useSyncExternalStore(noChange, greetingNow, () => null)
  if (!part) return null
  // A Worktable whose owner has not named themselves greets no one by name.
  const first = name?.trim().split(/\s+/)[0]
  return first && first !== "Owner" ? `${part}, ${first}` : part
}

function HomePage() {
  const { data: spaces } = useSpaces()
  const { data: workspace } = useWorkspace()
  const greeting = useGreeting(workspace?.person?.name)
  // Read on each render, so it follows the day without a timer of its own.
  const today = useSyncExternalStore(noChange, todayNow, () => null)
  const feed = useHomeFeed()
  const homePins = useHomePins()
  const isMobile = useIsMobile()
  const isNew = useNewRuns()
  const expectedPins = useSyncExternalStore(
    noChange,
    rememberedPinCount,
    () => 0
  )
  const helpEnabled = useHelpEnabled()
  // Fetched alongside Home's own data, not after it.
  useEffect(() => {
    if (helpEnabled) void loadTryNext()
  }, [helpEnabled])
  const sharing = useDocumentSharingAvailable()
  const { setup } = usePersonalSetup()
  const pinCount = feed.data?.pins?.length
  useEffect(() => {
    if (pinCount === undefined) return
    try {
      localStorage.setItem(PIN_COUNT_KEY, String(pinCount))
    } catch {
      // The page still loads; it only moves once when pins arrive.
    }
  }, [pinCount])
  if (spaces?.length === 0) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-8 sm:px-6">
        <EmptyState />
      </div>
    )
  }

  const byId = new Map((spaces ?? []).map((space) => [space.id, space]))
  const activeSpaces = (spaces ?? []).filter(
    (space) => !getSpaceArchiveInfo(space)
  )
  const runs = feed.data?.runs ?? []
  const places = (feed.data?.places ?? []).filter(
    (place) => byId.has(place.id) && place.runs.length > 0
  )
  const pins = feed.data?.pins ?? []
  const temporary = feed.data?.temporary ?? []
  const loadingPins = feed.isPending && expectedPins > 0

  // After setup, until every card is done or the person hides it. It waits
  // for the feed, which says which Doc its cards name.
  const tryNext =
    helpEnabled &&
    workspace?.onboarding?.status !== "pending" &&
    !setup.tryNextHidden &&
    feed.data !== undefined

  const unpin = (pin: { spaceId: string; path: string }) =>
    void homePins.unpin(pin).catch((error: unknown) => {
      console.error("Failed to unpin from Home:", error)
      toast.error("Couldn’t unpin. Try again.")
    })

  const header = (
    <header className="flex items-end justify-between gap-4">
      <div className="min-w-0">
        <p className="mb-1.5 h-4 text-[0.6875rem] leading-4 font-semibold tracking-[0.08em] text-muted-foreground uppercase">
          {today}
        </p>
        <h1
          data-perf="home-greeting"
          className="min-h-9 font-display text-[1.65rem] leading-tight font-semibold tracking-tight text-foreground sm:min-h-10 sm:text-[2rem]"
        >
          {greeting}
        </h1>
      </div>
      <HomeNewMenu
        spaces={activeSpaces.filter((space) => !isGettingStartedSpace(space))}
      />
    </header>
  )
  // Pins first: they are what this reader chose to keep at hand.
  const pinned = loadingPins ? (
    <section aria-hidden className="min-w-0">
      <h2 className={cn(sectionHeading, "mb-2.5")}>Pinned</h2>
      {isMobile ? (
        <div className="h-[3.25rem] w-[11.5rem] animate-pulse rounded-xl bg-muted" />
      ) : (
        <DocCardsSkeleton
          count={expectedPins}
          className={pinColumns(expectedPins)}
        />
      )}
    </section>
  ) : pins.length > 0 ? (
    <section aria-labelledby="pinned-heading" className="min-w-0">
      <h2 id="pinned-heading" className={cn(sectionHeading, "mb-2.5")}>
        Pinned
      </h2>
      <div
        className={
          isMobile
            ? "-mx-4 no-scrollbar flex gap-2.5 overflow-x-auto px-4 pb-1"
            : pinColumns(pins.length)
        }
      >
        {pins.map((pin) => (
          <Pin
            key={`${pin.spaceId}/${pin.path}`}
            pin={pin}
            space={byId.get(pin.spaceId)}
            chip={isMobile}
            onUnpin={() => unpin(pin)}
          />
        ))}
      </div>
    </section>
  ) : null
  const latest = (
    <section aria-label="Latest" data-perf="recent" className="order-2 min-w-0">
      {feed.isPending ? (
        <LatestSkeleton />
      ) : feed.isError && !feed.data ? (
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
      ) : places.length > 0 ? (
        <SpaceGroups
          places={places.slice(0, isMobile ? PHONE_SPACE_GROUPS : SPACE_GROUPS)}
          runs={runs}
          byId={byId}
          isNew={isNew}
          compact={isMobile}
        />
      ) : (
        // Quiet for two weeks: what came last, wherever it was.
        <>
          <h2 className={cn(sectionHeading, "mb-2.5")}>Latest</h2>
          {runs.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing yet.</p>
          ) : (
            <LatestRuns
              runs={runs}
              isNew={isNew}
              place={(run) => {
                const space = byId.get(run.spaceId)
                return (
                  <>
                    {space && <SpaceIcon space={space} size="xs" />}
                    <span className="min-w-0 truncate">
                      {space?.name ?? run.spaceId}
                    </span>
                  </>
                )
              }}
            />
          )}
        </>
      )}
      {runs.length > 0 && (
        <Link
          to="/activity"
          className="mt-4 inline-flex min-h-8 items-center gap-1 text-[0.8125rem] text-muted-foreground hover:text-foreground"
        >
          All Activity
          <ArrowRight className="size-3.5" />
        </Link>
      )}
    </section>
  )
  const nextSteps = tryNext && (
    <Suspense fallback={null}>
      <TryNext runs={runs} spaces={spaces ?? []} links={sharing} />
    </Suspense>
  )

  if (isMobile) {
    return (
      <PageWithActivity wide>
        {header}
        <SpacesRail
          spaces={activeSpaces}
          places={feed.data?.places ?? []}
          isNew={isNew}
        />
        <PendingSection />
        {pinned}
        {latest}
        {nextSteps}
        <ArchivingLine items={temporary} />
      </PageWithActivity>
    )
  }

  return (
    <PageWithActivity wide>
      {header}
      {pinned}
      {/* What waits on the reader sits beside the work, and the work takes
          the whole width when nothing does. */}
      <div className="grid grid-cols-1 items-start gap-x-9 gap-y-9 @min-[54rem]/page:has-[>aside:not(:empty)]:grid-cols-[minmax(0,1fr)_19rem]">
        {latest}
        <aside className="contents empty:hidden @min-[54rem]/page:@container/page @min-[54rem]/page:order-3 @min-[54rem]/page:flex @min-[54rem]/page:min-w-0 @min-[54rem]/page:flex-col @min-[54rem]/page:gap-9">
          <PendingSection className="order-1" />
          <ArchivingSection items={temporary} className="order-3" />
        </aside>
      </div>
      {nextSteps}
    </PageWithActivity>
  )
}

/** One of the reader's own pins, as a card, or a chip on a phone. */
function Pin({
  pin,
  space,
  chip,
  onUnpin,
}: {
  pin: HomePin
  space: SpaceView | undefined
  chip: boolean
  onUnpin: () => void
}) {
  const doc = {
    spaceId: pin.spaceId,
    path: pin.path,
    title: pin.title ?? pin.path.split("/").at(-1) ?? pin.path,
    formatId: pin.formatId,
    revision: pin.revision,
    picture: pin.picture,
  }
  const tint = recognitionChip(
    recognitionColor(space?.settings?.color, pin.spaceId)
  )
  const disabled =
    pin.status === "active"
      ? undefined
      : pin.status === "archived"
        ? "Archived"
        : "Missing"
  return chip ? (
    <PinChip doc={doc} tint={tint} disabled={disabled} onUnpin={onUnpin} />
  ) : (
    <DocCard
      doc={doc}
      tint={tint}
      disabled={disabled}
      place={
        <>
          {space && <SpaceIcon space={space} size="xs" />}
          <span className="min-w-0 truncate">{space?.name ?? pin.spaceId}</span>
        </>
      }
      byline={pin.updatedAt && <CardByline at={pin.updatedAt} />}
      onUnpin={onUnpin}
    />
  )
}
