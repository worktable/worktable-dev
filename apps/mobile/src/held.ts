import { useSyncExternalStore } from "react"
import { AppState } from "react-native"
import { Alert } from "./alert"
import { why } from "./device"
import { notice } from "./Notice"

/** How long something sent with one tap can be taken back. */
export const HOLD = 5000

type Held = {
  /** What it closes: gone from every list while it waits. */
  closes: string[]
  /** What is said until it goes. */
  said: string
  send: () => Promise<unknown>
  /** Puts things back as they were after Undo, or when it can't be sent. */
  back?: () => void
  /** Shows it again after Undo. A failure leaves someone where they are. */
  undone?: () => void
  problem: string
}
let waiting: { held: Held; timer: ReturnType<typeof setTimeout> } | undefined
let closed: ReadonlySet<string> = new Set()
const listeners = new Set<() => void>()
function change(ids: string[], on: boolean) {
  const next = new Set(closed)
  for (const id of ids)
    if (on) next.add(id)
    else next.delete(id)
  closed = next
  listeners.forEach((listener) => listener())
}

/** Sends what waits now: something else was done, or the app is going. */
export function flushHeld() {
  if (!waiting) return
  const { held, timer } = waiting
  waiting = undefined
  clearTimeout(timer)
  void held.send().then(
    () => change(held.closes, false),
    (error: unknown) => {
      change(held.closes, false)
      held.back?.()
      Alert.alert(held.problem, why(error, "") || undefined)
    }
  )
}
AppState.addEventListener("change", (state) => {
  if (state === "background") flushHeld()
})

let answeredAt = 0
/** Something was answered here, so the next thing comes up under the finger. */
export const answered = () => {
  answeredAt = Date.now()
}
/** The second tap of two quick ones isn't for what came up under it. */
export const justAnswered = () => Date.now() - answeredAt < 400

/**
 * Waits a moment for Undo. A message waits in the outbox instead, which keeps
 * it if the app is closed and sends it once there is a connection.
 */
export function holdSend(held: Held, top = false) {
  flushHeld()
  answered()
  change(held.closes, true)
  waiting = { held, timer: setTimeout(flushHeld, HOLD) }
  notice(
    held.said,
    () => {
      if (waiting?.held !== held) return
      clearTimeout(waiting.timer)
      waiting = undefined
      change(held.closes, false)
      held.back?.()
      held.undone?.()
    },
    top
  )
}
export const useHeld = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    () => closed
  )
