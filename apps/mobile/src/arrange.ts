import { useMemo } from "react"
import { Alert } from "./alert"
import { useQueryClient } from "@tanstack/react-query"
import { randomUUID } from "expo-crypto"
import type { PersonalNavigation } from "../../../packages/types/src/personal-navigation"
import type { HomeFeed } from "../../../packages/types/src/activity"
import { HOME_PIN_LIMIT } from "../../../packages/types/src/constants"
import { request, RequestError } from "./device"
import { startingArrangement, type Row } from "./model"
import {
  refresh,
  useRead,
  useSession,
  useSpaces,
  type Workspace,
  homeFeed,
} from "./session"

type Arrangement = Omit<PersonalNavigation, "revision">
type Change = (now: PersonalNavigation) => Partial<Arrangement>

// One change at a time, each made to what the last one saved.
let queue: Promise<unknown> = Promise.resolve()

/** Someone's own pinned and grouped Spaces, the same ones the web app shows. */
export function useArrangement() {
  const cache = useQueryClient()
  const { origin, workspace } = useSession()
  const saved = useRead<Workspace>("workspace").data ?? workspace
  const { rows } = useSpaces()
  const arrangement = useMemo(
    () =>
      saved.navigation === undefined
        ? undefined
        : (saved.navigation ?? startingArrangement(rows)),
    [saved.navigation, rows]
  )
  function change(make: Change) {
    const read = () =>
      cache.getQueryData<Workspace>(["workspace"])?.navigation ??
      startingArrangement(rows)
    const show = (navigation: PersonalNavigation) =>
      cache.setQueryData<Workspace>(["workspace"], (held) => ({
        ...(held ?? workspace),
        navigation,
      }))
    async function put(from: PersonalNavigation) {
      const { groups, spaceGroups, pins } = { ...from, ...make(from) }
      const saved = await request<{ navigation: PersonalNavigation }>(
        origin,
        "profile/navigation",
        "PUT",
        {
          expectedRevision: from.revision,
          knownSpaces: rows.map((row) => row.spaceId),
          groups,
          spaceGroups,
          pins,
        },
        workspace.contentEpoch
      )
      show(saved.navigation)
    }
    const run = async () => {
      const before = read()
      show({ ...before, ...make(before), revision: before.revision })
      try {
        try {
          await put(before)
        } catch (error) {
          // Another device saved first. Make the same change to what it saved.
          const theirs =
            error instanceof RequestError &&
            error.status === 409 &&
            (error.body as { navigation?: PersonalNavigation })?.navigation
          if (!theirs) throw error
          await put(theirs)
        }
      } catch {
        refresh(cache, "workspace")
        Alert.alert("Couldn’t save this change")
      }
    }
    queue = queue.then(run, run)
  }
  return {
    arrangement,
    pin: (space: string) =>
      change(({ pins }) => ({
        pins: pins.includes(space)
          ? pins.filter((id) => id !== space)
          : [...pins, space],
      })),
    move: (space: string, group?: string) =>
      change((now) => {
        const { [space]: _, ...rest } = now.spaceGroups
        return {
          spaceGroups:
            group && now.groups.some((item) => item.id === group)
              ? { ...rest, [space]: group }
              : rest,
        }
      }),
    group: (name: string, space: string) => {
      const id = "g-" + randomUUID()
      change((now) => {
        const same = now.groups.find(
          (item) => item.name.toLocaleLowerCase() === name.toLocaleLowerCase()
        )
        return {
          groups: same ? now.groups : [...now.groups, { id, name }],
          spaceGroups: { ...now.spaceGroups, [space]: same?.id ?? id },
        }
      })
    },
  }
}
/** Docs someone pinned to their own Home. */
export function useHomePins() {
  const cache = useQueryClient()
  const { origin, workspace } = useSession()
  const pins = useRead<HomeFeed>(homeFeed).data?.pins
  const same = (a: Row) => (b: { spaceId: string; path: string }) =>
    a.spaceId === b.spaceId && a.pathInSpace === b.path
  return {
    available: !!pins,
    full: (pins?.length ?? 0) >= HOME_PIN_LIMIT,
    pinned: (row: Row) => !!pins?.some(same(row)),
    async toggle(row: Row) {
      const on = pins?.some(same(row))
      const next = on
        ? pins!.filter((pin) => !same(row)(pin))
        : [
            ...(pins ?? []),
            {
              spaceId: row.spaceId!,
              path: row.pathInSpace!,
              title: row.title,
              formatId: row.format,
              status: "active" as const,
            },
          ]
      cache.setQueryData<HomeFeed>(
        [homeFeed],
        (feed) => feed && { ...feed, pins: next }
      )
      try {
        await request(
          origin,
          "home/pins",
          "PUT",
          { pins: next.map(({ spaceId, path }) => ({ spaceId, path })) },
          workspace.contentEpoch
        )
      } catch {
        Alert.alert(on ? "Couldn’t unpin this" : "Couldn’t pin this")
      }
      refresh(cache, homeFeed)
    },
  }
}
