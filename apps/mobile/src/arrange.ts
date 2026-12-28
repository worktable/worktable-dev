import { useMemo } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { randomUUID } from "expo-crypto"
import type { PersonalNavigation } from "../../../packages/types/src/personal-navigation"
import type { HomeFeed } from "../../../packages/types/src/activity"
import { HOME_PIN_LIMIT } from "../../../packages/types/src/constants"
import {
  addGroup,
  moveToGroup,
  removeGroup,
  renameGroup,
  restoreGroup,
  startingNavigation,
  togglePin,
  type NavigationChange,
} from "../../web/src/lib/navigation-changes"
import { Alert } from "./alert"
import { request, RequestError } from "./device"
import type { Row } from "./model"
import { notice } from "./Notice"
import {
  homeFeed,
  refresh,
  useRead,
  useSession,
  useSpaces,
  type Workspace,
} from "./session"
import { useWrite } from "./write"

// One change at a time, each made to what the last one saved.
let queue: Promise<unknown> = Promise.resolve()

const starting = (rows: Row[]) =>
  startingNavigation(
    rows.map((row) => ({ id: row.spaceId!, group: row.group }))
  )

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
        : (saved.navigation ?? starting(rows)),
    [saved.navigation, rows]
  )
  function change(make: NavigationChange) {
    const show = (navigation: PersonalNavigation) =>
      cache.setQueryData<Workspace>(["workspace"], (held) => ({
        ...(held ?? workspace),
        navigation,
      }))
    async function put(from: PersonalNavigation) {
      const next = make(from)
      const saved = await request<{ navigation: PersonalNavigation }>(
        origin,
        "profile/navigation",
        "PUT",
        {
          expectedRevision: from.revision,
          // One made a moment ago is only in the change itself.
          knownSpaces: [
            ...new Set([
              ...rows.map((row) => row.spaceId!),
              ...Object.keys(next.spaceGroups),
              ...next.pins,
            ]),
          ],
          ...next,
        },
        workspace.contentEpoch
      )
      show(saved.navigation)
    }
    const run = async () => {
      const before =
        cache.getQueryData<Workspace>(["workspace"])?.navigation ??
        starting(rows)
      show({ ...make(before), revision: before.revision })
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
        show(before)
        refresh(cache, "workspace")
        Alert.alert("Couldn’t save this change")
      }
    }
    queue = queue.then(run, run)
  }
  return {
    arrangement,
    pin: (space: string) => change(togglePin(space)),
    move: (space: string, group?: string) =>
      change(moveToGroup(space, group ?? null)),
    group: (name: string, space: string) =>
      change(addGroup("g-" + randomUUID(), name, space)),
    rename: (group: string, name: string) => change(renameGroup(group, name)),
    /** Its Spaces stay, in no group. */
    ungroup(id: string) {
      const index =
        arrangement?.groups.findIndex((item) => item.id === id) ?? -1
      const group = arrangement?.groups[index]
      if (!arrangement || !group) return
      const spaces = Object.entries(arrangement.spaceGroups)
        .filter(([, at]) => at === id)
        .map(([space]) => space)
      change(removeGroup(id))
      notice("Group removed", () => change(restoreGroup(group, index, spaces)))
    },
  }
}
/** Docs someone pinned to their own Home. */
export function useHomePins() {
  const write = useWrite()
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
      const done = await write({
        method: "PUT",
        route: "home/pins",
        body: { pins: next.map(({ spaceId, path }) => ({ spaceId, path })) },
        show: (patch) =>
          patch<HomeFeed>(homeFeed, (feed) => ({ ...feed, pins: next })),
        problem: on ? "Couldn’t unpin this" : "Couldn’t pin this",
      })
      if (done) notice(on ? "Unpinned From Home" : "Pinned To Home")
    },
  }
}
