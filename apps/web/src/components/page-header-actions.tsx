import { guestSpace } from "@/lib/guest-space"
import { Fragment, Suspense, lazy, memo } from "react"
import { Loader2, MessageSquareText, MoreVertical, Pencil } from "lucide-react"
import { Button } from "@worktable/ui/components/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@worktable/ui/components/dropdown-menu"
import {
  DocumentLifetimeChip,
  DocumentOrganizeMenuItems,
} from "@/components/document-organize"
import { ShareDocumentAction } from "@/components/share-document-action"
import {
  narrowHeaderAction,
  usePageContextualAction,
  usePageMeta,
} from "@/hooks/use-page-meta"

// Only header actions that explain themselves load the tooltip.
const HeaderActionTooltip = lazy(
  () => import("@/components/header-action-tooltip")
)

/** Guests can also work with threads and download files in their browser. */
const GUEST_ACTIONS = new Set([
  "thread-info", "stop-agents", "rename-thread", "archive-thread", "restore-thread",
  "keep-thread", "make-thread-temporary", "duplicate", "archive", "restore", "copy-id",
  "drawing-image", "drawing-source", "drawing-copy", "drawing-reload", "download-markdown",
])

const PANEL_ACTIONS = new Set([
  "recover-offline-edits",
  "version-history",
  "convert-to-markdown",
  "copy-markdown",
  "copy-html",
  "import-records",
])

/** The open page's header actions, from the meta it set. */
export const PageHeaderActions = memo(function PageHeaderActions({
  isMobile,
  inPanel = false,
}: {
  isMobile: boolean
  /**
   * In a chat app's panel: narrow, with no page menu to hold the rest, and
   * without what belongs in Worktable itself (sharing, lifetime, organizing).
   */
  inPanel?: boolean
}) {
  const pageMeta = usePageMeta()
  const contextualAction = usePageContextualAction()
  const ContextualActionIcon = contextualAction?.icon
  const primaryAction = pageMeta?.primaryAction
  const PrimaryActionIcon = primaryAction?.icon ?? Pencil
  const secondaryAction = pageMeta?.secondaryAction
  const SecondaryActionIcon = secondaryAction?.icon
  const organized = inPanel && !guestSpace ? undefined : pageMeta?.document
  const overflowActions = (pageMeta?.overflowActions ?? []).filter(
    ({ id }) =>
      !inPanel || PANEL_ACTIONS.has(id) || (guestSpace && GUEST_ACTIONS.has(id))
  )

  return (
    <>
      {/* Narrow screens keep one action; the page menu holds the rest. */}
      {secondaryAction &&
        SecondaryActionIcon &&
        (!isMobile ||
          inPanel ||
          (!contextualAction &&
            narrowHeaderAction(pageMeta) === "secondary")) &&
        (() => {
          const button = (
            <Button
              variant={secondaryAction.displayLabel ? "outline" : "ghost"}
              size={secondaryAction.displayLabel ? "sm" : "icon"}
              className={
                secondaryAction.displayLabel
                  ? "h-8 shrink-0 gap-1.5 px-2.5 max-md:size-11 max-md:px-0"
                  : "size-8 shrink-0 text-muted-foreground hover:text-foreground"
              }
              onClick={secondaryAction.onClick}
              aria-label={secondaryAction.label}
              {...(secondaryAction.description
                ? {}
                : { title: secondaryAction.label })}
              disabled={secondaryAction.disabled || secondaryAction.pending}
            >
              {secondaryAction.pending ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <SecondaryActionIcon className="size-4" />
              )}
              {secondaryAction.displayLabel ? (
                <span className="hidden md:inline">
                  {secondaryAction.displayLabel}
                </span>
              ) : null}
            </Button>
          )
          return secondaryAction.description ? (
            <Suspense fallback={button}>
              <HeaderActionTooltip
                label={secondaryAction.label}
                description={secondaryAction.description}
              >
                {button}
              </HeaderActionTooltip>
            </Suspense>
          ) : (
            button
          )
        })()}

      {(!isMobile || inPanel) && pageMeta?.annotations && (
        <Button
          variant={pageMeta.annotations.open ? "secondary" : "ghost"}
          size="sm"
          onClick={pageMeta.annotations.onToggle}
          aria-label={`${pageMeta.annotations.count} open comments`}
          aria-pressed={pageMeta.annotations.open}
          className="h-8 shrink-0 gap-1.5 px-2 text-muted-foreground hover:text-foreground"
        >
          <MessageSquareText className="size-4" />
          <span className="text-xs tabular-nums">
            {pageMeta.annotations.count}
          </span>
        </Button>
      )}

      {contextualAction ? (
        <Button
          size="sm"
          className="h-8 shrink-0 gap-1.5 px-2.5"
          data-preserve-selection={
            contextualAction.preserveSelection ? "true" : undefined
          }
          onPointerDown={
            contextualAction.preserveSelection
              ? (event) => event.preventDefault()
              : undefined
          }
          onMouseDown={
            contextualAction.preserveSelection
              ? (event) => event.preventDefault()
              : undefined
          }
          onClick={contextualAction.onClick}
          aria-label={contextualAction.label}
          title={contextualAction.label}
          disabled={contextualAction.disabled || contextualAction.pending}
        >
          {contextualAction.pending ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : ContextualActionIcon ? (
            <ContextualActionIcon className="size-3.5" />
          ) : null}
          <span
            className={
              isMobile && ContextualActionIcon && !inPanel
                ? "sr-only"
                : undefined
            }
          >
            {contextualAction.pending
              ? (contextualAction.pendingLabel ?? contextualAction.label)
              : contextualAction.label}
          </span>
        </Button>
      ) : (
        primaryAction && (
          <Button
            size="sm"
            variant={isMobile && !inPanel ? "ghost" : "default"}
            className={
              isMobile && !inPanel
                ? "size-11 shrink-0 text-primary-text"
                : "h-8 shrink-0 gap-1.5 px-2.5"
            }
            onClick={primaryAction.onClick}
            aria-label={primaryAction.label}
            title={primaryAction.label}
            disabled={primaryAction.disabled || primaryAction.pending}
          >
            <PrimaryActionIcon className={isMobile ? "size-4" : "size-3.5"} />
            <span
              className={isMobile && !inPanel ? "sr-only" : "hidden sm:inline"}
            >
              {primaryAction.pending
                ? (primaryAction.pendingLabel ?? primaryAction.label)
                : (primaryAction.displayLabel ?? primaryAction.label)}
            </span>
          </Button>
        )
      )}

      {!isMobile && organized && !organized.lifetimeInPage && (
        <DocumentLifetimeChip
          key={`${organized.spaceId}:${organized.path}`}
          spaceId={organized.spaceId}
          path={organized.path}
        />
      )}

      {!isMobile && !inPanel && pageMeta?.shareTarget && (
        <ShareDocumentAction
          key={`${pageMeta.shareTarget.kind}:${pageMeta.shareTarget.spaceId}:${pageMeta.shareTarget.artifactKey}`}
          target={pageMeta.shareTarget}
        />
      )}

      {(!isMobile || inPanel) && (overflowActions.length > 0 || organized) ? (
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label="More actions"
            title="More actions"
            className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            render={<button type="button" />}
          >
            <MoreVertical className="size-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" sideOffset={4} className="min-w-44">
            {overflowActions.map((action, index) => {
              const ActionIcon = action.icon
              return (
                <Fragment key={action.id}>
                  {action.separatorBefore && index > 0 ? (
                    <DropdownMenuSeparator />
                  ) : null}
                  <DropdownMenuItem
                    disabled={action.disabled}
                    variant={
                      action.tone === "destructive" ? "destructive" : undefined
                    }
                    onClick={action.onSelect}
                  >
                    <ActionIcon className="mr-2 size-4" />
                    {action.label}
                  </DropdownMenuItem>
                </Fragment>
              )
            })}
            {organized && (
              <DocumentOrganizeMenuItems
                spaceId={organized.spaceId}
                path={organized.path}
                separatorBefore={overflowActions.length > 0}
              />
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </>
  )
})
