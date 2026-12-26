import { expect, it } from "bun:test"
import type { ToolResult } from "./tool.ts"
import { createPendingTasks } from "./pending-tasks.ts"

const items: ToolResult = {
  content: [{ type: "text", text: "1 item" }],
  structuredContent: { revision: 7, count: 1, items: [{ itemId: "thr:a:msg:b", body: "Tide tables are in." }] },
}

it("lets a dropped wait's round finish and keeps what it brought back", async () => {
  // Cut short, a round loses what a Worktable already marked shown.
  let answer!: (result: ToolResult) => void
  let rounds = 0
  const tasks = createPendingTasks(() => {
    rounds++
    return new Promise<ToolResult>((resolve) => (answer = resolve))
  })
  const first = tasks.start({ wait: true })
  const finishFirst = answer
  tasks.cancel(first.taskId)
  // Its replacement is already waiting when the dropped round answers.
  const second = tasks.start({ wait: true })
  expect(tasks.get(second.taskId).status).toBe("working")
  finishFirst(items)
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(tasks.get(second.taskId)).toMatchObject({ status: "completed", result: items })
  expect(rounds).toBe(2)
  tasks.close()
})
