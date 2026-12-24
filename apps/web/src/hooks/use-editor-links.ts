import { useRouter } from "@tanstack/react-router"
import { useMemo } from "react"
import type { EditorLinks } from "@/components/editor/editor"
import { renderDocLinkHref } from "@/lib/doc-links"

/** Where a rich Doc's links go: the same pages as in a Markdown Doc. */
export function useEditorLinks(spaceId: string, docPath: string): EditorLinks {
  const router = useRouter()
  return useMemo(
    () => ({
      href: (written) => renderDocLinkHref(spaceId, docPath, written),
      open: (path) => void router.navigate({ href: path }),
    }),
    [router, spaceId, docPath]
  )
}
