#!/usr/bin/env bun
/**
 * Paired timing gate (Plan 17 Speed): the rules of Plan 16's D1 and D4 gates
 * over paired click-trace and io-count timing runs of a base and a head.
 *
 *   bun scripts/perf/gate.ts --results <dir> --base <commit> --head <commit>
 *     [--k 3] [--require clicks:desktop,server] [--confirm <verdict.json>]
 *     [--approved <approvals.json>] [--limits <time-limits.json>]
 *     [--out <verdict.json>] [--plan <confirm.json>] [--check]
 *
 * Reads every result.json under `--results` (any depth) and sorts it by its
 * `commit` (PERF_COMMIT in the runs) into the base or the head. Each side
 * should have the same number of runs, made on the same machine in
 * alternating order, as perf-gates.sh does.
 *
 * Every change is judged as a ratio and fails only when it exceeds both a
 * floor and `--k` (default 3) standard errors of the change. The standard
 * error comes from the run-to-run spread in these runs, pooled per network
 * and pass (or per server route): phone timings move 15 to 20% between runs,
 * so with few rounds a 10% limit alone flags noise. More rounds shrink it.
 *
 * - **Journeys (D1):** per network, pass and journey, the median time to
 *   content; floor max(10%, 30 ms). Content the head never showed in most
 *   runs is a regression.
 * - **Passes:** per network and pass, the typical journey's change (the
 *   median over journeys); floor 5%. Its noise has a part every journey of a
 *   run shares and a part that averages out, so a slowdown that touches
 *   every screen shows here first.
 * - **Server (D4):** per route, the median over runs of the solo p95 from
 *   io-count's timing run; floor 10%, at least 1 ms under 1 ms.
 * - **Limits:** a journey or route in `--limits` (time-limits.json next to
 *   this script by default) fails when the head's median is over its `ms`,
 *   whatever the base measured, also when only the head measured it.
 *
 * `--approved` takes the JSON array approvals.ts writes from merged pull
 * requests' `perf-change` blocks: a regression whose head median is within
 * its approval's `upTo` moves to the verdict's `approved` list and no longer
 * fails. One that went past it stays a regression.
 *
 * Nightly use is two independent stages: a screen with `--k 2` lists
 * suspects and, with `--plan`, the passes to re-time; a confirmation run
 * re-times only those with more rounds, is judged with `--k 3` on its own
 * data, and `--confirm <first verdict>` keeps only ids both stages found
 * slower. The plan has one entry per network and pass (warm, revisit, reopen
 * and idle with the first visits they build on), so each can run as its own
 * job; a verdict over several of them counts the first visits once. Writes
 * the verdict as JSON (`--out`) and a Markdown report to
 * stdout and the GitHub step summary. `--check` exits 1 when a regression
 * remains. It exits 2 when it cannot judge: no comparable runs, a measure
 * with more runs on one side than the other, or a measure named by
 * `--require` without results. A screen only one side has, in every run of
 * its network and pass there, is listed and not judged: the base predates
 * it, or the head renamed or removed it.
 */
import {
  appendFileSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"
import type { Approval } from "./approvals.ts"
import type { ClickTraceResult } from "./click-trace.ts"
import { markdownTable, median, parseArgs, round } from "./lib.ts"

export const CLICK_RATIO = 0.1
export const CLICK_FLOOR_MS = 30
export const SERVER_RATIO = 0.1
export const SERVER_FLOOR_MS = 1
/** A pass's typical journey may slow by this much before its noise counts. */
export const PASS_RATIO = 0.05
/** How many standard errors a change must exceed. */
export const NOISE_K = 3
/** The timed passes, in the order click-trace.ts runs them. */
const PASSES = ["cold", "first", "warm", "revisit", "reopen", "idle"]

export interface Comparison {
  /** Opaque, stable id: letters, digits, `_`, `:` and `-` only. */
  id: string
  /** A journey, a whole pass (its typical journey), or a server route. */
  kind: "click" | "pass" | "server"
  label: string
  /** Medians in ms; for a pass, the typical change in percent (head only). */
  base: number | null
  head: number | null
  runs: { base: number; head: number }
  /** The change's standard error, in percent. */
  noise: number
  limit: number | null
  /** The absolute limit from time-limits.json, in ms, when one applies. */
  maxMs?: number
  /** The perf-change approval for this id, when one applies. */
  approval?: Approval
  regressed: boolean
}

/** An absolute limit on a journey's or route's median (time-limits.json). */
export interface TimeLimit {
  id: string
  ms: number
  why: string
}

export interface Verdict {
  base: string
  head: string
  runs: {
    base: { clicks: number; io: number }
    head: { clicks: number; io: number }
  }
  comparisons: Comparison[]
  regressions: Comparison[]
  /** Regressions within a perf-change approval: listed, not failed. */
  approved: Comparison[]
  /**
   * Measures one side has more runs of than the other (a run that failed or
   * an artifact that is missing): the verdict does not count.
   */
  incomplete: string[]
  /** Keys only the head measured (a base too old for them); not judged. */
  headOnly: string[]
  /** Keys only the base measured (the head no longer has them); not judged. */
  baseOnly: string[]
  /** How many standard errors a change had to exceed. */
  k: number
  /** Set when a --confirm verdict filtered the regressions. */
  confirmedFrom?: string[]
}

/** The measures a run covers: `clicks:<network>` per network, or `server`. */
function measuresOf(item: ClickTraceResult | IoResult): string[] {
  if ("clicks" in item)
    return [...new Set(item.clicks.map((click) => `clicks:${click.network}`))]
  return ["server"]
}

interface IoResult {
  commit: string
  timing?: { timings: { role: string; endpoint: string; p95: number }[] }
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "")
}

function results(dir: string): unknown[] {
  const found: unknown[] = []
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) found.push(...results(path))
    else if (name === "result.json")
      found.push(JSON.parse(readFileSync(path, "utf8")))
  }
  return found
}

function sameCommit(left: string, right: string): boolean {
  return (
    left.length > 0 &&
    right.length > 0 &&
    (left.startsWith(right) || right.startsWith(left))
  )
}

export function clickLimit(base: number): number {
  return Math.max(base * CLICK_RATIO, CLICK_FLOOR_MS)
}

export function serverLimit(base: number): number {
  return base < 1
    ? Math.max(base * SERVER_RATIO, SERVER_FLOOR_MS)
    : base * SERVER_RATIO
}

/** One run's values by key (a journey's time to content, a route's p95). */
type Run = Map<string, number | null>

function median0(values: number[]): number {
  return median(values) ?? Number.NaN
}

/** Robust spread (MAD scaled to a normal standard deviation). */
function robustSd(values: number[]): number {
  if (values.length < 2) return Number.NaN
  const center = median0(values)
  return 1.4826 * median0(values.map((value) => Math.abs(value - center)))
}

/**
 * The run-to-run spread of log values, from the differences between every
 * two runs of the same key and side (a difference of two runs has √2 times
 * the spread of one). Pooled over `groups`, each one key's values on one
 * side, so a dozen journeys give a usable estimate from three runs each.
 */
function pooledSpread(groups: number[][]): number {
  const differences: number[] = []
  for (const values of groups)
    for (let i = 0; i < values.length; i += 1)
      for (let j = i + 1; j < values.length; j += 1)
        differences.push(Math.abs(values[i]! - values[j]!))
  if (differences.length < 3) return Number.NaN
  // Absolute differences: their median is 0.6745 √2 sigma for normal noise.
  return median0(differences) / (0.6745 * Math.SQRT2)
}

/** Standard error of a median of n draws with spread sigma (log scale). */
function medianError(sigma: number, n: number): number {
  return 1.2533 * sigma * Math.sqrt(1 / n)
}

/**
 * Compare paired runs. Every change is judged in log space (a ratio), and
 * counts as a regression only when it exceeds both its floor (Plan 16's
 * rules) and `k` standard errors of the change. The standard error comes
 * from the run-to-run spread measured in these runs, pooled per network and
 * pass (or per server route), so a lane that moves 15% between runs needs a
 * proportionally larger change, and more rounds make it more sensitive.
 *
 * Per network and pass, the typical journey (the median over journeys of
 * head/base) is judged as well, against a 5% floor. Its noise has a part
 * every journey of a run shares (the machine's state during that run) and a
 * part that averages out over journeys, so a slowdown that touches every
 * screen shows there well before any single noisy journey can prove it.
 *
 * Each of `limits` fails its journey or route when the head's median is
 * over it, whatever the base measured, also when only the head has it.
 */
export function compare(
  all: unknown[],
  base: string,
  head: string,
  k = NOISE_K,
  limits: TimeLimit[] = []
): Verdict {
  const clicks = all.filter(
    (item): item is ClickTraceResult =>
      typeof item === "object" && item !== null && "clicks" in item
  )
  const io = all.filter(
    (item): item is IoResult =>
      typeof item === "object" &&
      item !== null &&
      "timing" in item &&
      Boolean((item as IoResult).timing)
  )
  const side = <T extends { commit: string }>(items: T[], commit: string) =>
    items.filter((item) => sameCommit(item.commit, commit))
  const sides = {
    base: { clicks: side(clicks, base), io: side(io, base) },
    head: { clicks: side(clicks, head), io: side(io, head) },
  }
  const comparisons: Comparison[] = []
  const tally = (items: (ClickTraceResult | IoResult)[]) => {
    const counts = new Map<string, number>()
    for (const item of items)
      for (const measure of measuresOf(item))
        counts.set(measure, (counts.get(measure) ?? 0) + 1)
    return counts
  }
  const baseRuns = tally([...sides.base.clicks, ...sides.base.io])
  const headRuns = tally([...sides.head.clicks, ...sides.head.io])
  const incomplete = [...new Set([...baseRuns.keys(), ...headRuns.keys()])]
    .filter((measure) => baseRuns.get(measure) !== headRuns.get(measure))
    .map(
      (measure) =>
        `${measure}: ${baseRuns.get(measure) ?? 0} base runs, ${headRuns.get(measure) ?? 0} head runs`
    )
  const headOnly: string[] = []
  const baseOnly: string[] = []
  // What only the head has, for the limits.
  const onlyHead: { kind: "click" | "server"; key: string }[] = []
  const noteHeadOnly = (kind: "click" | "server", key: string) => {
    headOnly.push(`${kind} ${key}`)
    onlyHead.push({ kind, key })
  }

  // A confirmation runs one job per pass, and warm, revisit, reopen and idle
  // bring the first visits they build on, so several jobs can time a
  // network's first visits. Count them from one kind of job only, the same
  // on both sides: preferably the one that re-timed first visits alone.
  const planOf = (run: ClickTraceResult) => {
    const passes: string[] = run.options?.passes ?? PASSES
    return PASSES.filter((pass) => passes.includes(pass)).join(",")
  }
  const firstFrom = new Map<string, string>()
  for (const run of [...sides.base.clicks, ...sides.head.clicks]) {
    const plan = planOf(run)
    for (const click of run.clicks) {
      if (click.pass !== "first") continue
      const chosen = firstFrom.get(click.network)
      if (
        chosen === undefined ||
        plan.split(",").length < chosen.split(",").length ||
        (plan.split(",").length === chosen.split(",").length && plan < chosen)
      )
        firstFrom.set(click.network, plan)
    }
  }

  const labels = new Map<string, string>()
  // One run per result and round (a result can hold several rounds). The
  // churn and backup passes measure other things and are not timed here.
  const clickRuns = (runs: ClickTraceResult[]): Run[] =>
    runs.flatMap((run) => {
      const rounds = new Map<number, Run>()
      const plan = planOf(run)
      for (const click of run.clicks) {
        if (click.pass === "churn" || click.pass === "backup") continue
        if (click.pass === "first" && plan !== firstFrom.get(click.network))
          continue
        const key = `${click.network}:${click.pass}:${slug(click.journey)}`
        labels.set(key, `${click.network}, ${click.pass}, ${click.journey}`)
        const values = rounds.get(click.round) ?? new Map()
        values.set(key, click.contentMs)
        rounds.set(click.round, values)
      }
      return [...rounds.values()]
    })
  const serverRuns = (runs: IoResult[]): Run[] =>
    runs.map(
      (run) =>
        new Map(
          (run.timing?.timings ?? [])
            .filter((row) => row.role === "solo")
            .map((row) => [row.endpoint, row.p95] as const)
        )
    )

  // Every key measured on one side must be on the other, in as many runs.
  // A key one side never has, while the other has it in every run of its
  // group (a network and pass; the server is one group), is a screen the
  // base predates or the head renamed or removed: noted, not judged. The
  // results of several networks are judged together, so a side's runs are
  // counted per group: a click run belongs to the passes it timed, and every
  // server run to `every`, whatever it measured.
  const pairKeys = (
    kind: "click" | "server",
    left: Run[],
    right: Run[],
    groupOf: (key: string) => string,
    every?: string
  ) => {
    const coverage = (runs: Run[]) => {
      const counts = new Map<string, number>()
      const groups = new Map<string, number>()
      for (const run of runs) {
        for (const key of run.keys())
          counts.set(key, (counts.get(key) ?? 0) + 1)
        const own = new Set([...run.keys()].map(groupOf))
        if (every !== undefined) own.add(every)
        for (const group of own) groups.set(group, (groups.get(group) ?? 0) + 1)
      }
      return { counts, groups }
    }
    const leftKeys = coverage(left)
    const rightKeys = coverage(right)
    const keys: string[] = []
    for (const key of new Set([
      ...leftKeys.counts.keys(),
      ...rightKeys.counts.keys(),
    ])) {
      const l = leftKeys.counts.get(key) ?? 0
      const r = rightKeys.counts.get(key) ?? 0
      const group = groupOf(key)
      if (l === 0 && r === rightKeys.groups.get(group)) noteHeadOnly(kind, key)
      else if (r === 0 && l === leftKeys.groups.get(group))
        baseOnly.push(`${kind} ${key}`)
      else if (l !== r)
        incomplete.push(`${kind} ${key}: ${l} base runs, ${r} head runs`)
      else keys.push(key)
    }
    return keys
  }
  // Log values of a key's runs. A click whose content never appeared counts
  // as slower than any that did (Infinity), so it ranks in the median; the
  // spread is estimated from finite values only.
  const logs = (runs: Run[], key: string) =>
    runs
      .filter((run) => run.has(key))
      .map((run) => run.get(key))
      .map((value) =>
        typeof value === "number" && value > 0 ? Math.log(value) : Infinity
      )
  const finite = (values: number[]) => values.filter(Number.isFinite)

  // Clicks, grouped by network and pass for their noise.
  const baseClicks = clickRuns(sides.base.clicks)
  const headClicks = clickRuns(sides.head.clicks)
  const passOf = (key: string) => key.split(":").slice(0, 2).join(":")
  const groups = new Map<string, string[]>()
  for (const key of pairKeys("click", baseClicks, headClicks, passOf)) {
    const group = passOf(key)
    groups.set(group, [...(groups.get(group) ?? []), key])
  }
  for (const [group, groupKeys] of groups) {
    const keys: string[] = []
    for (const key of groupKeys) {
      if (finite(logs(baseClicks, key)).length > 0) keys.push(key)
      // A screen the base can't show yet (it predates the screen) while the
      // head shows it every run is new, not slower: noted, not judged.
      else if (
        finite(logs(headClicks, key)).length === logs(headClicks, key).length
      )
        noteHeadOnly("click", key)
      else incomplete.push(`click ${key}: the base never showed its content`)
    }
    if (keys.length === 0) continue
    const sigma = pooledSpread(
      keys.flatMap((key) => [
        finite(logs(baseClicks, key)),
        finite(logs(headClicks, key)),
      ])
    )
    // The shared part: each run's median residual over its journeys.
    const runEffects = (runs: Run[]) =>
      runs
        .filter((run) => keys.some((key) => run.has(key)))
        .map((run) =>
          median0(
            keys.flatMap((key) => {
              const value = run.get(key)
              if (typeof value !== "number" || value <= 0) return []
              const others = finite(logs(runs, key))
              return [Math.log(value) - median0(others)]
            })
          )
        )
        .filter(Number.isFinite)
    // A run effect still carries each journey's own noise (a median of J
    // journeys keeps about pi/2 sigma^2/J of it); take that out.
    const effectSpread =
      pooledSpread([runEffects(baseClicks), runEffects(headClicks)]) || 0
    const sigmaRun = Math.sqrt(
      Math.min(
        sigma ** 2,
        Math.max(
          0,
          effectSpread ** 2 - ((Math.PI / 2) * sigma ** 2) / keys.length
        )
      )
    )
    const changes: number[] = []
    let nBase = 0
    let nHead = 0
    for (const key of keys) {
      const baseLogs = logs(baseClicks, key)
      const headLogs = logs(headClicks, key)
      if (!Number.isFinite(median0(baseLogs))) {
        incomplete.push(
          `click ${key}: the base mostly never showed its content`
        )
        continue
      }
      nBase = baseLogs.length
      nHead = headLogs.length
      // A timeout ranks as the slowest run; if it reaches the median (the
      // head mostly never showed content) that alone is a regression.
      const baseMedian = Math.exp(median0(finite(baseLogs)))
      const headCenter = median0(headLogs)
      const headLost = !Number.isFinite(headCenter)
      const change = headCenter - median0(baseLogs)
      const error =
        Math.sqrt(
          medianError(sigma, baseLogs.length) ** 2 +
            medianError(sigma, headLogs.length) ** 2
        ) || 0
      const floor = Math.log(1 + clickLimit(baseMedian) / baseMedian)
      const limit = Math.max(floor, k * error)
      if (!headLost) changes.push(change)
      comparisons.push({
        id: `click:${key}`,
        kind: "click",
        label: labels.get(key) ?? key,
        base: round(baseMedian, 1),
        head: headLost ? null : round(Math.exp(headCenter), 1),
        runs: { base: baseLogs.length, head: headLogs.length },
        noise: round(error * 100, 1)!,
        limit: round(baseMedian * (Math.exp(limit) - 1), 1),
        regressed: headLost || change > limit,
      })
    }
    if (changes.length < 3) continue
    const [network, pass] = group.split(":")
    const typical = median0(changes)
    const scale = Math.sqrt(1 / Math.max(1, nBase) + 1 / Math.max(1, nHead))
    const shared = sigmaRun ** 2
    const own = Math.max(0, sigma ** 2 - shared) / changes.length
    const error = 1.2533 * scale * Math.sqrt(shared + own) || 0
    const limit = Math.max(Math.log(1 + PASS_RATIO), k * error)
    const percent = (value: number) => round((Math.exp(value) - 1) * 100, 1)
    comparisons.push({
      id: `pass:${group}`,
      kind: "pass",
      label: `${network}, ${pass}, typical journey (%)`,
      base: 0,
      head: percent(typical),
      runs: { base: nBase, head: nHead },
      noise: round(error * 100, 1)!,
      limit: percent(limit),
      regressed: typical > limit,
    })
  }

  // Server: the solo p95 per route, median over runs; each route's own
  // spread, since a 1 ms route and a 30 ms one move differently.
  const baseServer = serverRuns(sides.base.io)
  const headServer = serverRuns(sides.head.io)
  const routes = pairKeys("server", baseServer, headServer, () => "", "")
  for (const endpoint of routes) {
    const baseLogs = logs(baseServer, endpoint)
    const headLogs = logs(headServer, endpoint)
    if (baseLogs.length === 0 || headLogs.length === 0) continue
    const sigma = pooledSpread([baseLogs, headLogs])
    const error =
      Math.sqrt(
        medianError(sigma, baseLogs.length) ** 2 +
          medianError(sigma, headLogs.length) ** 2
      ) || 0
    const baseMedian = Math.exp(median0(baseLogs))
    const headMedian = Math.exp(median0(headLogs))
    const floor = Math.log(1 + serverLimit(baseMedian) / baseMedian)
    const limit = Math.max(floor, k * error)
    comparisons.push({
      id: `server:p95:${slug(endpoint)}`,
      kind: "server",
      label: `server p95, ${endpoint}`,
      base: round(baseMedian, 2),
      head: round(headMedian, 2),
      runs: { base: baseLogs.length, head: headLogs.length },
      noise: round(error * 100, 1)!,
      limit: round(baseMedian * (Math.exp(limit) - 1), 2),
      regressed: Math.log(headMedian / baseMedian) > limit,
    })
  }

  // Absolute limits: on a compared journey or route, and on one only the
  // head measured (a screen the base can't show is still held to its limit).
  const maxOf = new Map(limits.map((item) => [item.id, item.ms]))
  for (const item of comparisons) {
    const maxMs = maxOf.get(item.id)
    if (maxMs === undefined || item.kind === "pass") continue
    item.maxMs = maxMs
    if (item.head === null || item.head > maxMs) item.regressed = true
  }
  for (const { kind, key } of onlyHead) {
    const id = kind === "click" ? `click:${key}` : `server:p95:${slug(key)}`
    const maxMs = maxOf.get(id)
    if (maxMs === undefined) continue
    const headLogs = logs(kind === "click" ? headClicks : headServer, key)
    const center = median0(headLogs)
    const value = Number.isFinite(center)
      ? round(Math.exp(center), kind === "click" ? 1 : 2)!
      : null
    comparisons.push({
      id,
      kind,
      label: kind === "click" ? (labels.get(key) ?? key) : `server p95, ${key}`,
      base: null,
      head: value,
      runs: { base: 0, head: headLogs.length },
      noise: 0,
      limit: null,
      maxMs,
      regressed: value === null || value > maxMs,
    })
  }
  return {
    base,
    head,
    runs: {
      base: { clicks: sides.base.clicks.length, io: sides.base.io.length },
      head: { clicks: sides.head.clicks.length, io: sides.head.io.length },
    },
    comparisons,
    regressions: comparisons.filter((item) => item.regressed),
    approved: [],
    incomplete,
    headOnly,
    baseOnly,
    k,
  }
}

/**
 * What a confirmation run should re-time, one entry per network and pass so
 * each can run as its own job: cold and first alone, warm, revisit, reopen
 * and idle after the first visits they build on in the same tab, and the
 * server routes as one entry.
 */
export function confirmationPlan(
  verdict: Verdict
): { network: string; passes: string }[] {
  const plan = new Map<string, { network: string; passes: string }>()
  const order: string[] = []
  for (const item of verdict.regressions) {
    const [kind, network, pass] = item.id.split(":")
    if (kind === "server") {
      plan.set("server", { network: "server", passes: "" })
      if (!order.includes("server")) order.push("server")
      continue
    }
    const passes = pass === "cold" || pass === "first" ? pass : `first,${pass}`
    plan.set(`${network}:${passes}`, { network: network!, passes })
    if (!order.includes(network!)) order.push(network!)
  }
  // Churn and backup passes are never timed by compare().
  const rank = (passes: string) => PASSES.indexOf(passes.split(",").at(-1)!)
  return [...plan.values()].sort(
    (left, right) =>
      order.indexOf(left.network) - order.indexOf(right.network) ||
      rank(left.passes) - rank(right.passes)
  )
}

/**
 * Two independent tests of the same thing: a confirmation run re-times only
 * the measures (network and pass, or the server) where the first run found
 * suspects, with more rounds, and is judged on its own data. A regression
 * counts only for a journey, pass or route that both runs found slower, and
 * past its approval if it has one. A slowdown both runs found within its
 * approval, or the first run found within it and the confirmation did not
 * re-time, is listed as approved.
 */
export function confirm(verdict: Verdict, earlier: Verdict): Verdict {
  const before = new Set(earlier.regressions.map((item) => item.id))
  const earlierApproved = earlier.approved ?? []
  const slower = new Set([...before, ...earlierApproved.map((item) => item.id)])
  const retimed = new Set(verdict.comparisons.map((item) => item.id))
  const approved = verdict.approved.filter((item) => slower.has(item.id))
  const listed = new Set(approved.map((item) => item.id))
  const stillSlow = new Set(verdict.regressions.map((item) => item.id))
  for (const item of earlierApproved)
    if (
      !listed.has(item.id) &&
      (!retimed.has(item.id) || stillSlow.has(item.id))
    )
      approved.push(item)
  return {
    ...verdict,
    regressions: verdict.regressions.filter((item) => before.has(item.id)),
    approved,
    confirmedFrom: [...before],
  }
}

/**
 * Move each regression within its perf-change approval (head median at or
 * under `upTo`) to `approved`. A regression past its approval stays, with
 * the approval attached so the report can say so. With several approvals
 * for one id (pull requests merged between base and head), the highest
 * counts.
 */
export function applyApprovals(
  verdict: Verdict,
  approvals: Approval[]
): Verdict {
  const best = new Map<string, Approval>()
  for (const approval of approvals) {
    const current = best.get(approval.id)
    if (
      !current ||
      approval.upTo > current.upTo ||
      (approval.upTo === current.upTo && approval.pr > current.pr)
    )
      best.set(approval.id, approval)
  }
  const regressions: Comparison[] = []
  const approved: Comparison[] = [...verdict.approved]
  const changed = new Map<string, Comparison>()
  for (const item of verdict.regressions) {
    const approval = item.kind === "pass" ? undefined : best.get(item.id)
    if (!approval) {
      regressions.push(item)
      continue
    }
    const marked = { ...item, approval }
    changed.set(item.id, marked)
    if (item.head !== null && item.head <= approval.upTo) approved.push(marked)
    else regressions.push(marked)
  }
  return {
    ...verdict,
    comparisons: verdict.comparisons.map(
      (item) => changed.get(item.id) ?? item
    ),
    regressions,
    approved,
  }
}

function overMax(item: Comparison): boolean {
  return (
    item.maxMs !== undefined && (item.head === null || item.head > item.maxMs)
  )
}

/** Why a regression failed, for its Change cell. */
function change(item: Comparison): string | null {
  const parts: string[] = []
  if (overMax(item)) parts.push(`over its limit of ${item.maxMs} ms`)
  else if (item.head !== null && item.base !== null)
    parts.push(`+${round(item.head - item.base, 1)}`)
  if (item.approval)
    parts.push(
      `past its approval of ${item.approval.upTo} ms (#${item.approval.pr})`
    )
  return parts.length ? parts.join(", ") : null
}

export function report(verdict: Verdict): string {
  const approved = verdict.approved ?? []
  const lines = [
    "## Paired speed gate",
    "",
    `Base \`${verdict.base.slice(0, 12)}\` (${verdict.runs.base.clicks} click runs, ${verdict.runs.base.io} server runs) against head \`${verdict.head.slice(0, 12)}\` (${verdict.runs.head.clicks}, ${verdict.runs.head.io}). A change fails when it exceeds both its floor and ${verdict.k} times its noise (the standard error of the change, from the run-to-run spread in these runs). Floors: a journey's median time to content max(10%, 30 ms); a pass's typical journey ${PASS_RATIO * 100}%; a route's median p95 10%, at least 1 ms under 1 ms. A journey or route with an absolute limit also fails over it, whatever the base measured.`,
    "",
  ]
  if (verdict.confirmedFrom)
    lines.push(
      `Confirmation run: it re-timed only the measures with suspects in the first run (${verdict.confirmedFrom.length} suspects), judged its own data, and counts a regression only where both runs found one.`,
      ""
    )
  if (verdict.incomplete.length)
    lines.push(
      `**Incomplete:** the sides do not pair (${verdict.incomplete.join("; ")}). This verdict does not count.`,
      ""
    )
  if (verdict.headOnly.length)
    lines.push(
      `Only the head measured ${verdict.headOnly.join("; ")}; the base predates them, so they are not compared with it.`,
      ""
    )
  if (verdict.baseOnly.length)
    lines.push(
      `Only the base measured ${verdict.baseOnly.join("; ")}; the head no longer has them, so they are not judged.`,
      ""
    )
  if (verdict.comparisons.length === 0)
    lines.push("**Nothing to compare:** no runs matched both commits.", "")
  else if (verdict.regressions.length === 0)
    lines.push(
      `No regressions in ${verdict.comparisons.length} comparisons.`,
      ""
    )
  else
    lines.push(
      `### ${verdict.regressions.length} regressions`,
      "",
      markdownTable(
        ["Measure", "Base", "Head", "Change", "Noise", "Limit"],
        verdict.regressions.map((item) => [
          item.label,
          item.base,
          item.head ?? "no content",
          change(item),
          item.noise,
          item.limit === null || overMax(item)
            ? `${item.maxMs} ms`
            : `+${item.limit}`,
        ])
      ),
      ""
    )
  if (approved.length)
    lines.push(
      "### Approved slowdowns",
      "",
      "Slower, within what a merged pull request's `perf-change` block approved.",
      "",
      markdownTable(
        ["Measure", "Base", "Head", "Approved up to", "Pull request", "Reason"],
        approved.map((item) => [
          item.label,
          item.base,
          item.head,
          item.approval ? `${item.approval.upTo} ms` : null,
          item.approval ? `#${item.approval.pr}` : null,
          item.approval?.reason.replaceAll("|", "\\|") ?? null,
        ])
      ),
      ""
    )
  lines.push(
    "<details><summary>All comparisons</summary>",
    "",
    markdownTable(
      ["Measure", "Base", "Head", "Change", "Noise", "Limit", "Runs"],
      verdict.comparisons.map((item) => [
        `${item.regressed ? "**" : ""}${item.label}${item.regressed ? "**" : ""}`,
        item.base,
        item.head ?? "no content",
        item.head === null || item.base === null
          ? null
          : round(item.head - item.base, 1),
        item.noise,
        [item.limit, item.maxMs === undefined ? null : `max ${item.maxMs} ms`]
          .filter((part) => part !== null)
          .join(", "),
        `${item.runs.base}/${item.runs.head}`,
      ])
    ),
    "",
    "</details>",
    ""
  )
  return lines.join("\n")
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const dir = args.get("results")
  const base = args.get("base")
  const head = args.get("head")
  if (!dir || !base || !head)
    throw new Error(
      "usage: gate.ts --results <dir> --base <commit> --head <commit>"
    )
  const k = args.has("k") ? Number(args.get("k")) : NOISE_K
  if (!(k > 0)) throw new Error("--k must be a positive number")
  const limitsFile =
    args.get("limits") ?? join(import.meta.dir, "time-limits.json")
  const limits = (
    JSON.parse(readFileSync(limitsFile, "utf8")) as { limits: TimeLimit[] }
  ).limits
  if (
    !Array.isArray(limits) ||
    !limits.every((item) => typeof item.id === "string" && item.ms > 0)
  )
    throw new Error(`${limitsFile}: expected { limits: [{ id, ms, why }] }`)
  let verdict = compare(results(dir), base, head, k, limits)
  const approvedFile = args.get("approved")
  if (approvedFile) {
    const approvals = JSON.parse(
      readFileSync(approvedFile, "utf8")
    ) as Approval[]
    if (
      !Array.isArray(approvals) ||
      !approvals.every(
        (item) =>
          typeof item.id === "string" &&
          typeof item.upTo === "number" &&
          typeof item.pr === "number"
      )
    )
      throw new Error(`${approvedFile}: expected [{ id, upTo, pr, reason }]`)
    verdict = applyApprovals(verdict, approvals)
  }
  const earlier = args.get("confirm")
  if (earlier)
    verdict = confirm(
      verdict,
      JSON.parse(readFileSync(earlier, "utf8")) as Verdict
    )
  const out = args.get("out")
  if (out) writeFileSync(out, JSON.stringify(verdict, null, 2))
  const plan = args.get("plan")
  if (plan) writeFileSync(plan, JSON.stringify(confirmationPlan(verdict)))
  const text = report(verdict)
  console.log(text)
  const summary = process.env["GITHUB_STEP_SUMMARY"]
  if (summary) appendFileSync(summary, `${text}\n`)
  const required = args.get("require")?.split(",") ?? []
  const present = new Set(
    verdict.comparisons.map((item) =>
      item.kind === "server" ? "server" : `clicks:${item.id.split(":")[1]}`
    )
  )
  const absent = required.filter((measure) => !present.has(measure))
  if (
    verdict.comparisons.length === 0 ||
    verdict.incomplete.length > 0 ||
    absent.length > 0
  ) {
    console.error(
      `[gate] cannot judge: ${[
        ...(verdict.comparisons.length ? [] : ["no comparable runs"]),
        ...verdict.incomplete,
        ...absent.map((measure) => `no ${measure} results`),
      ].join("; ")}`
    )
    process.exit(2)
  }
  if (args.has("check") && verdict.regressions.length > 0) process.exit(1)
}

if (import.meta.main) {
  await main()
  process.exit(0)
}
