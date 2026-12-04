import { useState } from "react"
import { useLocation } from "@tanstack/react-router"
import { X } from "lucide-react"
import { Button } from "@worktable/ui/components/button"
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@worktable/ui/components/tabs"
import type { AnnotationPanelProps } from "./annotation-panel"
import {
  AnnotationPanelContent,
  CommentComposeButton,
} from "./annotation-panel-content"
import { VisitorCommentsPanel } from "./visitor-comments-panel"
import { contextPanelDrawerHeader } from "@/components/desktop-context-panel"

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
  const openCount = props.annotations.filter(
    (annotation) => annotation.status !== "resolved"
  ).length
  return (
    <Tabs
      value={tab}
      onValueChange={(value) => setTab(String(value))}
      className={`h-full min-h-0 gap-0 ${tab === "comments" ? "[&:has([data-annotation-thread])>[data-comments-header]]:hidden" : ""}`}
    >
      {/* Preserve the tab list and its keyboard state when a thread replaces the heading. */}
      <div
        data-comments-header
        className={`flex shrink-0 items-center justify-between gap-2 p-4 pb-2 ${contextPanelDrawerHeader}`}
      >
        <TabsList aria-label="Document comments">
          <TabsTrigger value="comments">
            Comments{" "}
            <span className="text-xs text-muted-foreground">{openCount}</span>
          </TabsTrigger>
          <TabsTrigger value="visitors">
            Visitors{" "}
            <span className="text-xs text-muted-foreground">
              {context.newCount}
            </span>
          </TabsTrigger>
        </TabsList>
        <div className="flex shrink-0 items-center gap-1">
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
        </div>
      </div>
      <TabsContent value="comments" className="min-h-0">
        <AnnotationPanelContent {...props} header={false} />
      </TabsContent>
      <TabsContent value="visitors" className="min-h-0">
        {tab === "visitors" && (
          <VisitorCommentsPanel
            context={context}
            onViewComment={(annotation) => {
              setTab("comments")
              props.onSelectAnnotation(annotation)
            }}
            annotations={props.annotations}
          />
        )}
      </TabsContent>
    </Tabs>
  )
}
