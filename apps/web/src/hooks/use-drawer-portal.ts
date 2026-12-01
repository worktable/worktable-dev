import { useCallback, useState } from "react"

/**
 * Where a menu opened inside a phone drawer portals. A menu portaled to the
 * page sits under the drawer's layer, so it shows but taps fall through to
 * the drawer; inside the drawer they reach it. Elsewhere it stays null, the
 * page.
 */
export function useDrawerPortal<T extends HTMLElement>() {
  const [container, setContainer] = useState<HTMLElement | null>(null)
  const ref = useCallback((node: T | null) => {
    setContainer(node?.closest<HTMLElement>("[data-vaul-drawer]") ?? null)
  }, [])
  return [ref, container] as const
}
