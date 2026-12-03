import { useState, type ReactNode } from "react"
import { Database, Globe } from "lucide-react"
import type { PageAccessSummary, PageEditAction } from "@worktable/types"
import { Button } from "@worktable/ui/components/button"

/** A person's answer about one collection a page edits, or one site it uses. */
export type PageAccessAnswer =
  | { collection: string; allow: boolean; actions?: PageEditAction[] }
  | { site: string; allow: boolean }

/** "edit", or "edit and delete" when the page deletes Records too. */
function editVerb(actions: readonly PageEditAction[]): string {
  return actions.includes("delete") ? "edit and delete" : "edit"
}

function RequestRow({
  icon,
  text,
  onAnswer,
}: {
  icon: ReactNode
  text: string
  onAnswer: (allow: boolean) => Promise<void>
}) {
  const [busy, setBusy] = useState<"allow" | "deny" | null>(null)
  const answer = async (allow: boolean) => {
    setBusy(allow ? "allow" : "deny")
    try {
      await onAnswer(allow)
    } finally {
      setBusy(null)
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2">
      {icon}
      <span className="min-w-0 flex-1">{text}</span>
      <div className="flex gap-2">
        <Button size="sm" variant="outline" className="h-7" disabled={busy !== null} onClick={() => void answer(false)}>
          {busy === "deny" ? "Denying…" : "Deny"}
        </Button>
        <Button size="sm" variant="outline" className="h-7" disabled={busy !== null} onClick={() => void answer(true)}>
          {busy === "allow" ? "Allowing…" : "Allow"}
        </Button>
      </div>
    </div>
  )
}

/**
 * What a page asks for, over the page: each collection it wants to edit and
 * each site it wants to reach, with Deny and Allow. The older "any website"
 * request shows here too until it is answered.
 */
export function PageAccessRequests({
  asks,
  networkRequestedBy,
  networkRequested,
  onAnswer,
  onNetwork,
}: {
  asks: PageAccessSummary["asks"]
  networkRequested: boolean
  networkRequestedBy?: string
  onAnswer: (answer: PageAccessAnswer) => Promise<void>
  onNetwork: (allow: boolean) => Promise<void>
}) {
  const records = asks?.records ?? []
  const sites = asks?.sites ?? []
  if (records.length === 0 && sites.length === 0 && !networkRequested) return null
  const who = asks?.by ?? "An agent"
  const recordIcon = <Database className="size-4 shrink-0 text-warning" aria-hidden />
  const siteIcon = <Globe className="size-4 shrink-0 text-warning" aria-hidden />
  return (
    <div
      role="status"
      className="max-h-[40%] shrink-0 divide-y divide-warning/20 overflow-y-auto border-b border-warning/30 bg-warning/10 text-sm text-foreground print:hidden"
    >
      {records.map((ask) => (
        <RequestRow
          key={`records:${ask.collection}`}
          icon={recordIcon}
          text={`${who} asked to let this page ${editVerb(ask.actions)} Records in ${ask.name}.`}
          onAnswer={(allow) => onAnswer({ collection: ask.collection, allow, actions: ask.actions })}
        />
      ))}
      {sites.map((site) => (
        <RequestRow
          key={`site:${site}`}
          icon={siteIcon}
          text={`This page wants to exchange data with ${site}.`}
          onAnswer={(allow) => onAnswer({ site, allow })}
        />
      ))}
      {networkRequested ? (
        <RequestRow
          icon={siteIcon}
          text={`${networkRequestedBy ?? "An agent"} asked to let this page exchange data with other websites.`}
          onAnswer={onNetwork}
        />
      ) : null}
    </div>
  )
}
