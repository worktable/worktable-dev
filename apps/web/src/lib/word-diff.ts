// A word-by-word comparison of two texts, for showing what a change to a
// Record's text changed. A draft is usually one paragraph, so the Library's
// line comparison would mark all of it.

export interface WordPart {
  kind: "same" | "added" | "removed"
  text: string
}

/** Past this many words on either side of the part that differs, it shows as replaced whole. */
const MAX_TOKENS = 3000

/** Words and the whitespace between them, so joining them gives the text back. */
const tokensOf = (text: string) => text.split(/(\s+)/).filter((token) => token !== "")

const isWord = (token: string) => /\S/.test(token)

function push(parts: WordPart[], kind: WordPart["kind"], text: string) {
  if (!text) return
  const last = parts.at(-1)
  if (last && last.kind === kind) last.text += text
  else parts.push({ kind, text })
}

/**
 * `after` in parts: what both texts share, what `after` added and, in place,
 * what `before` had that `after` dropped.
 */
export function diffWords(before: string, after: string): WordPart[] {
  const a = tokensOf(before)
  const b = tokensOf(after)
  // The shared start and end are found directly; only what lies between is compared.
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }
  const parts: WordPart[] = []
  push(parts, "same", a.slice(0, start).join(""))
  const midA = a.slice(start, endA)
  const midB = b.slice(start, endB)
  if (midA.length > MAX_TOKENS || midB.length > MAX_TOKENS) {
    push(parts, "removed", midA.join(""))
    push(parts, "added", midB.join(""))
  } else {
    // Longest common subsequence, by suffix lengths.
    const width = midB.length + 1
    const lengths = new Uint16Array((midA.length + 1) * width)
    for (let i = midA.length - 1; i >= 0; i--) {
      for (let j = midB.length - 1; j >= 0; j--) {
        lengths[i * width + j] =
          midA[i] === midB[j]
            ? lengths[(i + 1) * width + j + 1]! + 1
            : Math.max(lengths[(i + 1) * width + j]!, lengths[i * width + j + 1]!)
      }
    }
    let i = 0
    let j = 0
    while (i < midA.length && j < midB.length) {
      if (midA[i] === midB[j]) {
        push(parts, "same", midB[j]!)
        i++
        j++
      } else if (lengths[(i + 1) * width + j]! >= lengths[i * width + j + 1]!) {
        push(parts, "removed", midA[i++]!)
      } else {
        push(parts, "added", midB[j++]!)
      }
    }
    while (i < midA.length) push(parts, "removed", midA[i++]!)
    while (j < midB.length) push(parts, "added", midB[j++]!)
  }
  push(parts, "same", a.slice(endA).join(""))
  // A removal or addition of nothing but spaces reads as the text around it.
  const merged: WordPart[] = []
  for (const part of parts)
    push(merged, part.kind !== "same" && !isWord(part.text) ? "same" : part.kind, part.text)
  // Texts that share too little read as one replaced by the other: marking
  // the few words they happen to share would interleave the two.
  const words = (kind: WordPart["kind"]) =>
    merged.filter((part) => part.kind === kind).reduce((n, part) => n + tokensOf(part.text).filter(isWord).length, 0)
  const shared = words("same")
  if (shared * 2 < Math.max(shared + words("removed"), shared + words("added")))
    return [
      ...(before ? [{ kind: "removed" as const, text: before }] : []),
      ...(after ? [{ kind: "added" as const, text: after }] : []),
    ]
  return readable(merged)
}

/** A stretch this short between two changes reads as part of them. */
const BRIDGE_WORDS = 2

/**
 * The parts with each run of changes shown as what it removed, then what it
 * added, so a rewritten phrase reads whole instead of word by word.
 */
function readable(parts: WordPart[]): WordPart[] {
  const out: WordPart[] = []
  let removed = ""
  let added = ""
  const flush = () => {
    push(out, "removed", removed)
    push(out, "added", added)
    removed = ""
    added = ""
  }
  parts.forEach((part, index) => {
    if (part.kind === "removed") removed += part.text
    else if (part.kind === "added") added += part.text
    else {
      const between = index > 0 && index < parts.length - 1 && (removed || added)
      if (between && tokensOf(part.text).filter(isWord).length <= BRIDGE_WORDS) {
        removed += part.text
        added += part.text
      } else {
        flush()
        push(out, "same", part.text)
      }
    }
  })
  flush()
  return out
}

/** What stands for the words an excerpt leaves out. */
export const ELIDED = "…"

/**
 * The parts with only `context` words of shared text kept beside each change;
 * longer stretches of it become ELIDED.
 */
export function aroundChanges(parts: WordPart[], context = 3): WordPart[] {
  // A text with no change in it is shown as it is.
  if (parts.every((part) => part.kind === "same")) return parts
  const out: WordPart[] = []
  parts.forEach((part, index) => {
    if (part.kind !== "same") return push(out, part.kind, part.text)
    const tokens = tokensOf(part.text)
    const words = tokens.filter(isWord).length
    const first = index === 0
    const last = index === parts.length - 1
    const keepBefore = first ? 0 : context
    const keepAfter = last ? 0 : context
    if (words <= keepBefore + keepAfter) return push(out, "same", part.text)
    // The words kept after the change before, and before the change after.
    const head: string[] = []
    let counted = 0
    for (const token of tokens) {
      if (counted >= keepBefore) break
      head.push(token)
      if (isWord(token)) counted++
    }
    const tail: string[] = []
    counted = 0
    for (let k = tokens.length - 1; k >= 0; k--) {
      if (counted >= keepAfter) break
      tail.unshift(tokens[k]!)
      if (isWord(tokens[k]!)) counted++
    }
    const kept = [head.join("").trim(), ELIDED, tail.join("").trim()]
    // Keep the space that met the change on each side.
    const lead = head.length && /^\s/.test(part.text) ? " " : ""
    const trail = tail.length && /\s$/.test(part.text) ? " " : ""
    push(out, "same", lead + kept.filter(Boolean).join(" ") + trail)
  })
  return out
}
