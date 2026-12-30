import { useRouter } from "@tanstack/react-router"
import { useEffect, useRef, type MouseEvent } from "react"
import { startInboxVisit } from "@/lib/inbox-visit"

/**
 * Lets a page an open item leads to finish the item too. Goes on whatever
 * holds the item, to hear which links are its own.
 */
export function useCarryItem(item: string | undefined) {
  const router = useRouter()
  const leaving = useRef<string>(undefined)
  useEffect(
    () =>
      router.subscribe("onBeforeNavigate", ({ toLocation }) => {
        if (leaving.current)
          startInboxVisit(leaving.current, toLocation.pathname)
      }),
    [router]
  )
  return ({ target }: MouseEvent) => {
    leaving.current = (target as Element).closest("a") ? item : undefined
  }
}
