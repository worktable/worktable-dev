import { expect, test } from "bun:test"
import { Store, type ShapeRecord } from "@quickdrawjs/core"
import { refreshDrawingHistory } from "./drawing-history"

const box = (id: string, x = 0): ShapeRecord => ({
  id,
  typeName: "shape",
  type: "geo",
  x,
  y: 0,
  rot: 0,
  z: 1,
  props: { geo: "rectangle", w: 100, h: 100, color: "blue" },
})

test("native undo and redo preserve external changes and discard whole conflicting gestures", () => {
  const store = new Store()
  store.put(box("first"))
  store.put(box("second"))
  store.transact(() => {
    store.update("first", { x: 40 })
    store.update("second", { x: 40 })
  })
  const saved = store.getSnapshot()
  saved.document.store.second = box("second", 90)
  saved.document.store.agent = box("agent")
  expect(refreshDrawingHistory(store, saved)).toBe(3)
  expect(store.canUndo).toBe(false)
  expect(store.get("first")).toMatchObject({ x: 40 })
  expect(store.get("second")).toMatchObject({ x: 90 })

  store.put(box("local"))
  const reordered = store.getSnapshot()
  reordered.document.store.local = Object.fromEntries(
    Object.entries(reordered.document.store.local!).reverse()
  ) as ShapeRecord
  expect(refreshDrawingHistory(store, reordered)).toBe(0)
  store.undo()
  const newer = store.getSnapshot()
  newer.document.store.agent = box("agent", 100)
  expect(refreshDrawingHistory(store, newer)).toBe(0)
  expect(store.canRedo).toBe(true)
  store.redo()
  expect(store.has("local")).toBe(true)
  store.undo()
  expect(store.has("local")).toBe(false)
  expect(store.get("agent")).toMatchObject({ x: 100 })
  expect(store.get("second")).toMatchObject({ x: 90 })
})
