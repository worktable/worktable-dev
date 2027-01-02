import { Pressable } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import type { LucideIcon } from "lucide-react-native"
import Plus from "lucide-react-native/icons/plus"
import SearchIcon from "lucide-react-native/icons/search"
import Compose from "lucide-react-native/icons/square-pen"
import { growFrom } from "./anchor"
import type { BarAct } from "./bars"
import { keyFinish } from "./controls"
import { layout } from "./layout"
import { usePref } from "./prefs"
import { useColors } from "./theme"

// The two buttons a place has: to make something and to find it. One stands at
// the bottom, where a thumb is, and the other in the top bar. Each person
// chooses which.

export type Corner = "create" | "search"
/** Which of them is at the bottom. */
export function useCorner() {
  const [corner = "create", choose] = usePref("corner")
  return [corner, choose] as const
}

type Ways = { create: () => void; search: () => void }
const button = (which: Corner, threads: boolean) =>
  which === "search"
    ? { label: "Search", icon: SearchIcon }
    : threads
      ? { label: "New Thread", icon: Compose }
      : { label: "Create", icon: Plus }

/** The one in the top bar. `threads` says that the page is about those. */
export function useTopAct(threads: boolean, ways: Ways): BarAct {
  const [corner] = useCorner()
  const which = corner === "create" ? "search" : "create"
  return { ...button(which, threads), onPress: ways[which] }
}

/** The one at the bottom, on Android. An iPhone has it in its tab bar. */
export function CornerButton({
  threads = false,
  beside = false,
  ...ways
}: Ways & {
  threads?: boolean
  /** It stands next to the tab bar, and not alone in the corner. */
  beside?: boolean
}) {
  const c = useColors()
  const { bottom } = useSafeAreaInsets()
  const [corner] = useCorner()
  const { label, icon: Icon }: { label: string; icon: LucideIcon } = button(
    corner,
    threads
  )
  const main = corner === "create"
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={(event) => {
        growFrom(event.currentTarget)
        ways[corner]()
      }}
      style={({ pressed }) => [
        layout.target,
        { width: 56, height: 56, borderRadius: 18, elevation: 4 },
        !beside && { position: "absolute", bottom: 16 + bottom, right: 16 },
        main
          ? keyFinish(c.key, pressed)
          : {
              backgroundColor: pressed ? c.press : c.raised,
              borderWidth: c.dark ? 1 : 0,
              borderColor: c.line,
            },
      ]}
    >
      <Icon size={24} color={main ? c.contrast : c.ink} />
    </Pressable>
  )
}
