import type { PendingCursor } from "./cursor.ts"
import type { Directory, WorktableEntry } from "./directory.ts"
import { describeWorktable } from "./errors.ts"
import { dataResult, type ToolResult } from "./tool.ts"

type Named = Pick<WorktableEntry, "handle" | "name" | "isDefault">

/** One Worktable's answer, in the order the router asked. */
export type PerWorktable<T> = Array<{ worktable: Named; result: T }>

function answered(results: PerWorktable<ToolResult>) {
  return results.filter(
    (entry): entry is { worktable: Named; result: ToolResult & { structuredContent: Record<string, unknown> } } =>
      !entry.result.isError && !!entry.result.structuredContent
  )
}

function joinedNotices(values: unknown[]): string | undefined {
  const notices = [...new Set(values.filter((value): value is string => typeof value === "string" && !!value))]
  return notices.length ? notices.join("\n\n") : undefined
}

/** Adds which Worktable an item came from, unless it already says. */
function tagged(item: unknown, worktable: Named): unknown {
  if (!item || typeof item !== "object" || Array.isArray(item) || "worktable" in item) return item
  return { ...item, worktable: { handle: worktable.handle, name: worktable.name } }
}

/** First of each list, then second of each, and so on. */
function interleave<T>(lists: T[][]): T[] {
  const merged: T[] = []
  for (let rank = 0; lists.some((list) => rank < list.length); rank++)
    for (const list of lists) if (rank < list.length) merged.push(list[rank]!)
  return merged
}

function lateLine(late: Named[], refused: Named[] = []): string[] {
  const them = (worktables: Named[]) => (worktables.length === 1 ? "it" : "them")
  return [
    ...(late.length
      ? [`${late.map(describeWorktable).join(", ")} can't be reached right now, so these results leave ${them(late)} out.`]
      : []),
    ...(refused.length
      ? [`${refused.map(describeWorktable).join(", ")} didn't accept this agent's sign-in, so these results leave ${them(refused)} out.`]
      : []),
  ]
}

/** The list of Worktables in `worktable_state`'s form. */
export function worktableList(directory: Directory) {
  return directory.worktables.map((worktable) => ({
    handle: worktable.handle,
    name: worktable.name,
    kind: worktable.kind,
    isDefault: worktable.isDefault,
    access: worktable.access,
    spaces: worktable.spaces.map(({ id, name }) => ({ id, name })),
    available: worktable.available,
  }))
}

/**
 * `worktable_state` without a Space: the answering Worktable's own state,
 * with its list of Worktables replaced by every one the agent is in.
 */
export function mergeState(result: ToolResult, directory: Directory): ToolResult {
  if (result.isError || !result.structuredContent) return result
  const worktables = worktableList(directory)
  const structuredContent = { ...result.structuredContent, worktables }
  const content = result.content.map((item, index) => {
    if (index !== 0 || item.type !== "text" || typeof item.text !== "string") return item
    try {
      const data: unknown = JSON.parse(item.text)
      if (!data || typeof data !== "object" || Array.isArray(data)) return item
      return { ...item, text: JSON.stringify({ ...data, worktables }) }
    } catch {
      return item
    }
  })
  return { ...result, content, structuredContent }
}

/**
 * Search across Worktables. Servers return no scores that compare across
 * Worktables, so results interleave by each one's own rank, in the order
 * asked (the Default first). Each `worktable_search` item says where it came
 * from; `search` items can't take a field, and their ids carry it instead.
 */
export function mergeSearch(
  tool: string,
  results: PerWorktable<ToolResult>,
  late: Named[],
  options: { maxResults?: number; refused?: Named[] } = {}
): ToolResult | undefined {
  const ok = answered(results)
  if (ok.length === 0) return results.find((entry) => entry.result.isError)?.result
  let cut = false
  const list = (key: string, tag: boolean, limit?: number) => {
    const merged = interleave(
      ok.map(({ worktable, result }) => {
        const items = result.structuredContent[key]
        if (!Array.isArray(items)) return []
        return tag ? items.map((item) => tagged(item, worktable)) : items
      })
    )
    if (limit === undefined || merged.length <= limit) return merged
    cut = true
    return merged.slice(0, limit)
  }
  // The same limits one Worktable's search keeps: up to 50 by meaning,
  // maxResults matches by exact text.
  const data: Record<string, unknown> = {
    results: list("results", tool !== "search", tool === "search" ? undefined : Math.min(options.maxResults ?? 50, 50)),
  }
  if (tool !== "search") {
    const has = (key: string) => ok.some(({ result }) => result.structuredContent[key] !== undefined)
    if (has("matches")) data["matches"] = list("matches", true, options.maxResults)
    if (has("skipped")) data["skipped"] = ok.flatMap(({ worktable, result }) => {
      const skipped = result.structuredContent["skipped"]
      return Array.isArray(skipped) ? skipped.map((item) => tagged(item, worktable)) : []
    })
    if (has("total"))
      data["total"] = ok.reduce((sum, { result }) => {
        const total = result.structuredContent["total"]
        return sum + (typeof total === "number" ? total : 0)
      }, 0)
    if (has("truncated") || cut)
      data["truncated"] = cut || ok.some(({ result }) => result.structuredContent["truncated"] === true)
    if (has("corrected"))
      data["corrected"] = [
        ...new Set(ok.flatMap(({ result }) => {
          const corrected = result.structuredContent["corrected"]
          return Array.isArray(corrected) ? corrected : []
        })),
      ]
    const scope = ok[0]!.result.structuredContent["scope"]
    if (scope !== undefined) data["scope"] = scope
  }
  // A Worktable that answered with an error is named with it, so missing
  // results never read as nothing found there.
  const failed = results
    .filter(({ result }) => result.isError)
    .map(({ worktable, result }) => {
      const reason = result.content.find((item) => item.type === "text")?.text
      return `${describeWorktable(worktable)} couldn't search${reason ? `: ${reason}` : "."}`
    })
  // In the data's notices, which every search lists: some clients show the agent only the data.
  const notices = joinedNotices([
    ...lateLine(late, options.refused),
    ...failed,
    ...ok.map(({ result }) => result.structuredContent["notices"]),
  ])
  if (notices) data["notices"] = notices
  return dataResult(data)
}

/**
 * Pending across Worktables: counts add up and items come oldest first,
 * each saying where it came from. The cursor moves only for the Worktables
 * whose answer is in this result, so an answer that never reaches the agent
 * is asked for again from where the agent last was.
 */
export function mergePending(
  results: PerWorktable<ToolResult>,
  cursor: PendingCursor,
  revision: number
): { result: ToolResult; cursor: PendingCursor } | undefined {
  const ok = answered(results).filter(({ result }) => typeof result.structuredContent["revision"] === "number")
  if (ok.length === 0) return undefined
  const next: PendingCursor = { ...cursor }
  for (const { worktable, result } of ok) next[worktable.handle] = result.structuredContent["revision"] as number
  const sum = (key: string) =>
    ok.reduce((total, { result }) => {
      const value = result.structuredContent[key]
      return total + (typeof value === "number" ? value : 0)
    }, 0)
  const data: Record<string, unknown> = { revision, count: sum("count") }
  if (ok.some(({ result }) => Array.isArray(result.structuredContent["items"])))
    data["items"] = ok
      .flatMap(({ worktable, result }) => {
        const items = result.structuredContent["items"]
        return Array.isArray(items) ? items.map((item) => tagged(item, worktable)) : []
      })
      .map((item, index) => ({ item, index }))
      .sort((a, b) => {
        const at = (value: unknown) => String((value as { at?: unknown }).at ?? "")
        return at(a.item) < at(b.item) ? -1 : at(a.item) > at(b.item) ? 1 : a.index - b.index
      })
      .map(({ item }) => item)
  const more = sum("more")
  if (more > 0) data["more"] = more
  const notices = joinedNotices(ok.map(({ result }) => result.structuredContent["notices"]))
  if (notices) data["notices"] = notices
  return { result: dataResult(data), cursor: next }
}
