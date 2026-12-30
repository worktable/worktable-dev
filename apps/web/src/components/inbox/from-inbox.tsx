import { useRouterState } from "@tanstack/react-router"
import { lazy, Suspense } from "react"
import { inboxVisit } from "@/lib/inbox-visit"

const InboxBar = lazy(() => import("@/components/inbox/inbox-bar"))

/** What an Inbox item asked about the page it led to. */
export function FromInbox() {
  const path = useRouterState({ select: (s) => s.location.pathname })
  const item = inboxVisit(path)
  return item ? (
    <Suspense fallback={null}>
      <InboxBar key={item} id={item} path={path} />
    </Suspense>
  ) : null
}
