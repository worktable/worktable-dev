import { describe, expect, test } from "bun:test"
import { parseApprovals } from "./approvals.ts"
import { applyApprovals, compare, confirm, confirmationPlan } from "./gate.ts"

const JOURNEYS = ["Home", "Space", "Markdown", "rich", "HTML", "thread"]

/** One run: every journey's base time scaled, with per-journey jitter. */
function run(
  commit: string,
  scale: number,
  jitter: number[],
  network = "phone",
  pass = "cold"
) {
  return {
    commit,
    clicks: JOURNEYS.map((journey, index) => ({
      network,
      round: 1,
      pass,
      journey,
      contentMs: ((1000 + 100 * index) * scale * (1 + (jitter[index] ?? 0))) as
        number | null,
    })),
  }
}

/** Repeating spreads of about ±15%, like the phone lane between runs. */
const NOISY = [
  [0.15, -0.1, 0.05, -0.15, 0.1, 0],
  [-0.12, 0.14, -0.05, 0.1, -0.14, 0.12],
  [0, -0.02, 0.12, 0.02, 0.03, -0.12],
]
const QUIET = [
  [0.01, -0.01, 0, 0.01, -0.01, 0],
  [-0.01, 0.01, 0.01, -0.01, 0, 0.01],
  [0, 0, -0.01, 0, 0.01, -0.01],
]

function ids(results: unknown[], k = 3) {
  return compare(results, "aaaa", "bbbb", k).regressions.map((item) => item.id)
}

describe("paired speed gate", () => {
  test("a change inside the lane's noise passes; the same change in a quiet lane fails", () => {
    // The head's middle run swaps in another run's jitter: medians move by
    // 12 to 15% while nothing changed but luck.
    const base = NOISY.map((jitter) => run("aaaa", 1, jitter))
    const head = [NOISY[1]!, NOISY[0]!, NOISY[0]!].map((jitter) =>
      run("bbbb", 1, jitter)
    )
    expect(ids([...base, ...head])).toEqual([])

    const quietBase = QUIET.map((jitter) => run("aaaa", 1, jitter))
    const slower = QUIET.map((jitter) => run("bbbb", 1.2, jitter))
    expect(ids([...quietBase, ...slower])).toEqual([
      ...JOURNEYS.map((journey) => `click:phone:cold:${journey.toLowerCase()}`),
      "pass:phone:cold",
    ])
  })

  test("a slowdown on every screen shows in the pass before any single journey", () => {
    const base = NOISY.map((jitter) => run("aaaa", 1, jitter))
    const head = NOISY.map((jitter) => run("bbbb", 1.4, jitter))
    expect(ids([...base, ...head])).toEqual(["pass:phone:cold"])
  })

  test("a timeout ranks as the slowest run, and rounds inside one result count apart", () => {
    const base = QUIET.map((jitter) => run("aaaa", 1, jitter))
    const head = QUIET.map((jitter) => run("bbbb", 1, jitter))
    head[0]!.clicks[0]!.contentMs = null
    head[1]!.clicks[0]!.contentMs = null
    expect(ids([...base, ...head])).toEqual(["click:phone:cold:home"])
    // The same three runs as rounds of one result per side.
    const merged = (runs: ReturnType<typeof run>[], commit: string) => ({
      commit,
      clicks: runs.flatMap((item, index) =>
        item.clicks.map((click) => ({ ...click, round: index + 1 }))
      ),
    })
    const verdict = compare(
      [merged(base, "aaaa"), merged(head, "bbbb")],
      "aaaa",
      "bbbb"
    )
    expect(verdict.comparisons[0]!.runs).toEqual({ base: 3, head: 3 })
  })

  test("server routes keep the 1 ms floor under 1 ms", () => {
    const server = (commit: string, p95: number) => ({
      commit,
      timing: { timings: [{ role: "solo", endpoint: "workspace", p95 }] },
    })
    expect(
      ids([
        server("aaaa", 0.4),
        server("aaaa", 0.4),
        server("bbbb", 1.3),
        server("bbbb", 1.3),
      ])
    ).toEqual([])
    expect(
      ids([
        server("aaaa", 0.4),
        server("aaaa", 0.4),
        server("bbbb", 1.5),
        server("bbbb", 1.5),
      ])
    ).toEqual(["server:p95:workspace"])
  })

  test("sides that do not pair cannot be judged; a screen only one side has is noted", () => {
    const verdict = compare(
      [
        run("aaaa", 1, QUIET[0]!),
        run("aaaa", 1, QUIET[1]!),
        run("bbbb", 1, QUIET[0]!),
      ],
      "aaaa",
      "bbbb"
    )
    expect(verdict.incomplete[0]).toBe("clicks:phone: 2 base runs, 1 head runs")
    const old = run("aaaa", 1, QUIET[0]!)
    old.clicks.pop()
    expect(
      compare([old, run("bbbb", 1, QUIET[0]!)], "aaaa", "bbbb").headOnly
    ).toEqual(["click phone:cold:thread"])

    // A renamed screen leaves one name on each side. Both are noted and the
    // rest is judged, also when two networks' results are judged together,
    // as the nightly does.
    const renamed = (commit: string, network: string, name: string) =>
      QUIET.map((jitter) => {
        const item = run(commit, 1, jitter, network)
        item.clicks[5]!.journey = name
        return item
      })
    const both = compare(
      ["phone", "desktop"].flatMap((network) => [
        ...renamed("aaaa", network, "General"),
        ...renamed("bbbb", network, "Profile"),
      ]),
      "aaaa",
      "bbbb"
    )
    expect(both.incomplete).toEqual([])
    expect(both.baseOnly).toEqual([
      "click phone:cold:general",
      "click desktop:cold:general",
    ])
    expect(both.headOnly).toEqual([
      "click phone:cold:profile",
      "click desktop:cold:profile",
    ])
    expect(
      both.comparisons.filter((item) => item.kind === "click")
    ).toHaveLength(10)
    // A screen missing from only some of a side's runs still cannot be judged.
    const partial = renamed("bbbb", "phone", "General")
    partial[0]!.clicks.pop()
    expect(
      compare(
        [...renamed("aaaa", "phone", "General"), ...partial],
        "aaaa",
        "bbbb"
      ).incomplete
    ).toEqual(["click phone:cold:general: 3 base runs, 2 head runs"])
    // So does a route in only some of a side's server runs, even when the
    // others measured nothing.
    const route = (commit: string, endpoints: string[]) => ({
      commit,
      timing: {
        timings: endpoints.map((endpoint) => ({
          role: "solo",
          endpoint,
          p95: 5,
        })),
      },
    })
    expect(
      compare(
        [
          route("aaaa", ["spaces"]),
          route("aaaa", []),
          route("bbbb", ["spaces", "recent"]),
          route("bbbb", []),
        ],
        "aaaa",
        "bbbb"
      ).incomplete
    ).toEqual(["server recent: 0 base runs, 1 head runs"])

    // A journey the base runs but can't show (it predates the screen) is
    // new in the head too, and the rest are still judged.
    const predates = QUIET.map((jitter) => run("aaaa", 1, jitter))
    for (const item of predates) item.clicks[5]!.contentMs = null
    const newScreen = compare(
      [...predates, ...QUIET.map((jitter) => run("bbbb", 1, jitter))],
      "aaaa",
      "bbbb"
    )
    expect(newScreen.incomplete).toEqual([])
    expect(newScreen.headOnly).toEqual(["click phone:cold:thread"])
    expect(newScreen.comparisons.length).toBeGreaterThan(0)
    // If the head can't always show it either, the sides still can't be judged.
    const lost = QUIET.map((jitter) => run("bbbb", 1, jitter))
    lost[0]!.clicks[5]!.contentMs = null
    expect(compare([...predates, ...lost], "aaaa", "bbbb").incomplete).toEqual([
      "click phone:cold:thread: the base never showed its content",
    ])
  })

  test("only a regression both independent stages found counts, and the plan re-times each pass on its own", () => {
    const base = QUIET.map((jitter) => run("aaaa", 1, jitter))
    const first = compare(
      [...base, ...QUIET.map((jitter) => run("bbbb", 1.2, jitter))],
      "aaaa",
      "bbbb",
      2
    )
    const second = compare(
      [...base, ...QUIET.map((jitter) => run("bbbb", 1, jitter))],
      "aaaa",
      "bbbb"
    )
    expect(confirm(second, first).regressions).toEqual([])
    const again = compare(
      [...base, ...QUIET.map((jitter) => run("bbbb", 1.2, jitter))],
      "aaaa",
      "bbbb"
    )
    expect(confirm(again, first).regressions.length).toBe(7)

    // One plan entry per network and pass, so each can run as its own job;
    // warm and the other revisits bring the first visits they build on.
    const passes = (commit: string, scale: number, pass: string) =>
      QUIET.map((jitter) => run(commit, scale, jitter, "desktop", pass))
    const server = (commit: string, p95: number) => ({
      commit,
      timing: { timings: [{ role: "solo", endpoint: "search", p95 }] },
    })
    const suspects = compare(
      [
        ...base,
        ...QUIET.map((jitter) => run("bbbb", 1.2, jitter)),
        ...["cold", "first", "warm", "reopen"].flatMap((pass) => [
          ...passes("aaaa", 1, pass),
          ...passes("bbbb", pass === "first" ? 1 : 1.2, pass),
        ]),
        server("aaaa", 5),
        server("bbbb", 30),
      ],
      "aaaa",
      "bbbb",
      2
    )
    expect(confirmationPlan(suspects)).toEqual([
      { network: "phone", passes: "cold" },
      { network: "desktop", passes: "cold" },
      { network: "desktop", passes: "first,warm" },
      { network: "desktop", passes: "first,reopen" },
      { network: "server", passes: "" },
    ])

    // Those jobs' results judged together: first visits timed by two jobs
    // count once, from the job that timed them alone, and the sides pair.
    const job = (commit: string, plan: string[], pass: string, scale = 1) =>
      passes(commit, scale, pass).map((item) => ({
        ...item,
        options: { passes: plan },
      }))
    const together = compare(
      ["aaaa", "bbbb"].flatMap((commit) => [
        ...job(commit, ["first"], "first"),
        ...job(commit, ["first", "warm"], "first", commit === "bbbb" ? 9 : 1),
        ...job(commit, ["first", "warm"], "warm"),
      ]),
      "aaaa",
      "bbbb"
    )
    expect(together.incomplete).toEqual([])
    expect(together.regressions).toEqual([])
    expect(
      together.comparisons.find(
        (item) => item.id === "click:desktop:first:home"
      )?.runs
    ).toEqual({ base: 3, head: 3 })
  })

  test("an approved slowdown passes until the head goes past its approval", () => {
    const body = [
      "Makes Home slower on purpose.",
      "",
      "```perf-change",
      "click:phone:cold:home up to 1250 ms: loads the inbox first",
      "click:phone:cold:space up to 1290 ms: same reason",
      "Home gets slower",
      "```",
    ].join("\r\n")
    const approvals = parseApprovals(body, 42)
    expect(approvals).toEqual([
      {
        id: "click:phone:cold:home",
        upTo: 1250,
        pr: 42,
        reason: "loads the inbox first",
      },
      {
        id: "click:phone:cold:space",
        upTo: 1290,
        pr: 42,
        reason: "same reason",
      },
    ])
    // Home (1000 ms) and Space (1100 ms) are both about 20% slower.
    const results = [
      ...QUIET.map((jitter) => run("aaaa", 1, jitter)),
      ...QUIET.map((jitter) => run("bbbb", 1.2, jitter)),
    ]
    const verdict = applyApprovals(compare(results, "aaaa", "bbbb"), approvals)
    expect(verdict.approved.map((item) => item.id)).toEqual([
      "click:phone:cold:home",
    ])
    const past = verdict.regressions.find(
      (item) => item.id === "click:phone:cold:space"
    )
    expect(past?.approval?.upTo).toBe(1290)
    expect(past?.head).toBeGreaterThan(1290)
    // A confirmation that found the same keeps it approved, not failed.
    const screen = applyApprovals(
      compare(results, "aaaa", "bbbb", 2),
      approvals
    )
    const confirmed = confirm(verdict, screen)
    expect(confirmed.approved.map((item) => item.id)).toContain(
      "click:phone:cold:home"
    )
    expect(confirmed.regressions.map((item) => item.id)).not.toContain(
      "click:phone:cold:home"
    )
  })

  test("a limit holds the head's median whatever the base measured, also on a screen the base lacks", () => {
    // Thread takes about 1500 ms; the base predates it.
    const old = QUIET.map((jitter) => {
      const item = run("aaaa", 1, jitter)
      item.clicks.pop()
      return item
    })
    const head = QUIET.map((jitter) => run("bbbb", 1, jitter))
    const limited = (ms: number) =>
      compare([...old, ...head], "aaaa", "bbbb", 3, [
        { id: "click:phone:cold:thread", ms, why: "test" },
      ])
    expect(limited(1400).headOnly).toEqual(["click phone:cold:thread"])
    expect(limited(1400).regressions.map((item) => item.id)).toEqual([
      "click:phone:cold:thread",
    ])
    expect(limited(1600).regressions).toEqual([])

    // A breach counts only when both independent runs found it.
    const limit = [{ id: "click:phone:cold:home", ms: 980, why: "test" }]
    const base = QUIET.map((jitter) => run("aaaa", 1, jitter))
    const timed = (scale: number) =>
      compare(
        [...base, ...QUIET.map((jitter) => run("bbbb", scale, jitter))],
        "aaaa",
        "bbbb",
        3,
        limit
      )
    const screen = timed(1)
    expect(screen.regressions.map((item) => item.id)).toEqual([
      "click:phone:cold:home",
    ])
    expect(confirm(timed(0.95), screen).regressions).toEqual([])
    expect(
      confirm(timed(1), screen).regressions.map((item) => item.id)
    ).toEqual(["click:phone:cold:home"])
  })
})
