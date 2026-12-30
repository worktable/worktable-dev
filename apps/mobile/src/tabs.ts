import {
  createContext,
  useContext,
  useEffect,
  type ComponentRef,
  type RefObject,
} from "react"
import type { FlatList, ScrollView, SectionList } from "react-native"
import { useStill } from "./motion"
import type { NativeBottomTabNavigationProp } from "@react-navigation/bottom-tabs/unstable"
import type { Page, Row } from "./model"

export type Destinations = Record<Exclude<Page, "Notes">, undefined>
export type TabsNav = NativeBottomTabNavigationProp<Destinations>

type Scrollable =
  FlatList<any> | ComponentRef<typeof ScrollView> | SectionList<Row, any>

/** A full-screen viewer or embedded modal owns the entire screen. */
export const TabCover = createContext<(cover: boolean) => void>(() => {})

/** What a tab does when it is tapped while already open. */
export const TopContext = createContext<Map<Page, () => void> | null>(null)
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
