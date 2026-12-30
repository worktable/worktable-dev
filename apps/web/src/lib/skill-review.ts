import type { PendingSkillChange } from "@worktable/types"
import { changeOf, type SkillTexts, type TextPart } from "./skill-text.ts"

// How a person reviews what an agent proposes for the skill libraries, on
// every screen. The phone app says and does the same, from here.

/** What agents read now and would read, as the server sends it. */
export interface SkillChangeText {
  entryId: string
  revision: number
  live: string | null
  next?: string | null
  /** When agents use it now. */
  description?: string
}

/** Changes of one kind. Those that go to or leave one place say so once. */
export interface SkillGroup {
  title: string
  /** Why, when it is the same for all of them. */
  reason?: string
  changes: PendingSkillChange[]
}

export function groupsOf(changes: PendingSkillChange[]): SkillGroup[] {
  const groups = new Map<string, PendingSkillChange[]>()
  const add = (title: string, change: PendingSkillChange) =>
    groups.set(title, [...(groups.get(title) ?? []), change])
  // What agents would newly read comes first.
  for (const change of changes) if (change.change === "add") add("New", change)
  for (const change of changes)
    if (change.change === "update") add("Updated", change)
  for (const change of changes)
    if (change.change === "move") add(`Move to ${change.libraryLabel}`, change)
  for (const change of changes)
    if (change.change === "remove")
      add(`Remove from ${change.libraryLabel}`, change)
  return [...groups].map(([title, inGroup]) => {
    const reason = inGroup.length > 1 ? sharedReason(inGroup) : undefined
    return { title, changes: inGroup, ...(reason ? { reason } : {}) }
  })
}

/** Agents would read something they don't read now. */
export const saysMore = ({ change, edited }: PendingSkillChange) =>
  change === "add" || change === "update" || edited === true

/** The reason all of them share, said once above them. */
export function sharedReason(
  changes: PendingSkillChange[]
): string | undefined {
  const [first] = changes
  return changes.every(({ reason }) => reason === first?.reason)
    ? first?.reason
    : undefined
}

/** What the one button does with what is ticked. */
export function decisionLabel(approved: number, discarded: number): string {
  if (approved + discarded === 1) return approved ? "Approve" : "Discard"
  if (!discarded) return `Approve All ${approved}`
  if (!approved) return `Discard All ${discarded}`
  return `Approve ${approved}, Discard ${discarded}`
}

/** What was decided, once it is. */
export function decidedText(approved: number, discarded: number): string {
  if (!discarded) return approved === 1 ? "Approved" : `Approved ${approved}`
  if (!approved) return discarded === 1 ? "Discarded" : `Discarded ${discarded}`
  return `Approved ${approved}, discarded ${discarded}`
}

const refs = ({ entryId, revision, from }: PendingSkillChange) => [
  { id: entryId, revision },
  ...(from ? [{ id: from.entryId, revision: from.revision }] : []),
]

/** What the server is asked to do. A move takes both of its halves along. */
export const decisionOf = (
  approved: PendingSkillChange[],
  discarded: PendingSkillChange[]
) => ({ approve: approved.flatMap(refs), discard: discarded.flatMap(refs) })

/** Without the heading, which every screen already shows above it. */
const untitled = (text: string) => text.replace(/^\s*#\s[^\n]*\n+/, "")

/** What a change does to the text agents read; null when it can't be read. */
export function textOf(
  change: PendingSkillChange,
  { live, next }: SkillChangeText
): TextPart[] | null {
  const texts: SkillTexts = { live, ...(next === undefined ? {} : { next }) }
  // New, or moved as it is: there is only one text to show.
  if (change.change === "add" || (change.change === "move" && !change.edited))
    return changeOf({ proposal: null }, { live: next ? untitled(next) : null })
  const kind = change.change === "move" ? "update" : change.change
  if (kind === "remove") texts.live = live && untitled(live)
  return changeOf({ proposal: { kind } }, texts)
}
