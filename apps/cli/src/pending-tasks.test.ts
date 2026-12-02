import { expect, it } from "bun:test"
import type { ToolResult } from "@worktable/mcp-router"
import { createPendingTasks } from "./pending-tasks.ts"

const items: ToolResult = {
  content: [{ type: "text", text: "1 item" }],
  structuredContent: { revision: 7, count: 1, items: [{ itemId: "thr:a:msg:b", body: "Tide tables are in." }] },
}

it("hands a result the program never collected to its next wait", async () => {
  // A Worktable marks what it answers as shown, so the bridge is the only
  // copy left once a wait has answered.
  let rounds = 0
  const tasks = createPendingTasks(async () => {
    rounds++
    return items
  })
  const first = tasks.start({ wait: true })
  await new Promise((resolve) => setTimeout(resolve, 0))
  tasks.cancel(first.taskId)

  const second = tasks.start({ wait: true })
  expect(tasks.get(second.taskId)).toMatchObject({ status: "completed", result: items })
  expect(rounds).toBe(1)
  tasks.close()
})
