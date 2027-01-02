import type { ReactNode } from "react"
import { View } from "react-native"
import ChevronDown from "lucide-react-native/icons/chevron-down"
import type { Row } from "./model"
import { SpaceChoices } from "./SpaceChoices"
import {
  Chip,
  layout as s,
  Option,
  Sheet,
  Sideways,
  SpaceIcon,
  useColors,
  WorktableTile,
} from "./ui"

// What a list shows, narrowed: a row of chips, each opening its choices.

/** How tall they are in usual letters, until they have been measured. */
export const filtersTall = 54

export function Filters({
  inBar = false,
  children,
}: {
  /** They stand in the top bar, where a place's name was. */
  inBar?: boolean
  children: ReactNode
}) {
  return (
    <View>
      <Sideways
        keyboardShouldPersistTaps="handled"
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={[
          s.row,
          { gap: 6 },
          !inBar && [s.inset, { paddingTop: 8, paddingBottom: 2 }],
        ]}
      >
        {children}
      </Sideways>
    </View>
  )
}

export function Filter({
  title,
  on,
  icon,
  onPress,
}: {
  title: string
  /** Whether it leaves anything out. */
  on: boolean
  icon?: ReactNode
  onPress: () => void
}) {
  const c = useColors()
  return (
    <Chip
      title={title}
      on={on}
      icon={icon}
      onPress={onPress}
      trailing={<ChevronDown size={14} color={on ? c.focus : c.muted} />}
    />
  )
}

export function SpaceFilter({
  space,
  onPress,
}: {
  space?: Row
  onPress: () => void
}) {
  return (
    <Filter
      title={space?.title ?? "All Spaces"}
      on={!!space}
      icon={space && <SpaceIcon row={space} size={15} bare />}
      onPress={onPress}
    />
  )
}

export function SpaceFilterSheet({
  title,
  space,
  pick,
  close,
}: {
  title: string
  space?: string
  pick: (space?: string) => void
  close: () => void
}) {
  const choose = (space?: string) => {
    close()
    pick(space)
  }
  return (
    <Sheet title={title} close={close}>
      <Option
        label="All Spaces"
        leading={<WorktableTile size={36} />}
        on={!space}
        onPress={() => choose(undefined)}
      />
      <SpaceChoices chosen={space} pick={(row) => choose(row.spaceId)} />
    </Sheet>
  )
}
