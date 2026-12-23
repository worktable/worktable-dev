import { useCallback, useState, type ReactNode } from "react"
import {
  PageContextualActionContext,
  PageMetaContext,
  SetPageContextualActionContext,
  SetPageMetaContext,
  resolvePageContextualAction,
  type OwnedPageContextualAction,
  type PageMeta,
  type SetPageContextualAction,
} from "@/hooks/use-page-meta"

/**
 * Holds the open page's header meta and any active contextual action. A change
 * re-renders only the header parts that read it, not the shell or the page
 * that set it.
 */
export function PageMetaProvider({ children }: { children: ReactNode }) {
  const [pageMeta, setPageMeta] = useState<PageMeta | null>(null)
  const [contextual, setContextual] =
    useState<OwnedPageContextualAction | null>(null)

  const setContextualAction = useCallback<SetPageContextualAction>(
    (owner, action) => {
      setContextual((current) =>
        resolvePageContextualAction(current, owner, action)
      )
    },
    []
  )

  return (
    <SetPageMetaContext.Provider value={setPageMeta}>
      <PageMetaContext.Provider value={pageMeta}>
        <SetPageContextualActionContext.Provider value={setContextualAction}>
          <PageContextualActionContext.Provider
            value={contextual?.action ?? null}
          >
            {children}
          </PageContextualActionContext.Provider>
        </SetPageContextualActionContext.Provider>
      </PageMetaContext.Provider>
    </SetPageMetaContext.Provider>
  )
}
