import { MessageSquareText, Share2 } from "lucide-react"
import type { PageMeta, PageOverflowAction } from "@/hooks/use-page-meta"

export type PageAction = PageOverflowAction & { detail?: string }

/** A page's own actions besides its main one and its menu. */
export function pageActions(
  meta: PageMeta | null,
  /** Opens the page's share dialog; absent when it can't be shared. */
  onShare: (() => void) | undefined
): PageAction[] {
  const { secondaryAction, annotations, shareTarget } = meta ?? {}
  const activeLinks = shareTarget?.links?.activeLinks
  return [
    ...(secondaryAction
      ? [
          {
            id: "secondary",
            label: secondaryAction.label,
            icon: secondaryAction.icon,
            onSelect: secondaryAction.onClick,
            disabled: secondaryAction.disabled || secondaryAction.pending,
          },
        ]
      : []),
    ...(annotations
      ? [
          {
            id: "annotations",
            label: "Comments",
            detail: annotations.count ? String(annotations.count) : undefined,
            icon: MessageSquareText,
            onSelect: annotations.onToggle,
          },
        ]
      : []),
    ...(shareTarget && onShare
      ? [
          {
            id: "share",
            label: "Share",
            detail: !activeLinks
              ? undefined
              : activeLinks === 1
                ? "Link active"
                : `${activeLinks} links active`,
            icon: Share2,
            onSelect: onShare,
          },
        ]
      : []),
  ]
}

/** A document's menu: the page's actions, then where it lives and how long. */
export function documentActions(
  overflowActions: PageOverflowAction[],
  organizeActions: PageOverflowAction[],
  temporary: boolean
): PageAction[] {
  return [
    ...overflowActions,
    // The lifetime row already offers Keep.
    ...organizeActions
      .filter((action) => !(temporary && action.id === "keep"))
      .map((action, index) => ({
        ...action,
        separatorBefore: index === 0 && overflowActions.length > 0,
      })),
  ]
}
