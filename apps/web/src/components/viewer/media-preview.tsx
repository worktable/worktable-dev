import { lazy, Suspense } from "react"
import { useDeploymentInfo } from "@/hooks/use-deployment-info"
import { documentHref } from "@/lib/document-views"
import type { SourceFile } from "@/lib/file-source-url"
import type { MediaSource } from "@/lib/media-source"
import { runtimePath } from "@/lib/runtime-path"

// Keep the player and its version schemas out of ordinary Docs and threads.
const MediaCard = lazy(() => import("./media-card"))

export function MediaPreview({ source }: { source: MediaSource }) {
  const name =
    "file" in source ? source.file.path.split("/").at(-1) : source.name
  return (
    <Suspense fallback={<span className="block truncate">{name}</span>}>
      <MediaCard source={source} />
    </Suspense>
  )
}

export function EmbeddedMedia({ file }: { file: SourceFile }) {
  const enabled = useDeploymentInfo().data?.capabilities.mediaPlayer
  return enabled ? (
    <span
      className="not-prose my-3 block w-full max-w-2xl rounded-xl card-surface px-3 py-2"
      contentEditable={false}
    >
      <MediaPreview key={JSON.stringify(file)} source={{ file }} />
    </span>
  ) : (
    <a href={runtimePath(documentHref(file.spaceId, file.path))}>
      {file.path.split("/").at(-1)}
    </a>
  )
}
