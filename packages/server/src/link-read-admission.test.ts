import { expect, test } from "bun:test"
import { LinkReadPool } from "./link-read-pool.ts"

test("visitor admission bounds overload, admits other links, and recovers after timeout", async () => {
  const pool = new LinkReadPool({
    active: 2,
    perLink: 1,
    queued: 2,
    waitMs: 15,
  })
  const first = (await pool.acquire("first"))!
  const waiting = pool.acquire("first")
  expect(await pool.acquire("first")).toBeNull() // Other links still have queue capacity.
  const other = (await pool.acquire("other"))!
  const expired = pool.acquire("other")
  expect(await pool.acquire("overflow")).toBeNull()
  other()
  const next = (await expired)!
  expect(typeof next).toBe("function")
  expect(await waiting).toBeNull()
  next()
  first()
  first() // A late finally must not free someone else's slot.
  const recovered = await pool.acquire("first")
  expect(typeof recovered).toBe("function")
  recovered!()
})
