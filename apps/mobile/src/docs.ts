import { useMemo } from "react"
import { useQueryClient } from "@tanstack/react-query"
import type { HomeFeed, HomeRun } from "../../../packages/types/src/activity"
import { START_HERE_LIMIT } from "../../../packages/types/src/constants"
import type {
  DocumentListItem,
  ResolvedStartHerePin,
} from "../../../packages/types/src/documents"
import { renamedFileName } from "../../web/src/lib/file-names"
import {
  parentFolder,
  pathInFolder,
  takenNameWords,
} from "../../web/src/lib/item-paths"
import { RequestError, why } from "./device"
import { documentPath, type Row } from "./model"
import { notice } from "./Notice"
import { dropRecent, moveRecent } from "./recent"
import {
  docAt,
  documentsAt,
  homeFeed,
  refreshWork,
  spaceAt,
  spaceFeed,
} from "./routes"
import { useWrite, type Patch } from "./write"

/** A Doc, a file or a folder, as much of it as it takes to change it. */
export type DocItem = {
  spaceId: string
  path: string
  title: string
  format?: string
  /** Everything under this path, rather than what is at it. */
  folder?: boolean
  /** A folder that is a Doc as well. They go together. */
  holder?: boolean
}
export const itemOf = (row: Row): DocItem => ({
  spaceId: row.spaceId!,
  path: row.pathInSpace!,
  title: row.title,
  format: row.format,
  folder: row.kind === "folder",
  holder: row.holder,
})

/** A Doc goes by its title. Anything else goes by its name in its folder. */
export const titled = (item: DocItem) =>
  !item.folder &&
  (item.format === "worktable.rich-text" ||
    item.format === "worktable.markdown")
export const leaf = (path: string) => path.split("/").at(-1) ?? path
export const nounOf = (item: DocItem) =>
  item.folder
    ? "Folder"
    : item.format === "worktable.file"
      ? "File"
      : item.format === "worktable.html"
        ? "HTML Doc"
        : item.format === "worktable.quickdraw"
          ? "Drawing"
          : "Doc"

type Documents = { documents: DocumentListItem[] }
type SpacePage = { pins?: ResolvedStartHerePin[] }

const covers = (item: DocItem, path: string) =>
  path === item.path || (!!item.folder && path.startsWith(item.path + "/"))

/** Takes something out of every list, as soon as someone says so. */
function takeOut(patch: Patch, item: DocItem) {
  const runs = (all: HomeRun[]) =>
    all.flatMap((run) => {
      if (run.spaceId !== item.spaceId) return run
      const docs = run.docs.filter((doc) => !covers(item, doc.path))
      return docs.length || run.more ? { ...run, docs } : []
    })
  patch<Documents>(documentsAt(item.spaceId), (list) => ({
    ...list,
    documents: list.documents.filter(
      (document) =>
        !covers(
          item,
          document.kind === "conflict" ? document.pathKey : document.path
        )
    ),
  }))
  for (const key of [homeFeed, spaceFeed(item.spaceId)])
    patch<HomeFeed>(key, (feed) => ({
      ...feed,
      runs: runs(feed.runs),
      places: feed.places?.map((place) => ({
        ...place,
        runs: runs(place.runs ?? []),
      })),
      temporary: feed.temporary?.filter(
        ({ spaceId, document }) =>
          spaceId !== item.spaceId || !covers(item, document.path)
      ),
    }))
}

const linksLeft = (count: number) =>
  !count
    ? ""
    : count === 1
      ? ". A link to it no longer reaches it."
      : `. ${count} links to it no longer reach it.`

/** Where something went, or why it didn't go. */
export type Moved =
  { spaceId: string; path: string; problem?: undefined } | { problem: string }

/** Everything that can be done to a Doc, a file or a folder. */
export function useDocChanges() {
  const cache = useQueryClient()
  const write = useWrite()
  return useMemo(() => {
    const kind = (item: DocItem) => (item.folder ? "folder" : "doc")
    const refusal = (
      error: unknown,
      to: string,
      item: DocItem,
      otherwise: string
    ) =>
      (error instanceof RequestError &&
        error.status === 409 &&
        takenNameWords(error.reason ?? "", to, kind(item))) ||
      why(error, otherwise)
    /** Do one thing to it where it is. */
    const set = async (
      item: DocItem,
      action: "archive" | "restore" | "delete",
      problem: string,
      body: object = {}
    ) => {
      // Deleting a Doc takes its folder with it, as one thing.
      const whole = item.folder && !(action === "delete" && item.holder)
      const done = await write({
        route: `${documentsAt(item.spaceId)}/${action}${whole ? "-folder" : ""}`,
        body: { path: item.path, ...body },
        show:
          action === "restore" ? undefined : (patch) => takeOut(patch, item),
        problem,
      })
      refreshWork(cache, item.spaceId)
      return !!done
    }
    const restore = async (item: DocItem) => {
      const done = await set(item, "restore", "Couldn’t restore this")
      if (done) notice("Restored")
      return done
    }
    async function put(
      item: DocItem,
      to: { spaceId: string; path: string },
      rename = false
    ): Promise<{ spaceId: string; path: string; links: number }> {
      const at = documentsAt(item.spaceId)
      try {
        if (item.folder) {
          const done = await write<{ newPath: string }>({
            route: at + "/move-folder",
            body: {
              oldPath: item.path,
              newPath: to.path,
              ...(!rename && { keepNames: true }),
            },
          })
          const path = done!.value.newPath
          moveRecent(item, { spaceId: item.spaceId, path })
          return { ...to, path, links: 0 }
        }
        const across = to.spaceId !== item.spaceId
        const done = await write<{
          to?: string
          path?: string
          leftBehind?: {
            links: { count: number }
            records?: { count: number }
          }
        }>({
          route: at + "/move",
          body: {
            path: item.path,
            to: to.path,
            ...(across && { toSpaceId: to.spaceId }),
          },
        })
        const { value } = done!
        const path = (across ? value.path : value.to) ?? to.path
        moveRecent(
          item,
          { spaceId: to.spaceId, path },
          rename ? leaf(path) : undefined
        )
        return {
          spaceId: to.spaceId,
          path,
          links:
            (value.leftBehind?.links.count ?? 0) +
            (value.leftBehind?.records?.count ?? 0),
        }
      } finally {
        refreshWork(cache, item.spaceId, to.spaceId)
      }
    }
    return {
      async rename(item: DocItem, name: string): Promise<Moved> {
        const { spaceId } = item
        const next =
          item.format === "worktable.file"
            ? renamedFileName(leaf(item.path), name)
            : name
        const folder = parentFolder(item.path)
        const path = folder ? folder + "/" + next : next
        try {
          if (!titled(item)) return await put(item, { spaceId, path }, true)
          const done = await write<{
            renamed?: { from: string; to: string }[]
          }>({
            route: docAt(spaceId, item.path) + "/title",
            body: { title: name },
          })
          refreshWork(cache, spaceId)
          const to = done!.value.renamed?.find(
            ({ from }) => from === item.path
          )?.to
          moveRecent(item, { spaceId, path: to ?? item.path }, name)
          return { spaceId, path: to ?? item.path }
        } catch (error) {
          refreshWork(cache, spaceId)
          return {
            problem: refusal(
              error,
              path,
              item,
              "Couldn’t rename this. Try again."
            ),
          }
        }
      },
      async move(
        item: DocItem,
        to: { spaceId: string; folder: string; label: string }
      ): Promise<Moved> {
        const path = pathInFolder(item.path, to.folder)
        try {
          const moved = await put(item, { spaceId: to.spaceId, path })
          notice(`Moved to ${to.label}${linksLeft(moved.links)}`, () => {
            void put({ ...item, ...moved }, item).then(
              () => notice("Moved back"),
              () => notice("Couldn’t move it back")
            )
          })
          return moved
        } catch (error) {
          // Another Space refuses in words a person can act on.
          const words =
            to.spaceId !== item.spaceId &&
            error instanceof RequestError &&
            [403, 404, 409].includes(error.status) &&
            !takenNameWords(error.reason ?? "", path, kind(item)) &&
            error.reason
          return {
            problem:
              words ||
              refusal(error, path, item, "Couldn’t move this. Try again."),
          }
        }
      },
      async archive(item: DocItem) {
        const done = await set(item, "archive", "Couldn’t archive this")
        if (done) notice("Archived", () => void restore(item))
        return done
      },
      restore,
      /** `keep` is what stays of its folder. The server decides without it. */
      async remove(item: DocItem, keep?: string[]) {
        const done = await set(
          item,
          "delete",
          "Couldn’t delete this",
          keep && { keep }
        )
        if (done) {
          dropRecent(documentPath(item.spaceId, item.path))
          notice(nounOf(item) + " deleted")
        }
        return done
      },
      async keep(item: DocItem, on: boolean) {
        const done = await write({
          route: documentsAt(item.spaceId) + "/lifetime",
          body: { path: item.path, lifetime: on ? "durable" : "temporary" },
          show: (patch) => {
            if (!on) return
            patch<HomeFeed>(homeFeed, (feed) => ({
              ...feed,
              temporary: feed.temporary?.filter(
                ({ spaceId, document }) =>
                  spaceId !== item.spaceId || document.path !== item.path
              ),
            }))
          },
          problem: on
            ? "Couldn’t keep this"
            : "Couldn’t change when this archives",
        })
        refreshWork(cache, item.spaceId)
        if (done) notice(on ? "Kept. It won’t archive." : "Made temporary")
      },
      /** Pin a Doc in its Space for everyone there, or take it off. */
      async pin(item: DocItem, pins: ResolvedStartHerePin[]) {
        const on = pins.some((pin) => pin.path === item.path)
        const next = on
          ? pins.filter((pin) => pin.path !== item.path)
          : [
              ...pins,
              { path: item.path, title: item.title, status: "active" as const },
            ]
        const done = await write({
          method: "PUT",
          route: spaceAt(item.spaceId) + "/pins",
          body: {
            pins: next.map(({ path, note }) => ({
              path,
              ...(note && { note }),
            })),
          },
          show: (patch) =>
            patch<SpacePage>(spaceAt(item.spaceId), (page) => ({
              ...page,
              pins: next,
            })),
          problem: on ? "Couldn’t unpin this" : "Couldn’t pin this",
        })
        if (done) notice(on ? "Unpinned" : "Pinned in Space")
      },
    }
  }, [cache, write])
}
export const spacePinLimit = START_HERE_LIMIT
