import type { ComponentProps } from "react"
import { DocumentReadingPreview } from "@worktable/ui/document-reading-preview"
import { localMediaFile } from "@/lib/file-embeds"
import { MediaBlock } from "./media-block-host"

export function DocumentPreview({
  mediaPlayer,
  ...props
}: ComponentProps<typeof DocumentReadingPreview> & { mediaPlayer?: boolean }) {
  if (!mediaPlayer) return <DocumentReadingPreview {...props} />
  return (
    <DocumentReadingPreview
      {...props}
      renderMedia={(ref, id) => {
        const file = localMediaFile(ref, props.resolveUrl)
        return file ? <MediaBlock id={id} file={file} /> : null
      }}
    />
  )
}
