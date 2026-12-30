import {
  createContext,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type ReactNode,
  type RefObject,
} from "react"
import { Keyboard, Platform, View, type ViewProps } from "react-native"
import { useIsFocused } from "@react-navigation/native"
import { requireNativeView } from "expo"
import { layout } from "./layout"

/** Whether the keyboard is up, which needs the room. */
export function useTyping() {
  const [typing, set] = useState(false)
  useEffect(() => {
    const [up, down] =
      Platform.OS === "ios"
        ? (["keyboardWillShow", "keyboardWillHide"] as const)
        : (["keyboardDidShow", "keyboardDidHide"] as const)
    const shown = Keyboard.addListener(up, () => set(true))
    const hidden = Keyboard.addListener(down, () => set(false))
    return () => {
      shown.remove()
      hidden.remove()
    }
  }, [])
  return typing
}

type Moved = { list: number; bar: number }
const NativeRoom =
  Platform.OS === "web"
    ? View
    : (requireNativeView("WorktableDevice", "KeyboardRoom") as ComponentType<
        ViewProps & { onMove: (event: { nativeEvent: Moved }) => void }
      >)
const Room = createContext(0)
/** How tall a `KeyboardRoom` is above the keyboard. */
export const useRoom = () => useContext(Room)

let rooms = 0
const watching = new Set<() => void>()
const count = (by: number) => {
  rooms += by
  watching.forEach((tell) => tell())
}
/** Whether the page in front is a `KeyboardRoom`, which moves by itself. */
export const useInRoom = () =>
  useSyncExternalStore(
    (tell) => {
      watching.add(tell)
      return () => watching.delete(tell)
    },
    () => rooms > 0
  )

/**
 * What scrolls, with the bar to write in under it. Both move up with the
 * keyboard, frame by frame.
 */
export function KeyboardRoom({
  list,
  bar,
  hidden,
}: {
  list: ReactNode
  bar: ReactNode
  /** Kept at how much of the top of `list` the keyboard has pushed out of sight. */
  hidden?: RefObject<number>
}) {
  const [height, measure] = useState(0)
  // Where the native view has already put them, so that touches find them there.
  const [moved, move] = useState<Moved>({ list: 0, bar: 0 })
  const front = useIsFocused()
  useEffect(() => {
    if (!front) return
    count(1)
    return () => count(-1)
  }, [front])
  return (
    <Room value={height - moved.bar}>
      <View
        style={[layout.fill, { overflow: "hidden" }]}
        onLayout={(event) => measure(event.nativeEvent.layout.height)}
      >
        <NativeRoom
          style={layout.fill}
          onMove={({ nativeEvent: { list, bar } }) => {
            if (hidden) hidden.current = list
            move({ list, bar })
          }}
        >
          <View
            collapsable={false}
            style={[layout.fill, { transform: [{ translateY: -moved.list }] }]}
          >
            {list}
          </View>
          <View
            collapsable={false}
            style={{ transform: [{ translateY: -moved.bar }] }}
          >
            {bar}
          </View>
        </NativeRoom>
      </View>
    </Room>
  )
}
