import { useState } from "react"
import { Pressable, Text, View } from "react-native"
import { selectionAsync } from "expo-haptics"
import type { LucideIcon } from "lucide-react-native"
import { PressTile } from "./controls"
import { layout, radius, useLarge } from "./layout"
import { Choice, Option, Sheet } from "./Sheet"
import { useColors } from "./theme"

/** Something that can be done with a thing, wherever that thing is shown. */
export type Act = {
  /** One of several to choose from has a check instead. */
  icon?: LucideIcon
  on?: boolean
  label: string
  /** A few words about it, such as when a Doc archives. */
  detail?: string
  danger?: boolean
  disabled?: boolean
  /** It leads on, to a name to type or a place to choose. */
  leads?: boolean
  run: () => void
  /** It only opens these. */
  of?: undefined
}
/** Several that belong together, a step further in. */
export type ActGroup = {
  icon: LucideIcon
  label: string
  detail?: string
  of: Act[]
}
export type AnyAct = Act | ActGroup

/** The ones there are, in order. */
export const acts = <One extends AnyAct>(
  ...list: (One | false | undefined)[]
) => list.filter((act): act is One => !!act)

export function Actions({
  of,
  close,
  enter,
}: {
  of: AnyAct[]
  close: () => void
  /** Opens one that holds others. */
  enter?: (group: ActGroup) => void
}) {
  return of.map((act) => {
    if (act.of)
      return <Choice key={act.label} {...act} onPress={() => enter?.(act)} />
    const { icon, on, leads, run, ...rest } = act
    const press = () => {
      if (!leads) close()
      run()
    }
    return icon ? (
      <Choice key={act.label} {...rest} icon={icon} onPress={press} />
    ) : (
      <Option key={act.label} {...rest} on={!!on} onPress={press} />
    )
  })
}

export type ActionSheetProps = {
  title?: string
  sub?: string
  /** Emoji in a row over the rest. */
  quick?: { label: string; on: boolean; run: () => void }[]
  /** The few that are wanted most, larger and side by side. */
  big?: AnyAct[]
  of: AnyAct[]
  close: () => void
}

/** What can be done with a thing, in a drawer. */
export function ActionCard({
  title,
  sub,
  quick,
  big,
  of,
  close,
}: ActionSheetProps) {
  const c = useColors()
  const large = useLarge()
  const [inside, enter] = useState<ActGroup>()
  if (inside)
    return (
      <Sheet title={inside.label} close={close} back={() => enter(undefined)}>
        <Actions of={inside.of} close={close} />
      </Sheet>
    )
  const press = (act: AnyAct) => {
    if (act.of) return enter(act)
    if (!act.leads) close()
    act.run()
  }
  return (
    <Sheet title={title} sub={sub} close={close}>
      {quick && (
        <View
          style={[
            layout.row,
            { gap: 6, paddingHorizontal: 12, paddingTop: 2, paddingBottom: 6 },
          ]}
        >
          {quick.map(({ label, on, run }) => (
            <Pressable
              key={label}
              accessibilityRole="button"
              accessibilityLabel={label}
              accessibilityState={{ selected: on }}
              style={({ pressed }) => [
                layout.fill,
                {
                  height: 48,
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: radius.control,
                },
                on && { backgroundColor: c.focus + "1c" },
                pressed && { backgroundColor: c.press },
              ]}
              onPress={() => {
                void selectionAsync().catch(() => {})
                close()
                run()
              }}
            >
              <Text allowFontScaling={false} style={{ fontSize: 24 }}>
                {label}
              </Text>
            </Pressable>
          ))}
        </View>
      )}
      {/* Words that are this large need a line each. */}
      {!!big?.length &&
        (large ? (
          <Actions of={big} close={close} enter={enter} />
        ) : (
          <View
            style={[
              layout.row,
              layout.inset,
              { gap: 8, paddingTop: 4, paddingBottom: 8 },
            ]}
          >
            {big.map((act) => (
              <View key={act.label} style={layout.fill}>
                <PressTile
                  onPress={() => press(act)}
                  style={{
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 8,
                    height: 84,
                    borderRadius: radius.card,
                    borderWidth: 1,
                    borderColor: c.panelEdge,
                    backgroundColor: c.panel,
                  }}
                >
                  {act.icon && <act.icon color={c.focus} size={24} />}
                  <Text style={[layout.detail, { color: c.ink }]}>
                    {act.label}
                  </Text>
                </PressTile>
              </View>
            ))}
          </View>
        ))}
      <Actions of={of} close={close} enter={enter} />
    </Sheet>
  )
}

export type PickProps = {
  /** What is being chosen, for a screen reader. */
  title: string
  of: Act[]
  close: () => void
}

/** One of several, in a drawer. */
export function PickCard({ title, of, close }: PickProps) {
  return (
    <Sheet title={title} close={close}>
      <Actions of={of} close={close} />
    </Sheet>
  )
}
