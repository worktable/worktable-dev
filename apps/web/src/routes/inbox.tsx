import { createFileRoute } from "@tanstack/react-router"
import { InboxPage } from "@/components/inbox/inbox-page"

interface InboxSearch {
  view?: "history"
  item?: string
}

export const Route = createFileRoute("/inbox")({
  ssr: false,
  validateSearch: (search: Record<string, unknown>): InboxSearch => ({
    ...(search.view === "history" ? { view: "history" } : {}),
    ...(typeof search.item === "string" && search.item
      ? { item: search.item }
      : {}),
  }),
  component: InboxPage,
})
