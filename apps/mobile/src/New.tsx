import { useRef, useState } from "react"
import { FlatList, StyleSheet, Text, View } from "react-native"
import { renderPageScroll } from "./PageScroll"
import { SpaceChoices } from "./SpaceChoices"
import ChevronDown from "lucide-react-native/icons/chevron-down"
import MessagesSquare from "lucide-react-native/icons/messages-square"
import UserRoundX from "lucide-react-native/icons/user-round-x"
import X from "lucide-react-native/icons/x"
import { Composer } from "./Composer"
import { Pinned } from "./edges"
import { KeyboardRoom } from "./KeyboardRoom"
import type { Screen } from "./navigation"
import { nextThreadDraft, useEarlierDraft } from "./drafts"
import {
  base,
  type Participant,
  usePeople,
  useSession,
  useSpaces,
} from "./session"
import { Busy, Failure } from "./states"
import {
  Avatar,
  Bar,
  WorktableTile,
  Empty,
  FaceDivider,
  Option,
  PressRow,
  RowLink,
  SectionTitle,
  Sheet,
  SpaceIcon,
  layout as s,
  useColors,
  useFit,
  useLarge,
} from "./ui"

export function NewThread({ navigation: nav, route }: Screen<"New">) {
  const c = useColors()
  const large = useLarge()
  const fit = useFit()
  const [space, setSpace] = useState(route.params?.space)
  const people = usePeople(space),
    spaces = useSpaces(),
    { workspace } = useSession()
  // Null is a thread with no one, which people use to keep their own notes.
  const [id, pick] = useState<string | null | undefined>(route.params?.to)
  const [choose, setChoose] = useState(false)
  useEarlierDraft(base(space))
  const last = useRef<Participant>(undefined)
  const here = people.data?.participants.find((p) => p.id === id)
  if (people.data) last.current = here
  // Someone who isn't in the other place has to be chosen again there.
  const participant = id === null ? null : id ? last.current : undefined
  function move(to?: string) {
    setChoose(false)
    setSpace(to)
  }
  const title =
    spaces.rows.find((r) => r.spaceId === space)?.title || workspace.name
  return (
    <>
      <Bar title="New Thread" />
      <Pinned
        tall={54}
        row={
          <>
            <PressRow
              accessibilityLabel={"Change location, " + title}
              onPress={() => setChoose(true)}
              style={s.item}
            >
              <Text style={[s.label, { color: c.muted, minWidth: 26 }]}>
                In
              </Text>
              {space && spaces.rows.some((r) => r.spaceId === space) ? (
                <SpaceIcon
                  row={spaces.rows.find((r) => r.spaceId === space)!}
                />
              ) : (
                <WorktableTile size={36} />
              )}
              <Text
                style={[s.fill, s.label, { color: c.ink }]}
                numberOfLines={large ? 2 : 1}
                maxFontSizeMultiplier={fit(title, 16, 190)}
              >
                {title}
              </Text>
              <ChevronDown size={18} color={c.muted} />
            </PressRow>
            {participant !== undefined && (
              <PressRow
                accessibilityLabel={
                  "Change recipient, " + (participant?.name ?? "No One")
                }
                onPress={() => pick(undefined)}
                style={[
                  s.item,
                  {
                    borderColor: c.line,
                    borderTopWidth: StyleSheet.hairlineWidth,
                  },
                ]}
              >
                <Text style={[s.label, { color: c.muted, minWidth: 26 }]}>
                  To
                </Text>
                {participant && (
                  <Avatar
                    name={participant.name}
                    id={participant.id}
                    platform={participant.platform}
                    icon={participant.icon}
                  />
                )}
                <Text
                  style={[s.fill, s.label, { color: c.ink }]}
                  numberOfLines={large ? 2 : 1}
                  maxFontSizeMultiplier={fit(
                    participant?.name ?? "No One",
                    16,
                    190
                  )}
                >
                  {participant?.name ?? "No One"}
                </Text>
                <X size={18} color={c.muted} />
              </PressRow>
            )}
          </>
        }
      >
        {participant === undefined ? (
          <FlatList
            renderScrollComponent={renderPageScroll}
            data={people.data?.participants}
            ItemSeparatorComponent={FaceDivider}
            ListHeaderComponent={<SectionTitle title="To" />}
            ListEmptyComponent={
              people.isPending ? (
                <Busy round />
              ) : people.isError && !people.data ? (
                <Failure retry={() => void people.refetch()} />
              ) : (
                <Empty
                  title="No one available"
                  body="Choose another Space or connect an agent in Settings."
                  icon={MessagesSquare}
                />
              )
            }
            ListFooterComponent={
              people.data ? (
                <>
                  {!!people.data.participants.length && <FaceDivider />}
                  <RowLink
                    title="No One"
                    leading={
                      <View
                        style={{
                          width: 36,
                          height: 36,
                          alignItems: "center",
                          justifyContent: "center",
                        }}
                      >
                        <UserRoundX
                          size={21}
                          color={c.muted}
                          strokeWidth={1.7}
                        />
                      </View>
                    }
                    onPress={() => pick(null)}
                  />
                </>
              ) : undefined
            }
            renderItem={({ item }) => (
              <RowLink
                title={item.name}
                leading={
                  <Avatar
                    name={item.name}
                    id={item.id}
                    platform={item.platform}
                    icon={item.icon}
                  />
                }
                onPress={() => pick(item.id)}
              />
            )}
          />
        ) : (
          <KeyboardRoom
            list={null}
            bar={
              <Composer
                space={space}
                // One draft, wherever it ends up going.
                path={nextThreadDraft}
                recipient={participant}
                autoFocus
                seed={route.params?.note}
                sent={(job) =>
                  nav.replace("Conversation", {
                    id: "",
                    job,
                    title: participant?.name ?? "New Thread",
                    space,
                  })
                }
              />
            }
          />
        )}
      </Pinned>
      {choose && (
        <Sheet title="Start In" close={() => setChoose(false)}>
          <Option
            label={workspace.name}
            leading={<WorktableTile size={36} />}
            on={!space}
            onPress={() => move(undefined)}
          />
          <SpaceChoices chosen={space} pick={(row) => move(row.spaceId)} />
        </Sheet>
      )}
    </>
  )
}
