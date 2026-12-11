import type { WidgetFile } from "@worktable/types"
import { siteSources } from "./html-page-access.ts"
import { queryTargetCollections } from "./record-store.ts"

/**
 * The frame's policy. `network` is what the page may reach besides
 * Worktable: any website (the older answer), the sites a person allowed, or
 * nothing.
 */
export function buildWidgetCsp(
  network: boolean | readonly string[],
  fontOrigin?: string,
  options?: { scriptSrc?: string }
): string {
  const reach = network === true
    ? " ws: wss: https:"
    : Array.isArray(network) && network.length > 0
      ? ` ${siteSources(network).join(" ")}`
      : ""
  return [
    // allow-modals lets a page open the print dialog for itself. allow-forms
    // lets a form reach the page's submit handler; form-action 'none' below
    // still keeps it from sending anywhere.
    "sandbox allow-scripts allow-modals allow-forms",
    "default-src 'none'",
    `script-src ${options?.scriptSrc ?? "'unsafe-inline'"}`,
    "style-src 'unsafe-inline'",
    "img-src data: blob:",
    `font-src data:${fontOrigin ? ` ${new URL("/worktable-preview/fonts/", fontOrigin).href}` : ""}`,
    `connect-src 'self'${reach}`,
    "frame-ancestors 'self'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ")
}

export function canWidgetRecord(
  widget: {
    permissions?: {
      records?: Record<
        string,
        { read?: boolean; create?: boolean; update?: boolean; delete?: boolean }
      >
    }
  },
  collectionId: string,
  action: "read" | "create" | "update" | "delete"
): boolean {
  const permission =
    widget.permissions?.records?.[collectionId] ??
    widget.permissions?.records?.["*"]
  return !!permission?.[action]
}

/** Includes every collection reached through relations, expands and backlinks. */
export async function deniedWidgetQueryCollection(
  spaceId: string,
  permissions: WidgetFile["permissions"],
  collectionId: string,
  query: unknown
): Promise<string | null> {
  if (!canWidgetRecord({ permissions }, collectionId, "read"))
    return collectionId
  for (const target of await queryTargetCollections(
    spaceId,
    collectionId,
    query
  )) {
    if (!canWidgetRecord({ permissions }, target, "read")) return target
  }
  return null
}

export class WidgetRecordAccessError extends Error {
  readonly collectionId: string
  constructor(collectionId: string) {
    super(`This HTML doc has no read access to Records in ${collectionId}`)
    this.collectionId = collectionId
    this.name = "WidgetRecordAccessError"
  }
}

/** Guard actual relation reads, even when schemas change after query preflight. */
export function widgetRecordReadGuard(permissions: WidgetFile["permissions"]) {
  return (collectionId: string): void => {
    if (!canWidgetRecord({ permissions }, collectionId, "read"))
      throw new WidgetRecordAccessError(collectionId)
  }
}
