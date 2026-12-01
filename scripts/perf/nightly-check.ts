// The merge queue's "Speed nightly" step. Each night the release speed
// gate's nightly run publishes perf/nightly.json on the release-channels
// branch: how many nights in a row it could not measure anything. After two,
// nothing else merges until the speed harness is fixed, so a broken harness
// can't hide slowdowns for a week. A change to scripts/perf/** still merges,
// since that is how the harness gets fixed.
//
//   BASE_SHA=<sha> HEAD_SHA=<sha> bun scripts/perf/nightly-check.ts
//
// When the state can't be read, the check passes with a warning: a GitHub
// outage must not stop merges.
const REPOSITORY = process.env["GITHUB_REPOSITORY"] ?? "worktable/worktable-dev"
const STATE_URL = `https://raw.githubusercontent.com/${REPOSITORY}/release-channels/perf/nightly.json`
export const UNMEASURED_LIMIT = 2
const HARNESS = "scripts/perf/"

export type NightlyState = { unmeasuredNights: number; detail: string | null }

export function mergeAllowed(
  state: NightlyState | null,
  changedFiles: string[]
): { allowed: boolean; reason: string } {
  if (!state)
    return {
      allowed: true,
      reason: "The speed nightly's state could not be read.",
    }
  if (state.unmeasuredNights < UNMEASURED_LIMIT)
    return {
      allowed: true,
      reason: `The speed nightly measured within the last ${UNMEASURED_LIMIT} nights.`,
    }
  if (changedFiles.some((file) => file.startsWith(HARNESS)))
    return {
      allowed: true,
      reason: `The speed nightly has measured nothing for ${state.unmeasuredNights} nights; this change touches ${HARNESS}, so it may fix it.`,
    }
  return {
    allowed: false,
    reason: `The speed nightly has measured nothing for ${state.unmeasuredNights} nights (${state.detail ?? "unknown stage"}). Merges wait until the harness in ${HARNESS} is fixed.`,
  }
}

async function changedFiles(base: string, head: string): Promise<string[]> {
  const token = process.env["GITHUB_TOKEN"]
  const response = await fetch(
    `https://api.github.com/repos/${REPOSITORY}/compare/${base}...${head}`,
    {
      headers: {
        Accept: "application/vnd.github+json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    }
  )
  if (!response.ok) throw new Error(`compare ${response.status}`)
  const body = (await response.json()) as { files?: { filename: string }[] }
  return (body.files ?? []).map((file) => file.filename)
}

if (import.meta.main) {
  let state: NightlyState | null = null
  try {
    const response = await fetch(STATE_URL)
    if (response.ok) state = (await response.json()) as NightlyState
  } catch {
    state = null
  }
  let files: string[] | null = []
  if (state && state.unmeasuredNights >= UNMEASURED_LIMIT) {
    try {
      files = await changedFiles(
        process.env["BASE_SHA"] ?? "",
        process.env["HEAD_SHA"] ?? ""
      )
    } catch (error) {
      // An outage must not stop merges, a harness fix included.
      console.log(
        `::warning::Could not list this change's files (${String(error)}); letting it merge.`
      )
      files = null
    }
  }
  if (files === null) process.exit(0)
  const { allowed, reason } = mergeAllowed(state, files)
  console.log(allowed ? reason : `::error::${reason}`)
  if (!allowed) process.exit(1)
}
