import { createContext, useContext } from "react"

/**
 * The open drawer a menu, list or popover belongs in. A drawer takes no
 * touches outside itself, so what opens over it can only be used from inside.
 */
export const OverlayContainer = createContext<HTMLElement | null>(null)

/** Where an overlay opens: where its owner says, or else its drawer. */
export function useOverlayContainer(
  own: HTMLElement | null | undefined
): HTMLElement | undefined {
  const drawer = useContext(OverlayContainer)
  return own ?? drawer ?? undefined
}
