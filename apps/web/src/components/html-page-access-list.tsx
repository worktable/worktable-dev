import { useState } from "react"
import type { PageAccessDecision, PageUse } from "@worktable/types"
import { SettingRow } from "@worktable/ui/components/setting-row"
import { Switch } from "@worktable/ui/components/switch"
import type { PageAccessAnswer } from "@/components/html-page-access"

const day = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" })

function decisionLine(decision: PageAccessDecision | undefined): string | undefined {
  if (!decision) return undefined
  const when = day.format(new Date(decision.at))
  if (decision.state === "allowed") return `Allowed by ${decision.by}, ${when}`
  if (decision.state === "off") return `Turned off by ${decision.by}, ${when}`
  return `${decision.askedBy ? `${decision.askedBy} asked. ` : ""}Denied by ${decision.by}, ${when}`
}

function labelOf(use: PageUse): string {
  if (use.kind === "records") return `${use.actions.includes("delete") ? "Edit and delete" : "Edit"} ${use.name}`
  if (use.kind === "site") return use.site
  return "Any website"
}

/**
 * Edit Details' "Can use" list: one switch per collection the page edits and
 * per site it reaches. A switch answers at once, as a request's Allow and
 * Deny do. Reading isn't listed: a page reads what its writer let it read.
 */
export function PageAccessList({
  uses,
  onAnswer,
  onNetwork,
}: {
  uses: PageUse[]
  onAnswer: (answer: PageAccessAnswer) => Promise<void>
  onNetwork: (allow: boolean) => Promise<void>
}) {
  const [busy, setBusy] = useState<string | null>(null)
  if (uses.length === 0) return null
  const keyOf = (use: PageUse) =>
    use.kind === "records" ? `records:${use.collection}` : use.kind === "site" ? `site:${use.site}` : "network"
  const toggle = async (use: PageUse, on: boolean) => {
    setBusy(keyOf(use))
    try {
      if (use.kind === "records") await onAnswer({ collection: use.collection, allow: on })
      else if (use.kind === "site") await onAnswer({ site: use.site, allow: on })
      else await onNetwork(on)
    } finally {
      setBusy(null)
    }
  }
  return (
    <div className="space-y-2">
      <div className="text-sm font-medium">Can use</div>
      <div className="divide-y divide-border rounded-xl bg-surface-inset px-3 py-1">
        {uses.map((use) => (
          <SettingRow
            key={keyOf(use)}
            className="min-h-11 py-2"
            label={<span className="font-normal">{labelOf(use)}</span>}
            description={use.kind === "network" ? undefined : decisionLine(use.decision)}
          >
            <Switch
              checked={use.on}
              disabled={busy !== null}
              onCheckedChange={(checked) => void toggle(use, checked)}
            />
          </SettingRow>
        ))}
      </div>
    </div>
  )
}
