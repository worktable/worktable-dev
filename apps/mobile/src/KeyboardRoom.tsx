import {
  createContext,
  useContext,
  useState,
  type ComponentType,
  type ReactNode,
  type RefObject,
} from "react"
import { Platform, View, type ViewProps } from "react-native"
import { requireNativeView } from "expo"
import { layout } from "./layout"

type Moved = { list: number; bar: number }
const NativeRoom =
  Platform.OS === "android"
    ? (requireNativeView("WorktableDevice", "KeyboardRoom") as ComponentType<
        ViewProps & { onMove: (event: { nativeEvent: Moved }) => void }
      >)
    : View
const Room = createContext(0)
/** How tall a `KeyboardRoom` is above the keyboard. */
export const useRoom = () => useContext(Room)

/**
 * What scrolls, with the bar to write in under it. On Android both move up with
 * the keyboard, frame by frame. On an iPhone the page gets shorter instead.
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
