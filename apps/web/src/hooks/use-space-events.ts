import { useCallback, useEffect, useRef } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { subscribeToSpaceEvents, type WsMessage } from "@/lib/ws"

export interface SpaceWsMessage {
  type:
    | "doc_update"
    | "doc_deleted"
    | "widget_update"
    | "widget_moved"
    | "widget_deleted"
    | "space_update"
    | "view_update"
    | "annotation_update"
    | "annotation_deleted"
    | "record_update"
    | "record_deleted"
    | "record_collection_update"
    | "thread_update"
    | "thread_deleted"
    | "thread_activity"
    | "thread_places"
    | "spaces_changed"
    | "subscribed"
    | "error"
  spaceId?: string
  docPath?: string
  widgetId?: string
  previousWidgetId?: string
  viewId?: string
  collectionId?: string
  recordId?: string
  threadId?: string
  data?: unknown
}

type SpaceEventHandler = (msg: SpaceWsMessage) => void

/**
 * Subscribe to space-level WebSocket events (doc list changes, view updates, etc.).
 * Shares the Space's one connection, which also keeps the query cache current,
 * so handlers here act on the page and leave cached queries to it.
 */
export function useSpaceEvents(spaceId: string | undefined) {
  const handlersRef = useRef<Set<SpaceEventHandler>>(new Set())
  const queryClient = useQueryClient()

  useEffect(() => {
    if (!spaceId) return
    return subscribeToSpaceEvents(
      spaceId,
      (message: WsMessage) => {
        handlersRef.current.forEach((handler) =>
          handler(message as SpaceWsMessage)
        )
      },
      undefined,
      queryClient
    )
  }, [spaceId, queryClient])

  const subscribe = useCallback((handler: SpaceEventHandler) => {
    handlersRef.current.add(handler)
    return () => {
      handlersRef.current.delete(handler)
    }
  }, [])

  return { subscribe }
}
