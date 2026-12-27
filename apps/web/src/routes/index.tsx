import { lazy, Suspense, useEffect, useSyncExternalStore } from "react"
import { createFileRoute, Link } from "@tanstack/react-router"
import { ArrowRight, FileText } from "lucide-react"
import { toast } from "@worktable/ui/components/sonner"
import { cn } from "@worktable/ui/lib/utils"
import { WorktableAppIcon } from "@/components/worktable-app-icon"
import { EmptyPlace } from "@/components/empty-place"
import { FadeRow } from "@/components/fade-row"
import { ArchivingLine, ArchivingSection } from "@/components/home/archiving"
import { CardByline, DocCard, PinChip } from "@/components/home/doc-card"
import { sectionHeading } from "@/components/home/home-cards"
import { LatestRuns } from "@/components/home/home-latest"
import { HomeNewMenu } from "@/components/home/home-new-menu"
import { PendingSection } from "@/components/home/home-sections"
import { PageWithActivity } from "@/components/home/page-with-activity"
import {
  SpaceGroups,
  SpaceGroupsSkeleton,
} from "@/components/home/space-groups"
import { SpacesGrid } from "@/components/home/spaces-grid"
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

const quietLink =
  "inline-flex min-h-8 items-center gap-1 text-[0.8125rem] text-muted-foreground hover:text-foreground"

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
  const feed = useHomeFeed()
  const homePins = useHomePins()
  const isMobile = useIsMobile()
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
    homePins.unpin(pin).catch((error: unknown) => {
      console.error("Failed to unpin from Home:", error)
      toast.error("Couldn’t unpin. Try again.")
    })

  const header = (
    <header className="flex items-center justify-between gap-4">
      <h1
        data-perf="home-greeting"
        className="min-h-9 min-w-0 font-display text-[1.65rem] leading-tight font-semibold tracking-tight text-foreground sm:min-h-10 sm:text-[2rem]"
      >
        {greeting}
      </h1>
      <HomeNewMenu
        spaces={activeSpaces.filter((space) => !isGettingStartedSpace(space))}
      />
    </header>
  )
  // Titles alone on a phone; pictures where there is room for them.
  const pinWidth = isMobile ? "[&>*]:w-[11.5rem]" : "[&>*]:w-40"
  const pinned = (loadingPins || pins.length > 0) && (
    <section
      aria-labelledby="pinned-heading"
      aria-hidden={loadingPins || undefined}
      className="order-2 min-w-0"
    >
      <h2 id="pinned-heading" className={cn(sectionHeading, "mb-3")}>
        Pinned
      </h2>
      <FadeRow bleed={isMobile} className={pinWidth}>
        {loadingPins
          ? Array.from({ length: expectedPins }).map((_, index) => (
              <div
                key={index}
                className={cn(
                  "animate-pulse rounded-xl bg-muted",
                  isMobile ? "h-[3.25rem]" : "h-45"
                )}
              />
            ))
          : pins.map((pin) => (
              <Pin
                key={`${pin.spaceId}/${pin.path}`}
                pin={pin}
                space={byId.get(pin.spaceId)}
                chip={isMobile}
                onUnpin={() => unpin(pin)}
              />
            ))}
      </FadeRow>
    </section>
  )
  const latest = (
    <section
      aria-labelledby="latest-heading"
      data-perf="recent"
      className="order-3 min-w-0"
    >
      <h2 id="latest-heading" className={cn(sectionHeading, "mb-3")}>
        Latest
      </h2>
      {feed.isPending ? (
        <SpaceGroupsSkeleton compact={isMobile} />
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
          compact={isMobile}
        />
      ) : (
        // Quiet for two weeks: what came last, wherever it was.
        <>
          {runs.length === 0 ? (
            <EmptyPlace
              icon={FileText}
              title="Nothing here yet"
              description="What you and your agents make shows up here."
            />
          ) : (
            <LatestRuns
              runs={runs}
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
        <Link to="/activity" className={cn(quietLink, "mt-5")}>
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
        <PendingSection />
        {pinned}
        {latest}
        {activeSpaces.length > 1 && (
          <section aria-labelledby="spaces-heading" className="min-w-0">
            <div className="mb-3 flex items-center justify-between gap-3">
              <h2 id="spaces-heading" className={sectionHeading}>
                Spaces
              </h2>
              <Link to="/spaces" className={quietLink}>
                All {activeSpaces.length}
                <ArrowRight className="size-3.5" />
              </Link>
            </div>
            <SpacesGrid
              spaces={activeSpaces}
              places={feed.data?.places ?? []}
            />
          </section>
        )}
        {nextSteps}
        <ArchivingLine items={temporary} />
      </PageWithActivity>
    )
  }

  return (
    <PageWithActivity wide>
      {header}
      {/* What waits on the reader sits beside the work, and the work takes
          the whole width when nothing does. Without room for both, it comes
          first and what archives comes last. */}
      <div className="grid grid-cols-1 items-start gap-x-8 gap-y-9 @min-[54rem]/page:has-[>aside:not(:empty)]:grid-cols-[minmax(0,1fr)_17.5rem]">
        <div className="contents @min-[54rem]/page:block @min-[54rem]/page:min-w-0 @min-[54rem]/page:space-y-9">
          {pinned}
          {latest}
        </div>
        <aside className="contents empty:hidden @min-[54rem]/page:flex @min-[54rem]/page:min-w-0 @min-[54rem]/page:flex-col @min-[54rem]/page:gap-9">
          <PendingSection className="order-1" />
          <ArchivingSection items={temporary} className="order-4" />
        </aside>
      </div>
      {nextSteps}
    </PageWithActivity>
  )
}

/** One of the reader's own pins. */
function Pin({
  pin,
  space,
  chip,
  onUnpin,
}: {
  pin: HomePin
  space: SpaceView | undefined
  /** Small, where room is short. */
  chip: boolean
  onUnpin: () => Promise<unknown>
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
      className="h-45"
    />
  )
}
