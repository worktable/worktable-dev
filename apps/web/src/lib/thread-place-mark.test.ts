import { describe, expect, it } from "bun:test"
import { watchPlaceMark, type PlaceMarkWatch } from "./thread-place-mark"

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function reader() {
  let showNewest: (inView: boolean) => void = () => {}
  const watch: PlaceMarkWatch = {
    visible: () => true,
    onVisibilityChange: () => () => {},
    observeNewest: (listener) => {
      showNewest = listener
      return () => {}
    },
  }
  let marks = 0
  const stop = watchPlaceMark(
    watch,
    async () => {
      marks += 1
    },
    10
  )
  return {
    scroll: (inView: boolean) => showNewest(inView),
    marks: () => marks,
    stop,
  }
}

describe("marking a person's place", () => {
  it("waits while they are scrolled away from the newest message, and marks it once they reach it", async () => {
    const person = reader()
    person.scroll(false)
    await pause(40)
    expect(person.marks()).toBe(0)

    // In view only briefly: the wait stops when it leaves.
    person.scroll(true)
    person.scroll(false)
    await pause(40)
    expect(person.marks()).toBe(0)

    person.scroll(true)
    await pause(40)
    person.scroll(false)
    person.scroll(true)
    await pause(40)
    expect(person.marks()).toBe(1)
    person.stop()
  })
})
