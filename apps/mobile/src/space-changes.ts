import { useMemo } from "react"
import { useQueryClient } from "@tanstack/react-query"
import type { SpaceFile } from "../../../packages/types/src/index"
import type { RecognitionColor } from "../../../packages/types/src/recognition"
import type { DocSortMode } from "../../web/src/lib/tree"
import { notice } from "./Notice"
import { homeFeed, refreshWork, spaceAt } from "./routes"
import { useWrite } from "./write"

type Places = { spaces: SpaceFile[] }

/** What a Space is called, how it looks, and whether it is still in use. */
export function useSpaceChanges() {
  const cache = useQueryClient()
  const write = useWrite()
  return useMemo(() => {
    const put = async (
      space: string,
      make: (settings: SpaceFile) => SpaceFile,
      to: Pick<Parameters<typeof write>[0], "method" | "route" | "body">,
      problem: string
    ) => {
      const done = await write({
        ...to,
        show: (patch) =>
          patch<Places>("spaces", (list) => ({
            ...list,
            spaces: list.spaces.map((entry) =>
              entry.id === space ? make(entry) : entry
            ),
          })),
        problem,
      })
      return !!done
    }
    const archived = async (space: string, on: boolean) => {
      const done = await put(
        space,
        (entry) => ({
          ...entry,
          settings: {
            ...entry.settings,
            archive: on
              ? { archivedAt: new Date().toISOString(), archivedBy: "" }
              : undefined,
          },
        }),
        { route: spaceAt(space) + (on ? "/archive" : "/restore") },
        on ? "Couldn’t archive this Space" : "Couldn’t restore this Space"
      )
      refreshWork(cache, space)
      return done
    }
    return {
      rename: (space: string, name: string) =>
        put(
          space,
          (entry) => ({ ...entry, name }),
          { method: "PUT", route: spaceAt(space), body: { name } },
          "Couldn’t rename this Space"
        ),
      icon: (space: string, icon: string) =>
        put(
          space,
          (entry) => ({ ...entry, icon }),
          { method: "PUT", route: spaceAt(space), body: { icon } },
          "Couldn’t change this icon"
        ),
      color: (space: string, color: RecognitionColor) =>
        put(
          space,
          (entry) => ({ ...entry, settings: { ...entry.settings, color } }),
          { method: "PUT", route: spaceAt(space), body: { color } },
          "Couldn’t change this color"
        ),
      sort: (space: string, sort: DocSortMode) =>
        put(
          space,
          (entry) => ({
            ...entry,
            settings: { ...entry.settings, docSort: sort },
          }),
          {
            method: "PUT",
            route: spaceAt(space) + "/doc-order",
            body: { sort },
          },
          "Couldn’t change the order"
        ),
      async archive(space: string) {
        const done = await archived(space, true)
        if (done) notice("Archived", () => void archived(space, false))
        return done
      },
      async restore(space: string) {
        const done = await archived(space, false)
        if (done) notice("Restored")
        return done
      },
      async remove(space: string) {
        const done = await write({
          method: "DELETE",
          route: spaceAt(space),
          show: (patch) =>
            patch<Places>("spaces", (list) => ({
              ...list,
              spaces: list.spaces.filter((entry) => entry.id !== space),
            })),
          refreshes: [homeFeed],
          problem: "Couldn’t delete this Space",
        })
        if (done) notice("Space moved to trash")
        return !!done
      },
    }
  }, [cache, write])
}
