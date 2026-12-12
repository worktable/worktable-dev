/** What decides whether a person is reading the newest message now. */
export interface PlaceMarkWatch {
  /** The tab is in view. */
  visible: () => boolean
  onVisibilityChange: (listener: () => void) => () => void
  /** Calls back as the newest message enters and leaves the conversation's view. */
  observeNewest: (listener: (inView: boolean) => void) => () => void
  /** Calls back when the browser is back online. */
  onOnline?: (listener: () => void) => () => void
}

/**
 * Marks a person's place once the newest message has been read: the tab in
 * view and the message in the conversation's view for a moment. Scrolled
 * away or hidden, the wait stops; back, it starts again. A write that fails
 * is sent again, a few times, and again once the browser is back online.
 * Returns a function that stops watching.
 */
export function watchPlaceMark(
  watch: PlaceMarkWatch,
  mark: () => Promise<unknown>,
  delayMs = 1000
): () => void {
  let inView = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let sending = false
  let done = false
  let failures = 0
  const update = () => {
    if (done || sending) return
    if (!inView || !watch.visible()) {
      clearTimeout(timer)
      timer = undefined
      return
    }
    if (timer) return
    timer = setTimeout(() => {
      timer = undefined
      if (!inView || !watch.visible()) return
      sending = true
      mark().then(
        () => {
          done = true
        },
        () => {
          sending = false
          failures += 1
          if (failures < 3) update()
        }
      )
    }, delayMs)
  }
  const stopObserving = watch.observeNewest((next) => {
    inView = next
    update()
  })
  const stopListening = watch.onVisibilityChange(update)
  const stopOnline =
    watch.onOnline?.(() => {
      failures = 0
      update()
    }) ?? (() => {})
  return () => {
    done = true
    clearTimeout(timer)
    stopObserving()
    stopListening()
    stopOnline()
  }
}
