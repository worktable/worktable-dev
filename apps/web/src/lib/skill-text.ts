import { diffLines, foldUnchanged, type DiffLine } from "./line-diff.ts"

// What a change does to a skill's text. The phone app shows the same.

/** The texts a person reads of one skill. */
export interface SkillTexts {
  /** What agents get now; null when nothing is live or it can't be read. */
  live: string | null
  /**
   * What waits: an agent's proposed text, or the Doc as last saved. Absent
   * when nothing waits or the proposal is to remove; null when unreadable.
   */
  next?: string | null
  /** The description an agent proposes, when it differs. */
  nextDescription?: string
}

export type TextLine = DiffLine

export type TextPart =
  | { kind: "lines"; lines: TextLine[] }
  /** Unchanged lines kept out of sight until asked for. */
  | { kind: "fold"; lines: TextLine[] }

/**
 * A skill's text as lines: without the heading that repeats its title, and
 * without the blank lines a Doc ends on.
 */
function body(text: string, keepHeading = false): string[] {
  const lines = text.replace(/\r\n?/g, "\n").replace(/\s+$/, "").split("\n")
  if (!keepHeading && /^#\s/.test(lines[0] ?? "")) {
    lines.shift()
    while (lines.length > 0 && lines[0]!.trim() === "") lines.shift()
  }
  return lines
}

const firstLine = (text: string) => text.replace(/\r\n?/g, "\n").split("\n")[0]

const whole = (lines: string[], kind: TextLine["kind"]): TextPart[] => [
  { kind: "lines", lines: lines.map((text) => ({ kind, text })) },
]

/**
 * What a waiting change does to what agents have: the lines it drops and
 * adds, with unchanged stretches folded, or the whole text struck through
 * for a removal. Null when a text it needs can't be read.
 */
export function changeOf(
  entry: { proposal: { kind: "add" | "update" | "remove" } | null },
  texts: SkillTexts
): TextPart[] | null {
  // A text shown whole keeps its heading: nothing else shows it.
  if (entry.proposal?.kind === "remove")
    return texts.live === null ? null : whole(body(texts.live, true), "removed")
  if (texts.next === undefined)
    return texts.live === null ? null : whole(body(texts.live, true), "same")
  if (texts.next === null) return null
  // A new skill's text is all new. One whose live text is lost, or too long
  // to compare, has no comparison to show.
  if (texts.live === null)
    return entry.proposal?.kind === "add"
      ? whole(body(texts.next, true), "added")
      : null
  // A heading both sides share repeats the title and is left out; a changed
  // one is part of the change.
  const keepHeading = firstLine(texts.live) !== firstLine(texts.next)
  const lines = diffLines(
    body(texts.live, keepHeading).join("\n"),
    body(texts.next, keepHeading).join("\n")
  )
  if (!lines) return null
  return foldUnchanged(lines).map((part) =>
    part.kind === "unchanged"
      ? { kind: "fold", lines: part.lines }
      : { kind: "lines", lines: part.lines }
  )
}
