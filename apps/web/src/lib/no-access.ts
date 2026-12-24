/**
 * The signed-in account is not a member of the open Worktable. Loading the
 * app again would only be refused again, so the root shows a page instead.
 */
export interface NoAccess {
  /** The signed-in account, when the server names it. */
  email: string | null
}

let current: NoAccess | null = null
const listeners = new Set<() => void>()

export function noAccess(): NoAccess | null {
  return current
}

export function setNoAccess(next: NoAccess | null): void {
  // Several requests are refused at once: the first says everything.
  if (current && next) return
  current = next
  for (const listener of listeners) listener()
}

export function onNoAccess(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
