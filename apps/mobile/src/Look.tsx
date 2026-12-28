import { useMemo, useRef, useState } from "react"
import { View } from "react-native"
import Check from "lucide-react-native/icons/check"
import SearchX from "lucide-react-native/icons/search-x"
import {
  RECOGNITION_COLORS,
  recognitionColor,
} from "../../../packages/types/src/recognition"
import { POPULAR_ICONS } from "../../web/src/lib/popular-icons"
import type { Row } from "./model"
import { iconNames, symbol } from "./pictures"
import { useSpaceChanges } from "./space-changes"
import { Empty, Find, layout as s, PressTile, radius, useColors } from "./ui"

/** Icons a search shows. More words find the rest. */
const foundIcons = 60

/** The icons a Space can have, the common ones until someone searches. */
export function Icons({
  chosen,
  tint,
  pick,
}: {
  chosen: string
  /** The colors behind and on the chosen one. */
  tint: { soft: string; ink: string }
  pick: (icon: string) => void
}) {
  const c = useColors()
  const [query, set] = useState("")
  const first = useRef(chosen)
  const names = useMemo(() => {
    const words = query
      .trim()
      .toLowerCase()
      .split(/[\s-]+/)
      .filter(Boolean)
    if (!words.length) {
      const popular: readonly string[] = POPULAR_ICONS
      const { current } = first
      // The one it has leads, when it isn't one of these.
      return popular.includes(current) ? popular : [current, ...popular]
    }
    return iconNames
      .filter((name) => words.every((word) => name.includes(word)))
      .slice(0, foundIcons)
  }, [query])
  return (
    <>
      <Find label="Search Icons" value={query} onChange={set} />
      {names.length ? (
        <View
          style={[
            s.inset,
            { flexDirection: "row", flexWrap: "wrap", marginLeft: -6 },
          ]}
        >
          {names.map((name) => {
            const Icon = symbol(name)
            const on = chosen === name
            return (
              Icon && (
                <View key={name} style={{ width: "14.28%" }}>
                  <PressTile
                    accessibilityLabel={name.replaceAll("-", " ")}
                    accessibilityState={{ selected: on }}
                    onPress={() => pick(name)}
                    style={[
                      s.target,
                      {
                        minHeight: 48,
                        borderRadius: radius.control,
                        backgroundColor: on ? tint.soft : "transparent",
                      },
                    ]}
                  >
                    <Icon
                      size={22}
                      color={on ? tint.ink : c.muted}
                      strokeWidth={1.8}
                    />
                  </PressTile>
                </View>
              )
            )
          })}
        </View>
      ) : (
        <Empty icon={SearchX} title="Nothing found" />
      )}
    </>
  )
}

/** The colors and icons a Space can have. Each shows as soon as it's tapped. */
export function Look({ row }: { row: Row }) {
  const c = useColors()
  const { icon, color } = useSpaceChanges()
  const space = row.spaceId!
  const now = recognitionColor(row.color, space)
  return (
    <>
      <View
        accessibilityRole="radiogroup"
        style={{ flexDirection: "row", paddingHorizontal: 12, paddingTop: 4 }}
      >
        {RECOGNITION_COLORS.map((name) => (
          <View key={name} style={s.fill}>
            <PressTile
              accessibilityRole="radio"
              accessibilityLabel={name}
              accessibilityState={{ checked: name === now }}
              onPress={() => void color(space, name)}
              style={[s.target, { minWidth: 0 }]}
            >
              <View
                style={[
                  s.center,
                  {
                    width: 32,
                    height: 32,
                    padding: 0,
                    borderRadius: radius.tile,
                    backgroundColor: c.recognition(space, name).solid,
                  },
                ]}
              >
                {name === now && (
                  <Check size={18} color="white" strokeWidth={2.4} />
                )}
              </View>
            </PressTile>
          </View>
        ))}
      </View>
      <Icons
        chosen={row.symbol || "folder"}
        tint={c.recognition(space, row.color)}
        pick={(name) => void icon(space, name)}
      />
    </>
  )
}
