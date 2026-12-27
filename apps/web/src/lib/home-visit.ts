import { useMemo, useState } from "react"
import type { ActivityActor } from "@worktable/types"
import { useIsSelf, useWorkspace } from "./queries"
import { useRecentOpens } from "./recent-opens"

// What is new to the reader on Home: work others did since they were last
// here that they have not opened. Kept on this device beside what they
// opened, so it costs no request; coming back later starts it afresh, so
// marks never pile up into something to clear.

const VISIT_KEY = "worktable-home-visit"
/** Being away longer than this starts a new visit. */
const AWAY_MS = 30 * 60_000
/** Before a first visit is on record, a day's work counts as new. */
const FIRST_MS = 24 * 60 * 60_000

interface Visit {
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

function readVisit(): Visit | null {
  try {
    const value = JSON.parse(
      localStorage.getItem(VISIT_KEY) ?? "null"
    ) as Partial<Visit> | null
    return typeof value?.since === "number" && typeof value.seen === "number"
      ? { since: value.since, seen: value.seen }
      : null
  } catch {
    return null
  }
}

function startVisit(): Visit {
  const visit = visitAt(Date.now(), readVisit())
  try {
    localStorage.setItem(VISIT_KEY, JSON.stringify(visit))
  } catch {
    // Without storage, a day's work counts as new each time.
  }
  return visit
}

function safeDecode(path: string): string {
  try {
    return decodeURIComponent(path)
  } catch {
    return path
  }
}

/** Whether someone else's change to a doc is new to the reader. */
export function useIsNew(): (
  spaceId: string,
  doc: { path: string; at: string },
  actor: ActivityActor
) => boolean {
  const [{ since }] = useState(startVisit)
  const isSelf = useIsSelf()
  const opens = useRecentOpens(useWorkspace().data?.id)
  const openedAt = useMemo(
    () => new Map(opens.map((open) => [safeDecode(open.path), open.at])),
    [opens]
  )
  return (spaceId, doc, actor) => {
    const at = Date.parse(doc.at)
    if (at <= since) return false
    if (actor.kind === "person" && isSelf(actor)) return false
    return (openedAt.get(`/spaces/${spaceId}/documents/${doc.path}`) ?? 0) < at
  }
}
