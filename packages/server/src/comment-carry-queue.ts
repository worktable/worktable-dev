/**
 * What the comment carry queue knows about changes still waiting, shared
 * with the stores that write comments. Kept free of imports: the stores
 * tell it about new comments without loading the carry itself.
 */

/** A Doc's change waiting its turn: later changes of the Doc join it. */
export const waiting = new Map<string, { after: unknown }>()

/** Comments made on a Doc since each of its changes not yet carried. */
export const madeSince = new Map<string, Set<Set<string>>>()

export function carryKey(spaceId: string, docPath: string): string {
  return `${spaceId}\u0000${docPath}`
}

/**
 * A comment was made on a Doc: changes after it carry on from the text it
 * was made on, so a change still waiting takes no later ones into it, and
 * no change made before it moves it.
 */
export function noteCommentMade(
  spaceId: string,
  docPath: string,
  annotationId: string
): void {
  const key = carryKey(spaceId, docPath)
  waiting.delete(key)
  for (const made of madeSince.get(key) ?? []) made.add(annotationId)
}
