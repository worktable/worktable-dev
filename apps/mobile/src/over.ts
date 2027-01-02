import {
  createContext,
  useEffect,
  useRef,
  type ComponentProps,
  type ReactNode,
} from "react"
import { useIsFocused } from "@react-navigation/native"
import type { Modal } from "react-native"

// What everything that opens over a screen has in common, on either phone.

export type SheetProps = {
  title?: string
  /** A few words under the title, such as an address. */
  sub?: string
  close: () => void
  /** To what led here, inside the same Sheet. */
  back?: () => void
  /** Stays in sight under what scrolls. */
  footer?: ReactNode
  children: ReactNode
}

let cards = 0
let left = 0
/** For an iPhone's card, which takes a moment to go. */
export function useCardOpen() {
  useEffect(() => {
    cards++
    return () => {
      cards--
      left = Date.now()
    }
  }, [])
}
/**
 * An iPhone opens a picker from what is on top, and loses it if that is a card
 * on its way out. This waits until one is gone, if there was one.
 */
export const sheetGone = () =>
  new Promise<void>((done) => {
    const wait = cards ? 500 : 500 - (Date.now() - left)
    if (wait > 0) setTimeout(done, wait)
    else done()
  })

/** Whether the sheet something is in is up, so that a field can take the keyboard. */
export const SheetShown = createContext(false)

/**
 * Android draws what is open over a screen on top of every other screen too, so
 * a notification that leads elsewhere has to close it.
 */
export function useCloseOnLeave(close: () => void) {
  const here = useIsFocused()
  const latest = useRef(close)
  latest.current = close
  useEffect(() => {
    if (!here) latest.current()
  }, [here])
}

/** The ways up a phone can be held. A Modal alone keeps an iPhone upright. */
export const anyWay: ComponentProps<typeof Modal>["supportedOrientations"] = [
  "portrait",
  "portrait-upside-down",
  "landscape",
]
