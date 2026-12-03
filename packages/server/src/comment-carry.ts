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

function readingOf(content: unknown): Reading | null {
  if (typeof content === "string")
    return { text: markdownReadingText(content).text, blocks: new Map() }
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
  return { text: texts.join("\n"), blocks }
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
function find(reading: Reading, selector: PassageSelector, blockId?: string) {
  const block = blockId ? reading.blocks.get(blockId) : undefined
  if (!block) return findPassage(reading.text, selector)
  const inBlock = findPassage(reading.text, selector, block)
  if (inBlock) return inBlock
  if (selector.prefix || selector.suffix)
    return findPassage(reading.text, selector)
  const across = findPassage(reading.text, selector, {
    start: block.start,
    end: reading.text.length,
  })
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
  after: unknown
): Map<string, AnnotationTarget> {
  const moves = new Map<string, AnnotationTarget>()
  const was = readingOf(before)
  const now = readingOf(after)
  if (!was || !now || was.text === now.text) return moves
  const edit = textEdit(was.text, now.text)
  for (const annotation of annotations) {
    const target = annotation.target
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
      if (
        findPassage(now.text, selector, undefined, { strict: true })?.match ===
        "exact"
      ) {
        const restored: PassageTarget = { ...target }
        delete restored.removed
        moves.set(annotation.id, restored)
      }
      continue
    }
    const blockId = "blockId" in target ? target.blockId : undefined
    const found = find(was, selector, blockId)
    if (!found) continue
    const carried = edit.passage(found.start, found.end)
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
    const read = find(now, selector, nextBlock)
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

/**
 * Carries a Doc's open comments through a change of its content, after the
 * write that made it, one change at a time per Space. Never fails the write.
 */
export function carryComments(
  spaceId: string,
  docPath: string,
  /** The content the change replaced, read only when there are comments. */
  before: () => Promise<unknown>,
  after: unknown
): void {
  const previous = queues.get(spaceId) ?? Promise.resolve()
  const next = previous.then(() =>
    runWithoutTeamIdentity(() => carry(spaceId, docPath, before, after)).catch(
      (error: unknown) => {
        console.warn(
          `[comments] could not carry comments through an edit of ${logDocument(spaceId, docPath)}:`,
          logError(error)
        )
      }
    )
  )
  queues.set(spaceId, next)
  void next.finally(() => {
    if (queues.get(spaceId) === next) queues.delete(spaceId)
  })
}

/** Settles once every edit so far has carried its comments; for tests and shutdown. */
export function commentsCarried(spaceId: string): Promise<void> {
  return queues.get(spaceId) ?? Promise.resolve()
}

async function carry(
  spaceId: string,
  docPath: string,
  before: () => Promise<unknown>,
  after: unknown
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
  if (
    !open.some(
      (annotation) => "quote" in annotation.target && annotation.target.quote
    )
  )
    return
  const was = await before()
  if (was === null || was === undefined) return
  const moves = carriedTargets(open, was, after)
  if (moves.size === 0) return
  for (const annotation of await retargetDocComments(spaceId, docPath, moves)) {
    wsManager.broadcast(spaceId, {
      type: "annotation_update",
      spaceId,
      data: { annotationId: annotation.id, annotation, event: "updated" },
    })
  }
}
