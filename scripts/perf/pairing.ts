#!/usr/bin/env bun
/**
 * The pairing check (`.github/workflows/perf-pairing.yml`): whether this
 * click harness can still drive a build, the pull request's or the latest
 * release's.
 *
 *   bun scripts/perf/pairing.ts --result <result.json> [--build <name>]
 *
 * Reads a click-trace.ts result and fails when it recorded no clicks or a
 * click whose content never showed: a selector or content predicate that no
 * longer matches that build. A journey that could not run at all already
 * failed click-trace.ts itself. Timings are never checked.
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs"
import type { ClickTraceResult } from "./click-trace.ts"
import { parseArgs } from "./lib.ts"

function pairingFailures(result: ClickTraceResult): string[] {
  if (result.clicks.length === 0) return ["the run recorded no clicks"]
  return result.clicks
    .filter((click) => click.contentMs === null)
    .map(
      (click) =>
        `${click.network} ${click.pass}, ${click.journey} (${click.target}): the content never showed`
    )
}

if (import.meta.main) {
  const args = parseArgs(process.argv.slice(2))
  const path = args.get("result")
  if (!path) throw new Error("pass --result <result.json>")
  const build = args.get("build") ?? "this build"
  const result = JSON.parse(readFileSync(path, "utf8")) as ClickTraceResult
  const failures = pairingFailures(result)
  const journeys = new Set(result.clicks.map((click) => click.journey)).size
  const text =
    failures.length === 0
      ? `Pairing: the harness drove ${build} (${result.clicks.length} clicks, ${journeys} journeys); every screen showed its content.`
      : [
          `Pairing: the harness cannot drive ${build}. A marker or selector no longer matches (see "Markers" in scripts/perf/README.md):`,
          "",
          ...failures.map((failure) => `- ${failure}`),
        ].join("\n")
  console.log(text)
  const summary = process.env["GITHUB_STEP_SUMMARY"]
  if (summary && existsSync(summary)) appendFileSync(summary, `${text}\n`)
  if (failures.length) process.exit(1)
}
