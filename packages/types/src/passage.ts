/**
 * A passage a comment is about, found again by its words rather than by a
 * position, so it survives rewrites of the text around it. The page matches
 * it against the text on screen and the server against a Doc's Markdown;
 * both use this one rule so they agree on where a comment belongs.
 */
export interface PassageSelector {
  /** The selected text. */
  quote: string
  /** Text just before the quote, to tell repeated quotes apart. */
  prefix?: string
  /** Text just after the quote. */
  suffix?: string
}

export interface PassageMatch {
  /** Offsets into the searched text, end exclusive. */
  start: number
  end: number
  /** Exact when the quote is still there word for word. */
  match: "exact" | "fuzzy"
}

/**
 * Whether an edit removed the words a comment is about (its target's
 * `removed`). Here, free of the schemas, so the editor can ask.
 */
export function annotationTextRemoved(target: object): boolean {
  return "removed" in target && target.removed === true
}

/** How much text either side of a quote a selector keeps. */
export const PASSAGE_CONTEXT_LENGTH = 32

/** Fewer words than this are too little to recognize once reworded. */
const FUZZY_MIN_WORDS = 4
/** Share of the quote's words a reworded passage must still have. */
const FUZZY_MIN_SHARE = 0.75
/**
 * A longer quote is a long stretch of a Doc; reworded, it is no longer
 * looked for word by word. Keeps the search quick whatever a comment holds.
 */
const FUZZY_MAX_WORDS = 400
/** Reworded stretches weighed by their context, the closest first. */
const FUZZY_CANDIDATES = 16
/** Characters of context a reworded stretch must have beside it, about a word. */
const BESIDE_CONTEXT = 4

export function normalizePassageText(value: string): string {
  return value.replace(/\s+/g, " ").trim()
}

/** The text and its context either side of one range, as a selector stores them. */
export function passageSelector(
  text: string,
  start: number,
  end: number
): PassageSelector {
  return {
    quote: text.slice(start, end),
    prefix: text.slice(Math.max(0, start - PASSAGE_CONTEXT_LENGTH), start),
    suffix: text.slice(end, end + PASSAGE_CONTEXT_LENGTH),
  }
}

/** Text with whitespace runs collapsed, and the offset each character came from. */
function collapse(text: string): { text: string; from: number[] } {
  const chars: string[] = []
  const from: number[] = []
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!
    if (/\s/.test(char)) {
      if (chars.length > 0 && chars[chars.length - 1] !== " ") {
        chars.push(" ")
        from.push(index)
      }
      continue
    }
    chars.push(char)
    from.push(index)
  }
  return { text: chars.join(""), from }
}

/** A text as passages are looked for in it, kept for the next search. */
interface Prepared {
  text: string
  haystack: { text: string; from: number[] }
  lower?: string
  words?: Word[]
}

/**
 * The texts searched last, prepared once: a page marks every comment, and
 * the server carries every comment through an edit, in the same text.
 */
const prepared: Prepared[] = []

function prepare(text: string): Prepared {
  const found = prepared.find((entry) => entry.text === text)
  if (found) return found
  const entry: Prepared = { text, haystack: collapse(text) }
  prepared.unshift(entry)
  if (prepared.length > 2) prepared.pop()
  return entry
}

/** Lower case that keeps every character at its offset. */
function lowerInPlace(text: string): string {
  return Array.from(text, (char) => {
    const lower = char.toLowerCase()
    return lower.length === char.length ? lower : char
  }).join("")
}

/**
 * The occurrence of `quote` whose surroundings best match the context; ties
 * go to the first. `strict` takes only one whose surroundings agree with it.
 */
function bestOccurrence(
  text: string,
  quote: string,
  prefix: string,
  suffix: string,
  within: { start: number; end: number },
  strict: boolean
): number {
  let best = -1
  let bestScore = -1
  for (
    let at = text.indexOf(quote, within.start);
    at !== -1 && at + quote.length <= within.end;
    at = text.indexOf(quote, at + 1)
  ) {
    const context = readContext(text, at, at + quote.length, prefix, suffix)
    const score = context.before + context.after
    if (strict && !agrees(context, prefix, suffix)) continue
    if (score > bestScore) {
      best = at
      bestScore = score
    }
  }
  return best
}

/**
 * How many characters next to a stretch of text read as the context does,
 * counted out from the stretch on each side, past spaces right beside it.
 * `text` has its spaces collapsed. Reads the text in place: a common quote
 * is weighed at each of its many places.
 */
function readContext(
  text: string,
  start: number,
  end: number,
  prefix: string,
  suffix: string
): { before: number; after: number } {
  const low = Math.max(0, start - prefix.length - 1)
  let at = start - 1
  while (at >= low && text[at] === " ") at--
  let before = 0
  while (
    before < prefix.length &&
    at - before >= low &&
    text[at - before] === prefix[prefix.length - 1 - before]
  )
    before++
  const high = Math.min(text.length, end + suffix.length + 1)
  let from = end
  while (from < high && text[from] === " ") from++
  let after = 0
  while (
    after < suffix.length &&
    from + after < high &&
    text[from + after] === suffix[after]
  )
    after++
  return { before, after }
}

/**
 * Whether surroundings agree with the kept context: all of it on one side,
 * where the other side was edited, or at least half of it. Short words and
 * punctuation either side of a copy elsewhere are not enough. A selector
 * kept without context, as an agent's quote alone, agrees anywhere.
 */
function agrees(
  context: { before: number; after: number },
  prefix: string,
  suffix: string
): boolean {
  const total = prefix.length + suffix.length
  if (total === 0) return true
  return (
    (prefix.length > 0 && context.before === prefix.length) ||
    (suffix.length > 0 && context.after === suffix.length) ||
    2 * (context.before + context.after) >= total
  )
}

/**
 * Where a passage is in `text` now. A quote that appears more than once goes
 * to the place whose surrounding text matches best. A quote that is gone
 * matches a stretch of about its length that keeps most of its words and
 * whose surroundings agree with its context, or nothing.
 *
 * Which copy of the words was edited can't be told from the text alone: the
 * server follows each comment through its Doc's edits (comment-carry.ts)
 * and keeps its context current, so the best match is the right one.
 *
 * `within`, offsets into `text`, keeps the passage to one part of it, such
 * as its block; its context is still read from the text around it.
 * `strict` takes the words only where their surroundings agree too.
 * `reworded: false` looks for the words as they are only.
 */
export function findPassage(
  text: string,
  selector: PassageSelector,
  within?: { start: number; end: number },
  {
    strict = false,
    reworded = true,
  }: { strict?: boolean; reworded?: boolean } = {}
): PassageMatch | null {
  const quote = normalizePassageText(selector.quote)
  if (!quote) return null
  const search = prepare(text)
  const haystack = search.haystack
  const prefix = normalizePassageText(selector.prefix ?? "")
  const suffix = normalizePassageText(selector.suffix ?? "")
  const window = within
    ? {
        start: collapsedOffset(haystack.from, within.start),
        end: collapsedOffset(haystack.from, within.end),
      }
    : { start: 0, end: haystack.text.length }
  let at = bestOccurrence(haystack.text, quote, prefix, suffix, window, strict)
  // A rewrite often only changes capitals, as when sentences are joined.
  if (at < 0)
    at = bestOccurrence(
      (search.lower ??= lowerInPlace(haystack.text)),
      lowerInPlace(quote),
      lowerInPlace(prefix),
      lowerInPlace(suffix),
      window,
      strict
    )
  if (at >= 0) {
    return {
      start: haystack.from[at]!,
      end: haystack.from[at + quote.length - 1]! + 1,
      match: "exact",
    }
  }
  if (!reworded) return null
  const lead = /^[^\p{L}\p{N}]*/u.exec(quote)![0]
  const tail = /[^\p{L}\p{N}]*$/u.exec(quote)![0]
  const inWindow = within
    ? words(haystack.text.slice(window.start, window.end)).map((word) => ({
        ...word,
        start: word.start + window.start,
        end: word.end + window.start,
      }))
    : (search.words ??= words(haystack.text))
  // Of the stretches keeping the most of its words, the one whose
  // surroundings read most like its context; and only one that has a word
  // or so of it beside it, so text that merely runs on from another
  // sentence isn't taken for it.
  let best: {
    start: number
    end: number
    shared: number
    score: number
  } | null = null
  for (const fuzzy of findReworded(inWindow, quote)) {
    if (best && fuzzy.shared < best.shared) break
    let start = fuzzy.start
    let end = fuzzy.end
    // The stretch runs word to word; marks the quote begins or ends with,
    // such as its closing period, are its own when they are there too.
    if (haystack.text.slice(start - lead.length, start) === lead)
      start -= lead.length
    if (haystack.text.slice(end, end + tail.length) === tail) end += tail.length
    const context = readContext(haystack.text, start, end, prefix, suffix)
    if (!besideContext(context, prefix, suffix)) continue
    const score = context.before + context.after
    if (!best || score > best.score)
      best = { start, end, shared: fuzzy.shared, score }
  }
  if (!best) return null
  return {
    start: haystack.from[best.start]!,
    end: haystack.from[best.end - 1]! + 1,
    match: "fuzzy",
  }
}

/**
 * Whether a reworded stretch has some of its context right beside it: a
 * word or so on either side, or all of a shorter side.
 */
function besideContext(
  context: { before: number; after: number },
  prefix: string,
  suffix: string
): boolean {
  if (prefix.length + suffix.length === 0) return true
  const near = (shared: number, side: string) =>
    side.length > 0 && shared >= Math.min(BESIDE_CONTEXT, side.length)
  return near(context.before, prefix) || near(context.after, suffix)
}

/** The first collapsed character at or after an offset into the original. */
function collapsedOffset(from: readonly number[], offset: number): number {
  let low = 0
  let high = from.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (from[middle]! < offset) low = middle + 1
    else high = middle
  }
  return low
}

interface Word {
  value: string
  start: number
  end: number
}

function words(text: string): Word[] {
  const out: Word[] = []
  for (const found of text.matchAll(/[\p{L}\p{N}]+/gu)) {
    out.push({
      value: found[0].toLowerCase(),
      start: found.index,
      end: found.index + found[0].length,
    })
  }
  return out
}

/**
 * Stretches about the quote's length that keep most of its words, those
 * keeping the most first: a similar sentence elsewhere can keep as many as
 * the passage itself, so the caller chooses among them by their context.
 */
function findReworded(
  all: readonly Word[],
  quote: string
): Array<{ start: number; end: number; shared: number }> {
  const wanted = words(quote)
  if (wanted.length < FUZZY_MIN_WORDS || wanted.length > FUZZY_MAX_WORDS)
    return []
  const need = new Map<string, number>()
  for (const word of wanted)
    need.set(word.value, (need.get(word.value) ?? 0) + 1)
  const size = wanted.length
  if (all.length < size) return []
  const have = new Map<string, number>()
  let shared = 0
  const add = (value: string) => {
    const count = have.get(value) ?? 0
    if (count < (need.get(value) ?? 0)) shared++
    have.set(value, count + 1)
  }
  const remove = (value: string) => {
    const count = have.get(value)! - 1
    have.set(value, count)
    if (count < (need.get(value) ?? 0)) shared--
  }
  // The closest few, most shared first; among equals, the earliest.
  const windows: Array<{ at: number; shared: number }> = []
  for (let index = 0; index < all.length; index++) {
    add(all[index]!.value)
    if (index >= size) remove(all[index - size]!.value)
    if (index < size - 1 || shared / size < FUZZY_MIN_SHARE) continue
    if (windows.length === FUZZY_CANDIDATES && shared <= windows.at(-1)!.shared)
      continue
    let place = windows.length
    while (place > 0 && windows[place - 1]!.shared < shared) place--
    windows.splice(place, 0, { at: index - size + 1, shared })
    if (windows.length > FUZZY_CANDIDATES) windows.pop()
  }
  return windows.map(({ at, shared }) => {
    // Leave out words at either end that aren't the quote's.
    let first = at
    let last = at + size - 1
    while (first < last && !need.has(all[first]!.value)) first++
    while (last > first && !need.has(all[last]!.value)) last--
    return { start: all[first]!.start, end: all[last]!.end, shared }
  })
}

/**
 * Which block holds a passage, for a Doc stored as blocks: the blocks' text
 * in reading order, matched by findPassage so the text around the quote
 * still tells repeated quotes apart.
 */
export function findPassageBlock(
  texts: readonly string[],
  selector: PassageSelector
): { index: number; match: PassageMatch["match"] } | null {
  const starts: number[] = []
  let length = 0
  for (const text of texts) {
    starts.push(length)
    length += text.length + 1
  }
  const found = findPassage(texts.join("\n"), selector)
  if (!found) return null
  let index = 0
  while (index + 1 < starts.length && starts[index + 1]! <= found.start) index++
  return { index, match: found.match }
}
