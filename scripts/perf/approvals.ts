#!/usr/bin/env bun
/**
 * Approved slowdowns for the paired speed gate (gate.ts `--approved`).
 *
 * A pull request that knowingly makes something slower says so in its body,
 * in a fenced `perf-change` block, and carries the `perf-change` label:
 *
 *   ```perf-change
 *   click:desktop:warm:open_markdown_doc up to 110 ms: why, in plain words
 *   server:p95:search up to 35 ms: FTS5 index, a quarter of the memory
 *   ```
 *
 * Each line names a comparison id as gate.ts reports it (a journey's
 * `click:<network>:<pass>:<journey>` or a route's `server:p95:<route>`), the
 * slowest median the head may reach, and the reason. Malformed lines are
 * skipped with a warning on stderr.
 *
 *   gh pr list --state merged --label perf-change --json number,body \
 *     | bun scripts/perf/approvals.ts > approved.json
 *
 * reads that JSON on stdin and writes the approvals as a JSON array. When
 * the input has `labels`, a pull request without `perf-change` is skipped.
 */

export const APPROVAL_LABEL = "perf-change"

export interface Approval {
  /** A comparison id from gate.ts: a journey or a server route. */
  id: string
  /** The slowest median the head may reach, in ms. */
  upTo: number
  pr: number
  reason: string
}

const OPEN = /^\s*(`{3,})\s*perf-change\s*$/
const LINE =
  /^((?:click|server):[a-z0-9_:-]+)\s+up to\s+(\d+(?:\.\d+)?)\s*ms\s*:\s*(\S.*?)\s*$/

/** The approvals in a pull request body's `perf-change` blocks. */
export function parseApprovals(body: string, pr: number): Approval[] {
  const approvals: Approval[] = []
  let fence: string | null = null
  for (const line of body.split(/\r?\n/)) {
    if (fence === null) {
      fence = OPEN.exec(line)?.[1] ?? null
      continue
    }
    const text = line.trim()
    if (text.startsWith(fence) && /^`+$/.test(text)) {
      fence = null
      continue
    }
    if (text === "") continue
    const match = LINE.exec(text)
    if (match)
      approvals.push({
        id: match[1]!,
        upTo: Number(match[2]),
        pr,
        reason: match[3]!,
      })
    else
      console.error(
        `[approvals] #${pr}: skipped "${text}"; expected "<id> up to <N> ms: <reason>"`
      )
  }
  return approvals
}

interface PullRequest {
  number: number
  body: string | null
  labels?: { name: string }[]
}

async function main() {
  const pulls = JSON.parse(await Bun.stdin.text()) as PullRequest[]
  if (!Array.isArray(pulls))
    throw new Error("expected gh pr list --json number,body on stdin")
  const approvals = pulls
    .filter(
      (pull) =>
        pull.labels === undefined ||
        pull.labels.some((label) => label.name === APPROVAL_LABEL)
    )
    .flatMap((pull) => parseApprovals(pull.body ?? "", pull.number))
  console.log(JSON.stringify(approvals, null, 2))
}

if (import.meta.main) await main()
