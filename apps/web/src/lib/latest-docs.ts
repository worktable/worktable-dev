import type {
  ActivityActor,
  DocumentSummary,
  HomeFeed,
  HomeRun,
  HomeRunDoc,
} from "@worktable/types"
import { editorOf, newestDocuments } from "./space-files"

// Which docs stand for the newest work, on Home and in a Space. The phone app
// picks them the same way, from here.

/**
 * What a sitting is known by: its newest doc, before any picture it
 * uploaded along the way.
 */
export function leadDoc(run: Pick<HomeRun, "docs">): HomeRunDoc | undefined {
  return (
    run.docs.find((doc) => doc.formatId !== "worktable.file") ?? run.docs[0]
  )
}

/** A doc, and whose change to it is the newest. */
export interface GroupDoc {
  doc: HomeRunDoc
  actor: ActivityActor
}

/**
 * A Space's newest docs, each once: first what each sitting was mostly
 * about, then everything else those sittings touched, newest first.
 */
export function groupDocs(
  runs: HomeRun[],
  limit: number
): { shown: GroupDoc[]; rest: GroupDoc[]; uncounted: number } {
  const shown: GroupDoc[] = []
  const rest: GroupDoc[] = []
  const seen = new Set<string>()
  let uncounted = 0
  for (const run of runs) {
    const docs = run.docs.filter((doc) => !seen.has(doc.path))
    uncounted += run.more
    const lead = shown.length < limit ? leadDoc({ docs }) : undefined
    for (const doc of docs) {
      seen.add(doc.path)
      ;(doc === lead ? shown : rest).push({ doc, actor: run.actor })
    }
  }
  const newest = (a: GroupDoc, b: GroupDoc) =>
    Date.parse(b.doc.at) - Date.parse(a.doc.at)
  rest.sort(newest)
  // One sitting alone still fills its place.
  while (shown.length < limit && rest.length > 0) shown.push(rest.shift()!)
  shown.sort(newest)
  return { shown, rest, uncounted }
}

/** A doc on a shelf: what one sitting made or changed, or a doc on its own. */
export interface ShelfCard {
  doc: DocumentSummary | HomeRunDoc
  actor?: ActivityActor
  created: boolean
  at?: string
  more: HomeRunDoc[]
  uncounted: number
}

/**
 * The newest work as cards, one a sitting, then the newest docs until the
 * shelf is full, so a place that has gone quiet still shows what it holds.
 */
export function shelfCards(
  runs: readonly HomeRun[],
  documents: readonly DocumentSummary[],
  feed: HomeFeed | undefined,
  limit: number
): ShelfCard[] {
  const cards = runs.slice(0, limit).map((run): ShelfCard => {
    const lead = leadDoc(run)!
    return {
      doc: lead,
      actor: run.actor,
      created: lead.created,
      at: lead.at,
      more: run.docs.filter((doc) => doc !== lead),
      uncounted: run.more,
    }
  })
  if (cards.length === limit) return cards
  const listed = new Set(runs.flatMap((run) => run.docs.map((doc) => doc.path)))
  for (const document of newestDocuments(documents)) {
    if (cards.length === limit) break
    if (listed.has(document.path)) continue
    cards.push({
      doc: document,
      actor: editorOf(feed?.editors, document.path),
      created:
        document.createdAt !== undefined &&
        document.createdAt === document.updatedAt,
      at: document.updatedAt,
      more: [],
      uncounted: 0,
    })
  }
  return cards
}

// ── What is new since someone was last on Home ─────────────

/** Being away longer than this starts a new visit. */
const AWAY_MS = 30 * 60_000
/** Before a first visit is on record, a day's work counts as new. */
const FIRST_MS = 24 * 60 * 60_000

export interface Visit {
  /** Work after this is new. */
  since: number
  /** When the reader was last on Home. */
  seen: number
}

/** The visit under way at `now`, given the last one on record. */
export function visitAt(now: number, last: Visit | null): Visit {
  if (!last) return { since: now - FIRST_MS, seen: now }
  return {
    since: now - last.seen > AWAY_MS ? last.seen : last.since,
    seen: now,
  }
}

/** How strongly a day shows on the two-week tracker, from 0 to 4. */
export function activityLevel(count: number): number {
  if (count <= 0) return 0
  if (count <= 2) return 1
  if (count <= 5) return 2
  if (count <= 12) return 3
  return 4
}
