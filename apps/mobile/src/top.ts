import { createContext, useContext, useSyncExternalStore } from "react"
import type { ReactNode } from "react"

// What a screen's top bar and its page tell each other. The bar is drawn by the
// phone, outside of the page, so it can't read this from around it.

type State = {
  /** The page has scrolled past its top. */
  past: boolean
  /** What takes the name's place then, such as a page's tabs. */
  row?: ReactNode
}
export type Top = ReturnType<typeof makeTop>
export function makeTop() {
  let state: State = { past: false }
  const listeners = new Set<() => void>()
  return {
    get: () => state,
    set(patch: Partial<State>) {
      state = { ...state, ...patch }
      listeners.forEach((listener) => listener())
    },
    watch(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}
const nowhere = makeTop()
export const BarTop = createContext<Top>(nowhere)
export const useTop = () => useContext(BarTop)
export const useTopState = (top: Top) =>
  useSyncExternalStore(top.watch, top.get)
/** Whether a page is the one in view, among those that are side by side. */
export const InView = createContext(true)
