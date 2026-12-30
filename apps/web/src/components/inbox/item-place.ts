import { createContext } from "react"

/** Where an item is open: among the others, or over the Doc it is about. */
export const ItemPlace = createContext<{
  /** To the ones beside it on a phone, when there are any. */
  steps?: { previous?: () => void; next?: () => void }
  /** The page it came up over, which needs no link to itself. */
  over?: string
}>({})
