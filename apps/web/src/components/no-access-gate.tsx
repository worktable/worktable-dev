import { lazy, Suspense, useSyncExternalStore, type ReactNode } from "react"
import { noAccess, onNoAccess } from "@/lib/no-access"

const NoAccessPage = lazy(() =>
  import("./no-access-page").then((module) => ({
    default: module.NoAccessPage,
  }))
)

/** Replaces the app once the Worktable refuses the signed-in account. */
export function NoAccessGate({ children }: { children: ReactNode }) {
  const refused = useSyncExternalStore(onNoAccess, noAccess)
  if (!refused) return children
  return (
    <Suspense fallback={null}>
      <NoAccessPage {...refused} />
    </Suspense>
  )
}
