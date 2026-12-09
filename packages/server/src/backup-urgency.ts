// A change that a backup must hold at once: a revoked credential or link, a
// disconnected agent, a cancelled invitation or a removed member. A rebuild
// restores the newest backup, so until one holds the revocation, a rebuild
// would bring back what was taken away. These make the next backup due now
// instead of once edits pause.

const listeners = new Set<() => void>()

export function noteRevocation(): void {
  for (const listener of listeners) listener()
}

export function onRevocation(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
