/**
 * Where a commented passage goes when its text is edited, decided from the
 * edit itself: the words before and after are compared, so the copy that was
 * changed is known, however often the same words appear elsewhere. The
 * server carries every open comment through each save with this.
 */

/** A passage after an edit, as offsets into the new text, end exclusive. */
export type PassageAfterEdit =
  | { state: "same" | "edited"; start: number; end: number }
  | { state: "removed" }
  /**
   * Part of a rewrite much larger than itself: a comparison word by word
   * says little about where it went. [start, end) is the new text that
   * replaced it, to look for its words in.
   */
  | { state: "rewritten"; start: number; end: number }

/** Old text [from, to) became new text [at, until). */
interface Change {
  from: number
  to: number
  at: number
  until: number
  /** Past the comparison's bound: what in it changed isn't known. */
  unknown?: true
}

/**
 * A change larger than twice a passage and this many characters more is a
 * rewrite around it, rather than an edit of it.
 */
const REWRITE_MARGIN = 64

/** Past this many token edits, the middle of a change counts as one rewrite. */
const MAX_EDIT_DISTANCE = 1000

function tokens(text: string): string[] {
  return text.match(/[\p{L}\p{N}]+|\s+|[^\p{L}\p{N}\s]/gu) ?? []
}

/** Shortest edit script between two token lists (Myers), or null past the bound. */
function editScript(
  a: readonly string[],
  b: readonly string[]
): ("=" | "-" | "+")[] | null {
  const n = a.length
  const m = b.length
  const max = Math.min(n + m, MAX_EDIT_DISTANCE)
  const offset = max + 1
  const v = new Int32Array(2 * max + 3)
  const trace: Int32Array[] = []
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice())
    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!)
          ? v[offset + k + 1]!
          : v[offset + k - 1]! + 1
      let y = x - k
      while (x < n && y < m && a[x] === b[y]) {
        x++
        y++
      }
      v[offset + k] = x
      if (x >= n && y >= m) {
        // Walk back through the saved rows to read the script.
        const script: ("=" | "-" | "+")[] = []
        let cx = n
        let cy = m
        for (let back = d; back > 0; back--) {
          const row = trace[back]!
          const ck = cx - cy
          const down =
            ck === -back ||
            (ck !== back && row[offset + ck - 1]! < row[offset + ck + 1]!)
          const pk = down ? ck + 1 : ck - 1
          const px = row[offset + pk]!
          const py = px - pk
          while (cx > px && cy > py) {
            script.push("=")
            cx--
            cy--
          }
          script.push(down ? "+" : "-")
          if (down) cy--
          else cx--
        }
        while (cx > 0 && cy > 0) {
          script.push("=")
          cx--
          cy--
        }
        return script.reverse()
      }
    }
  }
  return null
}

/**
 * The changes from one text to the other, at word level. Changes separated
 * only by spaces count as one, so a rewritten phrase is one change rather
 * than a word swapped here and there.
 */
function changes(before: string, after: string): Change[] {
  let head = 0
  const shorter = Math.min(before.length, after.length)
  while (head < shorter && before[head] === after[head]) head++
  let tail = 0
  while (
    tail < shorter - head &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  )
    tail++
  // Keep whole words at the edges, so the tokens line up.
  while (head > 0 && /[\p{L}\p{N}]/u.test(before[head - 1]!)) head--
  while (tail > 0 && /[\p{L}\p{N}]/u.test(before[before.length - tail]!)) tail--
  const a = tokens(before.slice(head, before.length - tail))
  const b = tokens(after.slice(head, after.length - tail))
  if (a.length === 0 && b.length === 0) return []
  const script = editScript(a, b)
  if (!script) {
    return [
      {
        from: head,
        to: before.length - tail,
        at: head,
        until: after.length - tail,
        unknown: true,
      },
    ]
  }
  const found: Change[] = []
  let x = head
  let y = head
  let i = 0
  let j = 0
  let open: Change | null = null
  let gap: { x: number; y: number } | null = null
  for (const step of script) {
    if (step === "=") {
      const token = a[i]!
      if (open && !gap && /^\s+$/.test(token)) gap = { x, y }
      else if (open && !/^\s+$/.test(token)) {
        found.push(open)
        open = null
        gap = null
      }
      x += token.length
      y += b[j]!.length
      i++
      j++
      continue
    }
    if (open && gap) {
      // Only spaces since the last change: it goes on.
      gap = null
    } else if (!open) open = { from: x, to: x, at: y, until: y }
    if (step === "-") {
      x += a[i]!.length
      i++
      open.to = x
    } else {
      y += b[j]!.length
      j++
      open.until = y
    }
    open.to = Math.max(open.to, x)
    open.until = Math.max(open.until, y)
  }
  if (open) found.push(open)
  return joinRewrites(found)
}

/**
 * Changes close together are one rewrite: a few words that happen to read
 * the same between two changes, each larger than them, join them, as a
 * rewritten paragraph keeps its "the" and "and". Joined changes are larger,
 * so a whole rewrite joins up.
 */
function joinRewrites(found: Change[]): Change[] {
  const size = (change: Change) =>
    Math.max(change.to - change.from, change.until - change.at)
  const joined: Change[] = []
  for (const change of found) {
    let next = change
    while (joined.length > 0) {
      const last = joined[joined.length - 1]!
      const between = next.from - last.to
      if (between > size(last) || between > size(next)) break
      joined.pop()
      next = { from: last.from, to: next.to, at: last.at, until: next.until }
    }
    joined.push(next)
  }
  return joined
}

/** Where a place in the old text is in the new one. */
function moved(
  changes: readonly Change[],
  at: number,
  side: "start" | "end"
): number {
  let shift = 0
  for (const change of changes) {
    if (change.from < at && at < change.to)
      return side === "start" ? change.at : change.until
    // An insertion right at the passage stays outside it.
    const before =
      side === "start"
        ? change.to <= at
        : change.to < at || (change.to === at && change.from < change.to)
    if (!before) break
    shift = change.until - change.to
  }
  return at + shift
}

/**
 * An edit from `before` to `after`, compared once, that carries passages of
 * the old text into the new. Untouched, a passage moves with the text around
 * it. Edited, it covers what is there now, including a rewrite of just its
 * own words. Removed, when its words went and nothing was written in their
 * place. Rewritten, when it was part of a much larger rewrite: the caller
 * looks for it again in the text that replaced it.
 */
export function textEdit(
  before: string,
  after: string
): { passage(start: number, end: number): PassageAfterEdit } {
  const all = changes(before, after)
  return {
    passage(start, end) {
      const touching = all.filter((change) =>
        change.from === change.to
          ? start < change.from && change.from < end
          : change.from < end && change.to > start
      )
      if (touching.length === 0) {
        return {
          state: "same",
          start: moved(all, start, "start"),
          end: moved(all, end, "end"),
        }
      }
      // Within a large rewrite, the words that line up are as likely
      // another sentence's as its own.
      const limit = 2 * (end - start) + REWRITE_MARGIN
      if (
        touching.some(
          (change) =>
            change.unknown ||
            (change.until > change.at &&
              Math.max(change.to - change.from, change.until - change.at) >
                limit)
        )
      ) {
        return {
          state: "rewritten",
          start: Math.min(...touching.map((change) => change.at)),
          end: Math.max(...touching.map((change) => change.until)),
        }
      }
      const within = touching.find(
        (change) => change.from <= start && end <= change.to
      )
      if (within) {
        // Its words were part of a change. A rewrite of about them follows it.
        if (
          within.until > within.at &&
          2 * (end - start) >= within.to - within.from
        )
          return trimmed(after, within.at, within.until)
        return { state: "removed" }
      }
      return trimmed(after, moved(all, start, "start"), moved(all, end, "end"))
    },
  }
}

function trimmed(text: string, start: number, end: number): PassageAfterEdit {
  while (start < end && /\s/.test(text[start]!)) start++
  while (end > start && /\s/.test(text[end - 1]!)) end--
  return end > start ? { state: "edited", start, end } : { state: "removed" }
}
