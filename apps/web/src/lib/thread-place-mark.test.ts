import { describe, expect, it } from "bun:test"
import { watchPlaceMark, type PlaceMarkWatch } from "./thread-place-mark"

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function reader(write: () => Promise<unknown> = async () => {}) {
  let showNewest: (inView: boolean) => void = () => {}
  let backOnline: () => void = () => {}
  const watch: PlaceMarkWatch = {
    visible: () => true,
    onVisibilityChange: () => () => {},
    observeNewest: (listener) => {
      showNewest = listener
      return () => {}
    },
    onOnline: (listener) => {
      backOnline = listener
      return () => {}
    },
  }
  let marks = 0
  const stop = watchPlaceMark(
    watch,
    () => {
      marks += 1
      return write()
    },
    50
  )
  return {
    scroll: (inView: boolean) => showNewest(inView),
    online: () => backOnline(),
    marks: () => marks,
    stop,
  }
}

describe("marking a person's place", () => {
  it("waits while they are scrolled away from the newest message, and marks it once they reach it", async () => {
    const person = reader()
    person.scroll(false)
    await pause(150)
    expect(person.marks()).toBe(0)

    person.scroll(true)
    await pause(150)
    person.scroll(false)
    person.scroll(true)
    await pause(150)
    expect(person.marks()).toBe(1)
    person.stop()
  })

  it("starts the wait over when the newest message leaves the view", async () => {
    const person = reader()
    // Two short looks that together outlast the wait: neither is long enough.
    person.scroll(true)
    await pause(30)
    person.scroll(false)
    person.scroll(true)
    await pause(30)
    expect(person.marks()).toBe(0)
    await pause(80)
    expect(person.marks()).toBe(1)
    person.stop()
  })

  it("tries again once the browser is back online after the writes gave up", async () => {
    let offline = true
    const person = reader(() =>
      offline ? Promise.reject(new Error("offline")) : Promise.resolve()
    )
    person.scroll(true)
    await pause(400)
    const failed = person.marks()
    expect(failed).toBe(3)
    offline = false
    person.online()
    await pause(150)
    expect(person.marks()).toBe(failed + 1)
    person.stop()
  })
})
