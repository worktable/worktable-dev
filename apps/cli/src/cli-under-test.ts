import { join } from "node:path"

// How the CLI's tests start the CLI: from source by default, or as a built
// executable when WORKTABLE_TEST_CLI names one, so the same journeys check
// what a release ships.

/** The command that runs the CLI from `entry`, or the executable under test. */
export function cliCommand(entry = join(import.meta.dir, "main.ts")): string[] {
  const executable = process.env["WORKTABLE_TEST_CLI"]?.trim()
  return executable ? [executable] : [process.execPath, entry]
}

/** The same command, quoted for a shell script such as a launcher. */
export function cliShellCommand(entry?: string): string {
  return cliCommand(entry)
    .map((part) => JSON.stringify(part))
    .join(" ")
}
