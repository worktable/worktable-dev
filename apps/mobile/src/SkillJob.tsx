import { useEffect, useMemo, useState, type ReactNode } from "react"
import { Pressable, Text, View } from "react-native"
import { useQueryClient } from "@tanstack/react-query"
import Check from "lucide-react-native/icons/check"
import ChevronDown from "lucide-react-native/icons/chevron-down"
import type { PendingSkillChange } from "../../../packages/types/src/activity"
import {
  itemWords,
  skillChanges,
  skillTally,
} from "../../web/src/lib/inbox-words"
import {
  decidedText,
  decisionLabel,
  decisionOf,
  groupsOf,
  saysMore,
  sharedReason,
  textOf,
  type SkillChangeText,
} from "../../web/src/lib/skill-review"
import type { TextLine, TextPart } from "../../web/src/lib/skill-text"
import { request, RequestError } from "./device"
import { holdSend } from "./held"
import { Asks, ItemFrame } from "./ItemFrame"
import type { ItemOf, Waiting } from "./model"
import { FadeIn } from "./motion"
import { forgetPending } from "./sending"
import { refresh, useRead, useSession } from "./session"
import { Busy } from "./states"
import { Action, Divider, layout as s, radius, useColors } from "./ui"

const keyOf = ({ entryId, revision }: { entryId: string; revision: number }) =>
  entryId + ":" + revision

/** What is unticked, kept while the app is open: Undo and Back find it. */
const unticked = new Set<string>()

/**
 * Everything one agent proposes for the Library, decided together: each
 * change can be unticked, and one button does the rest.
 */
export function SkillJob({
  row,
  item,
  visit,
  undone,
}: {
  row: Waiting
  item: ItemOf<"skillProposal">
  visit: () => void
  undone: () => void
}) {
  const c = useColors()
  const cache = useQueryClient()
  const { origin, workspace } = useSession()
  // What joins while this is open waits its turn: nobody has read it here.
  const all = skillChanges(item)
  const [opened, open] = useState(() => new Set(all.map(keyOf)))
  const read = all.filter((change) => opened.has(keyOf(change)))
  // Those are decided, so it is the turn of the rest.
  if (!read.length) open(new Set(all.map(keyOf)))
  const changes = read.length ? read : all
  const job = { ...item, changes }
  const only = changes.length === 1 ? changes[0]! : undefined
  const [, redraw] = useState(0)
  const approved = changes.filter(({ entryId }) => !unticked.has(entryId))
  const discarded = changes.filter(({ entryId }) => unticked.has(entryId))
  const path = "library/proposals/" + item.agentId
  const { data, isError } = useRead<{ texts: SkillChangeText[] }>(path)
  const texts = useMemo(
    () => new Map(data?.texts.map((text) => [keyOf(text), text])),
    [data]
  )
  // One more change joined the others, or one is another version now.
  const unread = data
    ? changes
        .map(keyOf)
        .filter((key) => !texts.has(key))
        .join()
    : ""
  useEffect(() => {
    if (unread) refresh(cache, path)
  }, [cache, path, unread])

  const decide = (yes: PendingSkillChange[], no: PendingSkillChange[]) =>
    holdSend(
      {
        closes: [row.id],
        said: decidedText(yes.length, no.length),
        problem: "Couldn’t save this",
        undone,
        send: async () => {
          try {
            await request(
              origin,
              "library/proposals",
              "POST",
              decisionOf(yes, no),
              workspace.contentEpoch
            )
          } catch (error) {
            // Something changed since: show it as it is now.
            if (error instanceof RequestError && error.status === 409)
              refresh(cache, "pending")
            throw error
          }
          forgetPending(cache, row.id)
          refresh(cache, "pending")
        },
      },
      true
    )
  const shared = sharedReason(changes)
  const details = (change: PendingSkillChange) => (
    <Details
      change={change}
      text={texts.get(keyOf(change))}
      failed={isError}
      whole={!!only}
    />
  )
  return (
    <ItemFrame
      row={row}
      visit={visit}
      aside={{
        label: only ? "Discard" : "Discard All",
        run: () => decide([], changes),
      }}
      footer={
        <Action
          primary
          label={decisionLabel(approved.length, discarded.length)}
          onPress={() => decide(approved, discarded)}
        />
      }
    >
      <Asks
        title={itemWords(job, ({ name }) => name ?? "").title}
        about={[skillTally(job), shared]}
      />
      {only ? (
        <View style={{ marginTop: 18 }}>{details(only)}</View>
      ) : (
        groupsOf(changes).map((group) => (
          <View key={group.title} style={{ marginTop: 24 }}>
            <Text style={[s.heading, { color: c.ink }]}>{group.title}</Text>
            {!shared && !!group.reason && (
              <Text style={[s.detail, { color: c.muted, marginTop: 1 }]}>
                {group.reason}
              </Text>
            )}
            <View
              style={{
                marginTop: 8,
                overflow: "hidden",
                borderRadius: radius.card,
                borderWidth: 1,
                borderColor: c.panelEdge,
                backgroundColor: c.panel,
              }}
            >
              {group.changes.map((change, index) => (
                <View key={change.entryId}>
                  {index > 0 && <Divider from="icon" />}
                  <Change
                    change={change}
                    on={approved.includes(change)}
                    tick={() => {
                      const { entryId } = change
                      if (!unticked.delete(entryId)) unticked.add(entryId)
                      redraw((count) => count + 1)
                    }}
                    reason={shared || group.reason ? undefined : change.reason}
                  >
                    {details(change)}
                  </Change>
                </View>
              ))}
            </View>
          </View>
        ))
      )}
    </ItemFrame>
  )
}

function Change({
  change,
  on,
  tick,
  reason,
  children,
}: {
  change: PendingSkillChange
  on: boolean
  tick: () => void
  reason?: string
  children: ReactNode
}) {
  const c = useColors()
  // What agents would newly read is in view without asking for it.
  const [open, show] = useState(saysMore(change))
  const title = change.skillTitle ?? change.skillName
  return (
    <View>
      <View style={{ flexDirection: "row", alignItems: "flex-start" }}>
        <Pressable
          accessibilityRole="checkbox"
          accessibilityLabel={title}
          accessibilityState={{ checked: on }}
          onPress={tick}
          style={({ pressed }) => [
            s.fill,
            {
              flexDirection: "row",
              gap: 12,
              minHeight: 48,
              paddingVertical: 13,
              paddingLeft: 14,
              backgroundColor: pressed ? c.press : undefined,
            },
          ]}
        >
          <View
            style={{
              width: 22,
              height: 22,
              alignItems: "center",
              justifyContent: "center",
              borderRadius: radius.small,
              borderWidth: 1,
              borderColor: on ? c.primary : c.edge,
              backgroundColor: on ? c.primary : c.raised,
            }}
          >
            {on && <Check size={15} strokeWidth={2.4} color={c.contrast} />}
          </View>
          <View style={s.fill}>
            <Text
              style={[
                s.label,
                { color: on ? c.ink : c.muted },
                !on && { textDecorationLine: "line-through" },
              ]}
            >
              {title}
            </Text>
            {(change.change === "add" || change.change === "update") && (
              <Text style={[s.detail, { color: c.muted }]}>
                {change.libraryLabel}
              </Text>
            )}
            {!!reason && (
              <Text style={[s.detail, { color: c.reading, marginTop: 2 }]}>
                {reason}
              </Text>
            )}
          </View>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={"Show " + title}
          accessibilityState={{ expanded: open }}
          onPress={() => show(!open)}
          style={({ pressed }) => [
            s.center,
            { width: 48, height: 48, padding: 0, opacity: pressed ? 0.6 : 1 },
          ]}
        >
          <View style={open && { transform: [{ rotate: "180deg" }] }}>
            <ChevronDown size={18} color={c.muted} />
          </View>
        </Pressable>
      </View>
      {open && (
        <FadeIn>
          <View style={{ paddingHorizontal: 14, paddingBottom: 14 }}>
            {children}
          </View>
        </FadeIn>
      )}
    </View>
  )
}

/** When agents would use it, and what they would read. */
function Details({
  change,
  text,
  failed,
  whole,
}: {
  change: PendingSkillChange
  text?: SkillChangeText
  failed: boolean
  whole: boolean
}) {
  const c = useColors()
  const parts = useMemo(() => text && textOf(change, text), [change, text])
  const before =
    change.change !== "remove" &&
    text?.description &&
    text.description !== change.description
      ? text.description
      : undefined
  return (
    <>
      <Text style={[s.detail, { color: c.muted, marginBottom: 10 }]}>
        {before && (
          <Text style={{ textDecorationLine: "line-through" }}>{before}</Text>
        )}
        {before && " "}
        <Text style={before ? { color: c.ink } : undefined}>
          {change.description}
        </Text>
      </Text>
      {parts ? (
        <Clip whole={whole}>
          {parts.map((part, index) => (
            <Part key={index} part={part} />
          ))}
        </Clip>
      ) : parts === null || (failed && !text) ? (
        <Text style={[s.detail, { color: c.muted }]}>
          Couldn’t read this skill.
        </Text>
      ) : (
        <Busy round />
      )}
    </>
  )
}

const cut = 192
/** A long text shows how it begins until it is asked for. */
function Clip({ whole, children }: { whole: boolean; children: ReactNode }) {
  const c = useColors()
  const [height, measure] = useState(0)
  const [all, showAll] = useState(whole)
  const long = !all && height > cut + 24
  return (
    <View
      style={{
        overflow: "hidden",
        paddingVertical: 12,
        borderRadius: radius.control,
        backgroundColor: c.inset,
      }}
    >
      <View
        style={!all && { maxHeight: long ? cut : cut + 24, overflow: "hidden" }}
      >
        <View
          // Laid out whole, so that its height says whether some is hidden.
          style={{ flexShrink: 0 }}
          onLayout={(event) => measure(event.nativeEvent.layout.height)}
        >
          {children}
        </View>
      </View>
      {long && (
        <Pressable
          accessibilityRole="button"
          onPress={() => showAll(true)}
          style={({ pressed }) => ({
            minHeight: 44,
            marginBottom: -12,
            justifyContent: "center",
            paddingHorizontal: 14,
            opacity: pressed ? 0.6 : 1,
          })}
        >
          <Text style={[s.detail, { color: c.focus }]}>Show All</Text>
        </Pressable>
      )}
    </View>
  )
}

function Part({ part }: { part: TextPart }) {
  const c = useColors()
  const [open, show] = useState(part.kind === "lines")
  if (open)
    return part.lines.map((line, index) => <Line key={index} line={line} />)
  const count = part.lines.length
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => show(true)}
      style={{ minHeight: 44, paddingHorizontal: 14, justifyContent: "center" }}
    >
      <Text style={[s.small, { color: c.muted }]}>
        {count} more {count === 1 ? "line" : "lines"}
      </Text>
    </Pressable>
  )
}

const said = { same: "", added: "Added: ", removed: "Removed: " }
function Line({ line }: { line: TextLine }) {
  const c = useColors()
  // A blank line parts paragraphs without taking a line's room.
  if (!line.text.trim()) return <View style={{ height: 10 }} />
  const heading = /^#{1,6}\s+(.*)$/.exec(line.text)?.[1]
  const words = (heading ?? line.text).replace(/\*\*([^*]+)\*\*/g, "$1")
  return (
    <Text
      accessibilityLabel={said[line.kind] + words}
      style={[
        heading ? s.title : s.body,
        { paddingHorizontal: 14, color: heading ? c.ink : c.reading },
        line.kind === "added" && { color: c.ink, backgroundColor: c.added },
        line.kind === "removed" && {
          color: c.muted,
          backgroundColor: c.removed,
          textDecorationLine: "line-through",
        },
      ]}
    >
      {words}
    </Text>
  )
}
