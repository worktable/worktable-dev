import { useMemo } from "react"
import { useQueryClient } from "@tanstack/react-query"
import type {
  DocumentLifetime,
  DocumentListItem,
} from "../../../packages/types/src/documents"
import {
  emptyQuickdrawDocument,
  QUICKDRAW_FORMAT,
} from "../../../packages/types/src/quickdraw-document"
import {
  buildWidgetShellHtml,
  freePath,
  nameSlug,
  sanitizeWidgetName,
} from "../../web/src/lib/new-items"
import { request, RequestError, upload } from "./device"
import { documentPath } from "./model"
import { usePref } from "./prefs"
import {
  allDocuments,
  documentsAt,
  refresh,
  refreshWork,
  spaceAt,
} from "./routes"
import { useSession } from "./session"
import { why } from "./device"
import { useWrite } from "./write"

export type Place = { space: string; folder: string }
export type Made =
  { path: string; title: string; problem?: undefined } | { problem: string }
export type Upload = { uri: string; name: string }

const inFolder = (folder: string, name: string) =>
  folder ? folder + "/" + name : name

/** New Docs start temporary until someone chooses otherwise, as on the web. */
export function useStartTemporary() {
  const [lifetime, set] = usePref("lifetime")
  const temporary = lifetime !== "durable"
  return [temporary, () => set(temporary ? "durable" : "temporary")] as const
}

export function useCreate() {
  const cache = useQueryClient()
  const write = useWrite()
  const { origin, workspace } = useSession()
  const [temporary] = useStartTemporary()
  const lifetime: DocumentLifetime = temporary ? "temporary" : "durable"
  return useMemo(() => {
    /** Makes one thing, and says where it is or why there isn't one. */
    const make = async (
      space: string,
      title: string,
      run: () => Promise<string>,
      noun: string,
      taken?: string
    ): Promise<Made> => {
      try {
        return { path: await run(), title }
      } catch (error) {
        return {
          problem:
            taken && error instanceof RequestError && error.status === 409
              ? taken
              : why(error, `Couldn’t create this ${noun}. Try again.`),
        }
      } finally {
        refreshWork(cache, space)
      }
    }
    return {
      doc: ({ space, folder }: Place, title: string) =>
        make(
          space,
          title,
          async () => {
            const done = await write<{ path: string }>({
              route: spaceAt(space) + "/docs",
              body: {
                title: inFolder(folder, title),
                lifetime,
                content: [
                  {
                    type: "heading",
                    props: { level: 1 },
                    content: [{ type: "text", text: title, styles: {} }],
                  },
                ],
              },
            })
            return documentPath(space, done!.value.path)
          },
          "Doc",
          "There’s already a Doc with this title."
        ),
      drawing: ({ space, folder }: Place, name: string) => {
        const title = name || "Untitled drawing"
        return make(
          space,
          title,
          async () => {
            const { documents } = await request<{
              documents: DocumentListItem[]
            }>(origin, allDocuments(space))
            const taken = new Set(
              documents.map((item) =>
                (item.kind === "document" ? item.path : item.pathKey)
                  .normalize("NFC")
                  .toLowerCase()
              )
            )
            const done = await write<{ path: string }>({
              route: documentsAt(space),
              body: {
                path: freePath(
                  inFolder(folder || "drawings", nameSlug(title, "drawing")),
                  taken
                ),
                format: { id: QUICKDRAW_FORMAT, sourceVersion: 1 },
                source: JSON.stringify(emptyQuickdrawDocument(title)),
                encoding: "utf8",
                lifetime,
              },
            })
            return documentPath(space, done!.value.path)
          },
          "drawing"
        )
      },
      html: ({ space, folder }: Place, typed: string) => {
        const name = sanitizeWidgetName(typed)
        return make(
          space,
          name,
          async () => {
            const done = await write<{ widgetId: string }>({
              route: spaceAt(space) + "/widgets",
              body: {
                name,
                ...(folder && { folder }),
                html: buildWidgetShellHtml(name),
                metadata: { source: "manual-shell" },
                lifetime,
              },
            })
            return documentPath(space, done!.value.widgetId)
          },
          "HTML Doc"
        )
      },
      collection: async ({ space }: Place, name: string) => {
        const made = await make(
          space,
          name,
          async () => {
            const done = await write<{ collection: { id: string } }>({
              route: spaceAt(space) + "/records?ifAbsent=true",
              body: { name },
            })
            return (
              "/spaces/" +
              encodeURIComponent(space) +
              "/records/" +
              encodeURIComponent(done!.value.collection.id)
            )
          },
          "collection",
          "There’s already a collection with this name."
        )
        refresh(cache, spaceAt(space) + "/records")
        return made
      },
      /** One after another, so a slow connection finishes some of them. */
      async files(
        { space, folder }: Place,
        files: Upload[],
        started: (index: number) => void
      ) {
        const paths: string[] = []
        let problem: string | undefined
        for (const [index, file] of files.entries()) {
          started(index)
          try {
            const { path } = await upload<{ path: string }>(
              origin,
              documentsAt(space) +
                "/file?path=" +
                encodeURIComponent(inFolder(folder, file.name)) +
                "&keepBoth=1",
              file.uri,
              workspace.contentEpoch
            )
            paths.push(path)
          } catch (error) {
            problem =
              (error as { code?: unknown }).code === "ERR_FILE"
                ? "Choose files under 64 MB."
                : why(error, `Couldn’t upload ${file.name}.`)
            break
          }
        }
        refreshWork(cache, space)
        return { paths, problem }
      },
    }
  }, [cache, write, origin, workspace.contentEpoch, lifetime])
}
