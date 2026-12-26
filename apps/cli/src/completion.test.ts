import { afterAll, afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createCliTestWorker } from "./cli-test-harness.ts"

const CLI_HOME = mkdtempSync(join(tmpdir(), "wt-completion-cli-home-"))
const CLI_TEST_WORKER = createCliTestWorker(CLI_HOME)

afterAll(async () => {
  await CLI_TEST_WORKER.close()
  rmSync(CLI_HOME, { recursive: true, force: true })
})

function runCli(
  args: string[],
  env: Record<string, string> = {}
): {
  stdout: string
  stderr: string
  exitCode: number
} {
  return CLI_TEST_WORKER.run(args, env)
}

describe("completion install", () => {
  let sandbox: string
  let env: Record<string, string>

  beforeEach(() => {
    sandbox = mkdtempSync(join(tmpdir(), "wt-completion-install-"))
    env = {
      XDG_DATA_HOME: join(sandbox, "data"),
      XDG_CONFIG_HOME: join(sandbox, "config"),
    }
  })

  afterEach(() => {
    rmSync(sandbox, { recursive: true, force: true })
  })

  it("detects the shell from $SHELL and writes files for both binary names", () => {
    const { stdout, exitCode } = runCli(["completion", "install"], {
      ...env,
      SHELL: "/bin/bash",
    })
    expect(exitCode).toBe(0)
    const dir = join(env["XDG_DATA_HOME"]!, "bash-completion", "completions")
    expect(stdout).toContain("Installed bash completion")
    // Each file binds its own command name, so `wtb <TAB>` works standalone.
    expect(readFileSync(join(dir, "worktable"), "utf8")).toContain(
      "complete -F __worktable_complete worktable"
    )
    expect(readFileSync(join(dir, "wtb"), "utf8")).toContain(
      "complete -F __wtb_complete wtb"
    )
    for (const name of ["worktable", "wtb"]) {
      expect(readFileSync(join(dir, name), "utf8")).not.toContain("$bunfs")
    }
  })
})
