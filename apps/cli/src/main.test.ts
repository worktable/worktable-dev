import { expect, test } from "bun:test"
import { cliCommand } from "./cli-under-test.ts"

// The local server parses files in a worker that is the CLI's own executable
// (contents-lane.ts), so the CLI must answer as that worker.
test("the CLI runs the contents worker the local server starts", async () => {
  const worker = Bun.spawn([...cliCommand(), "contents-worker"], {
    stdin: new TextEncoder().encode('{"reader":"pdf"}\nnot a pdf'),
    stdout: "pipe",
    stderr: "ignore",
    env: {},
  })
  const reply = JSON.parse((await new Response(worker.stdout).text()).trim()) as { ok: boolean; reason?: string }
  expect(await worker.exited).toBe(0)
  expect(reply).toMatchObject({ ok: false, reason: "damaged" })
})
