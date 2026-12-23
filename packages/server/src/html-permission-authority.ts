// ============================================================
// Who may grant an HTML Doc its permissions
// ============================================================
//
// An HTML Doc's Record and network permissions run with the session of
// whoever opens it, so the writer decides what a teammate's session does.
// A write may grant only Record access its writer holds. An agent's page
// reads what the agent let it read; its edits to Records and the sites it
// uses wait for a person (html-page-access.ts).

import type { WidgetFile } from "@worktable/types"
import { applyAgentAsk, editActionsOf, MAX_SITES, sitesInHtml, type AgentAsk } from "./html-page-access.ts"
import { DEFAULT_AGENT_PRINCIPAL } from "./mcp/helpers.ts"
import { hasScope, type TokenIdentity } from "./token-store.ts"
import type { WidgetValidationIssue } from "./widget-authoring.ts"

type Permissions = WidgetFile["permissions"]
type Requests = WidgetFile["requests"]

const RECORD_ACTIONS = ["read", "create", "update", "delete"] as const

/**
 * A person signed in to Worktable: a browser session, a team member, or the
 * local owner. A token is never a person, whatever its label, so an agent
 * can't present one to allow network access. On a local Worktable without
 * sign-in, anything on the machine is the owner.
 */
export function isPersonWriter(
  identity: Pick<TokenIdentity, "agent" | "principal" | "credentialClass" | "team" | "through"> | undefined
): boolean {
  if (!identity || identity.through || identity.agent !== null || identity.principal.type !== "human") return false
  if (identity.team) return Boolean(identity.team.memberId && !identity.team.agentId)
  return identity.credentialClass === "browser" || identity.principal.id === "local:owner"
}

/** A write whose permissions go beyond its writer's own access. */
export class HtmlPermissionError extends Error {
  readonly missingScope: string
  constructor(message: string, missingScope: string) {
    super(message)
    this.missingScope = missingScope
  }
}

/**
 * A writer can leave a page with only the Record access it holds itself.
 * Throws when the page would read or edit Records its writer can't.
 */
export function assertWriterHolds(permissions: Permissions | undefined, scopes: string[]): void {
  for (const [collectionId, grant] of Object.entries(permissions?.records ?? {})) {
    for (const action of RECORD_ACTIONS) {
      if (!grant[action]) continue
      const scope = action === "read" ? "records:read" : "records:write"
      if (hasScope(scopes, scope)) continue
      const collection = collectionId === "*" ? "every collection" : `"${collectionId}"`
      throw new HtmlPermissionError(
        `Nothing was written: the HTML Doc would ${action === "read" ? "read" : action} Records in ${collection} (permissions.records.${collectionId}.${action}), which needs ${scope}. This connection does not have it, so the Doc cannot have it either.`,
        scope
      )
    }
  }
}

/**
 * The permissions and requests a write saves. `requested` is what the write
 * sets, or undefined to keep the Doc's current permissions; `html` is the
 * page it saves, when it changes the page. Throws HtmlPermissionError when
 * the result grants Record access the writer lacks, or would let an agent's
 * page edit every collection.
 */
export function authorizeHtmlPermissions(input: {
  requested: Permissions | undefined
  existing?: Pick<WidgetFile, "permissions" | "requests" | "access">
  /** Whether a person is writing; see isPersonWriter. */
  person: boolean
  identity: Pick<TokenIdentity, "principal"> | undefined
  scopes: string[]
  html?: string
}): {
  permissions: Permissions | undefined
  requests: Requests
  spaceImages: boolean
  /** What the write asked a person for, and what a person turned down before. */
  asked?: AgentAsk["asked"]
  turnedDown?: AgentAsk["turnedDown"]
} {
  const { requested, existing, person, identity, scopes, html } = input
  // A page shows the Space images it names only when its writer could read
  // the Space's files itself.
  const spaceImages = person || hasScope(scopes, "documents:read")
  const permissions = requested ?? existing?.permissions
  assertWriterHolds(permissions, scopes)
  if (person) {
    // A person's own choice settles any open request; sites the page names
    // are still asked, so they show up to be allowed.
    const answered = existing?.access?.sites ?? {}
    const sites = html === undefined
      ? []
      : sitesInHtml(html).filter((site) => !(permissions?.sites ?? []).includes(site) && !answered[site])
    const kept = requested === undefined && !permissions?.network ? existing?.requests : undefined
    const merged = [...new Set([...(kept?.sites ?? []), ...sites])].slice(0, MAX_SITES).sort()
    return {
      permissions,
      requests: kept || merged.length > 0 ? { ...(kept ?? {}), ...(merged.length > 0 ? { sites: merged } : {}) } : undefined,
      spaceImages,
    }
  }
  if (requested?.records?.["*"] && editActionsOf(requested.records["*"]).length > 0) {
    throw new HtmlPermissionError(
      "Nothing was written: a page can't edit every collection (permissions.records.*). Name each collection it adds, changes or deletes Records in.",
      "records:write"
    )
  }
  const ask = applyAgentAsk({ requested, existing, html, by: requester(identity).by })
  return { permissions: ask.permissions, requests: ask.requests, spaceImages, asked: ask.asked, turnedDown: ask.turnedDown }
}

/**
 * What an agent is told about a write's access: what waits on a person, and
 * what a person turned down, which it shouldn't ask for again.
 */
export function pageAccessWarnings(result: { asked?: AgentAsk["asked"]; turnedDown?: AgentAsk["turnedDown"] }): WidgetValidationIssue[] {
  const issues: WidgetValidationIssue[] = []
  const collections = Object.keys(result.asked?.records ?? {})
  const sites = result.asked?.sites ?? []
  if (collections.length > 0 || sites.length > 0) {
    const parts = [
      ...(collections.length > 0 ? [`editing Records in ${collections.join(", ")}`] : []),
      ...(sites.length > 0 ? [`exchanging data with ${sites.join(", ")}`] : []),
    ]
    issues.push({
      severity: "warning",
      code: "access_requested",
      message: `The page reads what it may read now; ${parts.join(" and ")} stays off until a person allows it on the HTML Doc in Worktable. Tell the person.`,
    })
  }
  const deniedCollections = result.turnedDown?.records ?? []
  const deniedSites = result.turnedDown?.sites ?? []
  if (deniedCollections.length > 0 || deniedSites.length > 0) {
    issues.push({
      severity: "warning",
      code: "access_turned_down",
      message: `A person turned down ${[...deniedCollections.map((id) => `editing ${id}`), ...deniedSites].join(", ")} for this page, so it wasn't asked again. Ask the person if the page needs it.`,
    })
  }
  return issues
}

/** The asking agent's name, unless it connected without one. */
function requester(identity: Pick<TokenIdentity, "principal"> | undefined): { by?: string } {
  const name = identity?.principal.displayName.trim()
  return name && name !== DEFAULT_AGENT_PRINCIPAL.displayName ? { by: name.slice(0, 200) } : {}
}

/** What an agent is told when an older "any website" request still waits. */
export const NETWORK_REQUEST_WARNING: WidgetValidationIssue = {
  severity: "warning",
  code: "network_requested",
  message:
    "Worktable finds the sites the page reaches and a person allows each one on the HTML Doc in Worktable. Fetches to a site nobody allowed are refused.",
}
