import { useCallback, useState } from "react"

/**
 * Where a menu opened inside a phone drawer portals. A menu portaled to the
 * page sits under the drawer's layer, so it shows but taps fall through to
 * the drawer; inside the drawer they reach it. Elsewhere it is undefined, the
 * page: a null container would make the menu wait for one and never open.
 */
export function useDrawerPortal<T extends HTMLElement>() {
  const [container, setContainer] = useState<HTMLElement | undefined>()
  // Several triggers may share one container; one leaving keeps it.
  const ref = useCallback((node: T | null) => {
    if (node)
      setContainer(node.closest<HTMLElement>("[data-vaul-drawer]") ?? undefined)
  }, [])
  return [ref, container] as const
}
