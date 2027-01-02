import {
  createContext,
  useContext,
  useEffect,
  type ComponentRef,
  type ReactNode,
  type RefObject,
} from "react"
import type { FlatList, ScrollView, SectionList } from "react-native"
import { useStill } from "./motion"
import type { Page, Row } from "./model"

/** The tab bar's places. An iPhone has Search among them. */
export type Destinations = Record<Exclude<Page, "Notes"> | "Search", undefined>
export type PlacesProps = {
  initial: keyof Destinations
  /** How many things in the Inbox wait for someone. */
  waiting: number
  /** Starts something new from the place that is open. */
  create: (from: keyof Destinations) => void
  /** The place that is open was pressed once more. */
  again: (place: keyof Destinations) => void
  page: (place: keyof Destinations) => ReactNode
}

/** Makes the other places once the first is there, so that they open at once. */
export function useReady(
  navigation: { preload: (place: keyof Destinations) => void },
  places: readonly (keyof Destinations)[],
  on = true
) {
  useEffect(() => {
    if (!on) return
    const timers = places.map((place, index) =>
      setTimeout(() => navigation.preload(place), 1200 + 400 * index)
    )
    return () => timers.forEach(clearTimeout)
  }, [navigation, places, on])
}

type Scrollable =
  FlatList<any> | ComponentRef<typeof ScrollView> | SectionList<Row, any>

/** What a tab does when it is tapped while already open. */
export const TopContext = createContext<Map<string, () => void> | null>(null)
export function useScrollTop(
  page: Page,
  list: RefObject<Scrollable | null>,
  shown = true
) {
  const tops = useContext(TopContext)
  const still = useStill()
  useEffect(() => {
    if (!tops || !shown) return
    const go = () => {
      const view = list.current
      if (!view) return
      if ("scrollToOffset" in view)
        view.scrollToOffset({ offset: 0, animated: !still })
      else if ("scrollTo" in view) view.scrollTo({ y: 0, animated: !still })
      else view.getScrollResponder()?.scrollTo({ y: 0, animated: !still })
    }
    tops.set(page, go)
    return () => {
      if (tops.get(page) === go) tops.delete(page)
    }
  }, [tops, page, list, still, shown])
}
