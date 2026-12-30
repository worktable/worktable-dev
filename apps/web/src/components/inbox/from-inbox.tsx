import { useRouterState } from "@tanstack/react-router"
import { lazy, Suspense, useState } from "react"
import { inboxVisit } from "@/lib/inbox-visit"

const InboxBar = lazy(() => import("@/components/inbox/inbox-bar"))

/** What an Inbox item asked about the page it led to. */
export function FromInbox() {
  const path = useRouterState({ select: (s) => s.location.pathname })
  const place = useRouterState({
    select: (s) => s.location.state.__TSR_index,
  })
  // A step inside the page, such as to one of its headings, stays on it.
  const [came, arrive] = useState({ path, place })
  if (came.path !== path) arrive({ path, place })
  const item = inboxVisit(path, came.path === path ? came.place : place)
  return item ? (
    <Suspense fallback={null}>
      <InboxBar key={item} id={item} path={path} />
    </Suspense>
  ) : null
}
