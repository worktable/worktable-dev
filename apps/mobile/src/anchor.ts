import { useLayoutEffect, useState, type ComponentRef } from "react"
import type { GestureResponderEvent, View } from "react-native"

// A menu grows out of what someone pressed or held. What can open one says so
// as it is touched, so that no menu has to be told where it belongs.

type Pressed = Pick<ComponentRef<typeof View>, "measureInWindow">
/** `corner` is the button beside the tab bar, and `bar` the last in the top bar. */
export type Spot = Pressed | "corner" | "bar"
let spot: Spot | undefined

/** What was pressed, or nothing where that is none of our views. */
export const growFrom = (
  from?: Spot | GestureResponderEvent["currentTarget"] | null
) => {
  spot = typeof from === "number" || !from ? undefined : (from as Spot)
}
export const lastSpot = () => spot

export type Box = { x: number; y: number; width: number; height: number }
/** Where on the screen the last press was. */
export function useSpot() {
  const [from] = useState(lastSpot)
  const [box, set] = useState<Box>()
  useLayoutEffect(() => {
    if (!from || typeof from === "string") return
    from.measureInWindow((x, y, width, height) => set({ x, y, width, height }))
  }, [from])
  return box
}
