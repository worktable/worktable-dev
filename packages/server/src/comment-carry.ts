/**
 * Comments follow their text through edits. Each time a Doc's content
 * changes, the text before and after is compared, and every open comment on
 * a passage is carried to where the edit put its words: the copy that was
 * edited is known from the edit, so the same words elsewhere never take the
 * comment. A comment is written only when readers, who look for its words
 * and the text either side, would not find it word for word where it went.
 *
 * A comment whose words were removed is marked so, and waits under Text
 * Changed: no copy of its words elsewhere takes it. It comes back only when
 * its words do, with the same text around them, as after an undo.
 */
import {
  findPassage,
  passageSelector,
  textEdit,
  type Annotation,
  type PassageAfterEdit,
  type AnnotationTarget,
  type PassageSelector,
} from "@worktable/types"
import {
  flattenBlocks,
  listAnnotations,
  retargetDocComments,
} from "./annotation-store.ts"
import { markdownReadingText } from "./markdown-passage.ts"
import { runWithoutTeamIdentity } from "./team-policy.ts"
import { wsManager } from "./ws.ts"
import { logDocument, logError } from "./debug-log.ts"

type PassageTarget = Extract<
  AnnotationTarget,
  { type: "doc" | "block" | "text" }
>

interface Span {
  start: number
  end: number
}

/** A Doc's words as readers see them, and where each block's are. */
interface Reading {
  text: string
  blocks: Map<string, Span>
}

/**
 * Past this many characters, a Doc's comments are left to readers to find:
 * reading a long Markdown Doc is its slowest part, and a save waits on it.
 */
const MAX_CARRIED_TEXT = 256 * 1024

/** Markdown read last: one save's content is the next one's before. */
const readMarkdown: Array<{ source: string; reading: Reading }> = []

function readingOf(content: unknown): Reading | null {
  if (typeof content === "string") {
    if (content.length > MAX_CARRIED_TEXT) return null
    const known = readMarkdown.find((entry) => entry.source === content)
    if (known) return known.reading
    const reading = {
      text: markdownReadingText(content).text,
      blocks: new Map<string, Span>(),
    }
    readMarkdown.unshift({ source: content, reading })
    if (readMarkdown.length > 2) readMarkdown.pop()
    return reading
  }
  if (!Array.isArray(content)) return null
  const blocks = new Map<string, Span>()
  const texts: string[] = []
  let length = 0
  for (const { block, text } of flattenBlocks(content)) {
    if (typeof block.id === "string")
      blocks.set(block.id, { start: length, end: length + text.length })
    texts.push(text)
    length += text.length + 1
  }
  return length > MAX_CARRIED_TEXT ? null : { text: texts.join("\n"), blocks }
}

function selectorOf(target: PassageTarget): PassageSelector | null {
  if (!target.quote) return null
  return { quote: target.quote, prefix: target.prefix, suffix: target.suffix }
}

/**
 * Where a reader finds a passage: in its block, when it has one, as the
 * editor does. Past its block only by the text around it, or, kept without
 * any, where it starts in its block.
 */
function find(
  reading: Reading,
  selector: PassageSelector,
  blockId?: string,
  reworded = true
) {
  const options = { reworded }
  const block = blockId ? reading.blocks.get(blockId) : undefined
  if (!block) return findPassage(reading.text, selector, undefined, options)
  const inBlock = findPassage(reading.text, selector, block, options)
  if (inBlock) return inBlock
  if (selector.prefix || selector.suffix)
    return findPassage(reading.text, selector, undefined, options)
  const across = findPassage(
    reading.text,
    selector,
    { start: block.start, end: reading.text.length },
    options
  )
  return across && across.start < block.end ? across : null
}

function blockAt(reading: Reading, offset: number): string | undefined {
  for (const [id, span] of reading.blocks)
    if (span.start <= offset && offset < span.end) return id
  return undefined
}

const sameWords = (a: string, b: string) =>
  a.replace(/\s+/g, " ").trim() === b.replace(/\s+/g, " ").trim()

/** The comments an edit from `before` to `after` moves, with their new targets. */
export function carriedTargets(
  annotations: readonly Annotation[],
  before: unknown,
  after: unknown,
  /**
   * Comments made since the change: made on its text or later text, so
   * this change doesn't move them.
   */
  madeSince: ReadonlySet<string> = new Set()
): Map<string, AnnotationTarget> {
  const moves = new Map<string, AnnotationTarget>()
  const was = readingOf(before)
  const now = readingOf(after)
  if (!was || !now) return moves
  if (
    was.text === now.text &&
    was.blocks.size === now.blocks.size &&
    [...was.blocks].every(([id, span]) => {
      const there = now.blocks.get(id)
      return there?.start === span.start && there.end === span.end
    })
  )
    return moves
  let wholeEdit: ReturnType<typeof textEdit> | undefined
  let rewordedSearches = MAX_REWORDED_SEARCHES
  const blockEdits = new Map<string, ReturnType<typeof textEdit>>()
  /**
   * Where an edit put a passage. One within a block that is still there is
   * carried by that block's own edit: its id says which block it is, however
   * many others read the same.
   */
  const blockText = (reading: Reading, span: Span) =>
    reading.text.slice(span.start, span.end)
  /**
   * What the comparison can't settle on its own. Part of a much larger
   * rewrite, the words that line up are as likely another sentence's: the
   * passage is looked for in the whole Doc as a reader would, and is
   * removed only if it isn't there. Removed, its words may have moved with
   * the text around them, as when a section is moved: there, with that
   * text, it follows them; the same words elsewhere don't take it.
   */
  type Settled = Exclude<PassageAfterEdit, { state: "rewritten" }>
  const settle = (
    carried: PassageAfterEdit,
    selector: PassageSelector
  ): Settled => {
    if (carried.state !== "rewritten" && carried.state !== "removed")
      return carried
    const found = findPassage(now.text, selector, undefined, {
      strict: carried.state === "removed",
      // Looking for reworded text reads the whole Doc: a few per change.
      reworded: rewordedSearches-- > 0,
    })
    return found
      ? { state: "edited", start: found.start, end: found.end }
      : { state: "removed" }
  }
  /** Where the whole Doc's edit puts a passage. */
  const acrossDoc = (
    found: Span,
    id: string | undefined,
    selector: PassageSelector
  ): Settled => {
    const carried = settle(
      (wholeEdit ??= textEdit(was.text, now.text)).passage(
        found.start,
        found.end
      ),
      selector
    )
    if (carried.state === "removed") return carried
    // Landed in another block that is still there, on words that block
    // already had: those are its own, and this passage's block went.
    const landed = blockAt(now, carried.start)
    const there = landed === undefined ? undefined : was.blocks.get(landed)
    const here = landed === undefined ? undefined : now.blocks.get(landed)
    if (landed !== undefined && landed !== id && there && here) {
      const key = `back:${landed}`
      let back = blockEdits.get(key)
      if (!back && blockEdits.size < MAX_BLOCK_EDITS) {
        back = textEdit(blockText(now, here), blockText(was, there))
        blockEdits.set(key, back)
      }
      // Past the bound it can't be told: rather removed than on another
      // block's words.
      if (
        !back ||
        back.passage(carried.start - here.start, carried.end - here.start)
          .state === "same"
      )
        return { state: "removed" }
    }
    return carried
  }
  const carry = (found: Span, selector: PassageSelector): Settled => {
    const id = blockAt(was, found.start)
    const from = id === undefined ? undefined : was.blocks.get(id)
    const to = id === undefined ? undefined : now.blocks.get(id)
    let edit = id === undefined ? undefined : blockEdits.get(id)
    if (
      id === undefined ||
      !from ||
      !to ||
      found.end > from.end ||
      // Past a few dozen blocks, one comparison of the whole Doc does.
      (!edit && blockEdits.size >= MAX_BLOCK_EDITS)
    )
      return acrossDoc(found, id, selector)
    if (!edit) {
      edit = textEdit(blockText(was, from), blockText(now, to))
      blockEdits.set(id, edit)
    }
    const inBlock = edit.passage(
      found.start - from.start,
      found.end - from.start
    )
    const local = settle(
      inBlock.state === "removed"
        ? inBlock
        : {
            ...inBlock,
            start: inBlock.start + to.start,
            end: inBlock.end + to.start,
          },
      selector
    )
    if (local.state === "same") return local
    // Words that left the block may have gone on into a new one, as when a
    // paragraph is split: the whole Doc's edit, which sees them there, says
    // so, and is taken when it keeps the passage in this block or a new one.
    const whole = acrossDoc(found, id, selector)
    if (whole.state === "removed") return local
    const landed = blockAt(now, whole.start)
    return landed === id || (landed !== undefined && !was.blocks.has(landed))
      ? whole
      : local
  }

  for (const annotation of annotations) {
    const target = annotation.target
    if (madeSince.has(annotation.id)) continue
    if (
      annotation.status === "resolved" ||
      (target.type !== "doc" &&
        target.type !== "block" &&
        target.type !== "text")
    )
      continue
    const selector = selectorOf(target)
    if (!selector) continue
    if (target.removed) {
      // Its words back with the same text around them, as after an undo:
      // it is about them again.
      // A block comment only in its own block, while that is there.
      const block =
        "blockId" in target && target.blockId
          ? now.blocks.get(target.blockId)
          : undefined
      if ("blockId" in target && target.blockId && !block) continue
      if (
        findPassage(now.text, selector, block, { strict: true })?.match ===
        "exact"
      ) {
        const restored: PassageTarget = { ...target }
        delete restored.removed
        moves.set(annotation.id, restored)
      }
      continue
    }
    const blockId = "blockId" in target ? target.blockId : undefined
    // On a block this change made: the comment is on its new text.
    if (blockId && !was.blocks.has(blockId) && now.blocks.has(blockId)) continue
    const found = find(was, selector, blockId, rewordedSearches-- > 0)
    if (!found) continue
    const carried = carry(found, selector)
    if (carried.state === "removed") {
      // Kept as it was, so it still shows the words it was about; marked
      // so that the same words elsewhere never take it.
      moves.set(annotation.id, { ...target, removed: true })
      continue
    }
    // A block comment goes with its words into whichever block holds them.
    const nextBlock =
      blockId === undefined
        ? undefined
        : (blockAt(now, carried.start) ??
          (now.blocks.has(blockId) ? blockId : undefined))
    if (blockId !== undefined && nextBlock === undefined) continue
    // Readers find it by its words and the text either side: when they
    // still find it right where it went, word for word, it stays as it is.
    const read = find(now, selector, nextBlock, false)
    if (
      read?.match === "exact" &&
      read.start === carried.start &&
      read.end === carried.end &&
      nextBlock === blockId
    )
      continue
    const next = passageSelector(now.text, carried.start, carried.end)
    const original =
      target.original ??
      (sameWords(next.quote, selector.quote) ? undefined : selector)
    moves.set(annotation.id, {
      ...target,
      quote: next.quote,
      prefix: next.prefix,
      suffix: next.suffix,
      ...(nextBlock !== undefined ? { blockId: nextBlock } : {}),
      ...(original ? { original } : {}),
    } as AnnotationTarget)
  }
  return moves
}

const queues = new Map<string, Promise<void>>()

/** Changes of a Doc waiting their turn: later ones join the first. */
const waiting = new Map<string, { after: unknown }>()

/** Comments made on a Doc since each of its changes not yet carried. */
const madeSince = new Map<string, Set<Set<string>>>()

/** Whole-Doc searches for reworded passages in one change. */
const MAX_REWORDED_SEARCHES = 32

/** Blocks compared on their own in one change; past this, the whole Doc is. */
const MAX_BLOCK_EDITS = 16

/** Past this many comments on one Doc, an edit carries none of them. */
const MAX_CARRIED = 500

/**
 * Carries a Doc's open comments through a change of its content, after the
 * write that made it, one change at a time per Space. Changes of one Doc
 * that wait their turn together are carried as one, from the first one's
 * content before to the last one's after. Never fails the write.
 */
export function carryComments(
  spaceId: string,
  docPath: string,
  /** The content the change replaced. */
  before: unknown,
  after: unknown
): void {
  const key = `${spaceId}\u0000${docPath}`
  const pending = waiting.get(key)
  if (pending) {
    pending.after = after
    return
  }
  const change = { after }
  waiting.set(key, change)
  // Comments made from here on are left to later changes.
  const made = new Set<string>()
  const open = madeSince.get(key) ?? new Set<Set<string>>()
  open.add(made)
  madeSince.set(key, open)
  const previous = queues.get(spaceId) ?? Promise.resolve()
  const next = previous.then(() => {
    waiting.delete(key)
    return runWithoutTeamIdentity(() =>
      carry(spaceId, docPath, before, change.after, made)
    )
      .catch((error: unknown) => {
        console.warn(
          `[comments] could not carry comments through an edit of ${logDocument(spaceId, docPath)}:`,
          logError(error)
        )
      })
      .finally(() => {
        open.delete(made)
        if (open.size === 0 && madeSince.get(key) === open)
          madeSince.delete(key)
      })
  })
  queues.set(spaceId, next)
  void next.finally(() => {
    if (queues.get(spaceId) === next) queues.delete(spaceId)
  })
}

/**
 * A comment was made on a Doc: changes after it carry on from the text it
 * was made on, so a change still waiting takes no later ones into it.
 */
export function noteCommentMade(
  spaceId: string,
  docPath: string,
  annotationId: string
): void {
  const key = `${spaceId}\u0000${docPath}`
  waiting.delete(key)
  for (const made of madeSince.get(key) ?? []) made.add(annotationId)
}

/** Settles once every edit so far has carried its comments; for tests and shutdown. */
export function commentsCarried(spaceId: string): Promise<void> {
  return queues.get(spaceId) ?? Promise.resolve()
}

async function carry(
  spaceId: string,
  docPath: string,
  before: unknown,
  after: unknown,
  made: ReadonlySet<string>
): Promise<void> {
  const open: Annotation[] = []
  for (let offset: number | undefined = 0; offset !== undefined;) {
    const page = await listAnnotations(spaceId, {
      target: { docPath },
      limit: 1000,
      offset,
    })
    open.push(...page.annotations)
    offset = page.nextOffset
  }
  const passages = open.filter(
    (annotation) => "quote" in annotation.target && annotation.target.quote
  )
  if (passages.length === 0 || passages.length > MAX_CARRIED) return
  const moves = carriedTargets(passages, before, after, made)
  if (moves.size === 0) return
  for (const annotation of await retargetDocComments(spaceId, docPath, moves)) {
    // Without the comment: where it went is the Doc's text, which not
    // everyone who hears of comments may read. Pages read it again.
    wsManager.broadcast(spaceId, {
      type: "annotation_update",
      spaceId,
      data: { annotationId: annotation.id, event: "updated" },
    })
  }
}
