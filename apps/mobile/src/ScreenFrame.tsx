import type { ReactNode } from "react"
import { KeyboardAvoidingView, Platform } from "react-native"
import { ScreenEdges } from "./edges"
import { useInRoom } from "./KeyboardRoom"
import { layout } from "./layout"
import { Safe } from "./states"

/** Around every screen: what covers it, its room for the keyboard, and `Safe`. */
export function ScreenFrame({
  bar,
  children,
}: {
  bar?: number
  children: ReactNode
}) {
  return (
    <ScreenEdges bar={bar}>
      <AboveKeyboard>
        <Safe>{children}</Safe>
      </AboveKeyboard>
    </ScreenEdges>
  )
}

/**
 * Keeps a page above an iPhone's keyboard. Android's own activity does the
 * same, and a page in a `KeyboardRoom` makes its own room.
 */
export function AboveKeyboard({ children }: { children: ReactNode }) {
  const inRoom = useInRoom()
  return (
    <KeyboardAvoidingView
      style={layout.fill}
      behavior="padding"
      enabled={Platform.OS === "ios" && !inRoom}
    >
      {children}
    </KeyboardAvoidingView>
  )
}
