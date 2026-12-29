import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
  type Ref,
} from "react"
import {
  BackHandler,
  Platform,
  processColor,
  type ViewProps,
} from "react-native"
import { requireNativeView } from "expo"
import { layout } from "./layout"
import { useColors } from "./theme"

/** Words someone selected in a message, and which message. */
export type Selected = { id: string; text: string }
export type WordSelection = {
  /** Selects a whole message, to be narrowed from there. */
  select: (id: string) => Promise<void>
  clear: () => Promise<void>
  /** Whether words are selected now, which JavaScript can be late to hear of. */
  selected: () => Promise<boolean>
}
type Event<T> = (event: { nativeEvent: T }) => void

/** Whether words are selected right where a message shows them, as in the app. */
const inPlace = Platform.OS !== "web"
const NativeWords = inPlace
  ? (requireNativeView("WorktableDevice", "SelectWords") as ComponentType<
      ViewProps & {
        ref: Ref<WordSelection>
        tint: ReturnType<typeof processColor>
        kept: boolean
        onWords: Event<Selected>
        onChoice: Event<Selected & { choice: "comment" | "more" }>
      }
    >)
  : undefined

/**
 * Around a thread's messages: holding a word selects it, and the handles take
 * the selection as far as its message goes.
 */
export function SelectWords({
  ref,
  kept,
  change,
  comment,
  more,
  children,
}: {
  ref: Ref<WordSelection>
  /** A comment is being written about the selection, so a tap leaves it. */
  kept: boolean
  /** Other words were selected. */
  change: (selected: Selected) => void
  comment: (selected: Selected) => void
  /** The message's own menu. */
  more: (id: string) => void
  children: ReactNode
}) {
  const c = useColors()
  const native = useRef<WordSelection>(null)
  const [on, turn] = useState(false)
  useImperativeHandle(ref, () => ({
    select: async (id) => native.current?.select(id),
    clear: async () => native.current?.clear(),
    // Android ends the touch before a hold can be about the message.
    selected: async () =>
      Platform.OS === "ios" && !!(await native.current?.selected()),
  }))
  // Back puts the selection away before it leaves the thread.
  useEffect(() => {
    if (!on || kept) return
    const listener = BackHandler.addEventListener("hardwareBackPress", () => {
      void native.current?.clear()
      return true
    })
    return () => listener.remove()
  }, [on, kept])
  if (!NativeWords) return children
  return (
    <NativeWords
      ref={native}
      style={layout.fill}
      tint={processColor(c.focus)}
      kept={kept}
      onWords={({ nativeEvent: { id, text } }) => {
        turn(!!id)
        if (id && text) change({ id, text })
      }}
      onChoice={({ nativeEvent: { choice, id, text } }) => {
        if (choice === "more") more(id)
        else if (text) comment({ id, text })
      }}
    >
      {children}
    </NativeWords>
  )
}
