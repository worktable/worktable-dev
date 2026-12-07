import { describe, expect, test } from "bun:test"
import { createFollower } from "./follow"

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

function harness() {
  const attempts: Array<ReturnType<typeof deferred<() => void>>> = []
  const following: boolean[] = []
  let reads = 0
  const follower = createFollower({
    listen: () => {
      const attempt = deferred<() => void>()
      attempts.push(attempt)
      return attempt.promise
    },
    read: async () => {
      reads += 1
    },
    setFollowing: (value) => following.push(value),
  })
  return { follower, attempts, following, reads: () => reads }
}

describe("following native status across remounts", () => {
  test("a stale failure after a current success changes nothing", async () => {
    const { follower, attempts, following, reads } = harness()
    const first = follower.start()
    follower.stop()
    const second = follower.start()
    attempts[1]!.resolve(() => {})
    await second
    attempts[0]!.reject(new Error("refused"))
    await first
    expect(following).toEqual([true])
    expect(reads()).toBe(1)
  })

  test("a stale success can't hide a current failure, and Try again recovers", async () => {
    const { follower, attempts, following, reads } = harness()
    let staleStopped = false
    const first = follower.start()
    follower.stop()
    const second = follower.start()
    attempts[1]!.reject(new Error("refused"))
    await second
    attempts[0]!.resolve(() => {
      staleStopped = true
    })
    await first
    expect(staleStopped).toBe(true)
    expect(following).toEqual([false])

    const retried = follower.retry()
    attempts[2]!.resolve(() => {})
    await retried
    expect(following).toEqual([false, true])
    expect(reads()).toBe(2)
  })

  test("a second Try again failing after the first succeeded stays subscribed", async () => {
    const { follower, attempts, following } = harness()
    const started = follower.start()
    attempts[0]!.reject(new Error("refused"))
    await started
    const firstTry = follower.retry()
    const secondTry = follower.retry()
    attempts[1]!.resolve(() => {})
    await firstTry
    attempts[2]!.reject(new Error("refused"))
    await secondTry
    expect(following).toEqual([false, true])
  })
})
