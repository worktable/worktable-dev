import { lazy, Suspense, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Download } from "lucide-react"
import { filePolicy } from "@worktable/types"
import { Button } from "@worktable/ui/components/button"
import { Spinner } from "@worktable/ui/components/spinner"
import { useDeploymentInfo } from "@/hooks/use-deployment-info"
import {
  filePreviewTextKey,
  PREVIEW_MAX_BYTES,
  readPreviewText,
} from "@/lib/file-preview-text"

const ContentViewer = lazy(() => import("@/components/viewer/content-viewer"))
const TableFileView = lazy(() => import("@/components/viewer/table-file-view"))
const PdfViewer = lazy(() => import("@/components/viewer/pdf-viewer-dialog"))
// Import the card directly so opening Threads needs no Doc embed code.
const MediaCard = lazy(() => import("@/components/viewer/media-card"))
// Through the message blocks, so the code block stays in the chunk Docs load.
const CodeBlock = lazy(() =>
  import("./thread-message-blocks").then((module) => ({
    default: module.CodeBlock,
  }))
)

/** The same preview opens from a draft and a posted message. */
export function ThreadFileName({
  name,
  size,
  url,
}: {
  name: string
  size: number
  url?: string
}) {
  const [open, setOpen] = useState(false)
  const policy = filePolicy(name, "page")
  const capabilities = useDeploymentInfo().data?.capabilities
  const pdf = policy === "pdf" && capabilities?.pdfViewer
  const text = policy === "table" || policy === "text"
  const fallback = <span className="block truncate">{name}</span>
  if (url && policy === "media" && capabilities?.mediaPlayer)
    return (
      <Suspense fallback={fallback}>
        <MediaCard key={url} source={{ attachment: url, name }} />
      </Suspense>
    )
  if (!url || (!pdf && !text)) return fallback
  return (
    <>
      <button
        type="button"
        className="block max-w-full truncate text-start hover:underline"
        onClick={() => setOpen(true)}
      >
        {name}
      </button>
      {open &&
        (pdf ? (
          <Suspense fallback={null}>
            <PdfViewer pdf={{ path: name, url }} open onOpenChange={setOpen} />
          </Suspense>
        ) : (
          <Suspense fallback={null}>
            <ContentViewer
              title={name}
              fallbackTitle="File"
              onOpenChange={setOpen}
              actions={
                <Button
                  nativeButton={false}
                  render={<a href={url + "?download=1"} download={name} />}
                  size="icon-sm"
                  variant="ghost"
                  title="Download"
                  aria-label="Download"
                >
                  <Download />
                </Button>
              }
            >
              <Suspense fallback={<Spinner className="m-auto" />}>
                <TextPreview
                  name={name}
                  url={url}
                  size={size}
                  table={policy === "table"}
                />
              </Suspense>
            </ContentViewer>
          </Suspense>
        ))}
    </>
  )
}

function TextPreview({
  name,
  url,
  size,
  table,
}: {
  name: string
  url: string
  size: number
  table: boolean
}) {
  const tooLarge = size > PREVIEW_MAX_BYTES
  const text = useQuery({
    queryKey: filePreviewTextKey(url),
    queryFn: () => readPreviewText(url),
    staleTime: Infinity,
    enabled: !tooLarge,
  })
  if (tooLarge || text.data === null || text.isError) {
    return (
      <p className="m-auto text-sm text-muted-foreground" role="status">
        {text.isError ? "Couldn’t load preview" : "Too large to preview"}
      </p>
    )
  }
  if (table)
    return <TableFileView name={name} text={text.data} leading={null} />
  if (text.data === undefined)
    return <Spinner className="m-auto" aria-label="Loading preview" />
  return (
    <div className="worktable-markdown typeset-thread min-w-0 flex-1 overflow-auto p-4 sm:p-6">
      <CodeBlock language="text">
        <code>{text.data}</code>
      </CodeBlock>
    </div>
  )
}
