import { useState } from "react"
import { Text, View } from "react-native"
import { useQueryClient } from "@tanstack/react-query"
import ChevronRight from "lucide-react-native/icons/chevron-right"
import Clock from "lucide-react-native/icons/clock-3"
import Folder from "lucide-react-native/icons/folder"
import {
  archivingDayName,
  archivingGroups,
  type ArchivingGroup,
  type ArchivingItem,
} from "../../web/src/lib/archiving"
import { Alert } from "./alert"
import { request } from "./device"
import { documentPath } from "./model"
import { Presence } from "./motion"
import type { Nav } from "./navigation"
import { notice } from "./Notice"
import { refreshWork, useSession, useSpaces } from "./session"
import {
  Action,
  docIcon,
  edge,
  Empty,
  inset,
  layout as s,
  PressRow,
  Sheet,
  useColors,
  useFit,
  useLarge,
} from "./ui"

/** Keeps every Doc in a group, so it no longer archives. */
function useKeep() {
  const { origin, workspace } = useSession()
  const cache = useQueryClient()
  return async (group: ArchivingGroup) => {
    const root = "spaces/" + encodeURIComponent(group.spaceId) + "/documents"
    let failed = 0
    for (const { document } of group.items)
      await request(
        origin,
        root + "/lifetime",
        "POST",
        { path: document.path, lifetime: "durable" },
        workspace.contentEpoch
      ).catch(() => failed++)
    refreshWork(cache, group.spaceId)
    if (failed) Alert.alert("Couldn’t keep everything")
    else
      notice(
        group.items.length === 1
          ? "Kept. It won’t archive."
          : "Kept. They won’t archive."
      )
    return !failed
  }
}

function GroupRow({
  group,
  open,
  kept,
}: {
  group: ArchivingGroup
  open: () => void
  kept: () => void
}) {
  const c = useColors()
  const large = useLarge()
  const fit = useFit()
  const keep = useKeep()
  const [busy, set] = useState(false)
  const lead = group.items[0]!.document
  const Icon = group.folder ? Folder : docIcon(lead.format.id, lead.path)
  return (
    <PressRow
      onPress={open}
      style={[
        s.item,
        { paddingVertical: 4, paddingRight: 8 },
        // Keep goes under the name.
        large && { flexWrap: "wrap" },
      ]}
    >
      <Icon
        size={20}
        color={group.folder ? c.folder : c.muted}
        strokeWidth={1.8}
      />
      <Text
        numberOfLines={large ? 2 : 1}
        maxFontSizeMultiplier={fit(group.label, 16, inset.icon + edge)}
        style={[
          s.label,
          s.fill,
          large && { flexBasis: "70%" },
          { color: c.ink },
        ]}
      >
        {group.label}
      </Text>
      {!!group.folder && (
        <Text style={[s.small, { color: c.muted }]}>{group.items.length}</Text>
      )}
      <Action
        label="Keep"
        disabled={busy}
        onPress={() => {
          set(true)
          void keep(group).then((done) => (done ? kept() : set(false)))
        }}
      />
    </PressRow>
  )
}

/** One line that opens what archives this week. */
export function ArchivingLine({
  items,
  nav,
}: {
  items: ArchivingItem[]
  nav: Pick<Nav, "push">
}) {
  const c = useColors()
  const known = useSpaces().rows
  const [groups, show] = useState<ArchivingGroup[]>()
  const [kept, keep] = useState<ReadonlySet<string>>(new Set())
  const now = archivingGroups(items)
  const count = now.reduce((sum, group) => sum + group.items.length, 0)
  function open(group: ArchivingGroup) {
    show(undefined)
    const row = known.find((row) => row.spaceId === group.spaceId)
    const { path, title } = group.items[0]!.document
    if (group.folder && row)
      nav.push("Space", { row, folder: group.folder + "/" })
    else
      nav.push("Web", {
        path: documentPath(group.spaceId, path),
        title,
      })
  }
  return (
    <>
      {count > 0 && (
        <PressRow
          onPress={() => {
            keep(new Set())
            show(now)
          }}
          style={s.item}
        >
          <Clock size={22} color={c.muted} strokeWidth={1.7} />
          <Text style={[s.label, s.fill, { color: c.ink }]}>
            {count} {count === 1 ? "Doc archives" : "Docs archive"} this week
          </Text>
          <ChevronRight size={16} color={c.muted} />
        </PressRow>
      )}
      {groups && (
        <Sheet title="Archiving" close={() => show(undefined)}>
          {groups.every(({ key }) => kept.has(key)) && (
            <Empty icon={Clock} title="Nothing archives this week" />
          )}
          {[...new Set(groups.map((group) => group.day))].map((day) => (
            <Presence
              key={day}
              open={groups.some(
                (group) => group.day === day && !kept.has(group.key)
              )}
            >
              <Text
                style={[
                  s.detail,
                  s.inset,
                  { color: c.muted, paddingTop: 10, paddingBottom: 2 },
                ]}
              >
                {archivingDayName(day, true)}
              </Text>
              {groups
                .filter((group) => group.day === day)
                .map((group) => (
                  <Presence key={group.key} open={!kept.has(group.key)}>
                    <GroupRow
                      group={group}
                      open={() => open(group)}
                      kept={() => keep((all) => new Set([...all, group.key]))}
                    />
                  </Presence>
                ))}
            </Presence>
          ))}
          <View style={{ height: 8 }} />
        </Sheet>
      )}
    </>
  )
}
