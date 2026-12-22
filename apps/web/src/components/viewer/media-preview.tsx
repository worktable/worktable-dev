import { lazy, Suspense } from "react"
import { useDeploymentInfo } from "@/hooks/use-deployment-info"
import { documentHref } from "@/lib/document-views"
import type { SourceFile } from "@/lib/file-source-url"
import { runtimePath } from "@/lib/runtime-path"

const MediaCard = lazy(() => import("./media-card"))

export function EmbeddedMedia({ file }: { file: SourceFile }) {
  const enabled = useDeploymentInfo().data?.capabilities.mediaPlayer
  const name = file.path.split("/").at(-1)
  return enabled ? (
    <span
      className="not-prose my-3 block w-full max-w-2xl rounded-xl card-surface px-3 py-2"
      contentEditable={false}
    >
      <Suspense fallback={<span className="block truncate">{name}</span>}>
        <MediaCard key={JSON.stringify(file)} source={{ file }} />
      </Suspense>
    </span>
  ) : (
    <a href={runtimePath(documentHref(file.spaceId, file.path))}>{name}</a>
  )
}
