import {
  createContext,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
  type ComponentType,
  type ReactNode,
} from "react"
import { Keyboard, Platform, View, type ViewProps } from "react-native"
import { useIsFocused } from "@react-navigation/native"
import { requireNativeView } from "expo"
import { useEdges } from "./edges"
import { layout } from "./layout"
import { useClearance } from "./Notice"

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

/** How much an iPhone's keyboard covers. Android's window ends above its own. */
export function useKeyboardHeight() {
  const [height, set] = useState(0)
  useEffect(() => {
    if (Platform.OS !== "ios") return
    set(Keyboard.metrics()?.height ?? 0)
    const moved = Keyboard.addListener("keyboardWillShow", (event) =>
      set(event.endCoordinates.height)
    )
    const hidden = Keyboard.addListener("keyboardWillHide", () => set(0))
    return () => {
      moved.remove()
      hidden.remove()
    }
  }, [])
  return height
}

type Moved = { list: number; bar: number }
const NativeRoom =
  Platform.OS === "web"
    ? View
    : (requireNativeView("WorktableDevice", "KeyboardRoom") as ComponentType<
        ViewProps & { onMove: (event: { nativeEvent: Moved }) => void }
      >)
const Room = createContext(0)
/** How much of a `KeyboardRoom` is in sight, between the top bar and the keyboard. */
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

/** How far what scrolls goes on behind the bar, from the bar's own top. */
const behind = 44
/** How much of the end of a `KeyboardRoom`'s list is behind its bar. */
export const useBehind = () => behind + useEdges().bottom

/**
 * What scrolls, with the bar to write in over its end. Both move up with the
 * keyboard, frame by frame.
 */
export function KeyboardRoom({
  list,
  bar,
  onHiddenChange,
}: {
  list: ReactNode
  bar: ReactNode
  /** How much of the top of the list has moved out of sight. */
  onHiddenChange?: (height: number) => void
}) {
  const edges = useEdges()
  const [height, measure] = useState(0)
  const [tall, setTall] = useState(0)
  // Where the native view has already put them, so that touches find them there.
  const [moved, move] = useState<Moved>({ list: 0, bar: 0 })
  const front = useIsFocused()
  useEffect(() => {
    if (!front) return
    count(1)
    return () => count(-1)
  }, [front])
  // Android's window doesn't say what its keyboard covers.
  useClearance(tall && tall + (Platform.OS === "android" ? moved.bar : 0))
  return (
    <Room value={height - edges.top - edges.bottom - moved.bar}>
      <View
        style={[
          layout.fill,
          { overflow: "hidden", paddingBottom: edges.bottom },
        ]}
        onLayout={(event) => measure(event.nativeEvent.layout.height)}
      >
        <NativeRoom
          style={layout.fill}
          onMove={({ nativeEvent: { list, bar } }) => {
            onHiddenChange?.(list)
            move({ list, bar })
          }}
        >
          <View
            collapsable={false}
            style={[
              layout.fill,
              {
                marginBottom: -behind - edges.bottom,
                transform: [{ translateY: -moved.list }],
              },
            ]}
          >
            {list}
          </View>
          <View
            collapsable={false}
            pointerEvents="box-none"
            onLayout={(event) => setTall(event.nativeEvent.layout.height)}
            style={{ transform: [{ translateY: -moved.bar }] }}
          >
            {bar}
          </View>
        </NativeRoom>
      </View>
    </Room>
  )
}
