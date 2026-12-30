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
  useEffect(() => {
    const stops = [
      router.subscribe("onBeforeNavigate", ({ toLocation }) => {
        if (leaving.current)
          startInboxVisit(leaving.current, toLocation.pathname)
      }),
      // Where one goes from there has nothing to do with the item.
      router.subscribe("onResolved", () => {
        leaving.current = undefined
      }),
    ]
    return () => stops.forEach((stop) => stop())
  }, [router])
  return (event: MouseEvent) => {
    const link = (event.target as Element).closest("a")
    const here =
      link &&
      link.target !== "_blank" &&
      !link.hasAttribute("download") &&
      !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
    leaving.current = here ? item : undefined
  }
}
