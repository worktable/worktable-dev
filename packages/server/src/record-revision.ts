import { createHash } from "node:crypto"
import type { RecordFile } from "@worktable/types"

/** JSON with every object's keys in order, so equal values give equal text. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`).join(",")}}`
  }
  return JSON.stringify(value ?? null)
}

/**
 * A short name for the state a Record is in: a fingerprint of what is stored,
 * its values, metadata, archive and when it was last written. Any change to
 * them, through Worktable or on disk, gives a new one. An agent sends back
 * the revision it read with an update; each kept change records the revision
 * it found and the one it left, so the state read can be followed to now.
 */
export function recordRevision(
  record: Pick<RecordFile, "data" | "metadata" | "updatedAt"> & { archive?: RecordFile["archive"] }
): string {
  const text = stable({
    data: record.data,
    metadata: record.metadata ?? {},
    archive: record.archive ?? null,
    updatedAt: record.updatedAt,
  })
  return `r${createHash("sha256").update(text).digest("base64url").slice(0, 16)}`
}
