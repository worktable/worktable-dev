import type { ActivityActor, ActivityEntry } from "@worktable/types"
import { humanizeSegment } from "./tree.ts"

/** A piece of a line: words, someone's name, or what they did it to. */
export type ActivityPart = string | { who: ActivityActor } | { what: true }

/** A folder, or a Doc with no title to go by, named as the sidebar names it. */
const lastSegment = (path: string) =>
  humanizeSegment(path.split("/").at(-1) ?? path)

/** The folder a path sits in; empty at the top of a Space. */
const folderOf = (path: string) => path.split("/").slice(0, -1).join("/")

/** Whether a line's target can still be opened. A folder has no page. */
export const activityOpens = ({ target }: ActivityEntry) =>
  target.kind !== "doc" || (!target.folder && !target.missing)

/** What a line calls the thing it is about. */
export function activityTarget(entry: ActivityEntry): string {
  const { target } = entry
  if (target.kind === "thread") return target.title ?? "a thread"
  if (target.kind === "collection") return target.name ?? target.collectionId
  return (
    target.title ??
    (activityOpens(entry)
      ? (target.path.split("/").at(-1) ?? target.path)
      : lastSegment(target.path))
  )
}

/** Whether a line covers records whose changes were kept. */
export const activityHasChanges = (entry: ActivityEntry) =>
  entry.target.kind === "collection" &&
  entry.spaceId !== null &&
  entry.action !== "records.removed" &&
  Boolean(entry.records?.length) &&
  Boolean(entry.calls?.length)

const some = (one: string, many: string) => (count: number | undefined) =>
  (count ?? 1) === 1 ? one : `${count} ${many}`
const docs = some("a doc", "docs")
const records = some("a record", "records")
const changes = some("a change", "changes")

const what = { what: true } as const

/** "moved X to Plans", "renamed X", or "moved X out of Notes" at the top. */
function moved(entry: ActivityEntry): ActivityPart[] {
  const { target } = entry
  if (target.kind !== "doc") return []
  const from = entry.from ?? target.path
  const was = folderOf(from)
  const now = folderOf(entry.to ?? target.path)
  if (was === now)
    return target.folder
      ? [` renamed the folder ${lastSegment(from)} to `, what]
      : [" renamed ", what]
  const count = entry.count ?? 1
  const under =
    !target.folder && count > 1 ? ` and ${docs(count - 1)} under it` : ""
  return [
    target.folder ? " moved the folder " : " moved ",
    what,
    under + (now ? ` to ${lastSegment(now)}` : ` out of ${lastSegment(was)}`),
  ]
}

/** What someone did, after their name. */
function did(entry: ActivityEntry): ActivityPart[] {
  const times = entry.repeats > 1 ? ` ${entry.repeats} times` : ""
  const about =
    entry.category === "instruction" ? "an instruction" : "a comment"
  switch (entry.action) {
    case "doc.created":
      return [" created ", what]
    case "doc.edited":
      return [" edited ", what, times]
    case "doc.archived":
      return [" archived ", what]
    case "doc.restored":
      return [" restored ", what]
    case "doc.moved":
      return moved(entry)
    case "doc.deleted": {
      const count = entry.count ?? 1
      return entry.target.kind === "doc" && entry.target.folder
        ? [` deleted ${docs(count)} in the folder `, what]
        : [
            " deleted ",
            what,
            count > 1 ? ` and ${docs(count - 1)} under it` : "",
          ]
    }
    case "doc.kept":
      return [" kept ", what]
    case "doc.madeTemporary":
      return [" made ", what, " temporary"]
    case "doc.pinned":
      return [" pinned ", what]
    case "doc.unpinned":
      return [" unpinned ", what]
    case "comment.created":
      return entry.category === "instruction"
        ? [" left an instruction on ", what]
        : [" commented on ", what]
    case "comment.replied":
      return [" replied to a comment on ", what]
    case "comment.resolved":
      return [` resolved ${about} on `, what]
    case "thread.started":
      return [" started ", what]
    case "thread.replied":
      return [" replied in ", what, times]
    case "records.added":
      return [` added ${records(entry.count)} to `, what]
    case "records.updated":
      return entry.reverted
        ? [
            ` reverted ${changes(entry.count)}`,
            ...(entry.reverted.of ? [" by ", { who: entry.reverted.of }] : []),
            " in ",
            what,
          ]
        : [` updated ${records(entry.count)} in `, what]
    case "records.removed":
      return [` removed ${records(entry.count)} from `, what]
    case "records.archived":
      return [` archived ${records(entry.count)} in `, what]
    case "records.restored":
      return [` restored ${records(entry.count)} in `, what]
    case "collection.added":
      return [" added the collection ", what]
    case "collection.changed":
      return [" changed the fields of ", what]
  }
}

const passive: Partial<Record<ActivityEntry["action"], string>> = {
  "doc.archived": " was archived",
  "doc.edited": " changed outside Worktable",
  "doc.created": " was added",
}

/** One plain sentence: who did what to which thing. */
export const activitySentence = (entry: ActivityEntry): ActivityPart[] =>
  entry.actor.kind === "system"
    ? [what, passive[entry.action] ?? " changed"]
    : [{ who: entry.actor }, ...did(entry)]
