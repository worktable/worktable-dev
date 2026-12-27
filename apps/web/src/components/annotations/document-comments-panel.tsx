import { useState } from "react"
import { useLocation } from "@tanstack/react-router"
import { X } from "lucide-react"
import { Button } from "@worktable/ui/components/button"
import { SwipeTabs } from "@worktable/ui/components/swipe-tabs"
import type { AnnotationPanelProps } from "./annotation-panel"
import {
  AnnotationPanelContent,
  CommentComposeButton,
} from "./annotation-panel-content"
import { VisitorCommentsPanel } from "./visitor-comments-panel"

export function DocumentCommentsPanel(props: AnnotationPanelProps) {
  const hash = useLocation({ select: (location) => location.hash })
  const context = props.visitorComments!
  const key = `${context.documentId}:${hash}`
  const [selection, setSelection] = useState({
    key,
    tab: hash === "visitors" ? "visitors" : "comments",
  })
  const tab =
    selection.key === key
      ? selection.tab
      : hash === "visitors"
        ? "visitors"
        : "comments"
  if (selection.key !== key) setSelection({ key, tab })
  const setTab = (tab: string) => setSelection({ key, tab })
  const [threadOpen, setThreadOpen] = useState(false)
  const openCount = props.annotations.filter(
    (annotation) => annotation.status !== "resolved"
  ).length
  return (
    <SwipeTabs
      // Another Doc starts over, so its visitors' comments wait for their tab.
      key={context.documentId}
      label="Document comments"
      panes
      value={tab}
      onValueChange={setTab}
      // A comment opened in full has a heading of its own.
      locked={tab === "comments" && threadOpen}
      // A sheet keeps one height, so the names stay put from tab to tab.
      className="pt-2.5 in-data-[slot=drawer-content]:h-[86dvh] in-data-[slot=drawer-content]:flex-initial in-data-[slot=drawer-content]:pt-3"
      actions={
        <>
          {tab === "comments" && props.onCompose && !props.readOnly && (
            <CommentComposeButton
              iconOnly
              onCompose={props.onCompose}
              label={props.composeLabel}
            />
          )}
          {props.onClose && (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Close comments"
              onClick={props.onClose}
            >
              <X className="size-4" />
            </Button>
          )}
        </>
      }
      tabs={[
        {
          value: "comments",
          label: <TabName name="Comments" count={openCount} />,
          content: (
            <AnnotationPanelContent
              {...props}
              header={false}
              onThreadOpenChange={setThreadOpen}
            />
          ),
        },
        {
          value: "visitors",
          label: <TabName name="Visitors" count={context.newCount} />,
          content: (
            <VisitorCommentsPanel
              context={context}
              onViewComment={(annotation) => {
                setTab("comments")
                props.onSelectAnnotation(annotation)
              }}
              annotations={props.annotations}
            />
          ),
        },
      ]}
    />
  )
}

function TabName({ name, count }: { name: string; count: number }) {
  return (
    <>
      {name}{" "}
      <span className="text-xs text-muted-foreground tabular-nums">
        {count}
      </span>
    </>
  )
}
