// ============================================================
// Where a Doc went when it moved to another Space
// ============================================================
//
// A move between Spaces leaves a forward in the Space the Doc left:
// `spaces/<space>/doc-departures.json` maps the path it had to its durable id
// and the Space it went to. After path reuse an identity-only forward uses
// a NUL-prefixed key that no document path can have. The same size and
// age bounds apply to both. Nothing else in the workspace maps an id to its
// Space, so a stale address (an old URL, a pin, a library entry or a share
// link written before the move) finds the Doc through it. It is a file of its
// own because an older build that rewrites `doc-aliases.json` drops fields it
// doesn't know.
//
// It is read only when a lookup misses, so a hit pays nothing. The lifecycle
// journal writes it, in the same transaction as the move.

import { join } from "node:path"
import { DocumentIdSchema, type DocumentId } from "@worktable/types"
import { z } from "zod"
import { readReplacedRegularFile } from "./bounded-file.ts"
import { analyzeDocumentPath } from "./document-path.ts"
import { getSpacesDir } from "./workspace.ts"

export const DOC_DEPARTURES_FILE = "doc-departures.json"
export const DOC_DEPARTURES_MAX_BYTES = 4 * 1024 * 1024
/** How long a departed path stays reserved for the Doc that left it. */
export const DEPARTURE_RESERVES_MS = 30 * 24 * 60 * 60 * 1000
/** The most forwards a Space keeps; the oldest go first. */
const MAX_DEPARTURES = 10_000
/** A Doc moved on again is followed this many Spaces at most. */
const MAX_HOPS = 8

const DepartureSchema = z
  .object({
    documentId: DocumentIdSchema,
    spaceId: z.string().min(1).max(128),
    at: z.string().min(1),
  })
  .strict()

const DeparturesFileSchema = z
  .object({
    type: z.literal("worktable.doc-departures"),
    version: z.literal(1),
    departures: z.record(z.string().min(1).max(4096), DepartureSchema),
  })
  .strict()

export type DocDeparture = z.infer<typeof DepartureSchema>
export type DocDepartures = Record<string, DocDeparture>

export function docDeparturesPath(spaceId: string): string {
  return join(getSpacesDir(), spaceId, DOC_DEPARTURES_FILE)
}

/** The forwards a file holds; none for a missing file. Throws on a bad one. */
export function parseDocDepartures(text: string | null): DocDepartures {
  if (text === null) return {}
  const parsed = DeparturesFileSchema.safeParse(JSON.parse(text))
  if (!parsed.success) throw new Error("Doc departures file is invalid")
  return parsed.data.departures
}

export function serializeDocDepartures(departures: DocDepartures): string {
  return `${JSON.stringify(
    { type: "worktable.doc-departures", version: 1, departures },
    null,
    2
  )}\n`
}

function keyOf(path: string): string | null {
  return analyzeDocumentPath(path).comparisonKey
}

/** The forward at a path, as the catalog compares paths. */
export function departureAtIn(
  departures: DocDepartures,
  path: string
): { path: string; departure: DocDeparture } | null {
  const own = departures[path]
  if (own) return { path, departure: own }
  const key = keyOf(path)
  if (!key) return null
  for (const [candidate, departure] of Object.entries(departures)) {
    if (candidate.startsWith("\0")) continue
    if (keyOf(candidate) === key) return { path: candidate, departure }
  }
  return null
}

/**
 * Add a forward for a Doc that leaves `path`, dropping any other at that
 * path and the oldest past the limit.
 */
export function withDeparture(
  departures: DocDepartures,
  path: string,
  departure: DocDeparture
): DocDepartures {
  const next = withoutDepartureAt(departures, path, departure.documentId)
  next[path] = departure
  const paths = Object.keys(next).sort((a, b) =>
    next[a]!.at < next[b]!.at ? -1 : next[a]!.at > next[b]!.at ? 1 : 0
  )
  for (const old of paths.slice(0, Math.max(0, paths.length - MAX_DEPARTURES))) {
    delete next[old]
  }
  return next
}

/** Free a path without losing an earlier occupant's identity forward. */
export function withoutDepartureAt(
  departures: DocDepartures,
  path: string,
  incoming: DocumentId
): DocDepartures {
  const next: DocDepartures = { ...departures }
  const found = departureAtIn(next, path)
  if (found) {
    delete next[found.path]
    const prior = found.departure
    if (prior.documentId !== incoming) {
      const key = "\0" + prior.documentId
      if (!next[key] || next[key].at < prior.at) next[key] = prior
    }
  }
  return next
}

/** Whether a forward still keeps its path for the Doc that left it. */
export function departureReserves(
  departure: DocDeparture,
  now = Date.now()
): boolean {
  const at = Date.parse(departure.at)
  return Number.isFinite(at) && now - at < DEPARTURE_RESERVES_MS
}

/** A Space's forwards; none when it has none or they can't be read. */
export async function readDocDepartures(spaceId: string): Promise<DocDepartures> {
  try {
    return parseDocDepartures(
      await readReplacedRegularFile(
        docDeparturesPath(spaceId),
        DOC_DEPARTURES_MAX_BYTES
      )
    )
  } catch {
    // Missing, or unreadable: a forward is a convenience, so none.
    return {}
  }
}

export interface MovedDocument {
  spaceId: string
  documentId: DocumentId
  path: string
}

/**
 * Where a Doc that left a Space is now: its Space, id and path, following
 * later moves. Null when it is gone. Reads as Worktable itself, so callers
 * decide whether the asker may know where it went.
 */
export async function locateDepartedDocument(
  spaceId: string,
  documentId: DocumentId
): Promise<MovedDocument | null> {
  const [{ readDocumentInventory }, { runWithoutTeamIdentity }] =
    await Promise.all([
      import("./document-inventory.ts"),
      import("./team-policy.ts"),
    ])
  return runWithoutTeamIdentity(async () => {
    let at = spaceId
    for (let hop = 0; hop < MAX_HOPS; hop += 1) {
      const departures = await readDocDepartures(at)
      const next = Object.values(departures)
        .filter((departure) => departure.documentId === documentId)
        .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))[0]
      if (!next) return null
      try {
        const entry = (await readDocumentInventory(next.spaceId)).entries.get(
          documentId
        )
        if (entry) return { spaceId: next.spaceId, documentId, path: entry.path }
      } catch {
        return null
      }
      at = next.spaceId
    }
    return null
  })
}

/**
 * Where the Doc that was at `path` in a Space went, when it moved to another
 * Space. Read only after a lookup there missed.
 */
export async function forwardOfPath(
  spaceId: string,
  path: string
): Promise<MovedDocument | null> {
  const found = departureAtIn(await readDocDepartures(spaceId), path)
  if (!found) return null
  return locateDepartedDocument(spaceId, found.departure.documentId)
}

/**
 * The forward for a reader: where the Doc went, only when they may read the
 * Space it is in now. Anyone else gets nothing, as for any missing Doc.
 */
export async function readableForwardOfPath(
  spaceId: string,
  path: string
): Promise<{ spaceId: string; path: string } | null> {
  const moved = await forwardOfPath(spaceId, path).catch(() => null)
  if (!moved) return null
  const { canAccessSpace } = await import("./team-policy.ts")
  return canAccessSpace(moved.spaceId, "read")
    ? { spaceId: moved.spaceId, path: moved.path }
    : null
}

/**
 * The forward for a lookup that missed: at the path asked for, or at the
 * path an old name of it leads to.
 */
export async function readableForwardAfterMiss(
  spaceId: string,
  path: string
): Promise<{ spaceId: string; path: string } | null> {
  const direct = await readableForwardOfPath(spaceId, path)
  if (direct) return direct
  try {
    const { resolveDocAlias } = await import("./doc-aliases.ts")
    const resolved = (await resolveDocAlias(spaceId, path)).path
    return resolved && resolved !== path
      ? await readableForwardOfPath(spaceId, resolved)
      : null
  } catch {
    return null
  }
}
