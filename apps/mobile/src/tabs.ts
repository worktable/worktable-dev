import {
  createContext,
  useContext,
  useEffect,
  type ComponentRef,
  type ReactNode,
  type RefObject,
} from "react"
import type { FlatList, ScrollView, SectionList } from "react-native"
import type { LucideIcon } from "lucide-react-native"
import House from "lucide-react-native/icons/house"
import Inbox from "lucide-react-native/icons/inbox"
import Layers from "lucide-react-native/icons/layers"
import MessagesSquare from "lucide-react-native/icons/messages-square"
import { useStill } from "./motion"
import type { Page, Row } from "./model"
import type { SFSymbol } from "./symbols"

type Name = Exclude<Page, "Notes">
/**
 * The tab bar's places. An iPhone's has the button beside them too, as one more
 * tab: `Search` is a page of its own, and `Create` only opens a menu.
 */
export type Destinations = Record<Name | "Search" | "Create", undefined>
/** Each place, its icon in a list, and the iPhone's own for its tab. */
export const tabs: [Name, LucideIcon, SFSymbol][] = [
  ["Home", House, "house.fill"],
  ["Inbox", Inbox, "tray.fill"],
  ["Threads", MessagesSquare, "bubble.left.and.bubble.right.fill"],
  ["Spaces", Layers, "square.stack.fill"],
]
export type PlacesProps = {
  initial: keyof Destinations
  /** How many things in the Inbox wait for someone. */
  waiting: number
  /** Starts something new from the place that is open. */
  create: (from: keyof Destinations) => void
  /** Looks for something from the place that is open. */
  search: (from: keyof Destinations) => void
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
