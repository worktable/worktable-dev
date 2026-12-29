// The page's own title and actions, for the app to draw. The page keeps
// deciding what they are and what they do.

import { useLayoutEffect, useState } from "react"
import { Clock3 } from "lucide-react"
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@worktable/ui/components/responsive-dialog"
import { DocumentLifetimeControls } from "@/components/document-organize"
import { ShareDocumentAction } from "@/components/share-document-action"
import { useBreadcrumbs } from "@/hooks/use-breadcrumbs"
import {
  useDocumentOrganizeActions,
  useTemporaryArchiveLabel,
} from "@/hooks/use-document-organize"
import { useShareMode } from "@/hooks/use-document-share"
import {
  narrowHeaderAction,
  usePageContextualAction,
  usePageMeta,
  type PageMeta,
  type PageOverflowAction,
} from "@/hooks/use-page-meta"
import {
  documentActions,
  pageActions,
  type PageAction,
} from "@/lib/page-actions"
import { useSpace } from "@/lib/queries"
import { publish, type HeaderAction } from "./actions"
import type { EmbeddedHeader as Header } from "./bridge"
import { iconName } from "./rules"

const headerAction = (
  id: string,
  action: NonNullable<PageMeta["primaryAction"]>
): HeaderAction => ({
  id,
  label: action.pending ? (action.pendingLabel ?? action.label) : action.label,
  icon: action.icon && iconName(action.icon),
  prominent: true,
  disabled: action.disabled || action.pending || undefined,
  run: action.onClick,
})

const menuAction = (action: PageAction): HeaderAction => ({
  id: action.id,
  label: action.label,
  icon: iconName(action.icon),
  detail: action.detail,
  disabled: action.disabled || undefined,
  danger: action.tone === "destructive" || undefined,
  run: action.onSelect,
})

function useHeader(own: PageAction[]): {
  header: Omit<Header, "actions">
  actions: HeaderAction[]
} {
  const crumbs = useBreadcrumbs()
  const meta = usePageMeta()
  const contextual = usePageContextualAction()
  const named = [...crumbs].reverse().findIndex((crumb) => !crumb.mobileHidden)
  const shown = named < 0 ? -1 : crumbs.length - 1 - named
  const inHeader = narrowHeaderAction(meta)
  const page = crumbs[shown]
  // Until they load, a document or a table of records is named from its path.
  const guess =
    !page?.node &&
    !meta?.titleOverride &&
    (page?.role === "document" || crumbs[shown - 1]?.role === "collection")
  return {
    header: {
      title: guess ? undefined : (page?.label ?? "Worktable"),
      subtitle:
        crumbs
          .slice(0, Math.max(shown, 0))
          .map((crumb) => crumb.label)
          .join(" / ") || undefined,
      status: meta?.updatedAtLabel,
      format: page?.node?.format?.id,
    },
    actions: [
      ...(contextual ? [headerAction("selection", contextual)] : []),
      ...(meta?.primaryAction
        ? [headerAction("primary", meta.primaryAction)]
        : []),
      ...own.map((action) => ({
        ...menuAction(action),
        ...(action.id === inHeader ? { prominent: true } : {}),
        ...(action.id === "annotations"
          ? { checked: meta?.annotations?.open === true }
          : {}),
      })),
    ],
  }
}

function Publish({ own }: { own: PageAction[] }) {
  const next = useHeader(own)
  useLayoutEffect(() => publish(next.header, next.actions))
  return null
}

export function EmbeddedHeader() {
  const meta = usePageMeta()
  const target = meta?.shareTarget
  const canShare = useShareMode(target) !== null
  const [sharing, setSharing] = useState(false)
  const own = pageActions(meta, canShare ? () => setSharing(true) : undefined)
  const more = meta?.overflowActions ?? []
  const document = meta?.document
  return (
    <>
      {document ? (
        <DocumentHeader
          key={`${document.spaceId}:${document.path}`}
          spaceId={document.spaceId}
          path={document.path}
          own={own}
          more={more}
        />
      ) : (
        <Publish own={[...own, ...more]} />
      )}
      {target && (
        <ShareDocumentAction
          key={`${target.kind}:${target.spaceId}:${target.artifactKey}`}
          target={target}
          showTrigger={false}
          open={sharing}
          onOpenChange={setSharing}
        />
      )}
    </>
  )
}

/** A document adds where it lives and how long it stays. */
function DocumentHeader({
  spaceId,
  path,
  own,
  more,
}: {
  spaceId: string
  path: string
  own: PageAction[]
  more: PageOverflowAction[]
}) {
  const { data: space } = useSpace(spaceId)
  const archiveLabel = useTemporaryArchiveLabel(spaceId, path)
  const organize = useDocumentOrganizeActions(spaceId, path)
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState(false)
  const temporary =
    archiveLabel !== null && space?.space.permissions?.edit !== false
  return (
    <>
      <Publish
        own={[
          ...own,
          ...(temporary
            ? [
                {
                  id: "lifetime",
                  label: "Temporary",
                  detail: archiveLabel,
                  icon: Clock3,
                  onSelect: () => setOpen(true),
                },
              ]
            : []),
          ...documentActions(more, organize, archiveLabel !== null),
        ]}
      />
      <ResponsiveDialog
        open={open && temporary}
        onOpenChange={(next) => {
          if (!pending) setOpen(next)
        }}
      >
        <ResponsiveDialogContent>
          <ResponsiveDialogHeader>
            <ResponsiveDialogTitle>{archiveLabel}</ResponsiveDialogTitle>
            <ResponsiveDialogDescription>
              Edits, moves, and comments keep it longer.
            </ResponsiveDialogDescription>
          </ResponsiveDialogHeader>
          <ResponsiveDialogBody>
            <div className="flex flex-col gap-3" aria-busy={pending}>
              <DocumentLifetimeControls
                spaceId={spaceId}
                path={path}
                onDone={() => setOpen(false)}
                onPendingChange={setPending}
              />
            </div>
          </ResponsiveDialogBody>
        </ResponsiveDialogContent>
      </ResponsiveDialog>
    </>
  )
}
