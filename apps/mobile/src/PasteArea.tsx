import type { ComponentType, ReactNode } from "react"
import { Platform, View, type ViewProps } from "react-native"
import { requireNativeView } from "expo"

type Pasted = {
  files: { uri: string; name: string; image: boolean }[]
  /** How many couldn't be read. */
  missed: number
}
type Marked = ViewProps & {
  /** What stands out in the text, and the mark behind each. */
  words?: string[]
  marks?: number[][]
}
const Native =
  Platform.OS === "android"
    ? (requireNativeView("WorktableDevice", "PasteArea") as ComponentType<
        Marked & { onFiles: (event: { nativeEvent: Pasted }) => void }
      >)
    : undefined

/** Around a text field that also takes pictures and shows names and Docs. */
export function PasteArea({
  onFiles,
  words,
  marks,
  children,
  ...props
}: Marked & { onFiles: (pasted: Pasted) => void; children: ReactNode }) {
  if (!Native) return <View {...props}>{children}</View>
  return (
    <Native
      {...props}
      words={words}
      marks={marks}
      onFiles={({ nativeEvent }) => onFiles(nativeEvent)}
    >
      {children}
    </Native>
  )
}
