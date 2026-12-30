import { toast } from "@worktable/ui/components/sonner"

/** How long a tap can be taken back before it goes. */
const HOLD_MS = 5_000

interface HeldSend {
  /** What it closes: gone from every list while it waits, and once sent. */
  closes: string[]
  /** What the toast says until it goes. */
  said: string
  /** Resolves once the lists here no longer show what it closed. */
  send: () => Promise<unknown>
  /** Puts back what the person had, when they undo or it can't be sent. */
  back?: () => void
  /** Returns to it after Undo; a failure leaves the person where they are. */
  undone?: () => void
}

let closed: ReadonlySet<string> = new Set()
let waiting: { held: HeldSend; timer: ReturnType<typeof setTimeout> } | null =
  null
const listeners = new Set<() => void>()

export const closedHere = {
  subscribe(listener: () => void) {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
  get: () => closed,
}

function change(edit: (next: Set<string>) => void) {
  const next = new Set(closed)
  edit(next)
  closed = next
  for (const listener of listeners) listener()
}

function reveal(held: HeldSend) {
  change((next) => held.closes.forEach((key) => next.delete(key)))
}

function reopen(held: HeldSend) {
  reveal(held)
  held.back?.()
}

/** Sends what waits now: something else was sent, or the page is going. */
function flush() {
  if (!waiting) return
  const { held, timer } = waiting
  waiting = null
  clearTimeout(timer)
  toast.dismiss(TOAST)
  held.send().then(
    // The lists say so by themselves now. Asked again, it shows again.
    () => reveal(held),
    (error: unknown) => {
      reopen(held)
      toast.error(
        error instanceof Error && error.message
          ? error.message
          : "Couldn’t send. Try again.",
        { position: "top-center" }
      )
    }
  )
}

const TOAST = "held-send"

let leaving = false

/** Leaving the page sends what waits. */
function sendOnLeaving() {
  if (leaving) return
  leaving = true
  window.addEventListener("pagehide", flush)
  // A phone may end a page it put away without telling it.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flush()
  })
}

let heldAt = 0
/** The second press of a double click isn't for what came up under it. */
export const justHeld = () => Date.now() - heldAt < 400

/**
 * One tap answers, so it waits a moment for Undo before it is sent. Only the
 * latest waits: the next one sends it, and so does leaving the page.
 */
export function holdSend(held: HeldSend) {
  sendOnLeaving()
  flush()
  heldAt = Date.now()
  change((next) => held.closes.forEach((key) => next.add(key)))
  waiting = { held, timer: setTimeout(flush, HOLD_MS) }
  toast(held.said, {
    id: TOAST,
    duration: HOLD_MS,
    // Clear of the box to write in, which is where the next answer goes.
    position: "top-center",
    action: {
      label: "Undo",
      onClick: () => {
        if (waiting?.held !== held) return
        clearTimeout(waiting.timer)
        waiting = null
        reopen(held)
        held.undone?.()
      },
    },
  })
}
