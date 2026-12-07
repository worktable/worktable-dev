/**
 * One step back: the last release must open and serve a Worktable this build
 * has used (docs/files.md, rule 17).
 *
 *   bun scripts/perf/step-back.ts --release <checkout> [--profile 100] [--seed 1]
 *
 * Generates the fixture with this checkout, starts this checkout's server on a
 * copy of it and uses it, stops it, then starts the release's server on the
 * same folders and asks for every screen's data. Exits 1 when the release
 * refuses the Worktable or cannot serve what this build wrote.
 */
import { resolve } from "node:path"
import { type ProfileName, PROFILES } from "./fixtures.ts"
import {
  REPO_ROOT,
  get,
  numberArg,
  parseArgs,
  restoreFixture,
  startServer,
  waitForIdle,
} from "./lib.ts"
import { endpoints, ensureFixture } from "./server.ts"

const SPACE_NAME = "Step back check"

async function serveEverything(
  url: string,
  screens: ReturnType<typeof endpoints>
): Promise<void> {
  for (const screen of screens) {
    for (const path of screen.paths(0)) {
      try {
        await get(`${url}${path}`)
      } catch (error) {
        throw new Error(
          `${screen.name}: ${error instanceof Error ? error.message : String(error)}`
        )
      }
    }
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  const releaseArg = args.get("release")
  if (!releaseArg) throw new Error("--release <checkout> is required")
  const release = resolve(releaseArg)
  const profile = (args.get("profile") ?? "100") as ProfileName
  if (!(profile in PROFILES)) throw new Error(`unknown profile ${profile}`)
  const seed = numberArg(args, "seed", 1)

  const { dir, fixture } = ensureFixture(profile, seed)
  const run = restoreFixture(dir)
  const screens = endpoints(fixture)

  // This build uses the Worktable first: it opens every store, runs whatever
  // it does at start, serves each screen and writes through its own API.
  const head = await startServer({ checkout: REPO_ROOT, ...run })
  try {
    await serveEverything(head.url, screens)
    const created = await fetch(`${head.url}/api/spaces`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: SPACE_NAME }),
    })
    if (!created.ok)
      throw new Error(`this build could not create a Space (${created.status})`)
    await waitForIdle(head.pid, 120_000)
  } catch (error) {
    throw new Error(
      `this build failed on its own Worktable, so nothing was compared: ${error instanceof Error ? error.message : String(error)}\n${head.output().slice(-2000)}`
    )
  } finally {
    await head.stop()
  }

  // The release then opens the same folders.
  let previous: Awaited<ReturnType<typeof startServer>>
  try {
    previous = await startServer({ checkout: release, ...run })
  } catch (error) {
    throw new Error(
      `the release did not start on a Worktable this build used: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  try {
    const health = (await (await get(`${previous.url}/health`)).json()) as {
      version?: string
      ready?: boolean
      readiness?: string
    }
    // Releases from before /health reported readiness say nothing here; the
    // requests below fail for them when the Worktable is not being served.
    if (health.ready === false)
      throw new Error(
        `the release reports the Worktable is not ready (${health.readiness})`
      )
    await serveEverything(previous.url, screens)
    const spaces = await (await get(`${previous.url}/api/spaces`)).text()
    if (!spaces.includes(SPACE_NAME))
      throw new Error("the release does not list a Space this build created")
    console.log(
      `One step back holds: the release served ${screens.length} screens and this build's new Space from the same folders.`
    )
  } catch (error) {
    throw new Error(
      `the release cannot serve a Worktable this build used: ${error instanceof Error ? error.message : String(error)}\n${previous.output().slice(-2000)}`
    )
  } finally {
    await previous.stop()
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
