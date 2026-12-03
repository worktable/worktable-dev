/**
 * Wraps `read` so calls that overlap a running read collapse into one more
 * read after it. A burst of calls costs at most two reads, and the last read
 * always starts after the last call. `read` handles its own failures.
 */
export function coalesce(read: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | null = null
  let again = false
  return () => {
    if (running) {
      again = true
      return running
    }
    const loop = async () => {
      try {
        do {
          again = false
          await read()
        } while (again)
      } finally {
        // Cleared in the same turn the loop ends, so a call that arrives
        // after the last check starts a new read rather than joining one
        // that has already finished.
        running = null
      }
    }
    running = loop()
    return running
  }
}
