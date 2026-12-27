// ============================================================
// Home: the newest work, and where it happened
// ============================================================
//
// Home and Space Home open on a digest of the recorded history, not the
// history itself. One person's or agent's sitting in a Space reads as one
// run, however many docs it touched, and each Space (or, in one Space, each
// top-level folder) carries how busy its last two weeks were and who worked
// there. It reads the same logs Activity does, once per request.

import { forwardOfPath } from "./doc-departures.ts"
import type {
  ActivityActor,
  ActivityEvent,
  HomeEditors,
  HomeFeed,
  HomePin,
  HomePinRef,
  HomePlace,
  HomeRun,
  HomeRunDoc,
} from "@worktable/types"
import {
  movedPathResolver,
  namedDocuments,
  type NamedDocument,
} from "./activity-feed.ts"
import { listDocEvents } from "./activity-log.ts"
import { agentNamesByPrincipal } from "./agent-connection-store.ts"
import { createDocAliasResolver } from "./doc-aliases.ts"
import { withContentRevisions } from "./document-content-revision.ts"
import { pictureVersions } from "./item-pictures.ts"
import { listDocumentsWithAliases } from "./document-query.ts"
import { isGettingStartedSpace } from "./getting-started.ts"
import { getSpaceArchiveInfo, listSpaces } from "./store.ts"

/** Days a place's history covers, today included. */
export const HOME_DAYS = 14
/** A longer pause than this starts a new run. */
const RUN_GAP_MS = 90 * 60_000
/** Docs a run names; the rest are counted. */
const RUN_DOCS = 12
/** People and agents named on a place. */
const PLACE_ACTORS = 3
/** Sittings a place lists: a Space's on Home, a folder's in a Space. */
const SPACE_RUNS = 6
const FOLDER_RUNS = 5
const DAY_MS = 86_400_000

export interface HomeFeedOptions {
  /** One Space: its runs, and its top-level folders as places. */
  spaceId?: string
  /** Runs to return. */
  limit: number
  /** Reader's UTC offset in minutes (Date#getTimezoneOffset), for days. */
  timezoneOffset?: number
  now?: number
}

interface OpenRun {
  run: HomeRun
  docs: Map<string, HomeRunDoc>
  oldest: number
}

interface OpenPlace {
  days: Set<string>[]
  who: Map<string, ActivityActor>[]
  actors: Map<string, ActivityActor>
  lastAt: string
}

/**
 * Across Spaces, the active ones, without Getting Started's guides; or the
 * one asked for, even when it is archived.
 */
async function homeSpaces(spaceId?: string): Promise<string[]> {
  const spaces = await listSpaces()
  return spaces
    .filter((space) =>
      spaceId
        ? space.id === spaceId
        : !getSpaceArchiveInfo(space) && !isGettingStartedSpace(space)
    )
    .map((space) => space.id)
}

export async function readHomeFeed(
  options: HomeFeedOptions
): Promise<Pick<HomeFeed, "runs" | "places" | "editors">> {
  const spaceIds = await homeSpaces(options.spaceId)
  if (spaceIds.length === 0) return { runs: [], places: [] }
  const offsetMs = (options.timezoneOffset ?? 0) * 60_000
  const dayOf = (time: number) => Math.floor((time - offsetMs) / DAY_MS)
  const today = dayOf(options.now ?? Date.now())
  const since = (today - (HOME_DAYS - 1)) * DAY_MS + offsetMs
  const events = await listDocEvents({
    spaces: spaceIds,
    visibleSpaces: new Set(spaceIds),
  })
  if (events.length === 0) return { runs: [], places: [] }

  const agentNames = await agentNamesByPrincipal().catch(
    () => new Map<string, string>()
  )
  // Read a Space's docs when its first event comes up: a busy Worktable
  // fills Latest from a few Spaces and never reads the rest.
  const documents = new Map<string, Promise<Map<string, NamedDocument>>>()
  const documentsIn = (spaceId: string) => {
    let loading = documents.get(spaceId)
    if (!loading) {
      loading = namedDocuments([spaceId]).then(
        (named) => named.get(spaceId) ?? new Map<string, NamedDocument>()
      )
      documents.set(spaceId, loading)
    }
    return loading
  }
  const movedPath = movedPathResolver()
  const named = (actor: ActivityActor): ActivityActor =>
    actor.kind === "agent" && agentNames.has(actor.id)
      ? { ...actor, name: agentNames.get(actor.id)! }
      : actor

  const runs: HomeRun[] = []
  const openRuns = new Map<string, OpenRun>()
  // A doc is listed once, in the newest run that touched it: Latest says who
  // changed it last, not everyone who did.
  const listedDocs = new Map<string, HomeRun>()
  const places = new Map<string, OpenPlace>()
  let listedRuns = 0
  // When a listed run last grew: no run can grow once the events are a
  // sitting's pause older than this.
  let lastListed = Infinity
  for (const event of events) {
    if (event.target.kind !== "doc" || !event.spaceId) continue
    const time = Date.parse(event.at)
    const key = `${event.actor.id}|${event.spaceId}`
    // Places count the last two weeks. Latest reaches further back only
    // until it is full, so a quiet Space still shows its last work; then it
    // reads on just far enough to finish the sittings it lists.
    const recent = time >= since
    if (!recent && listedRuns >= options.limit) {
      if (lastListed - time > RUN_GAP_MS) break
      const listed = openRuns.get(key)
      if (
        !listed ||
        listed.run.docs.length === 0 ||
        listed.oldest - time > RUN_GAP_MS
      ) {
        continue
      }
    }
    const byPath = await documentsIn(event.spaceId)
    let path = event.target.path
    let current = byPath.get(path)
    if (!current) {
      const moved = await movedPath(event.spaceId, path)
      if (moved) {
        path = moved
        current = byPath.get(moved)
      }
    }

    // A doc made later at a deleted doc's path is not the doc this event
    // is about.
    if (
      current?.documentId !== undefined &&
      event.target.documentId !== undefined &&
      event.target.documentId !== current.documentId
    ) {
      continue
    }

    // In one Space, a place is the doc's top-level folder.
    const placeId = options.spaceId
      ? path.includes("/")
        ? path.slice(0, path.indexOf("/"))
        : null
      : event.spaceId
    if (placeId !== null && recent) {
      let place = places.get(placeId)
      if (!place) {
        place = {
          days: Array.from({ length: HOME_DAYS }, () => new Set<string>()),
          who: Array.from({ length: HOME_DAYS }, () => new Map()),
          actors: new Map(),
          lastAt: event.at,
        }
        places.set(placeId, place)
      }
      const day = HOME_DAYS - 1 - (today - dayOf(time))
      place.days[day]?.add(path)
      const dayActors = place.who[day]
      if (
        dayActors &&
        dayActors.size < PLACE_ACTORS &&
        !dayActors.has(event.actor.id)
      ) {
        dayActors.set(event.actor.id, named(event.actor))
      }
      if (
        place.actors.size < PLACE_ACTORS &&
        !place.actors.has(event.actor.id)
      ) {
        place.actors.set(event.actor.id, named(event.actor))
      }
    }

    // A run lists docs a reader can open now.
    if (!current || current.archived) continue
    const docKey = `${event.spaceId}\n${path}`
    let open = openRuns.get(key)
    if (!open || open.oldest - time > RUN_GAP_MS) {
      const run: HomeRun = {
        id: event.id,
        actor: named(event.actor),
        spaceId: event.spaceId,
        at: event.at,
        docs: [],
        more: 0,
      }
      open = { run, docs: new Map(), oldest: time }
      openRuns.set(key, open)
      runs.push(run)
    }
    open.oldest = time
    if (open.run.docs.length > 0) lastListed = time
    const created = event.action === "doc.created"
    const listed = open.docs.get(path)
    if (listed) {
      if (created) listed.created = true
      continue
    }
    if (listedDocs.has(docKey)) continue
    const doc: HomeRunDoc = {
      path,
      title: current.title,
      formatId: current.formatId,
      at: event.at,
      created,
    }
    if (open.run.docs.length === 0) {
      listedRuns += 1
      lastListed = time
    }
    open.docs.set(path, doc)
    open.run.docs.push(doc)
    listedDocs.set(docKey, open.run)
  }

  // A place's sittings list only its own docs. A sitting that worked in
  // several folders shows in each of them, whole.
  const runsIn = new Map<string, HomeRun[]>()
  for (const run of runs) {
    if (!options.spaceId) {
      runsIn.set(run.spaceId, [...(runsIn.get(run.spaceId) ?? []), run])
      continue
    }
    const byFolder = new Map<string, HomeRunDoc[]>()
    for (const doc of run.docs) {
      const slash = doc.path.indexOf("/")
      if (slash === -1) continue
      const folder = doc.path.slice(0, slash)
      byFolder.set(folder, [...(byFolder.get(folder) ?? []), doc])
    }
    for (const [folder, docs] of byFolder) {
      runsIn.set(folder, [...(runsIn.get(folder) ?? []), { ...run, docs }])
    }
  }

  return {
    runs: newestRuns(runs, options.limit),
    ...(options.spaceId
      ? {
          editors: await editorsIn(
            events,
            await documentsIn(options.spaceId),
            (path) => movedPath(options.spaceId!, path),
            named
          ),
        }
      : {}),
    places: [...places]
      .map(
        ([id, place]): HomePlace => ({
          id,
          days: place.days.map((docs) => docs.size),
          who: place.who.map((actors) => [...actors.values()]),
          actors: [...place.actors.values()],
          lastAt: place.lastAt,
          runs: newestRuns(
            runsIn.get(id) ?? [],
            options.spaceId ? FOLDER_RUNS : SPACE_RUNS
          ),
        })
      )
      .sort((a, b) => b.lastAt.localeCompare(a.lastAt)),
  }
}

/** Runs that list something, newest first, with only their first docs named. */
function newestRuns(runs: readonly HomeRun[], limit: number): HomeRun[] {
  return (
    runs
      .filter((run) => run.docs.length > 0)
      // A row's time is when it last touched a doc it lists, which a folder
      // or a doc listed in a newer row can make earlier than its start.
      .map((run) => ({ ...run, at: run.docs[0]!.at }))
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, limit)
      .map((run) => ({
        ...run,
        docs: run.docs.slice(0, RUN_DOCS),
        more: Math.max(0, run.docs.length - RUN_DOCS),
      }))
  )
}

/** Who last changed each current doc, from events given newest first. */
async function editorsIn(
  events: readonly ActivityEvent[],
  documents: ReadonlyMap<string, NamedDocument>,
  movedPath: (path: string) => Promise<string | null>,
  named: (actor: ActivityActor) => ActivityActor
): Promise<HomeEditors> {
  const actors: ActivityActor[] = []
  const indexes = new Map<string, number>()
  const byPath: Record<string, number> = {}
  // A busy doc has many events; the path each was noted at resolves once.
  const resolved = new Set<string>()
  for (const event of events) {
    if (event.target.kind !== "doc") continue
    const recorded = event.target.path
    if (resolved.has(recorded)) continue
    let path = recorded
    let current = documents.get(path)
    if (!current) {
      path = (await movedPath(recorded)) ?? recorded
      current = documents.get(path)
    }
    // A doc made later at a deleted doc's path is not the doc this event is
    // about; an earlier path's own events may still be.
    if (
      current?.documentId !== undefined &&
      event.target.documentId !== undefined &&
      event.target.documentId !== current.documentId
    ) {
      continue
    }
    resolved.add(recorded)
    if (!current || current.archived || Object.hasOwn(byPath, path)) continue
    let index = indexes.get(event.actor.id)
    if (index === undefined) {
      index = actors.push(named(event.actor)) - 1
      indexes.set(event.actor.id, index)
    }
    byPath[path] = index
  }
  return { actors, byPath }
}

/** A person's Home pins as they stand now: moved docs followed, gone ones marked. */
export async function resolveHomePins(
  refs: readonly HomePinRef[],
  canRead: (spaceId: string) => boolean
): Promise<HomePin[]> {
  const readable = refs.filter((ref) => canRead(ref.spaceId))
  type Listing = Awaited<ReturnType<typeof listDocumentsWithAliases>> | null
  const bySpace = new Map<string, Promise<Listing>>()
  const listing = (spaceId: string): Promise<Listing> => {
    const known = bySpace.get(spaceId)
    if (known) return known
    const listed: Promise<Listing> = listDocumentsWithAliases({
      spaceId,
      includeArchived: true,
    }).catch(() => null)
    bySpace.set(spaceId, listed)
    return listed
  }
  const resolvePin = async (
    ref: HomePinRef,
    followed = false
  ): Promise<HomePin> => {
    const listed = await listing(ref.spaceId)
    if (!listed) return { ...ref, status: "missing" }
    const path = createDocAliasResolver(listed.aliases)(ref.path) ?? ref.path
    const document = listed.documents.find(
      (item) => item.kind === "document" && item.path === path
    )
    if (!document || document.kind !== "document") {
      // A Doc that moved to another Space the person can read: the pin
      // follows it there. Read only when the pin missed.
      const moved = followed ? null : await forwardOfPath(ref.spaceId, path).catch(() => null)
      return moved && canRead(moved.spaceId)
        ? resolvePin({ ...ref, spaceId: moved.spaceId, path: moved.path }, true)
        : { ...ref, status: "missing" }
    }
    return {
      spaceId: ref.spaceId,
      path,
      status: document.archived ? "archived" : "active",
      title: document.title,
      formatId: document.format.id,
      ...(document.updatedAt ? { updatedAt: document.updatedAt } : {}),
    }
  }
  const pins = await Promise.all(readable.map((ref) => resolvePin(ref)))
  const pictures = new Map(
    await Promise.all(
      [...new Set(pins.map((pin) => pin.spaceId))].map(
        async (spaceId) =>
          [
            spaceId,
            await pictureVersions(
              spaceId,
              pins.flatMap((pin) =>
                pin.spaceId === spaceId && pin.status === "active"
                  ? [pin.path]
                  : []
              )
            ).catch(() => new Map<string, string>()),
          ] as const
      )
    )
  )
  return withContentRevisions(
    pins.map((pin) => {
      const picture = pictures.get(pin.spaceId)?.get(pin.path)
      return picture ? { ...pin, picture } : pin
    }),
    (pin) =>
      pin.status === "active" ? { spaceId: pin.spaceId, path: pin.path } : null,
    (pin, revision) => ({ ...pin, revision })
  )
}
