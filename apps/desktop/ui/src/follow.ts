export interface Follower {
  /** Subscribes (if not already), then reads. */
  start(): Promise<void>
  /** Ends this subscription; anything still settling from it is ignored. */
  stop(): void
  /** Subscribes again if that failed, then reads. */
  retry(): Promise<void>
}

/**
 * Keeps the shell subscribed to native status changes. Each `start` begins a
 * generation; a subscription that settles after its generation ended has no
 * effect except being stopped, so a stale success can't hide a real failure
 * and a stale failure can't report one that a later subscription fixed.
 */
export function createFollower({
  listen,
  read,
  setFollowing,
}: {
  listen: () => Promise<() => void>
  read: () => Promise<void>
  /** Whether the shell is hearing about changes. */
  setFollowing: (following: boolean) => void
}): Follower {
  let generation = 0
  let unlisten: (() => void) | null = null

  const follow = async () => {
    const mine = generation
    if (unlisten) {
      setFollowing(true)
    } else {
      try {
        const stop = await listen()
        if (mine !== generation) {
          stop()
          return
        }
        // Two overlapping attempts in one generation keep one subscription.
        if (unlisten) stop()
        else unlisten = stop
        setFollowing(true)
      } catch {
        // Another attempt (Try again pressed twice) may have subscribed.
        if (mine !== generation || unlisten) return
        setFollowing(false)
      }
    }
    if (mine === generation) await read()
  }

  return {
    start() {
      generation += 1
      return follow()
    },
    stop() {
      generation += 1
      unlisten?.()
      unlisten = null
    },
    retry: follow,
  }
}
