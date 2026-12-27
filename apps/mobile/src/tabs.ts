import {
  createContext,
  useContext,
  useEffect,
  type ComponentRef,
  type RefObject,
} from "react"
import type { FlatList, ScrollView, SectionList } from "react-native"
import type { Page, Row } from "./model"

type Scrollable =
  FlatList<any> | ComponentRef<typeof ScrollView> | SectionList<Row, any>

/** What a tab does when it is tapped while already open. */
export const TopContext = createContext<Map<Page, () => void> | null>(null)
export function useScrollTop(page: Page, list: RefObject<Scrollable | null>) {
  const tops = useContext(TopContext)
  useEffect(() => {
    if (!tops) return
    const go = () => {
      const view = list.current
      if (!view) return
      if ("scrollToOffset" in view)
        view.scrollToOffset({ offset: 0, animated: true })
      else if ("scrollTo" in view) view.scrollTo({ y: 0, animated: true })
      else view.getScrollResponder()?.scrollTo({ y: 0, animated: true })
    }
    tops.set(page, go)
    return () => {
      if (tops.get(page) === go) tops.delete(page)
    }
  }, [tops, page, list])
}
