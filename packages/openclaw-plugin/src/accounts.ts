// One OpenClaw can be connected to several Worktables, as a separate member
// in each. The first connection is the channel's flat section, as it always
// was: OpenClaw's `default` account. Each other Worktable is an account under
// `channels.worktable.accounts`, with its own token, owner rule, tools entry
// and Library skills. An account never inherits another's settings.

import { sameAddress } from "./access.js"

/** The account the channel's flat section is. */
export const DEFAULT_ACCOUNT_ID = "default"

/** The tools entry the first Worktable takes in `mcp.servers`. */
export const DEFAULT_MCP_SERVER = "worktable"

type Section = Record<string, unknown>

function isSection(value: unknown): value is Section {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** `channels.worktable`, or an empty section. */
export function channelSection(cfg: { channels?: unknown }): Section {
  const channels = isSection(cfg.channels) ? cfg.channels : {}
  return isSection(channels.worktable) ? channels.worktable : {}
}

/** The named accounts, each another Worktable. */
export function namedAccounts(section: Section): Record<string, Section> {
  const accounts = isSection(section.accounts) ? section.accounts : {}
  return Object.fromEntries(
    Object.entries(accounts).filter(
      ([id, value]) => id !== DEFAULT_ACCOUNT_ID && isSection(value)
    )
  ) as Record<string, Section>
}

/** One account's own settings. The default account is the flat section. */
export function accountSection(section: Section, accountId?: string | null): Section {
  if (!accountId || accountId === DEFAULT_ACCOUNT_ID) {
    const { accounts: _accounts, ...flat } = section
    return flat
  }
  return namedAccounts(section)[accountId] ?? {}
}

/** The default account, while it is set up or nothing else is, then each named one. */
export function listAccountIds(section: Section): string[] {
  const named = Object.keys(namedAccounts(section))
  const hasDefault = typeof section.server === "string" || named.length === 0
  return [...(hasDefault ? [DEFAULT_ACCOUNT_ID] : []), ...named]
}

/** The channel section with one account's settings replaced. */
export function withAccountSection(section: Section, accountId: string, next: Section): Section {
  if (accountId === DEFAULT_ACCOUNT_ID) {
    return isSection(section.accounts) ? { ...next, accounts: section.accounts } : next
  }
  return {
    ...section,
    accounts: { ...(isSection(section.accounts) ? section.accounts : {}), [accountId]: next },
  }
}

// Every account id the manifest allows: `^[a-z0-9][a-z0-9_-]{0,63}$`.
const ENTRY_NAME = /^worktable(?:-[a-z0-9][a-z0-9_-]{0,63})?$/

/** Names Worktable gives its tools entries: `worktable` and `worktable-…`. */
export function isWorktableEntry(name: string): boolean {
  return ENTRY_NAME.test(name)
}

/** The `mcp.servers` entry with an account's tools. */
export function mcpServerName(accountId: string): string {
  return accountId === DEFAULT_ACCOUNT_ID
    ? DEFAULT_MCP_SERVER
    : `${DEFAULT_MCP_SERVER}-${accountId}`
}

/** The account already connected to this Worktable address. */
export function accountForServer(section: Section, server: string): string | undefined {
  return listAccountIds(section).find((id) =>
    sameAddress(accountSection(section, id).server, server)
  )
}

/**
 * The name for another Worktable: "Acme Team" is account `acme-team` with
 * tools under `worktable-acme-team`, the name coding agents connected by
 * Worktable's own setup give it too. A name already in use, as an account or
 * as any `mcp.servers` entry, gets `-2`, `-3`; no usable name is `2`.
 */
export function newAccountId(
  workspaceName: string | undefined,
  section: Section,
  servers: Record<string, unknown> | undefined
): string {
  const slug = (workspaceName ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    // "Worktable Team" is worktable-team, not worktable-worktable-team.
    .replace(/^worktable(?:-|$)/, "")
    .slice(0, 24)
    .replace(/-+$/, "")
  const accounts = isSection(section.accounts) ? section.accounts : {}
  const taken = (id: string) =>
    id === DEFAULT_ACCOUNT_ID ||
    Object.hasOwn(accounts, id) ||
    Object.hasOwn(servers ?? {}, mcpServerName(id))
  let accountId = slug && !taken(slug) ? slug : undefined
  for (let n = 2; !accountId; n += 1) {
    const candidate = slug ? `${slug}-${n}` : String(n)
    if (!taken(candidate)) accountId = candidate
  }
  return accountId
}
